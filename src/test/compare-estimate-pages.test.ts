import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import {
  compareEstimatePages, formatEstimatePagesComparison, readChange, summarize,
} from "../../scripts/tester-army/compare-estimate-pages";

const PAGES = ["detail", "edit", "print"] as const;

/** One run: a first visit of each page, then `repeats` visits whose lines appear after `contentMs(visit)`. */
function report(minute: number, contentMs: (visit: number) => number, repeats = 20) {
  return {
    schemaVersion: "miaouffrage-estimate-pages-1",
    recordedAt: new Date(minute * 60_000).toISOString(),
    fixture: { corpus: "fictional", workbookSha256: "a".repeat(64), items: 2031 },
    environment: "owned loopback production build",
    viewport: { width: 1280, height: 720 },
    userAgent: "browser",
    visits: Array.from({ length: repeats + 1 }, (_, visit) => PAGES.map((page) => ({
      page, visit,
      opening: { ttfbMs: 80, fcpMs: 200, lcpMs: 400, contentMs: visit === 0 ? 5_000 : contentMs(visit), loadMs: 600 },
      cpu: { longTaskCount: 2, longTaskMs: 300, totalBlockingMs: 200, longestTaskMs: 180 },
      memory: { domNodes: 9_000 },
      network: { requestCount: 40, transferBytes: 600_000, decodedBytes: 1_900_000, apiRequestCount: 6 },
    }))).flat(),
  };
}

it("gives the median and the nearest-rank 95th percentile of a series", () => {
  expect(summarize([5, 1, 3])).toEqual({ count: 3, median: 3, p95: 5 });
  expect(summarize([4, 1, 3, 2])).toEqual({ count: 4, median: 2.5, p95: 4 });
  // Twenty visits: the 95th percentile is the nineteenth, no longer the slowest.
  expect(summarize(Array.from({ length: 20 }, (_, index) => index + 1))).toEqual({ count: 20, median: 10.5, p95: 19 });
  expect(() => summarize([])).toThrow("empty series");
});

it("names a change only when the two series no longer overlap", () => {
  const before = { count: 20, median: 1_000, p95: 1_300 };
  expect(readChange(before, { count: 20, median: 1_250, p95: 2_000 })).toBe("stable");
  expect(readChange(before, { count: 20, median: 1_301, p95: 1_400 })).toBe("slower or heavier");
  expect(readChange(before, { count: 20, median: 700, p95: 999 })).toBe("faster or lighter");
  expect(readChange(before, { count: 20, median: 700, p95: 1_000 })).toBe("stable");
});

it("pools the repeat visits of each side, keeps the first visits apart and reads each figure", () => {
  // One slow visit in twenty moves neither the median nor, at the nineteenth rank, the 95th percentile.
  const before = [report(0, (visit) => (visit === 7 ? 9_000 : 1_000 + visit)), report(1, (visit) => 1_000 + visit)];
  const after = [report(2, (visit) => 1_500 + visit)];
  const comparison = compareEstimatePages({ before, after });

  expect(comparison.reports).toEqual({ before: 2, after: 1 });
  expect(comparison.pages.map(({ page }) => page)).toEqual(["detail", "edit", "print"]);
  const edit = comparison.pages[1];
  const content = edit.metrics.find(({ key }) => key === "opening.contentMs")!;
  expect(content.before).toEqual({ count: 40, median: 1_011, p95: 1_020 });
  expect(content.after).toEqual({ count: 20, median: 1_510.5, p95: 1_519 });
  expect([content.medianDelta, content.p95Delta, content.reading]).toEqual([499.5, 499, "slower or heavier"]);
  expect(edit.metrics.find(({ key }) => key === "network.transferBytes")).toMatchObject({ medianDelta: 0, reading: "stable" });
  expect(edit.firstVisits).toEqual({
    before: [{ lcpMs: 400, contentMs: 5_000 }, { lcpMs: 400, contentMs: 5_000 }], after: [{ lcpMs: 400, contentMs: 5_000 }],
  });

  const text = formatEstimatePagesComparison(comparison);
  expect(text).toContain("Informative: no figure here fails a build.");
  expect(text).toContain("### Editor (40 repeat visits before, 20 after)");
  expect(text).toContain("| Estimate lines shown | 1011 ms | 1511 ms | +500 ms | 1020 ms | 1519 ms | +499 ms | slower or heavier |");
  expect(text).toContain("| Transferred | 600.0 kB | 600.0 kB | 0.0 kB | 600.0 kB | 600.0 kB | 0.0 kB | stable |");
  expect(text).not.toContain("slowest visit of the series");
});

