import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { confirmBase, mergeBase, packArchive, verifiedBuild, waitForBuild } from "../../scripts/tester-army/pr-build.mjs";

const input = { repository: "owner/repo", head: "a".repeat(40), base: "b".repeat(40), tree: "c".repeat(40),
  sha256: "d".repeat(64), branch: "candidate", pr: 20, run: 42, attempt: 2 };
const green = { status: "completed", conclusion: "success" };
const repository = { full_name: input.repository };
const run = { ...green, id: input.run, run_attempt: input.attempt, event: "pull_request", path: ".github/workflows/e2e-army-critical.yml",
  head_sha: input.head, head_branch: input.branch, repository, head_repository: repository };
const step = { ...green, name: `Army PR build ${input.pr} ${input.base} ${input.tree} ${input.sha256}` };
const job = { ...green, name: "army-build", run_id: input.run, run_attempt: input.attempt, head_sha: input.head, steps: [step] };
const caller = { run: 42, attempt: 2, workflowRef: "owner/repo/.github/workflows/e2e-army-critical.yml@refs/pull/20/merge", headRef: "candidate" };
const verify = (params = input, workflow: unknown = run, jobs = [job], current = { ...caller, run: 44, attempt: 1 }, total = jobs.length) =>
  verifiedBuild(params, (route: string) =>
    Promise.resolve(route === "actions/runs/42/attempts/2" ? workflow : route === "actions/runs/42/attempts/2/jobs?per_page=100" ? { jobs, total_count: total } : {}), current);

