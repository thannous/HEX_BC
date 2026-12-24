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

it("bounds checker memory on large local hosts and respects CI, custom flags and process limits", () => {
  withTypecheckFixtures((root) => {
    const fake = join(root, "node_modules/typescript-native");
    mkdirSync(join(fake, "lib"), { recursive: true });
    writeFileSync(join(fake, "package.json"), "{}");
    writeFileSync(join(fake, "lib/tsc.js"),
      'console.log(JSON.stringify({ args: process.argv.slice(2), procs: process.env.GOMAXPROCS }));');
    writeFileSync(join(root, "capacity.mjs"), `
      import os from "node:os";
      import { syncBuiltinESMExports } from "node:module";
      os.availableParallelism = () => Number(process.env.CAPACITY);
      syncBuiltinESMExports();
    `);
    const run = (env = {}, args: string[] = []) => {
      const result = spawnSync(process.execPath, ["--import", "./capacity.mjs", "scripts/typecheck.mjs", ...args], {
        cwd: root, encoding: "utf8", env: {
          CAPACITY: "12", NODE_ENV: "production", NODE_OPTIONS: "--no-warnings",
          PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env,
        },
      });
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout);
    };
    const ordinary = ["-p", "tsconfig.json", "--noEmit"];
    const check = ["--incremental", "false"];
    const defaults = [...ordinary, ...check];
    expect(run()).toEqual({ procs: "6", args: [...ordinary, "--checkers", "2", ...check] });
    expect(run({ GOMAXPROCS: "" })).toEqual(run());
    expect(run({ CAPACITY: "3" })).toEqual({ procs: "3", args: defaults });
    expect(run({ GOMAXPROCS: "7" })).toEqual({ procs: "7", args: defaults });
    expect(run({ CI: "1" })).toEqual({ procs: "4", args: defaults });
    expect(run({ VERCEL: "1" })).toEqual({ procs: "4", args: defaults });
    expect(run({}, ["--checkers", "3"])).toEqual({ procs: "4", args: [...ordinary, "--checkers", "3", ...check] });
  });
});

