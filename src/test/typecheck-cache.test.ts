import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { expect, it } from "vitest";

function withTypecheckFixtures(run: (root: string, dependency: string) => void) {
  const scratch = resolve(".next/cache");
  mkdirSync(scratch, { recursive: true });
  const root = realpathSync(mkdtempSync(join(scratch, "typecheck-receipt-")));
  try {
    mkdirSync(join(root, "scripts"));
    copyFileSync("scripts/typecheck.mjs", join(root, "scripts/typecheck.mjs"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(root, "package-lock.json"), "{}");
    writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
      compilerOptions: { module: "NodeNext", strict: true, types: [], lib: ["ES2022"] }, files: ["index.ts"],
    }));
    writeFileSync(join(root, "index.ts"), 'import { answer } from "./dependency.js";\nexport const actual: string = answer;\n');
    const dependency = join(root, "dependency.ts");
    writeFileSync(dependency, 'export const answer = "valid";\n');
    run(root, dependency);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

it("reuses a verified typecheck through a documentation edit and rejects changed types", () => {
  withTypecheckFixtures((root, dependency) => {
    const manifest = createRequire(import.meta.url).resolve("typescript-native/package.json");
    const tsc = join(dirname(manifest), "lib", "tsc.js");
    const helper = pathToFileURL(resolve("scripts/typecheck-cache.mjs")).href;
    const command = [
      `import { typecheckWithCache } from ${JSON.stringify(helper)};`,
      `const result = await typecheckWithCache({ ...${JSON.stringify({ manifest, tsc })}, env: process.env });`,
      "process.exit(result ?? 2);",
    ].join("\n");
    const run = () => spawnSync(process.execPath, ["--input-type=module", "-e", command], { cwd: root, encoding: "utf8" });

    const first = run();
    expect(first.status, first.stdout + first.stderr).toBe(0);
    const receipt = join(root, ".next/cache/typecheck/verified-inputs.json");
    const verified = readFileSync(receipt, "utf8");

    writeFileSync(join(root, "README.md"), "# Documentation only\n");
    const repetition = run();
    expect(repetition.status, repetition.stdout + repetition.stderr).toBe(0);
    expect(repetition.stdout).toContain("Typecheck reused for identical compiler inputs");

    writeFileSync(dependency, "export const answer = 42;\n");
    const changed = run();
    expect(changed.status, changed.stdout + changed.stderr).toBe(1);
    expect(changed.stdout).toContain("TS2322");
    expect(readFileSync(receipt, "utf8")).toBe(verified);
  });
});