describe("transport of the attested PR archive", () => {
  function roundTrip(failCompression: boolean) {
    const dir = mkdtempSync(join(tmpdir(), "army build "));
    try {
      const source = join(dir, "production"), archive = join(dir, "build.tar");
      const restored = join(dir, "extracted");
      mkdirSync(source);
      mkdirSync(restored);
      const data = Buffer.from([0, 1, 2, 255]);
      writeFileSync(join(source, "chunk.js"), data);
      writeFileSync(join(source, ".metadata"), "manifest");
      if (failCompression) {
        writeFileSync(join(dir, "zstd"), "#!/bin/sh\nprintf partial\nexit 1\n", { mode: 0o755 });
        vi.stubEnv("PATH", dir + delimiter + process.env.PATH);
      }
      packArchive(source, archive);
      vi.unstubAllEnvs();
      execFileSync("tar", ["-xf", archive, "-C", restored]);
      expect(readFileSync(join(restored, "chunk.js"))).toEqual(data);
      expect(readFileSync(join(restored, ".metadata"), "utf8")).toBe("manifest");
      return readFileSync(archive).subarray(0, 4).toString("hex");
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it.skipIf(!process.env.GITHUB_ACTIONS && spawnSync("zstd", ["--version"]).status !== 0)(
    "stores a zstd archive readable by the unchanged tar consumer", () => {
      expect(roundTrip(false)).toBe("28b52ffd");
    });
  it("replaces partial compressed output with a complete raw tar if zstd fails", () => {
    expect(roundTrip(true)).not.toBe("28b52ffd");
  });
});

describe("tested merge base for shared PR builds", () => {
  const announced = "e".repeat(40);
  const event = { base: { ref: "main", sha: announced }, head: { sha: input.head } };
  const headers = `tree ${input.tree}\nparent ${input.base}\nparent ${input.head}`;
  const comparison = (sha: string, status = "ahead") => ({ status, merge_base_commit: { sha } });

  it("uses the first parent even in a shallow checkout and binds the receipt to it", async () => {
    const tested = mergeBase(event, headers);
    expect(tested).toBe(input.base);
    const paths: string[] = [];
    await confirmBase(announced, tested, async (path: string) => {
      paths.push(path);
      return path.endsWith("...main?per_page=1") ? comparison(tested) : comparison(announced);
    });
    expect(paths).toEqual([`compare/${announced}...${tested}?per_page=1`, `compare/${tested}...main?per_page=1`]);
    expect(await verify({ ...input, base: tested })).toBe(true);
    expect(await verify({ ...input, base: announced })).toBe(false);
  });

  it("accepts the current main tip and makes no lookup when the event already matches", async () => {
    await confirmBase(input.base, input.base, () => { throw new Error("Unnecessary lookup"); });
    await confirmBase(announced, input.base, async (path: string) =>
      path.includes("...main") ? comparison(input.base, "identical") : comparison(announced));
  });

  it("rejects foreign, incomplete or ambiguous parents and any other target", () => {
    for (const bad of [headers.split("\n").slice(0, 2).join("\n"), headers + "\nparent " + announced,
      headers.replace(input.head, announced), headers.replace(input.base, "short")]) {
      expect(() => mergeBase(event, bad)).toThrow();
    }
    expect(() => mergeBase({ ...event, base: { ...event.base, ref: "other" } }, headers)).toThrow();
  });

  it("never attests a rewind, unrelated base, unmerged branch or unavailable history", async () => {
    for (const [advance, main] of [
      [comparison(announced, "behind"), comparison(input.base)],
      [comparison(input.head), comparison(input.base)],
      [comparison(announced), comparison(input.base, "diverged")],
      [comparison(announced), comparison(input.head)],
      [comparison(announced), {}],
    ]) {
      await expect(confirmBase(announced, input.base, async (path: string) =>
        path.includes("...main") ? main : advance)).rejects.toThrow();
    }
    await expect(confirmBase(announced, input.base, async () => { throw new Error("Timeout"); })).rejects.toThrow("Timeout");
  });
});

describe("shared PR build cache provenance", () => {
  it("only accepts an active run for its own attempt and finished producer", async () => {
    const active = { ...run, status: "in_progress", conclusion: null };
    const requests: string[] = [];
    expect(await verifiedBuild(input, async (route: string) => {
      requests.push(route);
      return { jobs: [job], total_count: 1 };
    }, caller)).toBe(true);
    expect(requests).toEqual(["actions/runs/42/attempts/2/jobs?per_page=100"]);
    expect(await verify(input, active, [job])).toBe(false);
    for (const change of [{ attempt: 3 }, { workflowRef: "other" }, { headRef: "other" }]) {
      expect(await verify(input, active, [job], { ...caller, ...change })).toBe(false);
    }
    for (const change of [{ status: "in_progress" }, { conclusion: "failure" }, { head_sha: input.base }, { run_id: 43 },
      { run_attempt: 1 }, { steps: [step, step] }, { steps: [{ ...step, conclusion: "skipped" }] }]) {
      expect(await verify(input, active, [{ ...job, ...change }], caller)).toBe(false);
    }
    for (const change of [{ pr: 21 }, { base: input.head }, { head: input.base }, { tree: input.head }, { sha256: "e".repeat(64) }]) {
      expect(await verify({ ...input, ...change }, active, [job], caller)).toBe(false);
    }
    expect(await verify(input, active, [job], caller, 101)).toBe(false);
  });
  it("only accepts a complete job list after the active attempt publishes its proof", async () => {
    const pending = { jobs: [{ ...job, steps: [] }], total_count: 2 };
    const pages = [pending, { jobs: [job], total_count: 1 }];
    expect(await verifiedBuild(input, async () => pages.shift(), caller)).toBe(true);
    expect(pages).toHaveLength(0);
  });
  it("bounds the wait, stops on completion and never waits on a rerun", async () => {
    let calls = 0;
    const current = { run: 42, attempt: 1 };
    const poll = async (until: number) => ({ jobs: [{ ...job, run_attempt: 1, status: ++calls >= until ? "completed" : "in_progress" }] });
    const pause = async () => {};
    await waitForBuild(current, () => poll(3), pause);
    expect(calls).toBe(3);
    await waitForBuild(current, () => poll(Infinity), pause);
    // A build without its cache takes about two minutes: the whole wait covers it, then each shard builds.
    expect(calls).toBe(30);
    await waitForBuild(input, () => poll(Infinity), pause);
    expect(calls).toBe(30);
    for (const jobs of [[], [job], [job, job], [{ ...job, run_id: 43, run_attempt: 1 }]]) {
      await waitForBuild(current, async () => ({ jobs }), () => { throw new Error("Unrelated producer"); });
    }
  });
  it("checks more promptly at publication but still waits for the producer to finish", async () => {
    const current = { run: 42, attempt: 1 };
    const compiled = { ...green, name: "Build the production application once for this run" };
    const states = [[], [{ ...compiled, conclusion: "failure" }], [compiled], [compiled, step], [compiled, step]];
    const waits: number[] = [];
    await waitForBuild(current, async () => {
      const steps = states.shift();
      if (!steps) throw new Error("Waited past the last state");
      return { jobs: [{ ...job, run_attempt: 1, status: states.length ? "in_progress" : "completed", steps }] };
    }, async (ms: number) => { waits.push(ms); });
    expect(waits).toEqual([5000, 5000, 1500, 1500]);
    expect(states).toEqual([]);
  });

  it("can transfer a published cache during cleanup but requires a fresh, complete success before extraction", async () => {
    const current = { ...caller, attempt: 1 };
    const published = { ...green, name: "Save this PR merge's production build" };
    const saved = { ...job, run_attempt: 1, steps: [published, step] };
    const cleanup = { ...saved, status: "in_progress", conclusion: null };
    const pending = { jobs: [cleanup], total_count: 1 };
    for (const [success, last] of [
      [true, { jobs: [saved], total_count: 1 }],
      [false, { jobs: [{ ...saved, conclusion: "failure" }], total_count: 1 }],
      [false, { jobs: [{ ...saved, steps: [published] }], total_count: 1 }],
      [false, { jobs: [saved], total_count: 2 }],
      [false, { jobs: [saved, saved], total_count: 2 }],
      [false, pending],
    ] as const) {
      const waits: number[] = [];
      const pause = async (ms: number) => { waits.push(ms); };
      await waitForBuild(current, async () => pending, pause);
      expect(waits).toEqual([]);
      const sequence = [pending, pending, last];
      const accepted = await verifiedBuild({ ...input, attempt: 1 }, async () => sequence.shift() ?? last, current, pause);
      expect(accepted).toBe(success);
      expect(sequence).toEqual([]);
      expect(waits.length).toBeLessThanOrEqual(4);
      expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeLessThan(6000);
    }
  });

  it("keeps polling for a missing publication step, incomplete list or failed marker", async () => {
    const current = { run: input.run, attempt: 1 };
    const saved = { ...green, name: "Save this PR merge's production build" };
    for (const [steps, total_count] of [[[step], 1], [[saved], 1], [[saved, step], 2],
      [[{ ...saved, conclusion: "failure" }, step], 1], [[saved, { ...step, conclusion: "skipped" }], 1]] as const) {
      let calls = 0;
      await waitForBuild(current, async () => ({
        jobs: [{ ...job, steps, status: ++calls === 1 ? "in_progress" : "completed", run_attempt: 1 }], total_count,
      }), async () => {});
      expect(calls).toBe(2);
    }
  });

  it("allows at most two publication probes after a successful compilation, never for a failed step", async () => {
    const current = { run: 42, attempt: 1 };
    for (const [conclusion, done, expected] of [["success", 28, 28], ["success", Infinity, 29], ["failure", Infinity, 27]] as const) {
      let calls = 0;
      const steps = [{ ...green, conclusion, name: "Build the production application once for this run" }];
      await waitForBuild(current, async () => ({
        jobs: [{ ...job, run_attempt: 1, status: ++calls >= done ? "completed" : "in_progress", steps }],
      }), async () => {});
      expect(calls).toBe(expected);
    }
  });

  it("probes the cache after one pause if the producer still has no runner", async () => {
    const current = { run: 42, attempt: 1 };
    const pauses = async (...states: string[]) => {
      let count = 0;
      await waitForBuild(current, async () => {
        const status = states.shift();
        if (!status) throw new Error("Waited past the last state");
        return { jobs: [{ ...job, run_attempt: 1, status }] };
      }, async () => { count++; });
      return count;
    };
    expect(await pauses("queued", "queued")).toBe(1);
    expect(await pauses("queued", "in_progress", "in_progress", "completed")).toBe(3);
    expect(await pauses("queued", "in_progress", "queued", "completed")).toBe(3);
    expect(await pauses("in_progress", "queued", "in_progress", "completed")).toBe(3);
  });
  it("binds the archive to the same SHA even when another attempt republishes it", () => {
    const prefix = "army-pr-build-v2-${{ runner.os }}-${{ runner.arch }}-${{ github.event.number }}-${{ github.sha }}-";
    const key = prefix + "${{ github.run_id }}-${{ github.run_attempt }}";
    const consumer = readFileSync(".github/actions/restore-army-pr-build/action.yml", "utf8");
    const producer = readFileSync(".github/workflows/e2e-army-critical.yml", "utf8");
    expect(consumer.match(/^description:/gmu)).toHaveLength(1);
    expect(producer.split("\n").map(line => line.trim())).toContain("key: " + key);
    for (const directive of ["key: " + key, "restore-keys: " + prefix]) {
      expect(consumer.split("\n").filter(line => line.trim() === directive)).toHaveLength(2);
    }
    expect(consumer).toContain("lookup-only: true");
    expect(consumer).toContain("if: steps.existing.outputs.cache-matched-key == '' || steps.existing.outputs.cache-hit == 'true'");
    expect(consumer.indexOf("lookup-only: true")).toBeLessThan(consumer.indexOf("pr-build.mjs wait"));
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
