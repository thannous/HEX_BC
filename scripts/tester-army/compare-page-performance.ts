import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const usage = "node scripts/tester-army/compare-page-performance.ts before-1.json after-1.json … before-7.json after-7.json";
const text = z.string().trim().min(1);
const report = z.object({
  schemaVersion: z.literal("miaouffrage-performance-1"),
  recordedAt: z.iso.datetime({ precision: 3 }),
  route: text.startsWith("/"),
  fixture: text,
  environment: text,
  cache: z.literal("fresh context per test; first navigation cold and two repeat navigations with browser cache"),
  samples: z.array(z.object({
    repeat: z.int(),
    loading: z.object({
      pathname: text,
      viewport: z.object({ width: z.int().positive(), height: z.int().positive() }),
      userAgent: text,
      lcpMs: z.number().positive(),
    }),
    frames: z.object({ count: z.literal(60) }),
  })).length(3),
});

export function comparePagePerformance(reports: unknown[]) {
  if (reports.length !== 14) throw new Error(`Expected seven pairs. ${usage}`);
  const seen = new Set<string>();
  const runs = reports.map((input, i) => {
    const result = report.safeParse(input);
    if (!result.success) throw new Error(`Invalid page report #${i + 1} at ${result.error.issues[0].path.join(".")}`);
    const { recordedAt, samples, route, fixture, environment } = result.data;
    if (seen.has(recordedAt)) throw new Error(`Reused page measurement #${i + 1}`);
    seen.add(recordedAt);
    const { viewport, userAgent, lcpMs } = samples[0].loading;
    if (samples.some(({ repeat, loading }, j) => repeat !== j || loading.pathname !== route ||
      loading.userAgent !== userAgent || !isDeepStrictEqual(loading.viewport, viewport))) {
      throw new Error(`Inconsistent navigation in page report #${i + 1}`);
    }
    return { context: { route, fixture, environment, viewport, userAgent }, cold: { recordedAt, lcpMs } };
  });
  const context = runs[0].context;
  if (runs.some((run) => !isDeepStrictEqual(run.context, context))) throw new Error("Incompatible page measurements");
  const pairs = Array.from({ length: 7 }, (_, index) => {
    const before = runs[index * 2].cold;
    const after = runs[index * 2 + 1].cold;
    return { before, after, deltaMs: after.lcpMs - before.lcpMs };
  });
  const median = (values: number[]) => values.sort((a, b) => a - b)[3];
  return {
    context, pairs,
    medianColdLcpMs: {
      before: median(pairs.map((pair) => pair.before.lcpMs)),
      after: median(pairs.map((pair) => pair.after.lcpMs)),
      pairedDelta: median(pairs.map((pair) => pair.deltaMs)),
    },
  };
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  if (files.length === 1 && ["--help", "-h"].includes(files[0])) {
    console.log(usage, "\nCompare cold LCP in seven pairs of pages.e2e.ts reports. Positive deltas mean slower loads.");
  } else {
    try {
      if (files.length !== 14) throw new Error(usage);
      const inputs = files.map((name, i) => {
        try { return JSON.parse(readFileSync(name, "utf8")); }
        catch { throw new Error(`Cannot read page report #${i + 1} as JSON`); }
      });
      console.log(JSON.stringify(comparePagePerformance(inputs), null, 2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : usage);
      process.exitCode = 1;
    }
  }
}
