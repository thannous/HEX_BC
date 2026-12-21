import type { Triage } from "./dce-client";
import { usable } from "./dce";
import { propose, type buildTriage, type Decision } from "./dce-triage";

type Row = ReturnType<typeof buildTriage>["rows"][number];

function competing(row: Row) {
  return row.match?.kind !== "distinct" ? row.match?.members : undefined;
}

function groupIndex(rows: Row[], i: number) {
  return competing(rows[rows[i].copy ?? i])?.[0];
}

// A read projects the new evidence onto the draft without persisting it. Do
// not re-triage unrelated decisions, validated originals or personal marks.
export function applyTriageAdvice(rows: Row[], saved: Triage, protectedIndices: ReadonlySet<number>) {
  const locked = new Set([...protectedIndices, ...saved.confirmed]);
  const retained = new Set([...locked].flatMap(i =>
    saved.decisions[i] === "keep" && rows[i] ? [groupIndex(rows, i)] : []));
  const decisions = saved.decisions.map((value, i): Decision => {
    const row = rows[i];
    if (!row || row.copy !== undefined || locked.has(i) || value === "skip" || !usable(row.file)) return value;
    const kind = row.match?.kind;
    if (!kind && !row.priceSheets.length) return value;
    let next = value;
    if (kind === "check" && value === "keep") next = "review";
    const updated = kind === "current" || kind === "companion" || row.priceSheets.length > 0;
    if (updated && value === "review" && propose(row, saved.lots)[0] === "keep")
      next = "keep";
    if (next === "keep" && competing(row) && retained.has(groupIndex(rows, i))) next = "review";
    return next;
  });
  for (const { index, match, copy } of rows) {
    if (match?.kind !== "previous" || copy !== undefined || locked.has(index) || decisions[index] === "skip") continue;
    if (match.latest !== undefined && decisions[match.latest] === "keep") decisions[index] = "reference";
    else if (decisions[index] === "keep" || rows[index].lots.some(lot => saved.lots.includes(lot)))
      decisions[index] = "review";
  }
  return decisions.some((v,i) => v !== saved.decisions[i]) ? { ...saved, decisions } : saved;
}

// All entry points (preview, row and bulk selection) share this guard.
export function conflictingRetention(rows: Row[], before: Decision[], after: Decision[]) {
  const kept = new Set<number>();
  const changed = new Set<number>();
  for (const row of rows) {
    const group = groupIndex(rows, row.index);
    if (group === undefined || after[row.index] !== "keep") continue;
    if (before[row.index] !== "keep") changed.add(group);
    if (kept.has(group) && changed.has(group)) return true;
    kept.add(group);
  }
  return false;
}

export function canRetainAlso(rows: Row[], selection: Triage, row: Row) {
  const match = row.match;
  return match?.kind === "check" && match.members.some(i => selection.decisions[i] === "keep")
    && !match.members.some(i => rows[i].match?.latest !== undefined);
}

export function selectRevision(rows: Row[], selection: Triage, index: number, mode: "only" | "also" = "only"): Triage | undefined {
  const chosen = rows[index];
  const members = competing(chosen);
  if (!members || !usable(chosen.file) || chosen.copy !== undefined) return;
  const confirmed = new Set(selection.confirmed);
  const decisions = selection.decisions.slice();
  if (mode === "also") {
    // A filename match may be a false positive. Confirm only the retained
    // documents, leaving all other decisions untouched.
    if (!canRetainAlso(rows, selection, chosen)) return;
    for (const i of members) if (decisions[i] === "keep") confirmed.add(i);
    decisions[index] = "keep";
    confirmed.add(index);
    return { ...selection, decisions, confirmed: [...confirmed].sort((a,b) => a - b) };
  }
  for (const i of members) {
    if (i !== index && decisions[i] !== "keep" && decisions[i] !== "review") continue;
    if (i !== index && confirmed.has(i) && decisions[i] === "review") continue;
    decisions[i] = i === index ? "keep" : "reference";
    confirmed.add(i);
  }
  return { ...selection, decisions, confirmed: [...confirmed].sort((a,b) => a - b) };
}