it("reuses a published main check from the tested merge parent only for identical inputs", () => {
  withTypecheckFixtures((root, dependency) => {
    const repository = "thannous/HEX_BC";
    const workflow = ".github/workflows/quality-gate.yml";
    mkdirSync(join(root, dirname(workflow)), { recursive: true });
    copyFileSync(workflow, join(root, workflow));
    const output = join(root, "step-output.txt");
    function git(...args: string[]) {
      const result = spawnSync("git", ["-c", "user.name=Typecheck fixture", "-c", "user.email=typecheck@example.invalid",
        "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    }
    git("init", "-q", "--object-format=sha1", "--template=");
    git("add", "--", ".github", "scripts", "dependency.ts", "index.ts", "package.json", "package-lock.json", "tsconfig.json");
    const tree = git("write-tree");
    const eventBase = git("commit-tree", tree, "-m", "event base");
    const base = git("commit-tree", tree, "-p", eventBase, "-m", "tested main");
    const head = git("commit-tree", tree, "-p", eventBase, "-m", "pull request head");
    const merge = git("commit-tree", tree, "-p", base, "-p", head, "-m", "GitHub merge");
    // Same parents as the checked-out merge: only the HEAD check tells them apart.
    const otherMerge = git("commit-tree", tree, "-p", base, "-p", head, "-m", "Another merge of the same parents");
    git("update-ref", "HEAD", base);
    const env = {
      ...process.env, CI: "1", MERGEONE_TYPECHECK_CI: "1", NODE_OPTIONS: "", NODE_PATH: "",
      GITHUB_REPOSITORY: repository, GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted",
      ImageOS: "ubuntu24", ImageVersion: "20261201.1",
    };
    const cli = resolve("scripts/typecheck.mjs");
    const main = spawnSync(process.execPath, [cli], {
      cwd: root, encoding: "utf8", env: {
        ...env, GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main", GITHUB_OUTPUT: output,
        GITHUB_WORKFLOW_REF: `${repository}/${workflow}@refs/heads/main`,
      },
    });
    expect(main.status, main.stdout + main.stderr).toBe(0);
    const digest = /^verified_inputs=([0-9a-f]{64})$/mu.exec(readFileSync(output, "utf8"))?.[1];
    expect(digest).toBeDefined();

    function runPR(event: string, commit = merge, expectedHead = head) {
      const requestBase = `https://api.github.com/repos/${repository}/actions`;
      const runs = `${requestBase}/workflows/quality-gate.yml/runs?event=push&branch=main&head_sha=${base}&status=success&per_page=5`;
      const jobs = `${requestBase}/runs/72/attempts/2/jobs?per_page=20`;
      const response = {
        [runs]: { workflow_runs: [{
          id: 72, run_attempt: 2, event, head_branch: "main", head_sha: base, status: "completed", conclusion: "success",
          head_repository: { full_name: repository }, path: `${workflow}@main`,
        }] },
        [jobs]: { jobs: [{
          name: "Typecheck", head_sha: base, run_id: 72, status: "completed", conclusion: "success",
          steps: [
            { name: "Typecheck", number: 12, status: "completed", conclusion: "success" },
            { name: `Typecheck verified inputs ${digest}`, number: 13, status: "completed", conclusion: "success" },
          ],
        }] },
      };
      const fakeApi = `const data = ${JSON.stringify(response)};
        globalThis.fetch = async (url, options) => {
          if (!Object.hasOwn(data, url) || options.redirect !== "error" || options.headers.Authorization) {
            throw new Error("Unexpected GitHub request");
          }
          return new Response(JSON.stringify(data[url]));
        };`;
      return spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(fakeApi)}`, cli], {
        cwd: root, encoding: "utf8", env: {
          ...env, GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/12/merge",
          GITHUB_WORKFLOW_REF: `${repository}/${workflow}@refs/pull/12/merge`, GITHUB_SHA: commit,
          MERGEONE_TYPECHECK_BASE_SHA: eventBase, MERGEONE_TYPECHECK_HEAD_SHA: expectedHead,
        },
      });
    }

    writeFileSync(join(root, "README.md"), "# Documentation only\n");
    const remote = join(root, "fixture-remote.git");
    renameSync(join(root, ".git"), remote);
    git("init", "-q", "--object-format=sha1", "--template=");
    git("-c", "protocol.file.allow=always", "fetch", "-q", "--depth=1", pathToFileURL(remote).href, merge, otherMerge);
    git("update-ref", "HEAD", merge);
    expect(git("rev-list", "--parents", "-1", "HEAD")).toBe(merge);
    expect(spawnSync("git", ["cat-file", "-e", `${base}^{commit}`], { cwd: root }).status).not.toBe(0);
    const reused = runPR("push");
    expect(reused.status, reused.stdout + reused.stderr).toBe(0);
    expect(reused.stdout).toContain("main workflow run 72");
    const fromPR = runPR("pull_request");
    expect(fromPR.status, fromPR.stdout + fromPR.stderr).toBe(0);
    expect(fromPR.stdout).not.toContain("Typecheck reused");
    for (const mismatch of [runPR("push", otherMerge), runPR("push", merge, base)]) {
      expect(mismatch.status, mismatch.stdout + mismatch.stderr).toBe(0);
      expect(mismatch.stdout).not.toContain("Typecheck reused");
    }

    writeFileSync(dependency, "export const answer = 42;\n");
    const changed = runPR("push");
    expect(changed.status, changed.stdout + changed.stderr).toBe(1);
    expect(changed.stdout).toContain("TS2322");
  });
});
