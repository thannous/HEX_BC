import { z } from "zod";

import type { TubeSheet } from "@/lib/takeoff/bench/tube-run";
import { sumTubeSummaries, type TubeSummary } from "@/lib/takeoff/bench/tube-score";
import { NETWORK_CODES } from "@/lib/takeoff/trade-keys";
import { byText } from "@/lib/text/compare";

// What takeoff:bench:tubes prints and keeps: tables for the console, a JSON report, and the gain or loss of each sheet
// against an older report. A report holds real quantities: it stays out of the repository, like the dataset.

export type TubeReport = {
  schema_version: 1;
  created_at: string;
  /** The commit read, « -dirty » when the checkout had changes. */
  revision: string;
  reading_version: number;
  total: TubeSummary;
  sheets: TubeSheet[];
};

const count = z.number().nonnegative();
const PreviousReportSchema = z.object({
  schema_version: z.literal(1),
  created_at: z.string(),
  revision: z.string(),
  sheets: z.array(z.object({
    id: z.string(),
    reference: z.string(),
    failure: z.string().nullable(),
    summary: z.object({
      real: count, read: count, review: count, found: count, right_network: count, right: count, no_dn: count, wrong_dn: count, wrong_network: count,
      unread: count, read_right: count, read_far: count, lines: count, lines_5: count, lines_10: count,
    }),
  })),
});
export type PreviousTubeReport = z.infer<typeof PreviousReportSchema>;

export function parsePreviousTubeReport(text: string): PreviousTubeReport {
  return PreviousReportSchema.parse(JSON.parse(text));
}

const decimal = (value: number, digits = 1) => value.toFixed(digits).replace(".", ",");
const signed = (value: number) => (Math.abs(value) < 0.05 ? "=" : `${value < 0 ? "−" : "+"}${decimal(Math.abs(value))}`);
const share = (part: number, whole: number) => (whole > 0 ? (100 * part) / whole : 0);
const percent = (part: number, whole: number) => (whole > 0 ? `${Math.round(share(part, whole))} %` : "—");

/** Columns as wide as their widest cell, the first on the left, the others on the right. */
function table(rows: ReadonlyArray<readonly string[]>) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  return rows.map((row) => row.map((cell, column) => (column === 0 ? cell.padEnd(widths[column]) : cell.padStart(widths[column]))).join("  ")).join("\n");
}

/** Real metres of the networks MergeOne has no code for: no reading can make them right. */
function unknownNetworks(report: TubeReport) {
  const known = new Set<string>(NETWORK_CODES);
  const metres = new Map<string, number>();
  for (const { network, real_m: real } of report.sheets.flatMap((sheet) => sheet.lines)) {
    if (real > 0 && !network.split("/").some((code) => known.has(code))) metres.set(network, (metres.get(network) ?? 0) + real);
  }
  if (metres.size === 0) return [];
  const total = [...metres.values()].reduce((sum, value) => sum + value, 0);
  return [`Réseaux de la référence sans code dans MergeOne, jamais comptés justes : ${[...metres.keys()].sort(byText).join(", ")} `
    + `(${decimal(total)} m, ${percent(total, report.total.real)}).`];
}

export function formatTubeReport(report: TubeReport) {
  const rows = [...report.sheets.map((sheet) => [sheet.id, sheet.summary] as const), ["TOTAL", report.total] as const];
  const notes = [...report.sheets.flatMap(({ id, mode, failure }) => [
    ...(failure === null ? [] : [`${id} : non lue, comptée à 0 m lu. ${failure}`]),
    ...(mode === "raster" ? [`${id} : des images couvrent la page, MergeOne la traite comme une image et n’y lit aucun tube.`] : []),
  ]), ...unknownNetworks(report)];
  return [
    `Tubes lus comparés à la référence (lecture ${report.reading_version}, commit ${report.revision})`,
    table([
      ["feuille", "réels m", "lus m", "à revoir m", "retrouvés", "bon réseau", "bon réseau et DN", "juste parmi le lu", "lignes à ±5 %", "à ±10 %"],
      ...rows.map(([name, s]) => [name, decimal(s.real), decimal(s.read), decimal(s.review), percent(s.found, s.real), percent(s.right_network, s.real), percent(s.right, s.real),
        percent(s.read_right, s.read), `${s.lines_5}/${s.lines}`, `${s.lines_10}/${s.lines}`]),
    ]),
    "Où vont les mètres réels, et les mètres lus loin de tout tube",
    table([
      ["feuille", "juste", "sans DN", "DN faux", "réseau faux ou à revoir", "non lu", "lus loin m"],
      ...rows.map(([name, s]) => [name, ...[s.right, s.no_dn, s.wrong_dn, s.wrong_network, s.unread].map((metres) => percent(metres, s.real)), decimal(s.read_far)]),
    ]),
    ...(notes.length > 0 ? [notes.join("\n")] : []),
  ].join("\n\n");
}

/** Why two runs of a sheet do not compare. An extraction that failed, out of time on a busy machine for one, is no loss of the reading. */
function notCompared(sheet: TubeSheet, old: PreviousTubeReport["sheets"][number]) {
  if (old.reference !== sheet.reference) return "sa référence a changé";
  if (sheet.failure !== null) return "non lue cette fois";
  if (old.failure !== null) return "non lue dans l’ancien rapport";
  return null;
}

/** The gain or loss of each sheet both runs read, on the same reference; the total adds up those sheets only. */
export function formatTubeComparison(report: TubeReport, previous: PreviousTubeReport) {
  const before = new Map(previous.sheets.map((sheet) => [sheet.id, sheet]));
  const pairs: Array<{ name: string; old: TubeSummary; now: TubeSummary }> = [];
  const left: string[] = [];
  for (const sheet of report.sheets) {
    const old = before.get(sheet.id);
    const reason = old ? notCompared(sheet, old) : "absente de l’ancien rapport";
    if (old && reason === null) pairs.push({ name: sheet.id, old: old.summary, now: sheet.summary });
    else left.push(`${sheet.id} : ${reason}, non comparée.`);
  }
  pairs.push({ name: "TOTAL", old: sumTubeSummaries(pairs.map(({ old }) => old)), now: sumTubeSummaries(pairs.map(({ now }) => now)) });
  return [
    `Écart avec le rapport du ${previous.created_at.slice(0, 16).replace("T", " à ")} (commit ${previous.revision})`,
    table([
      ["feuille", "bon réseau et DN", "points", "mètres", "juste parmi le lu", "points", "lignes à ±10 %"],
      ...pairs.map(({ name, old, now }) => [name,
        `${percent(old.right, old.real)} → ${percent(now.right, now.real)}`, signed(share(now.right, now.real) - share(old.right, old.real)), signed(now.right - old.right),
        `${percent(old.read_right, old.read)} → ${percent(now.read_right, now.read)}`, signed(share(now.read_right, now.read) - share(old.read_right, old.read)),
        `${old.lines_10} → ${now.lines_10}`]),
    ]),
    ...(left.length > 0 ? [left.join("\n")] : []),
  ].join("\n\n");
}
