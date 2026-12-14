import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

/**
 * Comparative follow-up of the estimate pages (detail, editor, print): reads the reports of
 * e2e/army/performance/estimate-pages.e2e.ts taken before and after a change on the same fixture, and gives the
 * median and the 95th percentile of each opening, processor, memory and network figure. It never judges a change:
 * a run on a workstation is a comparison between two series, not a threshold. Only the JS weight ceilings of
 * config/performance-budgets.json block a build.
 */

const usage = "node scripts/tester-army/compare-estimate-pages.ts --before before-1.json [before-2.json …] --after after-1.json [after-2.json …] [--json]";

/** Below this many repeat visits a percentile says nothing a median does not. */
export const MINIMUM_REPEAT_VISITS = 5;
/** From this many visits on, the 95th percentile is no longer the slowest visit of the series. */
export const P95_DISTINCT_FROM_MAXIMUM = 20;

const text = z.string().trim().min(1);
const figure = z.number().nonnegative();
const visit = z.object({
  page: z.enum(["detail", "edit", "print"]),
  visit: z.int().nonnegative(),
  opening: z.object({ ttfbMs: figure, fcpMs: figure, lcpMs: figure, contentMs: figure, loadMs: figure }),
  cpu: z.object({ longTaskCount: z.int().nonnegative(), longTaskMs: figure, totalBlockingMs: figure, longestTaskMs: figure }),
  memory: z.object({ domNodes: z.int().positive() }),
  network: z.object({ requestCount: z.int().positive(), transferBytes: figure, decodedBytes: figure, apiRequestCount: z.int().nonnegative() }),
});
const report = z.object({
  schemaVersion: z.literal("miaouffrage-estimate-pages-1"),
  recordedAt: z.iso.datetime({ precision: 3 }),
  fixture: z.object({ corpus: text, workbookSha256: z.string().regex(/^[0-9a-f]{64}$/), items: z.int().positive() }),
  environment: text,
  viewport: z.object({ width: z.int().positive(), height: z.int().positive() }),
  userAgent: text,
  visits: z.array(visit).min(1),
});
export type EstimatePagesReport = z.infer<typeof report>;
type Visit = z.infer<typeof visit>;

export const ESTIMATE_PAGE_METRICS = [
  { key: "opening.ttfbMs", label: "First byte", unit: "ms", read: (v: Visit) => v.opening.ttfbMs },
  { key: "opening.fcpMs", label: "First paint", unit: "ms", read: (v: Visit) => v.opening.fcpMs },
  { key: "opening.lcpMs", label: "Largest paint", unit: "ms", read: (v: Visit) => v.opening.lcpMs },
  { key: "opening.contentMs", label: "Estimate lines shown", unit: "ms", read: (v: Visit) => v.opening.contentMs },
  { key: "cpu.longTaskMs", label: "Long tasks", unit: "ms", read: (v: Visit) => v.cpu.longTaskMs },
  { key: "cpu.totalBlockingMs", label: "Blocking time", unit: "ms", read: (v: Visit) => v.cpu.totalBlockingMs },
  { key: "memory.domNodes", label: "DOM nodes", unit: "count", read: (v: Visit) => v.memory.domNodes },
  { key: "network.requestCount", label: "Requests", unit: "count", read: (v: Visit) => v.network.requestCount },
  { key: "network.transferBytes", label: "Transferred", unit: "bytes", read: (v: Visit) => v.network.transferBytes },
] as const;

export type SeriesSummary = { count: number; median: number; p95: number };
export type Reading = "stable" | "slower or heavier" | "faster or lighter";

