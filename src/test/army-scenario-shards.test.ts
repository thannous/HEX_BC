import { describe, expect, it } from "vitest";
import { listArmySelection } from "../../scripts/tester-army/journey-preflight.mjs";
import { LOGIN_SETUP } from "../../scripts/tester-army/journey-selections.mjs";
import { discoverScenarios, planSelectedScenarios, scenarioDurations, scenarioPattern } from "../../scripts/tester-army/scenario-shards";
import { loadShardDurations, selectFromRepository, shardMatrix } from "../../scripts/tester-army/select-journeys";

const optima = "e2e/army/local/engine-v3-import-optima.e2e.ts";
const worker = "e2e/army/takeoff/worker-lifecycle.e2e.ts";
const root = process.cwd();
const { durations, sha256 } = loadShardDurations(root);
const revision = "a".repeat(40);

function partialSelection() {
  const selection = selectFromRepository(root, { event: "pull_request", paths: [optima, worker] });
  const oneFile = (file: string, suite: typeof selection.shards.suite) => ({
    ...selection.shards, suite, files: [LOGIN_SETUP, file], durationsSha256: sha256,
    shards: [{ shard: 1, total: 1, files: [LOGIN_SETUP, file], seconds: 200 }],
  });
  return { ...selection, base: "b".repeat(40), head: revision, mode: "files" as const, shards: oneFile(optima, "critical"),
    fullOnly: { ...selection.fullOnly, mode: "files" as const }, takeoffShards: oneFile(worker, "takeoff") };
}

describe("bounded scenario sharding of isolated PR journey files", () => {
  it("partitions every registered case exactly once and publishes the balanced groups to the matrix", () => {
    const initial = partialSelection();
    const result = planSelectedScenarios(initial, revision, durations, sha256);
    for (const [file, plan] of [[optima, result.shards], [worker, result.takeoffShards]] as const) {
      expect(plan.shards).toHaveLength(3);
      expect(Math.max(...plan.shards.map((s) => s.seconds))).toBeLessThan(60);
      expect(plan.shards.flatMap((s) => s.scenarios).sort()).toEqual(Object.keys(scenarioDurations(file)!).sort());
      expect(shardMatrix(plan)).toEqual(plan.shards.map((s, i) => ({
        shard: i + 1, total: 3, files: [LOGIN_SETUP, file].join(","), scenarios: s.scenarios!.join(","),
      })));
    }
    expect(planSelectedScenarios(result, revision, durations, sha256)).toBe(result);
    expect(initial.shards.shards).toHaveLength(1);
  });

  it("preserves full runs, shared Critical receipts, unrecognized sources, existing isolation and caps", () => {
    const selection = partialSelection();
    for (const input of [{ ...selection, event: "push" }, { ...selection, head: null },
      { ...selection, mode: "full" as const, fullOnly: { ...selection.fullOnly, mode: "all" as const } }]) {
      expect(planSelectedScenarios(input, revision, durations, sha256)).toBe(input);
    }
    expect(planSelectedScenarios(selection, revision, durations, null)).toBe(selection);
    expect(planSelectedScenarios(selection, revision, durations, sha256, "/missing-pilot-tree")).toBe(selection);
    expect(planSelectedScenarios({ ...selection, shared: ["from-calc"] }, revision, durations, sha256).shards).toBe(selection.shards);
    const mixed = { ...selection.shards, shards: [{ ...selection.shards.shards[0], files: [...selection.shards.files, worker] }] };
    expect(planSelectedScenarios({ ...selection, shards: mixed }, revision, durations, sha256).shards).toBe(mixed);
    const capped = { ...durations, suites: { ...durations.suites, critical: { ...durations.suites.critical, maxShards: 2 },
      takeoff: { ...durations.suites.takeoff, maxShards: 1 } } };
    const result = planSelectedScenarios(selection, revision, capped, sha256);
    expect(result.shards.shards).toHaveLength(2);
    expect(result.takeoffShards).toBe(selection.takeoffShards);
  });

  it.each([[optima, "critical", "IO01"], [worker, "full", "TKW12"]] as const)(
    "keeps the native login, lists every case of %s and filters the assigned case with its original identity", async (file, suite, code) => {
      const request = { root, suite, files: [LOGIN_SETUP, file], env: process.env };
      const all = await listArmySelection(request);
      const inventory = discoverScenarios(file, all);
      expect(inventory.map((r) => r.code)).toEqual(Object.keys(scenarioDurations(file)!).sort());
      const grep = scenarioPattern(request.files, [code]);
      const one = await listArmySelection({ ...request, grep });
      expect(one).toEqual(all.filter((r) => r.file === LOGIN_SETUP || r.titlePath[0].startsWith(code + " ")));
      const first = all.find((r) => r.kind === "test")!;
      expect(() => discoverScenarios(file, [...all, first])).toThrow();
      expect(() => discoverScenarios(file, all.filter((r) => r !== first))).toThrow();
      expect(() => discoverScenarios(file, [...all, { ...first, titlePath: ["NEW01 additional case"] }])).toThrow();
      expect(() => discoverScenarios(file, [...all, { ...first, target: "chromium-mobile" }])).toThrow();
      expect(() => discoverScenarios(file, all.map((r) => r === first ? { ...first, disposition: "skip" } : r))).toThrow();
      expect(() => scenarioPattern(request.files, ["other|.*"])).toThrow();
      expect(() => scenarioPattern([file], [code])).toThrow();
      expect(() => scenarioPattern(request.files, [code, code])).toThrow();
    }, 30_000);
});
