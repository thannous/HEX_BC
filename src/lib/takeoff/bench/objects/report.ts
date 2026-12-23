import { z } from "zod";

import type { ObjectTruthFile } from "@/lib/takeoff/bench/schemas";
import { OBJECT_MERGE } from "@/lib/takeoff/object-reading/merge";
import { byText } from "@/lib/text/compare";
import type { fakeReading, Fault } from "./fake";
import { costOf, readObjectsOf, type ObjectReadingFile } from "./reading-file";
import { emptyCounts, scoreObjects, sumCounts, type ObjectCounts, type ObjectDetail } from "./score";

// What takeoff:bench:objects prints and keeps: tables for the console, a JSON report, and the gain or loss against an
// older one. A report holds real quantities and positions: it stays out of the repository, like the dataset.

/** The confidences a report is given at: under it an object is a question. */
export const CONFIDENCES = [0.3, 0.5, 0.7] as const;
const MAIN = String(OBJECT_MERGE.sureConfidence);

type Level = { kinds: Record<string, ObjectCounts>; total: ObjectCounts; dropped: { outside: number; duplicates: number } };
export type ObjectSheet = {
  id: string;
  /** SHA-256 of the reference: two runs compare only on the same one. */
  reference: string;
  reader: ObjectReadingFile["reader"];
  zones: ReturnType<typeof readObjectsOf>["zones"];
  /** Every zone with ink answered « nothing »: the sheet is to be read again, its zero means nothing. */
  nothing: boolean;
  cost_usd: number | null;
  /** By confidence. */
  levels: Record<string, Level>;
  /** The missed and the false of the main confidence. */
  details: ObjectDetail[];
};
export type ObjectReport = { schema_version: 1; created_at: string; revision: string; merge: typeof OBJECT_MERGE; totals: Record<string, Level>; sheets: ObjectSheet[] };

export function scoreReading(truth: ObjectTruthFile, reference: string, file: ObjectReadingFile): ObjectSheet {
  if (file.sha256 !== truth.sha256 || file.page !== truth.page) throw new Error(`${truth.document}: the answers are about another file or another page than the reference.`);
  const unknown = file.kinds.filter((kind) => !Object.hasOwn(truth.kinds, kind));
  if (unknown.length > 0) throw new Error(`${truth.document}: the reference does not know ${unknown.join(", ")}.`);
  const denominator = Number(truth.scale.slice("1/".length));
  const at = (confidence: number) => {
    const read = readObjectsOf(file, confidence);
    return { read, score: scoreObjects({ truth, objects: read.objects, page: file.page_size, denominator, unread: read.unreadFrames }) };
  };
  const main = at(OBJECT_MERGE.sureConfidence);
  const cost = costOf(file);
  return {
    id: truth.document, reference, reader: file.reader, zones: main.read.zones, nothing: main.read.nothing, cost_usd: cost === null ? null : cost / 1e9,
    levels: Object.fromEntries(CONFIDENCES.map((confidence) => {
      const { read, score } = at(confidence);
      return [confidence, { kinds: score.kinds, total: score.total, dropped: read.dropped }];
    })),
    details: main.score.details,
  };
}

export function reportOf(sheets: ObjectSheet[], revision: string): ObjectReport {
  const totals = Object.fromEntries(CONFIDENCES.map((confidence): [string, Level] => {
    const levels = sheets.map((sheet) => sheet.levels[confidence]);
    const kinds = [...new Set(levels.flatMap((level) => Object.keys(level.kinds)))].sort(byText);
    return [String(confidence), {
      kinds: Object.fromEntries(kinds.map((kind) => [kind, sumCounts(levels.map((level) => level.kinds[kind] ?? emptyCounts()))])),
      total: sumCounts(levels.map((level) => level.total)),
      dropped: { outside: levels.reduce((sum, level) => sum + level.dropped.outside, 0), duplicates: levels.reduce((sum, level) => sum + level.dropped.duplicates, 0) },
    }];
  }));
  return { schema_version: 1, created_at: new Date().toISOString(), revision, merge: OBJECT_MERGE, totals, sheets };
}

