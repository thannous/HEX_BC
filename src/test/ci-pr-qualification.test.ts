// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { identity, previousDraft } from "../../scripts/ci-pr-qualification.mjs";

const repo = { full_name: "thannous/HEX_BC" };
const pr = {
  draft: true, number: 123, labels: [{ name: "test" }],
  base: { ref: "main", sha: "1".repeat(40), repo },
  head: { ref: "feature/one", sha: "2".repeat(40), repo },
};
const event = { number: pr.number, action: "opened", pull_request: pr };
const commit = { sha: "3".repeat(40), tree: "4".repeat(40), parents: pr.base.sha + " " + pr.head.sha };
const env = { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: repo.full_name, RUNNER_ENVIRONMENT: "github-hosted",
  GITHUB_REF: "refs/pull/123/merge", GITHUB_EVENT_NAME: "pull_request", GITHUB_SHA: commit.sha,
  ImageOS: "ubuntu24", ImageVersion: "20261210.1", CALLER: "e2e-army-critical.yml", ARMY_RUNTIME: "runner=ubuntu-24.04" };
const green = { status: "completed", conclusion: "success" };
const now = Date.parse("2026-12-11T12:00:00Z");
const before = { ...green, id: 501, run_number: 8, run_attempt: 1, workflow_id: 7, created_at: "2026-12-11T11:40:00Z",
  event: "pull_request", repository: repo, head_repository: repo, head_branch: pr.head.ref, head_sha: pr.head.sha,
  pull_requests: [pr], path: ".github/workflows/" + env.CALLER };
const current = { ...before, id: 502, run_number: 9, status: "in_progress", conclusion: null };
const inputs = identity(event, env, commit)!;
const job = (name: string, ...steps: string[]) => ({ ...green, name, run_id: before.id, run_attempt: 1, head_sha: pr.head.sha,
  steps: steps.map(title => ({ ...green, name: title })) });
const marker = (digest: string) => job("PR qualification / Identity", "Draft qualification v1 " + digest);
const complete = "Draft evidence complete";
const jobs = [marker(inputs.digest),
  job("Brouillon · army-critical", "Aggregate the critical shards", complete),
  job("Brouillon · army-takeoff", "Aggregate the takeoff shards", complete),
  job("Brouillon · army-calc-v3", "Verify the Calc groups and retain their evidence", complete)];
async function verify(previous = before, rows = jobs, data = inputs, total = rows.length, latest = current) {
  return previousDraft(data, current.id, (route: string) => {
    if (route === "actions/runs/501/attempts/1/jobs?per_page=100") return { jobs: rows, total_count: total };
    expect(route).toBe("actions/workflows/" + data.workflow + "/runs?event=pull_request&branch=feature%2Fone&per_page=10");
    return { workflow_runs: [{ ...before, id: 500, run_number: 7 }, latest, previous] };
  }, now);
}

