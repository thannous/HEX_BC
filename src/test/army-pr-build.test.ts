import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { verifiedDraft } from "../../scripts/tester-army/pr-build.mjs";

const input = { repository: "owner/repo", head: "a".repeat(40), base: "b".repeat(40), tree: "c".repeat(40),
  sha256: "d".repeat(64), branch: "candidate", pr: 20, run: 42, attempt: 2 };
const green = { status: "completed", conclusion: "success" };
const repository = { full_name: input.repository };
const run = { ...green, id: input.run, run_attempt: input.attempt, event: "pull_request", path: ".github/workflows/e2e-army-critical.yml",
  head_sha: input.head, head_branch: input.branch, repository, head_repository: repository };
const step = { ...green, name: `Army PR build ${input.pr} ${input.base} ${input.tree} ${input.sha256}` };
const job = { ...green, name: "army-build", run_id: input.run, run_attempt: input.attempt, head_sha: input.head, steps: [step] };
const verify = (params = input, workflow = run, jobs = [job]) => verifiedDraft(params, (route: string) =>
  Promise.resolve(route === "actions/runs/42/attempts/2" ? workflow : route === "actions/runs/42/attempts/2/jobs?per_page=100" ? { jobs } : {}));

describe("draft build cache provenance", () => {
  it("binds the archive to the same SHA even when another attempt republishes it", () => {
    const prefix = "army-pr-build-v2-${{ runner.os }}-${{ runner.arch }}-${{ github.event.number }}-${{ github.sha }}-";
    const key = prefix + "${{ github.run_id }}-${{ github.run_attempt }}";
    const consumer = readFileSync(".github/actions/restore-army-pr-build/action.yml", "utf8");
    const producer = readFileSync(".github/workflows/e2e-army-critical.yml", "utf8");
    expect(consumer.match(/^description:/gmu)).toHaveLength(1);
    expect(producer.split("\n").map(line => line.trim())).toContain("key: " + key);
    expect(consumer.split("\n").map(line => line.trim())).toContain("restore-keys: " + prefix);
    expect(consumer).toContain("if: steps.cache.outputs.cache-matched-key != ''");
  });
  it("accepts a SHA-256 attested by the successful producer for this PR, merge tree and base", async () => {
    expect(await verify()).toBe(true);
  });
  it("rejects bytes attested for any other PR, source or artifact", async () => {
    for (const change of [{ pr: 21 }, { base: input.head }, { head: input.base }, { tree: input.head }, { sha256: "e".repeat(64) }, { branch: "other" }]) {
      expect(await verify({ ...input, ...change })).toBe(false);
    }
  });
  it("requires the attempt of the legitimate workflow, job and successful proof step", async () => {
    for (const change of [{ event: "push" }, { path: "other" }, { conclusion: "failure" }, { run_attempt: 1 }, { head_repository: { full_name: "fork/repo" } }]) {
      expect(await verify(input, { ...run, ...change })).toBe(false);
    }
    for (const jobs of [[], [job, job], [{ ...job, run_id: 43 }], [{ ...job, steps: [{ ...step, conclusion: "skipped" }] }]]) {
      expect(await verify(input, run, jobs)).toBe(false);
    }
  });
});
