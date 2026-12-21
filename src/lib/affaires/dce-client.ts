import { inventory, split, zipGroup, type Source } from "./dce-input";
import { DCE_PARTS_HEADER, MANIFEST_PAGE, MAX_BATCH_BYTES, MAX_PARTS_PER_REQUEST, PART_BYTES, type DceFile } from "./dce";
import type { Decision, Signal } from "./dce-triage";

export type Progress = (label: string, value: number, total: number) => void;
export type Selection = { lots: string[]; decisions: Decision[] };
export type Triage = Selection & { confirmed: number[] };
export type SavedTriage = Triage & { revision: number };
export type ReadingMarks = {
  reader: string;
  revision: number;
  pinned: number[];
  dismissed: number[];
  read: number[];
  // Before the two lists were separated, a manually pinned document carried a star.
  favorites?: number[];
};
export type SavedChoice = Selection & {
  operation: string;
  receipt: string;
  done: string[];
  finished: boolean;
};
export type Dossier = {
  id: string;
  files: DceFile[];
  signals: Signal[];
  legacy?: boolean;
  choice?: SavedChoice;
  draft?: SavedTriage;
  // Personal reading preferences never participate in a draft or an approval.
  reader?: string;
  marks?: ReadingMarks | null;
};

export function endpoint(project: string) {
  return `/api/affaires/${project}/intake/dce`;
}

function postDce(project: string, cmd: object, part?: Uint8Array<ArrayBuffer> | Blob, background = false, signal?: AbortSignal) {
  const body = new FormData();
  const command = JSON.stringify(cmd);
  body.append("command", command);
  if (part) body.append("part", part instanceof Blob ? part : new Blob([part]));
  return fetch(endpoint(project), {
    method: "POST", headers: { "X-MergeOne-DCE": "1" }, body, signal,
    // Leave room for the multipart headers within the browser's keepalive budget.
    ...(background && { keepalive: new Blob([command]).size < 63 * 1024, signal: AbortSignal.timeout(30_000) }),
  });
}

// A quick trip through Métrés can unmount and immediately reopen the dossier.
// Wait for its pending write on return. Never cache a user's choices in the browser.
const saving = new Map<string, Promise<number>>();
const marking = new Map<string, Promise<number>>();
export async function saveDceMarks(project: string, id: string, marks: ReadingMarks) {
  const key = project + "/" + id;
  const request = postDce(project, { action: "reading", id, marks }, undefined, true)
    .then(res => readResponse<{ revision: number }>(res))
    .then(result => {
      if (result?.revision !== marks.revision + 1) throw new Error("Rechargez vos priorités de lecture.");
      return result.revision;
    });
  marking.set(key, request);
  try {
    return await request;
  } finally {
    if (marking.get(key) === request) marking.delete(key);
  }
}
export async function saveDceDraft(
  project: string, id: string, receipt: string | null, revision: number, selection: Triage,
) {
  const key = project + "/" + id;
  const request = postDce(project, { action: "draft", id, receipt, revision, selection }, undefined, true)
    .then(res => readResponse<{ revision: number }>(res))
    .then(result => {
      if (result?.revision !== revision + 1) throw new Error("Rechargez le tri enregistré.");
      return result.revision;
    });
  saving.set(key, request);
  try {
    return await request;
  } finally {
    if (saving.get(key) === request) saving.delete(key);
  }
}

