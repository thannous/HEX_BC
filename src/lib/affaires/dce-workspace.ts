import type { Dossier, Selection, Triage } from "./dce-client";
import { buildTriage, prioritizeCopies, propose } from "./dce-triage";

export type WorkFolder = Dossier & { deposits?: Dossier[] };

export function sources(folder: WorkFolder) {
  return folder.deposits ?? [folder];
}

export function originalPositions(folder: WorkFolder) {
  return sources(folder).flatMap(({ id, files, choice }) =>
    files.map((_, index) => ({ id, index, receipt: choice?.receipt })),
  );
}

export function restoreSelection(dossier: Dossier): Triage | undefined {
  if (dossier.draft) {
    const { lots, decisions, confirmed } = dossier.draft;
    return { lots, decisions, confirmed };
  }
  const { choice } = dossier;
  if (!choice) return;
  // Never infer an explicit click merely because a newer revision rule
  // disagrees with a decision made before that rule existed.
  const { rows } = buildTriage(dossier.files, dossier.signals, choice.lots, "receipt");
  // Historical receipts have no explicit click history. Protect overrides and
  // every member of a duplicate family when recalculating a new scope.
  const originals = new Set(rows.flatMap((row) => (row.copy === undefined ? [] : [row.copy])));
  const confirmed = rows.flatMap((row, i) =>
    row.copy !== undefined || originals.has(i) || propose(row, choice.lots)[0] !== choice.decisions[i] ? [i] : [],
  );
  return { lots: choice.lots, decisions: choice.decisions, confirmed };
}

// This object is a view, never a new upload. Only a real deposit id + its
// immutable local index can be sent to the API.
export function workingFolder(deposits: Dossier[]): WorkFolder | null {
  if (deposits.length < 2) return deposits[0] ?? null;
  const files = deposits.flatMap((d) => d.files);
  const signals = deposits.flatMap((d) => d.signals);
  const saved = deposits.map(restoreSelection);
  const lots = [...new Set(saved.flatMap((s) => s?.lots ?? []))];
  const folder: WorkFolder = {
    id: deposits.map((d) => d.id).join("."),
    files,
    signals,
    deposits,
    legacy: deposits.some((d) => d.legacy),
  };
  if (!lots.length) return folder;
  let start = 0;
  const confirmed: number[] = [];
  const decisions = deposits.flatMap((d, n) => {
    const previous = saved[n];
    if (previous) confirmed.push(...previous.confirmed.map((i) => start + i));
    start += d.files.length;
    return previous?.decisions ?? d.files.map(() => undefined);
  });
  const { rows } = buildTriage(files, signals, lots);
  const manual = new Set(confirmed);
  const ranked = prioritizeCopies(rows, lots, decisions, manual);
  folder.draft = {
    lots,
    confirmed,
    revision: Math.max(...deposits.map((d) => d.draft?.revision ?? 0)),
    decisions: ranked.map((row, i) =>
      row.copy !== undefined && !manual.has(i) && decisions[i] === "keep"
        ? "skip"
        : (decisions[i] ?? propose(row, lots)[0]),
    ),
  };
  return folder;
}

export function splitSelection(folder: WorkFolder, selection: Selection, confirmed: number[] = []) {
  let offset = 0;
  return sources(folder).map((deposit) => {
    const start = offset;
    offset += deposit.files.length;
    const local: Triage = {
      lots: selection.lots,
      decisions: selection.decisions.slice(start, offset),
      confirmed: confirmed.filter((i) => i >= start && i < offset).map((i) => i - start),
    };
    return { deposit, local };
  });
}