it("says when the 95th percentile is only the slowest visit of a short series", () => {
  const comparison = compareEstimatePages({ before: [report(0, () => 1_000, 5)], after: [report(1, () => 1_000, 5)] });
  expect(comparison.pages[0].metrics.map(({ key }) => key)).toEqual([
    "opening.ttfbMs", "opening.fcpMs", "opening.lcpMs", "opening.contentMs", "cpu.longTaskMs", "cpu.totalBlockingMs",
    "memory.domNodes", "network.requestCount", "network.transferBytes",
  ]);
  expect(formatEstimatePagesComparison(comparison)).toContain("Under 20 visits a side, the p95 is the slowest visit of the series.");
});

it("refuses reused, malformed, too short and incompatible series", () => {
  const before = report(0, () => 1_000);
  expect(() => compareEstimatePages({ before: [], after: [before] })).toThrow("No before report");
  expect(() => compareEstimatePages({ before: [before], after: [{ ...before }] })).toThrow("Reused measurement: after report #1");
  expect(() => compareEstimatePages({ before: [before], after: [{ ...report(1, () => 1_000), schemaVersion: "other" }] }))
    .toThrow("Invalid after report #1 at schemaVersion");
  expect(() => compareEstimatePages({ before: [before], after: [report(1, () => 1_000, 4)] }))
    .toThrow("Too few repeat visits of detail after: 4, at least 5.");
  expect(() => compareEstimatePages({ before: [before], after: [{ ...report(1, () => 1_000), viewport: { width: 390, height: 844 } }] }))
    .toThrow("Incompatible measurements");
  const otherFixture = { ...report(1, () => 1_000), fixture: { ...before.fixture, items: 12 } };
  expect(() => compareEstimatePages({ before: [before], after: [otherFixture] })).toThrow("Incompatible measurements");
});

it("prints the comparison through the CLI and exits 0 whatever the figures say", () => {
  const directory = mkdtempSync(join(tmpdir(), "mergeone-estimate-pages-"));
  try {
    const files = [report(0, () => 1_000), report(1, () => 4_000)].map((content, index) => {
      const file = join(directory, `${index}.json`);
      writeFileSync(file, JSON.stringify(content));
      return file;
    });
    const run = (...args: string[]) => spawnSync(process.execPath, ["scripts/tester-army/compare-estimate-pages.ts", ...args], { encoding: "utf8" });
    const slower = run("--before", files[0], "--after", files[1]);
    expect(slower.status, slower.stderr).toBe(0);
    expect(slower.stdout).toContain("| Estimate lines shown | 1000 ms | 4000 ms | +3000 ms | 1000 ms | 4000 ms | +3000 ms | slower or heavier |");
    const json = run("--before", files[0], "--after", files[1], "--json");
    expect(JSON.parse(json.stdout).pages).toHaveLength(3);
    writeFileSync(files[1], "broken");
    const invalid = run("--before", files[0], "--after", files[1]);
    expect([invalid.status, invalid.stdout]).toEqual([1, ""]);
    expect(invalid.stderr).toContain("Cannot read after report #1 as JSON");
    expect(run(files[0]).status).toBe(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