export async function callDce<T>(project: string, cmd: object, part?: Uint8Array<ArrayBuffer> | Blob): Promise<T> {
  return readResponse<T>(await postDce(project, cmd, part));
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

// A rolling deployment may serve "begin" and "parts" on different
// versions. Only the old discriminator error guarantees no writes began.
async function rejectedBatchCommand(response: Response) {
  if (response.status !== 400 || response.headers.has(DCE_PARTS_HEADER)) return false;
  const payload = await response.clone().json().catch(() => null);
  const issues = payload?.error?.details?.issues;
  return payload?.ok === false && payload.error?.code === "VALIDATION_ERROR"
    && Array.isArray(issues) && issues.length === 1
    && issues[0]?.path === "action" && issues[0].code === "invalid_union";
}

export async function beginDce(project: string, files: DceFile[]) {
  async function begin(command: object) {
    const response = await postDce(project, command);
    const data = await readResponse<{ id: string; sent: string[] }>(response);
    // Older servers only understand one fragment per request.
    return response.headers.get(DCE_PARTS_HEADER) === String(MAX_PARTS_PER_REQUEST)
      ? { ...data, grouped: true } : data;
  }
  if (files.length <= MANIFEST_PAGE) return begin({ action: "begin", files });
  const pages: string[] = [];
  for (let i = 0; i < files.length; i += MANIFEST_PAGE) {
    const page = await callDce<{ hash: string }>(project, {
      action: "stage",
      files: files.slice(i, i + MANIFEST_PAGE),
    });
    pages.push(page.hash);
  }
  return begin({ action: "assemble", pages });
}

export async function transfer(project: string, sources: Source[], report: Progress) {
  const total = sources.reduce((sum, s) => sum + s.size, 0);
  const ordered = sources.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const files = await inventory(ordered, (n) => report("Inventaire", n, total));
  const result = await beginDce(project, files);
  const sent = new Set(result.sent);
  let done = 0;
  let limit = "grouped" in result && result.grouped ? MAX_PARTS_PER_REQUEST : 1;
  const pending = new Map<string, { index: number; part: number; bytes: Blob | Uint8Array<ArrayBuffer>; logical: number }>();
  let buffered = 0;
  async function flush() {
    if (!pending.size) return;
    const entries = [...pending.values()];
    if (entries.length > 1) {
      const parts = entries.map(({ index, part }) => ({ index, part }));
      const body = new Blob(entries.map(item => item.bytes));
      const response = await postDce(project, { action: "parts", id: result.id, parts }, body);
      if (await rejectedBatchCommand(response)) limit = 1;
      else await readResponse(response);
    }
    if (entries.length === 1 || limit === 1) {
      for (const { index, part, bytes } of entries)
        await callDce(project, { action: "part", id: result.id, index, part }, bytes);
    }
    for (const [hash, entry] of pending) {
      sent.add(hash);
      done += entry.logical;
    }
    report("Transfert", done, total);
    pending.clear();
    buffered = 0;
  }
  report("Transfert", 0, total);
  const complete = (index: number) => files[index].parts.every(hash => sent.has(hash));
  let blocks: Uint8Array<ArrayBuffer>[] = [], groupStart = 0;
  for (const [index, source] of ordered.entries()) {
    if (complete(index)) {
      done += source.size;
      report("Transfert", done, total);
      continue;
    }
    const send = async (part: number, size: number, read: () => Uint8Array<ArrayBuffer> | Blob) => {
      const hash = files[index].parts[part];
      if (sent.has(hash)) {
        done += size;
        report("Transfert", done, total);
        return;
      }
      const queued = pending.get(hash);
      if (queued) {
        queued.logical += size;
        return;
      }
      if (pending.size && buffered + size > MAX_BATCH_BYTES) await flush();
      if (limit === 1 || size >= MAX_BATCH_BYTES) {
        await callDce(project, { action: "part", id: result.id, index, part }, read());
        sent.add(hash);
        done += size;
        report("Transfert", done, total);
        return;
      }
      pending.set(hash, { index, part, bytes: read(), logical: size });
      buffered += size;
      if (pending.size === limit || buffered >= MAX_BATCH_BYTES) await flush();
    };
    if (index >= groupStart + blocks.length) {
      groupStart = index;
      blocks = source.zip ? await zipGroup(ordered, index, complete) : [];
    }
    const block = blocks[index - groupStart];
    if (block) {
      await send(0, source.size, () => block);
      continue;
    }
    const { zip } = source;
    const file = zip?.stored ? zip.archive.slice(zip.offset, zip.offset + zip.packed) : source.file;
    if (file) {
      // The inventory has read every byte. Slice only missing parts of the
      // same file or stored ZIP entry without a second JS buffer.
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
  await flush();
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
  await saving.get(project + "/" + id);
  await marking.get(project + "/" + id)?.catch(() => undefined);
  signal?.throwIfAborted();
  const { count, choice, draft, marks, reader, cached, legacy = [] } = await previewDce<{
    reader?: string;
    marks?: ReadingMarks | null;
    count: number; choice?: SavedChoice; draft?: SavedTriage; cached: string[]; legacy?: string[];
  }>(
    project,
    { preview: "open", id },
    signal,
  );
  const ready = new Set(cached);
  const old = new Set(legacy);
  // A passive open must remain read-only. Only a deliberate opening or
  // resumption upgrades an old analysis under a new immutable key.
  if (report) for (const key of old) ready.delete(key);
  if (!report) {
    for (let i = 0; i < count; i += 5) if (!ready.has(String(i))) return null;
  }
  const signals: Signal[] = [];
  const files: DceFile[] = [];
  for (let index = 0; index < count;) {
    signal?.throwIfAborted();
    const available = ready.has(String(index));
    let pages = 1;
    // Never re-run an extraction over a page that is ready. Older servers
    // ignore namePages and return five files. Advance by what actually arrived.
    while (pages < 10 && index + pages * 5 < count && ready.has(String(index + pages * 5)) === available)
      pages++;
    report?.("Préanalyse des pièces", index, count);
    const batch: { files: DceFile[]; signals: Signal[] } = available
      ? await previewDce(project, { preview: "read", id, index: String(index), pages: String(pages) }, signal)
      : await callDce(project, { action: "read", id, index, cached: false, namePages: pages });
    if (batch.signals.length !== batch.files.length || !batch.files.length)
      throw new Error("Préanalyse incomplète.");
    index += batch.files.length;
    files.push(...batch.files);
    signals.push(...batch.signals);
  }
  return { id, files, signals, choice, ...(reader && { reader }), ...(marks !== undefined && { marks }), ...(draft && { draft }), ...(!report && old.size > 0 && { legacy: true }) };
}

// A refresh only upgrades legacy analysis pages. Never transfer originals,
// approve documents, or replay a selection captured before navigation.
export async function refreshDce(
  project: string,
  targets: readonly { id: string; count: number; reader?: string }[],
  signal: AbortSignal,
  report: (value: number) => void,
) {
  let offset = 0;
  const deadline = () => AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  for (const { id, count, reader } of targets) {
    signal.throwIfAborted();
    const meta = await previewDce<{
      count: number; reader?: string; marks?: ReadingMarks | null; cached: string[]; legacy?: string[];
    }>(project, { preview: "open", id }, deadline());
    if (meta.count !== count || !reader || (meta.reader ?? meta.marks?.reader) !== reader)
      throw new Error("Le compte ou le dossier a changé. Rechargez la page.");
    const cached = new Set(meta.cached);
    const legacy = new Set(meta.legacy);
    for (let index = 0; index < count; index += 5) {
      signal.throwIfAborted();
      if (!cached.has(String(index))) throw new Error("Dépôt incomplet. Reprenez le transfert.");
      if (legacy.has(String(index))) {
        const command = { action: "read", id, index, cached: false, expectedReader: reader };
        const batch = await readResponse<{ files: DceFile[]; signals: Signal[] }>(
          await postDce(project, command, undefined, false, deadline()),
        );
        if (batch.files.length !== Math.min(5, count - index) || batch.signals.length !== batch.files.length)
          throw new Error("Préanalyse incomplète. Relancez l’actualisation.");
      }
      report(offset + Math.min(count, index + 5));
    }
    offset += count;
  }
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
