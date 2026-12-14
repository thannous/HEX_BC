import { describe, expect, it } from "vitest";
import { listArmySelection } from "../../scripts/tester-army/journey-preflight.mjs";
import { LOGIN_SETUP } from "../../scripts/tester-army/journey-selections.mjs";
import { discoverScenarios, isolatedParallelCases, planSelectedScenarios, scenarioDurations, scenarioPattern } from "../../scripts/tester-army/scenario-shards";
import { loadShardDurations, planShards, selectFromRepository, shardMatrix, type ShardPlan } from "../../scripts/tester-army/select-journeys";

const hub = "e2e/army/critical/hub-launch-metre.e2e.ts";
const optima = "e2e/army/local/engine-v3-import-optima.e2e.ts";
const editor = "e2e/army/local/engine-v3-editor-actions.e2e.ts";
const worker = "e2e/army/takeoff/worker-lifecycle.e2e.ts";
const root = process.cwd();
const { durations, sha256 } = loadShardDurations(root);
const revision = "a".repeat(40);

it("uses the existing pair of workers only for a single qualified Critical file and its login", () => {
  for (const file of [hub, optima, editor, "e2e/army/local/intake-cad.e2e.ts"]) {
    const files = [LOGIN_SETUP, file];
    expect(isolatedParallelCases("critical", "2", files, root)).toBe(true);
    expect(isolatedParallelCases("critical", "2", files, "/missing")).toBe(false);
    expect(isolatedParallelCases("full", "2", files, root)).toBe(false);
    expect(isolatedParallelCases("critical", "2", [file], root)).toBe(false);
    expect(isolatedParallelCases("critical", "2", [...files, worker], root)).toBe(false);
    for (const count of ["", "1", "3", "4"]) expect(isolatedParallelCases("critical", count, files, root)).toBe(false);
  }
  expect(isolatedParallelCases("critical", "2", [LOGIN_SETUP, worker], root)).toBe(false);
});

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

  it("separates slow Takeoff files at constant capacity without adding, losing or reassigning cases", () => {
    const business = ["affaire-plan-dispatch", "affaire-plan-location", "affaire-send-outcome", "affaire-without-version",
      "reperage-vertical-links", "vertical-exports", "worker-lifecycle"].map(s => `e2e/army/takeoff/${s}.e2e.ts`);
    const plan = planShards({ suite: "takeoff", files: [LOGIN_SETUP, ...business], wholeSuite: false, partialSelection: true,
      setup: LOGIN_SETUP, anonymous: [], accepts: /\.e2e\.ts$/u, durations, durationsSha256: sha256 });
    const selection = { ...partialSelection(), takeoffShards: plan };
    const result = planSelectedScenarios(selection, revision, durations, sha256).takeoffShards;
    expect(result.shards).toHaveLength(6);
    expect(result.workers).toBe(1);
    expect(result.shards.every(shard => shard.files.includes(LOGIN_SETUP))).toBe(true);
    const files = result.shards.flatMap(shard => shard.files.filter(name => name !== LOGIN_SETUP && name !== worker));
    expect(files.sort()).toEqual(business.filter(name => name !== worker).sort());
    // The pre-split bin contains the heavy dispatch and location journeys.
    // Keep each separate, without moving any scenario out of its pilot file.
    const mixed = plan.shards.find(s => s.files.includes(business[0]) && s.files.includes(business[1]))!;
    expect(mixed).toBeDefined();
    for (const file of [business[0], business[1]]) {
      expect(result.shards.find(s => s.files.includes(file))?.files).toEqual([LOGIN_SETUP, file].sort());
    }
    expect(Math.max(...result.shards.map(s => s.seconds))).toBeLessThan(mixed.seconds);
    const groups = result.shards.filter(s => s.files.includes(worker));
    expect(groups).toHaveLength(2);
    expect(Math.max(...groups.map(group => group.seconds))).toBeLessThan(65);
    expect(groups.flatMap(s => s.scenarios).sort()).toEqual(Object.keys(scenarioDurations(worker)!).sort());
    expect(groups.every(s => s.files.length === 2)).toBe(true);
    expect(planSelectedScenarios({ ...selection, takeoffShards: result }, revision, durations, sha256).takeoffShards).toBe(result);
  });

  it("prioritizes all prepared slots by final cost, preserving ties and file isolation", () => {
    const initial = partialSelection();
    const intake = "e2e/army/local/intake-cad.e2e.ts";
    const dispatch = "e2e/army/takeoff/affaire-plan-dispatch.e2e.ts";
    const exports = "e2e/army/takeoff/vertical-exports.e2e.ts";
    function withJobs(plan: ShardPlan, jobs: { files: string[]; seconds: number; costSeconds?: number }[]): ShardPlan {
      const shards = [...plan.shards, ...jobs.map((job) => ({ ...job, files: [LOGIN_SETUP, ...job.files] }))];
      return { ...plan, files: [...new Set(shards.flatMap((s) => s.files))],
        shards: shards.map((shard, i) => ({ ...shard, shard: i + 1, total: shards.length })) };
    }
    const input = { ...initial,
      shards: withJobs(initial.shards, [{ files: [intake], seconds: 167, costSeconds: 167 },
        { files: ["local-a", "local-b"], seconds: 180, costSeconds: 90 }]),
      takeoffShards: withJobs(initial.takeoffShards, [{ files: [exports], seconds: 63 },
        { files: [dispatch], seconds: 63 }]),
    };
    const plan = planSelectedScenarios(input, revision, durations, sha256);
    for (const [result, firstFile, sliceFile, lastFiles] of [
      [plan.shards, intake, optima, [LOGIN_SETUP, "local-a", "local-b"]],
      [plan.takeoffShards, exports, worker, [LOGIN_SETUP, dispatch]],
    ] as const) {
      expect(result.shards.map((s) => s.files)).toEqual([
        [LOGIN_SETUP, firstFile], lastFiles, ...Array(3).fill([LOGIN_SETUP, sliceFile]),
      ]);
      expect(result.shards.map((s) => [s.shard, s.total])).toEqual([[1, 5], [2, 5], [3, 5], [4, 5], [5, 5]]);
      const costs = result.shards.map((s) => s.costSeconds ?? s.seconds);
      expect(costs).toEqual([...costs].sort((a, b) => b - a));
      expect(result.shards.slice(2).flatMap((s) => s.scenarios).sort()).toEqual(Object.keys(scenarioDurations(sliceFile)!).sort());
    }
  });

  it("prioritizes unsliced files even when every runner is already allocated", () => {
    const initial = partialSelection();
    const files = [hub, editor, optima];
    const shards = files.map((file, i) => ({ shard: i + 1, total: files.length, files: [LOGIN_SETUP, file], seconds: [82, 167, 212][i] }));
    const selection = { ...initial, shards: { ...initial.shards, files: [LOGIN_SETUP, ...files], shards } };
    const capped = { ...durations, suites: { ...durations.suites, critical: { ...durations.suites.critical, maxShards: 3 } } };
    const plan = planSelectedScenarios(selection, revision, capped, sha256).shards;
    expect(plan.shards).toEqual([...shards].reverse().map((row, i) => ({ ...row, shard: i + 1 })));
    expect(planSelectedScenarios({ ...selection, shards: plan }, revision, capped, sha256).shards).toBe(plan);
  });

  it("partitions OPTIMA, 20 editor actions and 8 HUB cases without conflating the two V3E20 cases", () => {
    const initial = partialSelection();
    const files = [optima, editor, "e2e/army/local/intake-cad.e2e.ts", hub];
    const selection = { ...initial, shards: { ...initial.shards, files: [LOGIN_SETUP, ...files],
      shards: files.map((file, i) => ({ shard: i + 1, total: files.length, files: [LOGIN_SETUP, file], seconds: [212, 167, 86, 82][i] })) } };
    const plan = planSelectedScenarios(selection, revision, durations, sha256).shards;
    expect(plan.shards).toHaveLength(8);
    expect(plan.shards[0].files).toEqual([LOGIN_SETUP, files[2]]);
    expect(Object.keys(scenarioDurations(editor)!)).toHaveLength(20);
    expect(Object.keys(scenarioDurations(hub)!)).toHaveLength(8);
    for (const [file, count] of [[optima, 3], [editor, 2], [hub, 2]] as const) {
      const groups = plan.shards.filter((s) => s.files.includes(file));
      expect(groups).toHaveLength(count);
      expect(groups.flatMap((s) => s.scenarios).sort()).toEqual(Object.keys(scenarioDurations(file)!).sort());
      expect(groups.filter((s) => s.scenarios?.includes("V3E20"))).toHaveLength(file === hub ? 0 : 1);
      expect(Math.max(...groups.map((s) => s.seconds))).toBeLessThan(60);
    }
    const capped = { ...durations, suites: { ...durations.suites, critical: { ...durations.suites.critical, maxShards: 6 } } };
    const constrained = planSelectedScenarios(selection, revision, capped, sha256).shards.shards;
    expect(constrained).toHaveLength(6);
    for (const file of [optima, editor]) expect(constrained.filter((s) => s.files.includes(file))).toHaveLength(2);
  });

  it("borrows a paired slot for serial work with exhaustive discovery and the same fourteen runners", () => {
    const input = partialSelection();
    const cad = "e2e/army/local/intake-cad.e2e.ts";
    const business = ["affaire-plan-dispatch", "affaire-plan-location", "affaire-send-outcome", "affaire-without-version",
      "reperage-vertical-links", "vertical-exports"].map(s => `e2e/army/takeoff/${s}.e2e.ts`);
    const plan = (suite: "critical" | "takeoff", files: string[]) => planShards({
      suite, files: [LOGIN_SETUP, ...files], wholeSuite: false, partialSelection: true,
      setup: LOGIN_SETUP, anonymous: [], accepts: /\.e2e\.ts$/u, durations, durationsSha256: sha256,
    });
    const selection = { ...input, shards: plan("critical", [hub, editor, optima, cad]),
      takeoffShards: plan("takeoff", [worker, ...business]) };
    const upper = () => selectFromRepository(root, { event: "pull_request", paths: ["src/lib/takeoff/reperage/detect-passages.ts"] });
    const result = planSelectedScenarios(selection, revision, durations, sha256, root, upper);
    const ordinary = planSelectedScenarios(selection, revision, durations, sha256, root, () => selection);
    expect([ordinary.shards.shards.length, ordinary.takeoffShards.shards.length]).toEqual([8, 6]);
    expect(result.takeoffShards.shards[6].scenarios).toEqual(["TKW01"]);
    for (const suite of [result.shards, result.takeoffShards]) {
      expect(shardMatrix(suite).map(row => [row.shard, row.total])).toEqual(Array.from({ length: 7 }, (_, i) => [i + 1, 7]));
      expect(suite.shards.every(row => row.files.includes(LOGIN_SETUP))).toBe(true);
    }
    for (const [file, count] of [[hub, 1], [worker, 3], [editor, 2], [optima, 3]] as const) {
      const rows = (file === worker ? result.takeoffShards : result.shards).shards.filter(row => row.files.includes(file));
      expect(rows).toHaveLength(count);
      expect(rows.every(row => row.files.length === 2)).toBe(true);
      expect(rows.flatMap(row => row.scenarios).sort()).toEqual(Object.keys(scenarioDurations(file)!).sort());
    }
    expect(result.shards.shards.filter(row => !row.scenarios).map(row => row.files)).toEqual([[LOGIN_SETUP, cad]]);
    expect(result.takeoffShards.shards.flatMap(row => row.files.filter(f => f !== LOGIN_SETUP && f !== worker)).sort())
      .toEqual(business.slice().sort());
    expect(Math.max(...result.takeoffShards.shards.map(row => row.seconds))).toBeLessThan(50);
    expect(planSelectedScenarios(result, revision, durations, sha256, root, upper)).toBe(result);

    const budgets = { ...durations, neverTogether: [[business[1], business[4]]] };
    const locked = planSelectedScenarios(selection, revision, budgets, sha256, root, upper);
    expect([locked.shards.shards.length, locked.takeoffShards.shards.length]).toEqual([8, 6]);
    for (const alternate of [{ shared: ["from-calc"] }, { fullOnly: { ...selection.fullOnly, mode: "all" as const } },
      { shards: { ...selection.shards, warnings: ["keep numbering"] } },
      { shards: { ...selection.shards, durationsSha256: "stale" } }]) {
      expect(planSelectedScenarios({ ...selection, ...alternate }, revision, durations, sha256, root, upper)
        .takeoffShards.shards.length).toBeLessThanOrEqual(6);
    }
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

  it.each([[hub, "critical", "PRE01"], [optima, "critical", "IO01"], [editor, "critical", "V3E20"], [worker, "full", "TKW12"]] as const)(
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
