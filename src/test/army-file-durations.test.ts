import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ARMY_TARGETS, durationCeiling, durationWarnings, measuredSeconds, startOrderTimings } from "../../scripts/tester-army/file-durations";
import { readMeasurements, refreshDurations, validateProposal } from "../../scripts/tester-army/refresh-durations";
import { loadShardDurations } from "../../scripts/tester-army/select-journeys";

const { durations } = loadShardDurations(process.cwd());

describe("Army serial file durations", () => {
  it("keeps every checked-in measurement inside its documented ceiling", () => {
    expect(Object.entries(durations.seconds).filter(([file, seconds]) => seconds > durationCeiling(file))).toEqual([]);
    expect(durationCeiling("e2e/army/local/another-intake.e2e.ts")).toBe(600);
    expect(durationCeiling("e2e/army/local/chatgpt-local-intake.e2e.ts")).toBe(600);
    expect(durationWarnings({ a: 400, b: 401 })).toEqual([expect.stringContaining("b — 401 s")]);
  });

  it("sums a file before rounding and excludes partial, retried and unselected results", () => {
    const pass = (file: string, durationMs: number) => ({ file, status: "passed", selected: true, attempts: [{ status: "passed", durationMs }] });
    expect(measuredSeconds([pass("a", 1050), pass("a", 1800), pass("b", 30), { ...pass("b", 5), attempts: [] },
      { ...pass("c", 100), selected: false }, { ...pass("d", 1), attempts: [pass("d", 1).attempts[0], pass("d", 2).attempts[0]] }]))
      .toEqual({ a: 3 });
  });

  it.each(["result", "attempt"])("preserves 450 s when a passing %s records an expected failure", (where) => {
    const file = "e2e/army/local/quarantine.e2e.ts";
    const sample = { file, status: "passed", selected: true, attempts: [{ status: "passed", durationMs: 500 }] };
    const mark = { expectedFailure: { reason: "#123" } };
    const marked = where === "result" ? { ...sample, ...mark } : { ...sample, attempts: [{ ...sample.attempts[0], ...mark }] };
    const complete = measuredSeconds([sample, marked]);
    const prior = { ...durations, seconds: { [file]: 450 } };
    expect(complete).toEqual({});
    expect(refreshDurations(prior, Object.entries(complete).map(([file, seconds]) =>
      ({ file, seconds, suite: "critical", run: "123" })))).toBe(prior);
  });

  it("accepts only measured durations and appended evidence in the publication job", () => {
    const files = Object.keys(durations.seconds);
    const proposed = refreshDurations(durations, [{ file: files[0], seconds: 53, suite: "critical", run: "123" }]);
    expect(() => validateProposal(durations, proposed, files)).not.toThrow();
    expect(() => validateProposal(durations, { ...proposed, defaultSeconds: 100 }, files)).toThrow();
    expect(() => validateProposal(durations, { ...proposed, seconds: {} }, files)).toThrow();
    expect(() => validateProposal(durations, { ...proposed, measured: ["replacement"] }, files)).toThrow();
    expect(() => validateProposal(durations, { ...proposed, seconds: { ...proposed.seconds, unknown: -1 } }, files)).toThrow();
  });

  it("reads the named suite from a green aggregate and refuses filtered or changed evidence", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "army-measurements-"));
    const source = { directory, revision: "revision", run: "123", suite: "critical" };
    const artifact = "army-critical-shard-1-evidence";
    const phase = path.join(directory, "units", artifact, "critical");
    const file = "e2e/army/local/example.e2e.ts";
    const sample = { file, selected: true, status: "passed", attempts: [{ status: "passed", durationMs: 1500 }] };
    const report = JSON.stringify({ run: { results: [sample, { ...sample, file: "e2e/army/critical/auth.setup.e2e.ts" }] } });
    const manifest = { schemaVersion: "army-ci-aggregate-1", status: "passed", scope: "critical", suite: "critical",
      revision: source.revision, units: [{ kind: "shard", artifact,
        reports: [{ path: "critical/report.json", sha256: createHash("sha256").update(report).digest("hex") }] }] };
    try {
      fs.mkdirSync(phase, { recursive: true });
      fs.writeFileSync(path.join(phase, "report.json"), report);
      fs.writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(manifest));
      expect(readMeasurements(source)).toEqual({ [file]: 2 });
      expect(() => readMeasurements({ ...source, revision: "different" })).toThrow(/whole critical aggregate/);
      fs.writeFileSync(path.join(phase, "report.json"), report + "\n");
      expect(() => readMeasurements(source)).toThrow(/checksum/);
      fs.writeFileSync(path.join(directory, "manifest.json"), JSON.stringify({ ...manifest, scope: "filtered-critical" }));
      expect(() => readMeasurements(source)).toThrow(/whole critical aggregate/);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("seeds a history the runner accepts, where the longest server file starts first, then the longest files", () => {
    const schema = JSON.parse(fs.readFileSync("node_modules/e2e/schema/timings-v1.schema.json", "utf8"));
    const seed = startOrderTimings({ seconds: { "e2e/a.e2e.ts": 300, "e2e/b.e2e.ts": 40, "e2e/cold.e2e.ts": 90, "e2e/cold-short.e2e.ts": 30 },
      defaultSeconds: 20, coldServers: ["e2e/cold-short.e2e.ts", "e2e/cold.e2e.ts"] },
    ["e2e/a.e2e.ts", "e2e/b.e2e.ts", "e2e/cold-short.e2e.ts", "e2e/cold.e2e.ts", "e2e/unmeasured.e2e.ts"]);
    expect(seed.schemaVersion).toBe(schema.properties.schemaVersion.const);
    const key = new RegExp(schema.properties.files.propertyNames.pattern);
    expect(Object.entries(seed.files).filter(([name, ms]) => !key.test(name) || !Number.isInteger(ms) || ms < 0)).toEqual([]);
    const targets = [...fs.readFileSync("e2e.config.ts", "utf8").matchAll(/^ {6}name: "([^"]+)",$/gm)].map((match) => match[1]);
    expect(ARMY_TARGETS).toEqual(targets);
    for (const target of targets) {
      const started = Object.entries(seed.files).filter(([name]) => name.startsWith(`${target}::`))
        .sort((a, b) => b[1] - a[1]).map(([name]) => name.slice(target.length + 2));
      // The runner starts a file without a time before the timed ones: the unmeasured file is timed too, and last.
      // A second server file keeps its place by duration: two workers never start two compilations at once.
      expect(started).toEqual(["e2e/cold.e2e.ts", "e2e/a.e2e.ts", "e2e/b.e2e.ts", "e2e/cold-short.e2e.ts", "e2e/unmeasured.e2e.ts"]);
    }
    expect(Object.keys(startOrderTimings(durations, []).files)).toHaveLength(ARMY_TARGETS.length * Object.keys(durations.seconds).length);
  });

  it("adds unknown files, filters noise, records threshold crossings and keeps a repeat idempotent", () => {
    const before = { ...durations, seconds: { a: 100, b: 400, c: 600, d: 30, e: 60 } };
    const measured = Object.entries({ a: 119, b: 401, c: 601, d: 20, f: 2 })
      .map(([file, seconds]) => ({ file, seconds, run: "123", suite: "critical" }));
    const after = refreshDurations(before, measured);
    expect(after.seconds).toEqual({ a: 100, b: 401, c: 601, d: 20, e: 60, f: 2 });
    expect(after.measured?.[0]).toContain("123, selected tests in seconds: b, c, d, f.");
    expect(refreshDurations(after, measured)).toBe(after);
  });
});