/** Median (mean of the two middle values of an even series) and nearest-rank 95th percentile. */
export function summarize(values: readonly number[]): SeriesSummary {
  if (values.length === 0) throw new Error("An empty series has no median.");
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return {
    count: sorted.length,
    median: Number.isInteger(middle) ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[Math.floor(middle)],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
}

/**
 * A change is named only when the two series no longer overlap where it counts: the new typical visit is beyond the
 * old slow ones, or the new slow visits are under the old typical one. Anything else is the spread of one series.
 */
export function readChange(before: SeriesSummary, after: SeriesSummary): Reading {
  if (after.median > before.p95) return "slower or heavier";
  if (after.p95 < before.median) return "faster or lighter";
  return "stable";
}

function parseSide(inputs: readonly unknown[], side: string, seen: Set<string>) {
  if (inputs.length === 0) throw new Error(`No ${side} report. ${usage}`);
  return inputs.map((input, index) => {
    const result = report.safeParse(input);
    if (!result.success) throw new Error(`Invalid ${side} report #${index + 1} at ${result.error.issues[0].path.join(".")}`);
    if (seen.has(result.data.recordedAt)) throw new Error(`Reused measurement: ${side} report #${index + 1}`);
    seen.add(result.data.recordedAt);
    return result.data;
  });
}

export function compareEstimatePages(input: { before: readonly unknown[]; after: readonly unknown[] }) {
  const seen = new Set<string>();
  const before = parseSide(input.before, "before", seen);
  const after = parseSide(input.after, "after", seen);
  const contextOf = ({ fixture, environment, viewport, userAgent }: EstimatePagesReport) => ({ fixture, environment, viewport, userAgent });
  const context = contextOf(before[0]);
  if ([...before, ...after].some((entry) => !isDeepStrictEqual(contextOf(entry), context))) {
    throw new Error("Incompatible measurements: the fixture, environment, viewport and browser must be the same on both sides.");
  }
  // The first visit of a page in a run opens it on a cold server and compiler cache: it is listed, never pooled.
  const repeats = (reports: readonly EstimatePagesReport[], page: Visit["page"]) =>
    reports.flatMap((entry) => entry.visits.filter((v) => v.page === page && v.visit > 0));
  const firsts = (reports: readonly EstimatePagesReport[], page: Visit["page"]) =>
    reports.flatMap((entry) => entry.visits.filter((v) => v.page === page && v.visit === 0));
  const pages = (["detail", "edit", "print"] as const).map((page) => {
    const sides = { before: repeats(before, page), after: repeats(after, page) };
    for (const [side, visits] of Object.entries(sides)) {
      if (visits.length < MINIMUM_REPEAT_VISITS) {
        throw new Error(`Too few repeat visits of ${page} ${side}: ${visits.length}, at least ${MINIMUM_REPEAT_VISITS}.`);
      }
    }
    const metrics = ESTIMATE_PAGE_METRICS.map((metric) => {
      const summaries = { before: summarize(sides.before.map(metric.read)), after: summarize(sides.after.map(metric.read)) };
      return {
        key: metric.key, label: metric.label, unit: metric.unit, ...summaries,
        medianDelta: summaries.after.median - summaries.before.median,
        p95Delta: summaries.after.p95 - summaries.before.p95,
        reading: readChange(summaries.before, summaries.after),
      };
    });
    const firstVisits = (visits: readonly Visit[]) => visits.map((v) => ({ lcpMs: v.opening.lcpMs, contentMs: v.opening.contentMs }));
    return { page, metrics, firstVisits: { before: firstVisits(firsts(before, page)), after: firstVisits(firsts(after, page)) } };
  });
  return { context, reports: { before: before.length, after: after.length }, pages };
}

const PAGE_TITLES = { detail: "Detail", edit: "Editor", print: "Print" } as const;

function formatValue(value: number, unit: string) {
  if (unit === "bytes") return `${(value / 1000).toFixed(1)} kB`;
  if (unit === "ms") return `${Math.round(value)} ms`;
  return String(Math.round(value * 10) / 10);
}

function formatDelta(value: number, unit: string) {
  const size = formatValue(Math.abs(value), unit);
  // A difference that rounds to nothing carries no sign.
  return size === formatValue(0, unit) ? size : `${value > 0 ? "+" : "−"}${size}`;
}

export function formatEstimatePagesComparison(comparison: ReturnType<typeof compareEstimatePages>) {
  const lines = [
    `Estimate pages, ${comparison.context.fixture.items} items, ${comparison.context.viewport.width}×${comparison.context.viewport.height}, ` +
      `${comparison.reports.before} report(s) before and ${comparison.reports.after} after. Informative: no figure here fails a build.`,
  ];
  for (const page of comparison.pages) {
    const counts = page.metrics[0];
    lines.push("", `### ${PAGE_TITLES[page.page]} (${counts.before.count} repeat visits before, ${counts.after.count} after)`, "",
      "| Figure | Median before | Median after | Δ median | p95 before | p95 after | Δ p95 | Reading |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |");
    for (const metric of page.metrics) {
      lines.push(`| ${metric.label} | ${formatValue(metric.before.median, metric.unit)} | ${formatValue(metric.after.median, metric.unit)} | ` +
        `${formatDelta(metric.medianDelta, metric.unit)} | ${formatValue(metric.before.p95, metric.unit)} | ${formatValue(metric.after.p95, metric.unit)} | ` +
        `${formatDelta(metric.p95Delta, metric.unit)} | ${metric.reading} |`);
    }
    if (Math.min(counts.before.count, counts.after.count) < P95_DISTINCT_FROM_MAXIMUM) {
      lines.push("", `Under ${P95_DISTINCT_FROM_MAXIMUM} visits a side, the p95 is the slowest visit of the series.`);
    }
    const first = (visits: { lcpMs: number; contentMs: number }[]) =>
      visits.map((v) => `${Math.round(v.contentMs)} ms`).join(", ") || "none";
    lines.push("", `First visit of each run, lines shown: before ${first(page.firstVisits.before)}; after ${first(page.firstVisits.after)}.`);
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log(usage, "\nMedian and p95 of each estimate page figure before and after a change. Informative: exits 1 only on unusable reports.");
  } else {
    try {
      const sides: Record<"before" | "after", string[]> = { before: [], after: [] };
      let side: "before" | "after" | null = null;
      let json = false;
      for (const arg of args) {
        if (arg === "--before" || arg === "--after") side = arg.slice(2) as "before" | "after";
        else if (arg === "--json") json = true;
        else if (arg.startsWith("--") || !side) throw new Error(usage);
        else sides[side].push(arg);
      }
      const read = (files: string[], name: string) => files.map((file, index) => {
        try { return JSON.parse(readFileSync(file, "utf8")) as unknown; }
        catch { throw new Error(`Cannot read ${name} report #${index + 1} as JSON`); }
      });
      const comparison = compareEstimatePages({ before: read(sides.before, "before"), after: read(sides.after, "after") });
      console.log(json ? JSON.stringify(comparison, null, 2) : formatEstimatePagesComparison(comparison));
    } catch (error) {
      console.error(error instanceof Error ? error.message : usage);
      process.exitCode = 1;
    }
  }
}
