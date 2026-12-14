import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { expand } from "../../.github/actions/restore-army-inputs/expand.mjs";
import { restoreInputs } from "../../.github/actions/restore-army-inputs/restore.mjs";

const env = { GITHUB_SERVER_URL: "https://github.com", GITHUB_EVENT_NAME: "pull_request",
  GITHUB_REPOSITORY: "test/fixture", GITHUB_SHA: "c".repeat(40), INPUT_DEPTH: "2" };

function checkout(change: { remote?: string; sha?: string; files?: string; sparse?: string; status?: string; fail?: string } = {}) {
  let expanded = false;
  return vi.fn(async (...args: string[]) => {
    if (args.includes(change.fail ?? "")) throw new Error("unavailable");
    if (args[0] === "remote") return change.remote ?? "https://github.com/test/fixture";
    if (args[0] === "config") return change.sparse ?? "true";
    if (args[0] === "rev-parse") return expanded && change.sha ? change.sha : env.GITHUB_SHA;
    if (args[0] === "sparse-checkout") expanded = true;
    if (args[0] === "ls-files") return change.files ?? "H .nvmrc\0H src/index.ts\0";
    if (args[0] === "status") return change.status ?? "";
    return "";
  });
}

describe("materializing the remaining public PR files", () => {
  it.each(["1", "2"])("keeps the checked-out revision and depth %s", async depth => {
    const git = checkout();
    expect(await expand({ ...env, INPUT_DEPTH: depth }, git)).toBe(true);
    expect(git).toHaveBeenCalledWith("-c", "protocol.version=2", "fetch", "--no-filter", "--refetch",
      "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--depth=" + depth, "origin", env.GITHUB_SHA);
    expect(git).toHaveBeenCalledWith("sparse-checkout", "disable");
    expect(git).toHaveBeenCalledWith("status", "--porcelain", "--untracked-files=no");
  });

  it("refuses a different origin, incomplete index, dirty tree, changed revision or failed fetch", async () => {
    for (const change of [{ GITHUB_SERVER_URL: "https://example.test" }, { INPUT_DEPTH: "3" },
      { GITHUB_EVENT_NAME: "push" }, { GITHUB_SHA: "-x" }]) {
      const git = checkout();
      expect(await expand({ ...env, ...change }, git)).toBe(false);
      expect(git).not.toHaveBeenCalled();
    }
    for (const change of [{ remote: "https://example.test/test/fixture" }, { sparse: "false" }, { files: "" },
      { sha: "a".repeat(40) }, { files: "H package.json\0S src/index.ts\0" }, { status: " M src/index.ts" }]) {
      expect(await expand(env, checkout(change))).toBe(false);
    }
    await expect(expand(env, checkout({ fail: "fetch" }))).rejects.toThrow("unavailable");
  });

  it("joins both branches before reporting any hit and restores normally after a checkout failure", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "army-input-join-"));
    const output = path.join(directory, "outputs");
    const local = { ...env, GITHUB_OUTPUT: output };
    try {
      const hits = vi.fn(async () => ["modules=true"]);
      const missing = async () => { throw new Error("unavailable"); };
      for (const job of [missing, async () => false]) {
        await restoreInputs(local, job, hits);
        expect(existsSync(output)).toBe(false);
      }
      const gate = Promise.withResolvers<boolean>();
      const run = restoreInputs(local, () => gate.promise, hits);
      expect(hits).toHaveBeenCalledTimes(3);
      expect(existsSync(output)).toBe(false);
      gate.resolve(true);
      await run;
      expect(readFileSync(output, "utf8")).toBe("modules=true\nexpanded=true\n");
      await restoreInputs(local, async () => true, missing);
      expect(readFileSync(output, "utf8")).toBe("modules=true\nexpanded=true\nexpanded=true\n");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});