const percent = (part: number, whole: number) => (whole > 0 ? `${((100 * part) / whole).toFixed(1).replace(".", ",")} %` : "—");
const signed = (value: number) => (value === 0 ? "=" : `${value < 0 ? "−" : "+"}${Math.abs(value)}`);
const usd = (value: number) => `${value.toFixed(2).replace(".", ",")} $`;

/** Columns as wide as their widest cell, the first on the left, the others on the right. */
export function table(rows: ReadonlyArray<readonly string[]>) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  return rows.map((row) => row.map((cell, column) => (column === 0 ? cell.padEnd(widths[column]) : cell.padStart(widths[column]))).join("  ")).join("\n");
}

const HEADER = ["réels", "trouvés seuls", "avec questions", "faux seuls", "avec questions", "questions", "manqués", "dont non lus", "ni bon ni faux"];
const cells = (c: ObjectCounts) => [String(c.real), `${c.found_alone} (${percent(c.found_alone, c.real)})`, `${c.found_asked} (${percent(c.found_asked, c.real)})`,
  ...[c.false_alone, c.false_asked, c.questions, c.missed, c.missed_unread, c.neutral].map(String)];

const REASONS: Record<ObjectSheet["zones"]["unread"][number]["reason"], string> = {
  truncated: "réponse coupée", invalid: "réponse illisible", contradiction: "nombres contradictoires", code: "mauvais code", lost: "réponse perdue",
  image_missing: "image absente du plan", stopped: "pas de réponse",
};

function sheetNotes({ id, zones, nothing, cost_usd: cost, levels }: ObjectSheet) {
  const { outside, duplicates } = levels[MAIN].dropped;
  return [
    `${id} : ${zones.read} zones lues sur ${zones.total}, ${zones.blank} sans trait, ${zones.masked} masquées, ${zones.unread.length} non lues`
      + `${zones.unread.length > 0 ? ` (${zones.unread.map(({ tile, reason }) => `${tile} : ${REASONS[reason]}`).join(" ; ")})` : ""}.`
      + ` ${duplicates} doublons de bordure, ${outside} points hors cadre laissés.${cost === null ? "" : ` Coût ${usd(cost)}.`}`,
    ...(nothing ? [`${id} : toutes les zones ont répondu « rien ». À relire, ce n’est pas un zéro.`] : []),
  ];
}

export function formatObjectReport(report: ObjectReport) {
  const main = report.totals[MAIN];
  return [
    `Objets lus comparés à la référence, position par position (commit ${report.revision}). Confiance ${MAIN.replace(".", ",")} : en dessous, une question.`,
    table([["feuille", ...HEADER], ...report.sheets.map((sheet) => [sheet.id, ...cells(sheet.levels[MAIN].total)]), ["TOTAL", ...cells(main.total)]]),
    table([["sorte", ...HEADER], ...Object.entries(main.kinds).filter(([, c]) => c.real + c.false_asked + c.neutral > 0).map(([kind, c]) => [kind, ...cells(c)])]),
    table([["total à la confiance", ...HEADER], ...CONFIDENCES.map((confidence) => [String(confidence).replace(".", ","), ...cells(report.totals[confidence].total)])]),
    report.sheets.flatMap(sheetNotes).join("\n"),
  ].join("\n\n");
}

const count = z.number().nonnegative();
const PreviousReportSchema = z.object({
  schema_version: z.literal(1), created_at: z.string(), revision: z.string(),
  sheets: z.array(z.object({ id: z.string(), reference: z.string(),
    levels: z.record(z.string(), z.object({ total: z.object({ real: count, found_alone: count, found_asked: count, false_alone: count, false_asked: count, questions: count }) })) })),
});
export type PreviousObjectReport = z.infer<typeof PreviousReportSchema>;
export const parsePreviousObjectReport = (text: string): PreviousObjectReport => PreviousReportSchema.parse(JSON.parse(text));

