import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { distribution, parallel, requests, restored } from "../../.github/actions/restore-army-inputs/restore.mjs";

const env = {
  GITHUB_EVENT_NAME: "pull_request", GITHUB_SHA: "a".repeat(40), RUNNER_OS: "Linux", RUNNER_ARCH: "X64",
  INPUT_MODULES: "b".repeat(64), INPUT_SERVICES: "c".repeat(64), INPUT_COMPILER: "d".repeat(64),
};
const read = (file: string) => readFileSync(path.resolve(file), "utf8");
const stepOutput = (key: string, value: string) => `${key}<<ghadelimiter_1234-abcd\n${value}\nghadelimiter_1234-abcd\n`;
const receipt = (primary: string, matched = primary) => stepOutput("cache-primary-key", primary) +
  stepOutput("cache-matched-key", matched) + stepOutput("cache-hit", String(primary === matched));
const [modules, services, compiler] = requests(env);

describe("independent PR caches", () => {
  it("keeps the production job's exact module key, distinct path and scoped PR then main fallbacks", () => {
    const production = { ...env, INPUT_SERVICES: "", INPUT_COMPILER: "", INPUT_PRODUCTION: env.INPUT_COMPILER,
      INPUT_PR: "42", INPUT_BASE: "e".repeat(40) };
    const [deps, build] = requests(production);
    expect(deps).toEqual(modules);
    const prefix = "production-next-turbopack-pr-42-Linux-X64-" + env.INPUT_COMPILER + "-";
    const main = "production-next-turbopack-Linux-X64-" + env.INPUT_COMPILER + "-";
    expect(build).toEqual({ name: "production", files: ".next/cache/turbopack", key: prefix + env.GITHUB_SHA,
      prefix, main, restoreKeys: [prefix, main + production.INPUT_BASE, main].join("\n") });
    for (const matched of [build.key, prefix + "8".repeat(40), main + production.INPUT_BASE, main + "9".repeat(40)]) {
      expect(restored(receipt(build.key, matched), build)).toBe(true);
    }
    for (const matched of [build.key.replace("pr-42-", "pr-43-"), compiler.key, main, main + "a".repeat(41)]) {
      expect(restored(receipt(build.key, matched), build)).toBe(false);
    }
    for (const change of [{ INPUT_PR: "0" }, { INPUT_PR: "42\n" }, { INPUT_PRODUCTION: "bad" }, { INPUT_BASE: "0" },
      { INPUT_SERVICES: env.INPUT_SERVICES }, { INPUT_COMPILER: env.INPUT_COMPILER }, { INPUT_DEPTH: "2" }]) {
      expect(requests({ ...production, ...change })).toEqual([]);
    }
  });

  it("uses the paths and keys of the existing actions and reserves the prefix for the incremental compiler", () => {
    expect(requests({ ...env, INPUT_COMPILER: "" })).toEqual([modules, services]);
    expect(modules).toEqual({ name: "modules", files: "node_modules", key: "node-modules-Linux-X64-" + env.INPUT_MODULES });
    expect(services.key).toBe("supabase-stack-app-Linux-X64-" + env.INPUT_SERVICES);
    const action = read(".github/actions/restore-army-stack/action.yml");
    expect(services.files.split("\n")).toEqual(action.split("key: supabase-stack-app-")[0].trim().split("\n")
      .filter(s => s.includes("~/.supabase/")).map(s => s.trim()));
    expect(compiler).toMatchObject({ name: "compiler", files: ".build/tester-army/next/cache/turbopack\n.build/tester-army/local/next/cache/turbopack",
      prefix: "army-next-turbopack-Linux-" + env.INPUT_COMPILER + "-", key: compiler.prefix + env.GITHUB_SHA });
    for (const change of [{ GITHUB_EVENT_NAME: "push" }, { RUNNER_OS: "macOS" }, { RUNNER_ARCH: "ARM64" },
      { INPUT_MODULES: "" }, { INPUT_SERVICES: env.INPUT_SERVICES + "\nx" }, { GITHUB_SHA: "bad" }]) {
      expect(requests({ ...env, ...change })).toEqual([]);
    }
  });

  it("requires complete, unique cache outputs for these inputs", () => {
    for (const input of [modules, services, compiler]) {
      const row = receipt(input.key);
      expect(restored(row, input)).toBe(true);
      expect(restored(row.replaceAll("\n", "\r\n"), input)).toBe(true);
      for (const bad of [row + row, row.slice(0, -3), "", stepOutput("cache-hit", "true"),
        receipt(input.key, input.key + "-other"), receipt("else"), receipt("else", input.key)]) {
        expect(restored(bad, input)).toBe(false);
      }
    }
    const partial = receipt(compiler.key, compiler.prefix + "f".repeat(40));
    expect(restored(partial, compiler)).toBe(true);
    for (const [report, hit] of [[receipt(compiler.key), "true"], [partial, "false"]]) {
      const field = stepOutput("cache-hit", hit);
      expect(restored(report.replace(field, ""), compiler)).toBe(false);
      expect(restored(report.replace(field, stepOutput("cache-hit", String(hit !== "true"))), compiler)).toBe(false);
    }
  });

  it("runs the PR build transfer with its exact fallback order and no service requests", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "quality-inputs-"));
    try {
      const action = path.join(directory, "fixture.mjs");
      const inputs = requests({ ...env, INPUT_SERVICES: "", INPUT_COMPILER: "", INPUT_PRODUCTION: env.INPUT_COMPILER,
        INPUT_PR: "42", INPUT_BASE: "e".repeat(40) });
      const build = inputs[1];
      writeFileSync(action, `
        import { writeFileSync } from "node:fs";
        const { INPUT_KEY: key, GITHUB_OUTPUT: file, INPUT_PATH: files } = process.env;
        if (key === ${JSON.stringify(build.key)} && files === ".next/cache/turbopack" &&
            process.env["INPUT_RESTORE-KEYS"] === ${JSON.stringify(build.restoreKeys)}) {
          writeFileSync(file, ${JSON.stringify(receipt(build.key, build.main + "a".repeat(40)))});
        } else if (files === "node_modules" && !process.env["INPUT_RESTORE-KEYS"]) {
          writeFileSync(file, ${JSON.stringify(receipt(modules.key))});
        } else process.exitCode = 1;
      `);
      expect(inputs).toHaveLength(2);
      expect(await parallel(action, inputs, env)).toEqual(["modules=true", "production=true"]);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("refuses a substituted release before writing the entry point", async () => {
    const transport = vi.fn(async () => new Response("wrong bytes"));
    await expect(distribution("absent", transport)).rejects.toThrow("Invalid distribution");
    const pin = /actions\/cache\/restore@([a-f0-9]{40})/u.exec(read(".github/actions/restore-army-stack/action.yml"))![1];
    expect(transport).toHaveBeenCalledWith(`https://raw.githubusercontent.com/actions/cache/${pin}/dist/restore-only/index.js`,
      { redirect: "error", signal: expect.anything() });
  });

  it("joins every process and publishes only valid successful results from distinct directories", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "army-inputs-"));
    try {
      const action = path.join(directory, "fixture.mjs");
      const output = path.join(directory, "result");
      writeFileSync(action, `
        import { writeFileSync } from "node:fs";
        const { INPUT_KEY: key, GITHUB_OUTPUT: file, INPUT_PATH: files } = process.env;
        if (files === "node_modules") {
          await new Promise(resolve => setTimeout(resolve, 50));
          writeFileSync(file, ${JSON.stringify(receipt(modules.key))});
        } else if (files.startsWith("~/")) {
          writeFileSync(file, ${JSON.stringify(receipt(services.key))});
          process.exitCode = 1;
        } else {
          writeFileSync(file, ${JSON.stringify(receipt(compiler.key, "unrelated"))});
        }
      `);
      const hits = await parallel(action, requests(env), { ...env, GITHUB_OUTPUT: output });
      expect(hits).toEqual(["modules=true"]);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("leaves every standalone or missing cache to the standard steps", () => {
    for (const [file, count] of [["critical", 3], ["calc-v3", 1]] as const) {
      const jobs = read(`.github/workflows/e2e-army-${file}.yml`).split(/^  [\w-]+:\n/gmu)
        .filter(job => job.includes("id: parallel_cache"));
      expect(jobs).toHaveLength(count);
      for (const job of jobs) {
        const parallelStep = job.split("id: parallel_cache")[1].split("      - name: ")[0];
        expect(parallelStep).toContain("github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository");
        expect(parallelStep).toContain("hashFiles('.nvmrc', '.npmrc', 'package-lock.json', 'tools/**')");
        expect(parallelStep).toContain("hashFiles('package-lock.json', 'src/test/supabase-cli.ts')");
        expect(parallelStep.includes("compiler:")).toBe(job.includes("id: warm_stack"));
        if (parallelStep.includes("compiler:")) {
          expect(parallelStep).toContain("steps.prefetch_files.outputs.restore == 'true'");
          expect(job).toContain("node scripts/ci-pr-qualification.mjs || echo");
          expect(job.indexOf("id: prefetch_files")).toBeLessThan(job.indexOf("id: parallel_cache"));
          expect(job).toContain("if: github.event_name == 'pull_request' && steps.qualified.outputs.source == ''");
          expect(job.indexOf("Complete fallback checkout")).toBeLessThan(job.indexOf("Check for a production consumer"));
          expect(job.indexOf("Check for a production consumer")).toBeLessThan(job.indexOf("Restore node_modules cache"));
          expect(parallelStep).toContain("hashFiles('package-lock.json', 'next.config.ts')");
          expect(job).toContain("steps.parallel_cache.outputs.compiler != 'true'");
        }
        expect(job).toContain("steps.parallel_cache.outputs.services != 'true'");
        expect(job).toContain("steps.node_modules_cache.outputs.cache-hit != 'true' && steps.parallel_cache.outputs.modules != 'true'");
        expect(job).toContain("run: npm ci");
      }
    }
  });
});
