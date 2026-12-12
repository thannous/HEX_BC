import { inventory, split, type Source } from "./dce-input";
import { MANIFEST_PAGE, PART_BYTES, type DceFile } from "./dce";
import type { Decision, Signal } from "./dce-triage";

export type Progress = (label: string, value: number, total: number) => void;
export type Selection = { lots: string[]; decisions: Decision[] };
export type SavedChoice = Selection & {
  operation: string;
  receipt: string;
  done: string[];
  finished: boolean;
};
export type Dossier = { id: string; files: DceFile[]; signals: Signal[]; choice?: SavedChoice };

export function endpoint(project: string) {
  return `/api/affaires/${project}/intake/dce`;
}

export async function callDce<T>(project: string, cmd: object, part?: Uint8Array<ArrayBuffer> | Blob): Promise<T> {
  const body = new FormData();
  body.append("command", JSON.stringify(cmd));
  if (part) body.append("part", part instanceof Blob ? part : new Blob([part]));
  const res = await fetch(endpoint(project), { method: "POST", headers: { "X-MergeOne-DCE": "1" }, body });
  return readResponse<T>(res);
}

export async function previewDce<T>(
  project: string,
  query: { preview: "list" } | { preview: "open"; id: string } | { preview: "read"; id: string; index: string; pages: string },
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch(endpoint(project) + "?" + new URLSearchParams(query), {
    method: "GET",
    headers: { "X-MergeOne-DCE": "1" },
    cache: "no-store",
    signal,
  });
  return readResponse<T>(res);
}

async function readResponse<T>(res: Response): Promise<T> {
  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok)
    throw new Error(payload?.error?.message ?? "Le dépôt est indisponible. Réessayez.");
  return payload.data;
}

export async function beginDce(project: string, files: DceFile[]) {
  type Started = { id: string; sent: string[] };
  if (files.length <= MANIFEST_PAGE) return callDce<Started>(project, { action: "begin", files });
  const pages: string[] = [];
  for (let i = 0; i < files.length; i += MANIFEST_PAGE) {
    const page = await callDce<{ hash: string }>(project, {
      action: "stage",
      files: files.slice(i, i + MANIFEST_PAGE),
    });
    pages.push(page.hash);
  }
  return callDce<Started>(project, { action: "assemble", pages });
}

export async function transfer(project: string, sources: Source[], report: Progress) {
  const total = sources.reduce((sum, s) => sum + s.size, 0);
  const ordered = sources.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const files = await inventory(ordered, (n) => report("Inventaire", n, total));
  const result = await beginDce(project, files);
  const sent = new Set(result.sent);
  let done = 0;
  report("Transfert", 0, total);
  for (const [index, source] of ordered.entries()) {
    if (files[index].parts.every((hash) => sent.has(hash))) {
      done += source.size;
      report("Transfert", done, total);
      continue;
    }
    const send = async (part: number, size: number, read: () => Uint8Array<ArrayBuffer> | Blob) => {
      const hash = files[index].parts[part];
      if (!sent.has(hash)) {
        await callDce(project, { action: "part", id: result.id, index, part }, read());
        sent.add(hash);
      }
      done += size;
      report("Transfert", done, total);
    };
    const file = source.file;
    if (file) {
      // The inventory has read every byte. Slice only missing parts of the
      // same File and let FormData send them without a second JS buffer.
      for (let part = 0; part < files[index].parts.length; part++) {
        const start = PART_BYTES * part;
        const end = Math.min(file.size, start + PART_BYTES);
        await send(part, end - start, () => file.slice(start, end));
      }
    } else {
      // Compressed entries still require streaming decompression and CRC.
      let part = 0;
      for await (const bytes of split(source)) await send(part++, bytes.length, () => bytes);
    }
  }
  return result.id;
}

// The automatic preview may only reopen a complete, already analysed deposit.
export function openDce(project: string, id: string, report: Progress): Promise<Dossier>;
export function openDce(
  project: string,
  id: string,
  report?: undefined,
  signal?: AbortSignal,
): Promise<Dossier | null>;
export async function openDce(
  project: string,
  id: string,
  report?: Progress,
  signal?: AbortSignal,
): Promise<Dossier | null> {
  const { count, choice, cached } = await previewDce<{ count: number; choice?: SavedChoice; cached: string[] }>(
    project,
    { preview: "open", id },
    signal,
  );
  const ready = new Set(cached);
  if (!report) {
    for (let i = 0; i < count; i += 5) if (!ready.has(String(i))) return null;
  }
  const signals: Signal[] = [];
  const files: DceFile[] = [];
  for (let index = 0; index < count;) {
    signal?.throwIfAborted();
    const available = ready.has(String(index));
    let pages = 1;
    while (available && pages < 10 && index + pages * 5 < count && ready.has(String(index + pages * 5)))
      pages++;
    report?.("Préanalyse des pièces", index, count);
    const batch: { files: DceFile[]; signals: Signal[] } = available
      ? await previewDce(project, { preview: "read", id, index: String(index), pages: String(pages) }, signal)
      : await callDce(project, { action: "read", id, index, cached: false });
    if (batch.signals.length !== batch.files.length || !batch.files.length)
      throw new Error("Préanalyse incomplète.");
    index += batch.files.length;
    files.push(...batch.files);
    signals.push(...batch.signals);
  }
  return { id, files, signals, choice };
}

export function sameSelection(selection: Selection, previous: Selection) {
  return (
    JSON.stringify(selection.lots) === JSON.stringify(previous.lots) &&
    selection.decisions.length === previous.decisions.length &&
    selection.decisions.every((v, i) => v === previous.decisions[i])
  );
}

export async function applyDce(
  project: string,
  { id, choice }: Dossier,
  selection: Selection,
  report: Progress,
) {
  const keep = selection.decisions.flatMap((v, i) => (v === "keep" ? [i] : []));
  const resume = choice && !choice.finished && sameSelection(selection, choice);
  const { receipt } = resume
    ? choice
    : await callDce<{ receipt: string }>(project, {
        action: "approve",
        id,
        selection,
        operation: crypto.randomUUID(),
      });
  const remaining = resume ? keep.filter((i) => !choice.done.includes(String(i))) : keep;
  const documents = new Set<string>();
  for (const [n, index] of remaining.entries()) {
    report("Ajout au dossier de travail", n, remaining.length);
    try {
      documents.add(
        (await callDce<{ documentId: string }>(project, { action: "copy", id, receipt, index })).documentId,
      );
    } catch (error) {
      throw new Error(
        "Arrêt à la pièce " + (index + 1) + ". " + (error instanceof Error ? error.message : "Réessayez."),
      );
    }
  }
  await callDce(project, { action: "finish", id, receipt });
  return documents.size;
}