/** The gain or loss of each sheet both runs scored on the same reference; the total adds up those sheets only. */
export function formatObjectComparison(report: ObjectReport, previous: PreviousObjectReport) {
  const before = new Map(previous.sheets.map((sheet) => [sheet.id, sheet]));
  const FIELDS = ["found_alone", "found_asked", "false_alone", "false_asked", "questions"] as const;
  const pick = (total: Record<(typeof FIELDS)[number], number>) => FIELDS.map((field) => total[field]);
  const pairs: Array<{ name: string; old: number[]; now: number[] }> = [];
  const left: string[] = [];
  for (const sheet of report.sheets) {
    const old = before.get(sheet.id), level = old?.levels[MAIN];
    if (old && level && old.reference === sheet.reference) pairs.push({ name: sheet.id, old: pick(level.total), now: pick(sheet.levels[MAIN].total) });
    else left.push(`${sheet.id} : ${old ? "sa référence a changé" : "absente de l’ancien rapport"}, non comparée.`);
  }
  const add = (side: "old" | "now") => FIELDS.map((_, i) => pairs.reduce((sum, pair) => sum + pair[side][i], 0));
  const rows = [...pairs, { name: "TOTAL", old: add("old"), now: add("now") }];
  return [
    `Écart avec le rapport du ${previous.created_at.slice(0, 16).replace("T", " à ")} (commit ${previous.revision})`,
    table([["feuille", "trouvés seuls", "avec questions", "faux seuls", "avec questions", "questions"],
      ...rows.map(({ name, old, now }) => [name, ...now.map((value, i) => `${old[i]} → ${value} (${signed(value - old[i])})`)])]),
    ...(left.length > 0 ? [left.join("\n")] : []),
  ].join("\n\n");
}

type Expected = NonNullable<Awaited<ReturnType<typeof fakeReading>>>["expected"];

/**
 * One fault's sheet against what the fault must cost, from a perfect reading (`perfect` null: this one is it, and must
 * find every object and nothing else). `gaps` names every figure that differs.
 */
export function scoreFault(fault: Pick<Fault, "label">, sheet: ObjectSheet, expected: Expected, perfect: ObjectSheet | null) {
  const { total, dropped } = sheet.levels[MAIN];
  const reference = perfect?.levels[MAIN].total ?? { ...emptyCounts(), real: total.real, found_alone: total.real, found_asked: total.real };
  const wanted: Array<[string, unknown, unknown]> = [
    ...(Object.keys(total) as Array<keyof ObjectCounts>).map((field): [string, unknown, unknown] => [field, total[field], reference[field] + (expected.counts?.[field] ?? 0)]),
    ["duplicates", dropped.duplicates, expected.duplicates ?? 0], ["outside", dropped.outside, expected.outside ?? 0], ["nothing", sheet.nothing, expected.nothing ?? false],
    ["unread", sheet.zones.unread.map(({ reason }) => reason).join(), (expected.unread ?? []).join()],
  ];
  return { label: fault.label, sheet, gaps: wanted.filter(([, got, want]) => got !== want).map(([name, got, want]) => `${name} ${String(got)}, attendu ${String(want)}`) };
}

export function formatFaults(id: string, rows: ReadonlyArray<ReturnType<typeof scoreFault>>) {
  return [
    `${id} : réponses fabriquées depuis la référence, une faute à la fois`,
    table([["faute", ...HEADER, "zones non lues", "doublons", "verdict"], ...rows.map(({ label, sheet, gaps }) => [label, ...cells(sheet.levels[MAIN].total),
      String(sheet.zones.unread.length), String(sheet.levels[MAIN].dropped.duplicates), gaps.length > 0 ? gaps.join(" ; ") : sheet.nothing ? "attendu, à relire" : "attendu"])]),
  ].join("\n\n");
}
