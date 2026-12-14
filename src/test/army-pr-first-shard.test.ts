import { describe, expect, it } from "vitest";
import { completedSelector, needsPrBuild, preparedShard, preparedSlots, prMatrix, producerAttempt, routeShards, selectorDelay } from "../../scripts/tester-army/pr-first-shard.ts";
import { selectFromRepository } from "../../scripts/tester-army/select-journeys.ts";

const identity = { run: "412", attempt: "2", revision: "a".repeat(40) };

describe("assign a bounded first wave of PR shards to prepared runners", () => {
  it("starts a producer for either browser suite or Calc alone, skipping a documentation-only checkout", () => {
    const full = selectFromRepository(process.cwd(), { event: "pull_request", forceFull: "army-full" });
    const empty = selectFromRepository(process.cwd(), { event: "pull_request", paths: ["docs/README.md"] });
    const unexpected = () => { throw new Error("Calc is unnecessary for an existing consumer"); };
    expect(needsPrBuild({ ...full, fullOnly: empty.fullOnly }, unexpected)).toBe(true);
    expect(needsPrBuild({ ...empty, fullOnly: full.fullOnly }, unexpected)).toBe(true);
    expect(needsPrBuild(empty, () => ["journeys"])).toBe(true);
    expect(needsPrBuild(empty, () => [])).toBe(false);
  });

  it("partitions the final plan exactly once even when narrowing, splitting or dropping all shards", () => {
    const full = selectFromRepository(process.cwd(), { event: "pull_request", forceFull: "army-full" });
    const empty = selectFromRepository(process.cwd(), { event: "pull_request", paths: ["docs/README.md"] });
    expect(full.mode).toBe("full");
    expect(full.fullOnly.mode).toBe("all");
    expect(empty.mode).toBe("none");
    for (const suite of ["critical", "takeoff"] as const) {
      expect(preparedSlots(full, suite)).toEqual(suite === "critical" ? [1, 2, 3, 4, 5, 6, 7, 8] : [1, 2, 3, 4, 5, 6]);
      expect(preparedSlots(empty, suite)).toEqual([]);
      const field = suite === "critical" ? "shards" : "takeoffShards";
      const small = { ...full, [field]: { ...full[field], shards: [{ ...full[field].shards[0], total: 1 }] } };
      expect(preparedSlots(small, suite)).toEqual([1]);
      for (const upper of [empty, small, full]) for (const final of [empty, small, full]) {
        const slots = preparedSlots(upper, suite);
        const { prepared, remaining } = routeShards(upper, final, suite);
        const published = { ...final, producer: identity, prepared: { critical: 0, takeoff: 0, [suite]: prepared } };
        const early = slots.map(slot => preparedShard(published, suite, identity, slot)).filter(Boolean);
        expect(early).toHaveLength(prepared);
        expect([...early, ...remaining]).toEqual(prMatrix(final, suite));
      }
    }
    const published = { ...full, producer: identity, prepared: { critical: 3, takeoff: 3 } };
    for (const expected of [{ ...identity, run: "413" }, { ...identity, attempt: "1" }, { ...identity, revision: "b".repeat(40) }]) {
      expect(() => preparedShard(published, "critical", expected, 2)).toThrow(/expected run/u);
    }
    for (const slot of [0, 1.5, 9]) {
      expect(() => preparedShard(published, "critical", identity, slot)).toThrow(/Invalid prepared/u);
    }
    expect(() => preparedShard({ ...published, prepared: { critical: 9, takeoff: 1 } }, "critical", identity, 1)).toThrow(/Invalid prepared/u);
    expect(() => prMatrix({ ...empty, mode: "files" }, "critical")).toThrow(/Invalid critical shard plan/u);
  });

  it("uses a single bounded wave when two eligible pilot files can exchange a slot", () => {
    const upper = selectFromRepository(process.cwd(), { event: "pull_request", paths: ["src/lib/takeoff/reperage/detect-passages.ts"] });
    const full = selectFromRepository(process.cwd(), { event: "pull_request", forceFull: "army-full" });
    const empty = selectFromRepository(process.cwd(), { event: "pull_request", paths: ["docs/README.md"] });
    for (const suite of ["critical", "takeoff"] as const) {
      const slots = suite === "critical" ? [1, 2, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5, 6];
      expect(preparedSlots(upper, suite)).toEqual(slots);
      for (const final of [upper, full, empty]) {
        const { prepared, remaining } = routeShards(upper, final, suite);
        const snapshot = { ...final, producer: identity, prepared: { critical: 0, takeoff: 0, [suite]: prepared } };
        const early = slots.map(slot => preparedShard(snapshot, suite, identity, slot)).filter(Boolean);
        expect([...early, ...remaining]).toEqual(prMatrix(final, suite));
      }
    }
    const bounded = (input: typeof upper.shards, length: number) => ({ ...input,
      shards: Array.from({ length }, (_, i) => ({ ...input.shards[i % input.shards.length], shard: i + 1, total: length })) });
    const balanced = { ...upper, shards: bounded(upper.shards, 7), takeoffShards: bounded(upper.takeoffShards, 7),
      producer: identity, prepared: { critical: 7, takeoff: 7 } };
    for (const final of [balanced, full, upper, empty, { ...upper, shards: bounded(upper.shards, 8) }]) {
      const jobs = (["critical", "takeoff"] as const).reduce((sum, suite) =>
        sum + preparedSlots(upper, suite).length + routeShards(upper, final, suite).remaining.length, 0);
      const oldJobs = Math.max(8, final.shards.shards.length) + Math.max(6, final.takeoffShards.shards.length);
      expect(jobs).toBeLessThanOrEqual(final === balanced ? 14 : oldJobs);
    }
    expect(routeShards(upper, balanced, "takeoff")).toEqual({ prepared: 6, remaining: [prMatrix(balanced, "takeoff")[6]] });
    expect(() => preparedShard(balanced, "takeoff", identity, 7)).toThrow(/Invalid prepared/u);
    expect(() => preparedShard({ ...balanced, prepared: { critical: 8, takeoff: 7 } }, "takeoff", identity, 7))
      .toThrow(/Invalid prepared/u);
    expect(() => preparedShard({ ...balanced, shared: ["shared"] }, "takeoff", identity, 7)).toThrow(/Invalid prepared/u);
    expect(preparedSlots({ ...upper, shards: bounded(upper.shards, 3) }, "takeoff")).toHaveLength(6);
    expect(preparedSlots({ ...upper, takeoffShards: { ...upper.takeoffShards, warnings: ["avoid"] } }, "critical")).toHaveLength(8);
  });

  it("finds the execution that produced the plan even when GitHub renumbers a retained success on a failed-job rerun", async () => {
    const starter = "army-critical shard 1 (préparé)";
    const first = { name: starter, run_id: 412, run_attempt: 2, status: "in_progress", conclusion: null, started_at: "2026-12-11T13:02:06Z", completed_at: null };
    const plan = { name: "army-critical selection", run_id: 412, run_attempt: 1, status: "completed", conclusion: "success", started_at: "2026-12-11T13:00:02Z", completed_at: "2026-12-11T13:00:28Z" };
    const step = { name: "Retain the journey selection", status: "completed", conclusion: "success" };
    const uploading = { ...plan, run_attempt: 2, status: "in_progress", conclusion: null, steps: [step] };
    expect(completedSelector([first, uploading], "412", "2", starter)).toBeNull();
    expect(selectorDelay([first, uploading], identity, 0)).toBe(1500);
    expect(selectorDelay([first, uploading], identity, 3)).toBe(8000);
    expect(selectorDelay([first, { ...uploading, run_attempt: 1 }], identity, 0)).toBe(8000);
    expect(selectorDelay([first, { ...uploading, steps: [{ ...step, conclusion: "failure" }] }], identity, 0)).toBe(8000);
    expect(selectorDelay([first, { ...uploading, steps: [] }], identity, 0)).toBe(8000);
    expect(completedSelector([plan], "412", "2", starter)).toBeNull();
    expect(completedSelector([first, { ...plan, run_id: 777 }], "412", "2", starter)).toBeNull();
    expect(completedSelector([first, { ...plan, run_attempt: 2, status: "queued" }], "412", "2", starter)).toBeNull();
    expect(completedSelector([first, { ...plan, run_attempt: 2 }], "412", "2", starter)?.run_attempt).toBe(2);
    expect(completedSelector([first, plan], "412", "2", starter)).toBe(plan);
    const getEarlier = async () => [plan];
    // GitHub copies the old job times into the new successful check on --failed.
    expect(await producerAttempt({ ...plan, run_attempt: 2 }, getEarlier)).toBe("1");
    // A genuinely rerun selector keeps its new execution identity, even within the same minute.
    expect(await producerAttempt({ ...plan, run_attempt: 2, started_at: "2026-12-11T13:02:02Z", completed_at: "2026-12-11T13:02:28Z" }, getEarlier)).toBe("2");
    expect(() => completedSelector([first, { ...plan, conclusion: "failure" }], "412", "2", starter)).toThrow(/ended with failure/u);
  });
});