it("checks generated Next routes before releasing the local build place and rejects changed types", () => {
  withTypecheckFixtures((root) => {
    for (const name of ["typecheck-cache", "typecheck-ci", "next-build", "next-build-env"]) {
      copyFileSync(`scripts/${name}.mjs`, join(root, "scripts", name + ".mjs"));
    }
    mkdirSync(join(root, "src/test"), { recursive: true });
    mkdirSync(join(root, "node_modules/next/dist/bin"), { recursive: true });
    writeFileSync(join(root, "src/test/native-stack-guard.ts"), `
      export function acquireBuildPlace() {
        console.log("place acquired");
        return { release() { console.log("place released"); } };
      }
    `);
    writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
      compilerOptions: { module: "NodeNext", strict: true, types: [], lib: ["ES2022"] },
      include: ["index.ts", ".next/types/**/*.ts"],
    }));
    // Only the Next compilation is simulated. The real launcher and compiler
    // must see the generated validator and recheck it whenever it changes.
    writeFileSync(join(root, "node_modules/next/dist/bin/next.js"), `
      const fs = require("node:fs");
      console.log("compile " + (process.env.MERGEONE_SKIP_BUILD_TYPECHECK ?? "default"));
      if (process.env.FAIL_BUILD) process.exit(23);
      if (process.env.NO_VALIDATOR) process.exit(0);
      fs.mkdirSync(".next/types", { recursive: true });
      fs.writeFileSync(".next/BUILD_ID", "build");
      fs.writeFileSync(".next/types/validator.ts", "export const valid: boolean = " +
        (process.env.BAD_ROUTE ? "123" : "true") + ";");
    `);
    const build = (env: Record<string, string | undefined> = {}, args = ["--turbopack"]) => {
      const result = spawnSync(process.execPath, ["scripts/next-build.mjs", ...args], {
        cwd: root, encoding: "utf8", timeout: 25_000, env: {
          NODE_ENV: "production", PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TMPDIR: process.env.TMPDIR,
          TEMP: process.env.TEMP, TMP: process.env.TMP, ...env,
        },
      });
      if (result.error) throw result.error;
      return { status: result.status, output: result.stdout + result.stderr };
    };
    const absent = build({ NO_VALIDATOR: "1" });
    expect(absent.status, absent.output).not.toBe(0);
    expect(absent.output).toContain("did not generate the route validator");
    const first = build();
    expect(first.status, first.output).toBe(0);
    expect(first.output).toMatch(/place acquired[\s\S]*compile 1[\s\S]*Checking generated routes[\s\S]*place released/);
    const ordinary = spawnSync(process.execPath, ["scripts/typecheck.mjs"], {
      cwd: root, encoding: "utf8", env: { ...process.env, CI: "", MERGEONE_TYPECHECK_CI: "", NODE_OPTIONS: "", NODE_PATH: "" },
    });
    expect(ordinary.status, ordinary.stdout + ordinary.stderr).toBe(0);
    expect(ordinary.stdout).not.toContain("Typecheck reused");
    const again = build();
    expect(again.status, again.output).toBe(0);
    expect(again.output).toContain("Typecheck reused for identical compiler inputs");
    const bad = build({ BAD_ROUTE: "1" });
    expect(bad.status, bad.output).not.toBe(0);
    expect(bad.output).toMatch(/validator\.ts.*TS2322[\s\S]*place released/);
    const interrupted = build({ FAIL_BUILD: "1" });
    expect(interrupted.status).toBe(23);
    expect(interrupted.output).not.toContain("Checking generated routes");
    expect(interrupted.output).toContain("place released");
    for (const env of [{ CI: "1" }, { VERCEL: "1" }, { NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME: "1" }, { E2E_ARMY: "1" }]) {
      const external = build(env);
      expect(external.status, external.output).toBe(0);
      expect(external.output).toContain("compile default");
      expect(external.output).not.toContain("Checking generated routes");
    }
    for (const value of ["0", "1"]) {
      const explicit = build({ MERGEONE_SKIP_BUILD_TYPECHECK: value });
      expect(explicit.output).toContain("compile " + value);
      expect(explicit.output).not.toContain("Checking generated routes");
    }
    for (const args of [["--help"], ["--turbopack", "--experimental-build-mode", "compile"]]) {
      expect(build({}, args).output).toContain("compile default");
    }
    // Simulate a competing build replacing each output during the check.
    for (const file of ["BUILD_ID", "types/validator.ts"]) {
      writeFileSync(join(root, "scripts/typecheck.mjs"),
        `import { writeFileSync } from "node:fs"; writeFileSync(".next/${file}", "replacement");`);
      const race = build();
      expect(race.status, race.output).not.toBe(0);
      expect(race.output).toContain("changed during type checking");
      expect(race.output).toContain("place released");
    }
    writeFileSync(join(root, ".env.production.local"), "NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME=1\n");
    expect(build().output).toContain("compile default");
  });
});

it("reuses a verified typecheck through a documentation edit and rejects changed types", () => {
  withTypecheckFixtures((root, dependency) => {
    const manifest = createRequire(import.meta.url).resolve("typescript-native/package.json");
    const tsc = join(dirname(manifest), "lib", "tsc.js");
    const helper = pathToFileURL(resolve("scripts/typecheck-cache.mjs")).href;
    const command = [
      // Simulate another app updating an ancestor outside the project between compiler passes.
      "import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';",
      "const lstat = fs.lstatSync; let tick = 0n;",
      `fs.lstatSync = (path, options) => {
        const stat = lstat(path, options);
        if (path === ${JSON.stringify(dirname(root))} && options?.bigint) stat.ctimeNs += ++tick;
        return stat;
      }; syncBuiltinESMExports();`,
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
// Six runs of the type checker and about fifteen of git, one after the other: 1.2 s on a free machine, over the default
// 5 s on a busy runner (#1631).
});
