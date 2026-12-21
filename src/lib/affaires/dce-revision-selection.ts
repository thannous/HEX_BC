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
export function applyRevisionAdvice(rows: Row[], saved: Triage, protectedIndices: ReadonlySet<number>) {
  const locked = new Set([...protectedIndices, ...saved.confirmed]);
  const retained = new Set([...locked].flatMap(i =>
    saved.decisions[i] === "keep" && rows[i] ? [groupIndex(rows, i)] : []));
  const decisions = saved.decisions.map((value, i): Decision => {
    const row = rows[i];
    if (!row?.match || row.copy !== undefined || locked.has(i) || value === "skip" || !usable(row.file)) return value;
    const kind = row.match.kind;
    let next = value;
    if (kind === "check" && value === "keep") next = "review";
    if ((kind === "current" || kind === "companion") && value === "review" && propose(row, saved.lots)[0] === "keep")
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

export function selectRevision(rows: Row[], selection: Triage, index: number): Triage | undefined {
  const chosen = rows[index];
  const members = competing(chosen);
  if (!members || !usable(chosen.file) || chosen.copy !== undefined) return;
  const confirmed = new Set(selection.confirmed);
  const decisions = selection.decisions.slice();
  for (const i of members) {
    if (i !== index && decisions[i] !== "keep" && decisions[i] !== "review") continue;
    if (i !== index && confirmed.has(i) && decisions[i] === "review") continue;
    decisions[i] = i === index ? "keep" : "reference";
    confirmed.add(i);
  }
  return { ...selection, decisions, confirmed: [...confirmed].sort((a,b) => a - b) };
}
