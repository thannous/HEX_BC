import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { listBenchReports } from "@/lib/takeoff/lab/bench-reports";

// Written before the fix (Codex review of TI-748): the lab kept the first pass's keys scored as the denominator of
// every pass, while a key resting on a provisional convention is out of score in a pass whose answer the convention
// admits and scored in another. Every report and figure is fictional.

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "lab-bench-reports-test-"));
  vi.stubEnv("TAKEOFF_LAB_BENCH_REPORTS_DIR", root);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

const pass = (keysOk: number, keysScored: number) => ({ summary: { main: { all: { score: { keys_ok: keysOk, keys_scored: keysScored } } } } });

describe("takeoff bench reports in the lab", () => {
  it("keeps the keys scored of each pass beside its keys within tolerance", async () => {
    await mkdir(path.join(root, "takeoff-bench-fictional"));
    await writeFile(path.join(root, "takeoff-bench-fictional", "report.json"), JSON.stringify({
      status: "complete", metadata: { started_at: "2026-12-01T10:00:00.000Z", commit: "f".repeat(40), dataset: { sha256: "e".repeat(64) } },
      couples: [{ model: "fixture-model", reasoning_effort: null, passes: [pass(3, 5), pass(4, 4)] }],
    }));
    const { reports } = await listBenchReports();
    expect(reports.map((report) => report.couples)).toEqual([[{ model: "fixture-model", reasoning_effort: null, passes: 2, keys_ok: [3, 4], keys_scored: [5, 4] }]]);
  });
});