describe("public checkout workflow fallback", () => {
  it("materializes all files after checkout removes the worktree override on a non-cone checkout", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "army-fallback-"));
    const options = { cwd: directory, env: { NODE_ENV: "test" as const, PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } };
    const git = (...args: string[]) => execFileSync("git", args, { ...options, encoding: "utf8" }).trim();
    const verify = (sha: string) => spawnSync("bash", [path.resolve(".github/actions/restore-army-inputs/complete.sh")], {
      ...options, env: { ...options.env, GITHUB_SHA: sha, GITHUB_WORKSPACE: directory },
    }).status;
    try {
      git("init", "-q");
      mkdirSync(path.join(directory, "scripts"));
      const missing = path.join(directory, "scripts/selector.ts");
      writeFileSync(missing, "export {}");
      writeFileSync(path.join(directory, ".nvmrc"), "26");
      git("add", "scripts", ".nvmrc");
      git("-c", "user.name=CI", "-c", "user.email=ci@fixture.invalid", "commit", "-qm", "test");
      const sha = git("rev-parse", "HEAD");
      // actions/checkout writes the non-cone flag to the repository config.
      git("config", "core.sparseCheckout", "true");
      writeFileSync(path.join(directory, ".git/info/sparse-checkout"), "/.nvmrc\n");
      git("checkout", "-q", "--detach", sha);
      git("sparse-checkout", "disable");
      expect(existsSync(missing)).toBe(true);
      git("config", "--local", "--unset-all", "extensions.worktreeConfig");
      git("checkout", "-q", "--detach", sha);
      expect(existsSync(missing)).toBe(false);
      expect(verify("d".repeat(40))).not.toBe(0);
      expect(verify(sha)).toBe(0);
      expect(readFileSync(missing, "utf8")).toBe("export {}");
      expect(git("ls-files", "-t")).not.toContain("S ");
      expect(verify(sha)).toBe(0);
      writeFileSync(missing, "changed");
      expect(verify(sha)).not.toBe(0);
      expect(readFileSync(missing, "utf8")).toBe("changed");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it.each([["critical", 3], ["calc-v3", 1]] as const)("limits %s to public internal Linux runners", (suite, count) => {
    const source = readFileSync(`.github/workflows/e2e-army-${suite}.yml`, "utf8");
    const guard = source.split("  ARMY_PUBLIC_PR: ")[1].split("\n")[0];
    for (const clause of ["github.event_name == 'pull_request'", "github.event.pull_request.head.repo.full_name == github.repository",
      "github.event.repository.private == false", "github.server_url == 'https://github.com'"]) expect(guard).toContain(clause);
    const paths = source.split("  ARMY_INPUT_PATHS: |\n")[1].split(/\n(?!    )/u)[0].trim().split(/\s+/u);
    expect(paths).toEqual(["/.nvmrc", "/.npmrc", "/package-lock.json", "/package.json", "/tools/", "/src/test/supabase-cli.ts",
      "/next.config.ts", "/.github/actions/restore-army-inputs/", "/scripts/tester-army/prepared-node.sh", "/scripts/ci-pr-qualification.mjs"]);
    const jobs = source.split(/^  [\w-]+:\n/gmu).filter(job => job.includes("id: parallel_cache"));
    expect(jobs).toHaveLength(count);
    for (const job of jobs) {
      const match = "env.ARMY_PUBLIC_PR == 'true' && runner.os == 'Linux' && runner.arch == 'X64'";
      const depth = job.includes("id: warm_stack") ? 2 : 1;
      expect(job).toContain(match + " && env.ARMY_INPUT_PATHS || ''");
      expect(job).toContain(match + ` && '${depth}' || ''`);
      expect(job).toContain(match + " && steps.parallel_cache.outputs.expanded != 'true'");
      const fallback = job.split("Complete fallback checkout")[1].split("      - name: ")[0];
      expect(fallback).toContain("uses: actions/checkout@");
      expect(fallback).toContain("id: fallback_checkout");
      const complete = job.split("Verify the complete checkout")[1].split("      - ")[0];
      expect(complete).toContain("if: steps.fallback_checkout.outcome == 'success'");
      expect(complete).toContain("run: bash .github/actions/restore-army-inputs/complete.sh");
      expect(job.indexOf("Complete fallback checkout")).toBeLessThan(job.indexOf("Verify the complete checkout"));
      expect(job.indexOf("Verify the complete checkout")).toBeLessThan(job.indexOf("Restore node_modules cache"));
      expect(fallback).toContain("persist-credentials: false");
      if (depth === 2) expect(fallback).toContain("fetch-depth: 2");
      expect(fallback).not.toContain("sparse-checkout");
      expect(job.indexOf("Complete fallback checkout")).toBeLessThan(job.indexOf("Restore node_modules cache"));
    }
  });
});
