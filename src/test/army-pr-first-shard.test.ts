import { describe, expect, it } from "vitest";
import { completedSelector, firstShard, prMatrix, producerAttempt } from "../../scripts/tester-army/pr-first-shard.ts";
import { selectFromRepository } from "../../scripts/tester-army/select-journeys.ts";

const identity = { run: "412", attempt: "2", revision: "a".repeat(40) };

describe("assign the first PR shard to the prepared runner", () => {
  it("partitions the real full Critical and Takeoff plans without dropping or running a shard twice", () => {
    const selection = selectFromRepository(process.cwd(), { event: "pull_request", forceFull: "army-full" });
    expect(selection.mode).toBe("full");
    expect(selection.fullOnly.mode).toBe("all");
    for (const suite of ["critical", "takeoff"] as const) {
      const matrix = prMatrix(selection, suite);
      const first = firstShard({ ...selection, producer: identity }, suite, identity);
      expect(matrix.length).toBeGreaterThan(1);
      expect([first, ...matrix.slice(1)]).toEqual(matrix);
      expect(first?.shard).toBe(1);
    }
    for (const expected of [{ ...identity, run: "413" }, { ...identity, attempt: "1" }, { ...identity, revision: "b".repeat(40) }]) {
      expect(() => firstShard({ ...selection, producer: identity }, "critical", expected)).toThrow(/expected run/u);
    }
  });

  it("starts no journeys on an explicit empty plan and rejects a missing shard in an active plan", () => {
    const selection = selectFromRepository(process.cwd(), { event: "pull_request", paths: ["docs/README.md"] });
    expect(selection.mode).toBe("none");
    expect(firstShard({ ...selection, producer: identity }, "critical", identity)).toBeUndefined();
    expect(() => prMatrix({ ...selection, mode: "files" }, "critical")).toThrow(/Invalid critical shard plan/u);
  });

  it("finds the execution that produced the plan even when GitHub renumbers a retained success on a failed-job rerun", async () => {
    const starter = "army-critical shard 1 (préparé)";
    const first = { name: starter, run_id: 412, run_attempt: 2, status: "in_progress", conclusion: null, started_at: "2026-12-11T13:02:06Z", completed_at: null };
    const plan = { name: "army-critical selection", run_id: 412, run_attempt: 1, status: "completed", conclusion: "success", started_at: "2026-12-11T13:00:02Z", completed_at: "2026-12-11T13:00:28Z" };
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
