import type { DceFile } from "./dce";
import { previewDce, type SavedTriage, type Triage } from "./dce-client";

export function contentKey(file: DceFile) {
  return file.size + ":" + file.parts.join(",");
}

export function validatedBase(files: DceFile[], selection: Triage) {
  const seen = new Set<string>();
  return selection.confirmed.flatMap((index) => {
    if (selection.decisions[index] !== "keep") return [];
    const file = files[index];
    const key = contentKey(file);
    if (seen.has(key)) return [];
    seen.add(key);
    // Keep source designations, revision and date as written. Never guess them
    // from a file's upload timestamp, never publish the parent folder.
    const name = file.path
      .split("/")
      .at(-1)!
      .normalize("NFC")
      .replace(/[\p{Cc}\p{Cf}\p{Z}]+/gu, " ")
      .trim();
    // Keep same-name revisions distinguishable even after an import is replaced.
    return [{ index, name, key }];
  });
}

export type Position = { id: string; index: number; receipt?: string };

export async function verifyBase(project: string, positions: Position[], selection: Triage) {
  const stale = () => new Error("Le dossier a changé. Rechargez les pièces avant de valider le devis.");
  const expected = new Map<string, number[]>();
  const confirmed = new Set(selection.confirmed);
  for (const [i, { id, index }] of positions.entries()) {
    const keep = expected.get(id) ?? [];
    if (confirmed.has(i) && selection.decisions[i] === "keep") keep.push(index);
    expected.set(id, keep);
  }
  const { ids } = await previewDce<{ ids: string[] }>(project, { preview: "list" });
  if (ids.length !== expected.size || ids.some((id) => !expected.has(id))) throw stale();
  for (const id of ids) {
    const { draft, choice } = await previewDce<{ draft?: SavedTriage; choice?: { receipt: string } }>(project, {
      preview: "open",
      id,
    });
    if (!draft && choice && choice.receipt === positions.find((p) => p.id === id)?.receipt) continue;
    const saved = draft?.confirmed.filter((i) => draft.decisions[i] === "keep") ?? [];
    if (JSON.stringify(saved) !== JSON.stringify(expected.get(id))) throw stale();
  }
}
