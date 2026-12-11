import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { comparePagePerformance } from "../../scripts/tester-army/compare-page-performance";

function reports() {
  return [100, 200, 200, 300, 300, 400, 400, 500, 500, 600, 600, 700, 700, 100].map((lcpMs, i) => ({
    schemaVersion: "miaouffrage-performance-1",
    recordedAt: new Date(i * 60_000).toISOString(),
    route: "/login", fixture: "anonymous", environment: "local",
    cache: "fresh context per test; first navigation cold and two repeat navigations with browser cache",
    samples: [0, 1, 2].map((repeat) => ({
      repeat, frames: { count: 60 },
      loading: { pathname: "/login", userAgent: "browser", viewport: { width: 360, height: 800 }, lcpMs: repeat ? 12 : lcpMs },
    })),
  }));
}

it("compares raw cold page loads through the CLI and takes the median of paired differences", () => {
  const directory = mkdtempSync(join(tmpdir(), "mergeone-lcp-"));
  try {
    const files = reports().map((report, i) => {
      const file = join(directory, `${i}.json`);
      writeFileSync(file, JSON.stringify(report));
      return file;
    });
    const run = () => spawnSync(process.execPath, ["scripts/tester-army/compare-page-performance.ts", ...files], { encoding: "utf8" });
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.medianColdLcpMs).toEqual({ before: 400, after: 400, pairedDelta: 100 });
    expect(output.pairs).toHaveLength(7);
    expect(output.pairs[6]).toMatchObject({ before: { lcpMs: 700 }, after: { lcpMs: 100 }, deltaMs: -600 });
    writeFileSync(files[2], "broken");
    const invalid = run();
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain("#3");
    expect(invalid.stdout).toBe("");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("refuses shorter series, reused runs, malformed reports and incompatible measurements", () => {
  const input = reports();
  expect(() => comparePagePerformance(input.slice(2))).toThrow("seven pairs");
  expect(() => comparePagePerformance([...input.slice(0, 13), { ...input[0] }])).toThrow("Reused");
  for (const change of [{ fixture: "other" }, { environment: "other" }, { cache: "warm" }, { recordedAt: "unknown" }]) {
    expect(() => comparePagePerformance([...input.slice(0, 13), { ...input[13], ...change }])).toThrow();
  }
  for (const change of [{ pathname: "/signup" }, { userAgent: "other" }, { viewport: { width: 720, height: 800 } },
    { lcpMs: null }, { lcpMs: Infinity }, { lcpMs: -30 }]) {
    const rows = reports();
    for (const sample of rows[13].samples) Object.assign(sample.loading, change);
    expect(() => comparePagePerformance(rows)).toThrow();
  }
  input[0].samples.reverse();
  expect(() => comparePagePerformance(input)).toThrow("Inconsistent navigation");
});