describe("promotion of draft checks", () => {
  it("binds the merge parents, tree, labels, runner and workflow, independently of the merge commit timestamp", () => {
    const ready = { ...event, action: "ready_for_review", pull_request: { ...pr, draft: false } };
    const next = "5".repeat(40);
    expect(identity(ready, { ...env, GITHUB_SHA: next }, { ...commit, sha: next })).toEqual(inputs);
    for (const mismatch of [{ ...commit, sha: next }, { ...commit, parents: pr.head.sha + " " + pr.base.sha }])
      expect(identity(event, env, mismatch)).toBeNull();
    for (const change of [{ GITHUB_REF: "refs/pull/99/merge" }, { ImageVersion: "" }, { RUNNER_ENVIRONMENT: "self-hosted" },
      { GITHUB_EVENT_NAME: "push" }, { CALLER: "pr-draft.yml" }, { GITHUB_ACTIONS: "" }])
      expect(identity(event, { ...env, ...change }, commit)).toBeNull();
    expect(identity({ ...ready, action: "synchronize" }, env, commit)).toBeNull();
    for (const change of [{ labels: [{ name: "army-full" }] }, { head: { ...pr.head, repo: { full_name: "fork/repo" } } }])
      expect(identity({ ...event, pull_request: { ...pr, ...change } }, env, commit)).toBeNull();
    for (const other of [identity(event, env, { ...commit, tree: next }), identity(event, { ...env, ImageVersion: "new" }, commit),
      identity(event, { ...env, ARMY_RUNTIME: "runner=other" }, commit), identity({ ...event, pull_request: { ...pr, labels: [] } }, env, commit)])
      expect(other?.digest).not.toBe(inputs.digest);
  });

  it("checks all three native Army aggregates from the same attempt, without trusting a cache", async () => {
    expect(await verify()).toBe(before.id);
    for (const row of jobs) {
      for (const patch of [{ conclusion: "skipped" }, { status: "queued" }, { run_attempt: 2 }, { run_id: 300 },
        { head_sha: commit.sha }, { steps: row.steps.slice(1) }, { steps: row.steps.slice(0, -1) }]) {
        expect(await verify(before, jobs.map(j => j === row ? { ...j, ...patch } : j))).toBeNull();
      }
      expect(await verify(before, [...jobs, row])).toBeNull();
    }
    expect(await verify(before, jobs, inputs, 101)).toBeNull();
    expect(await verify(before, [marker("wrong"), ...jobs.slice(1)])).toBeNull();
  });

  it("never searches past an intervening run, expiry or incomplete provenance", async () => {
    for (const patch of [{ run_number: 7 }, { id: 505 }, { workflow_id: 11 }, { created_at: "invalid" }, { created_at: "2026-12-11T09:59:59Z" },
      { pull_requests: [] }, { pull_requests: [{ ...pr, number: 999 }] }, { head_branch: "other" }, { head_sha: commit.sha },
      { head_repository: { full_name: "another/repo" } }, { event: "pull_request_target" }, { conclusion: "failure" },
      { run_attempt: 2 }, { status: "in_progress" }, { path: ".github/workflows/pr-draft.yml" }])
      expect(await verify({ ...before, ...patch })).toBeNull();
    expect(await verify(before, jobs, inputs, jobs.length, { ...current, id: 503 })).toBeNull();
  });

  it.each([
    ["quality-gate.yml", "quality-gate", "Aggregate results"],
    ["e2e-army-smoke.yml", "smoke", "Check verified inputs from main"],
    ["e2e-rls-matrix.yml", "rls-matrix", "Check verified inputs from main"],
  ])("requires the actual verdict of %s and a native proof of completion", async (workflow, name, step) => {
    const data = identity(event, { ...env, CALLER: workflow }, commit)!;
    const run = { ...before, path: ".github/workflows/" + workflow };
    const rows = [marker(data.digest), job("Brouillon · " + name, step, ...(name === "quality-gate" ? [] : [complete]))];
    const latest = { ...current, path: run.path };
    expect(await verify(run, rows, data, 2, latest)).toBe(before.id);
    rows[1].steps.pop();
    expect(await verify(run, rows, data, 2, latest)).toBeNull();
  });

  it("keeps the trust check before PR code, bounds API reads and sends forks directly to full verification", () => {
    const read = (file: string) => readFileSync(".github/workflows/" + file, "utf8");
    const flow = read("ci-pr-qualification.yml");
    expect(flow).toContain("HEAD^1 HEAD -- .github scripts/ci-pr-qualification.mjs scripts/ci-main-proof.mjs");
    expect(flow).toContain("if: steps.trusted.outputs.unchanged == 'true'\n        id: proof");
    expect(flow).toContain("Draft qualification v1 ${{ steps.proof.outputs.digest }}");
    expect(flow).not.toContain("secrets:");
    for (const file of ["quality-gate.yml", "e2e-army-critical.yml", "e2e-rls-matrix.yml", "e2e-army-smoke.yml"]) {
      const caller = read(file);
      expect(caller).toContain("github.event.pull_request.head.repo.full_name == github.repository && (github.event.pull_request.draft || github.event.action == 'ready_for_review')");
      expect(caller).toContain("uses: ./.github/workflows/ci-pr-qualification.yml\n    with:\n      workflow: " + file);
      expect(caller).toContain("Revalidate draft run ${{ needs.proof.outputs.source }}");
      expect(caller).toContain('[[ "$RESULT" == success && "$SOURCE" =~ ^[1-9][0-9]*$ ]]');
      if (file !== "quality-gate.yml") expect(caller).toContain(complete);
    }
  });
});
