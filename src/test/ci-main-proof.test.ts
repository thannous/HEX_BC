// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  collectImportClosure,
  computeScopeDigest,
  evaluateMainProof,
  REPOSITORY,
  scanModuleSpecifiers,
  SCOPES,
} from "../../scripts/ci-main-proof.mjs";
import { NODE_ROOT_INPUTS } from "../../scripts/ci-vitest-plan.mjs";

const tempDirs: string[] = [];

// What the tests-node scope requires beside the files of createRlsFixtureRepo.
const NODE_PROOF_FILES = ["vitest.critical.config.ts", "next.config.ts", "postcss.config.mjs", "openapi.json",
  "docs/testing/shared-supabase-applications.json", ".env.example", ".release-please-manifest.json", "components.json",
  "e2e.calc-v3.config.ts", "e2e.offer.config.ts", "release-please-config.json", "skills-lock.json", ...NODE_ROOT_INPUTS];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function writeFixtureFile(root: string, rel: string, content: string) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

function createRlsFixtureRepo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-main-proof-")));
  tempDirs.push(root);
  writeFixtureFile(root, ".npmrc", "install-links=true\n");
  writeFixtureFile(root, ".nvmrc", "26.12.1\n");
  writeFixtureFile(root, "package.json", '{"name":"fixture"}\n');
  writeFixtureFile(root, "package-lock.json", '{"lockfileVersion":3}\n');
  writeFixtureFile(root, "tsconfig.json", '{"compilerOptions":{}}\n');
  writeFixtureFile(root, "vitest.config.ts", "export default {};\n");
  writeFixtureFile(root, "config/database-integration-tests.json", '["src/test/db.integration.test.ts"]');
  writeFixtureFile(root, "src/test/db.integration.test.ts", 'import "./db-fixture";');
  writeFixtureFile(root, "src/test/db-fixture.ts", "export const account = 1;");
  writeFixtureFile(root, "src/components/ui.integration.test.tsx", 'import "./clipboard";');
  writeFixtureFile(root, "src/components/clipboard.ts", "export const rows = 1;");
  writeFixtureFile(root, "scripts/ci-main-proof.mjs", "// proof script\n");
  writeFixtureFile(root, "scripts/tester-army/installed-dependencies.mjs", "export {};\n");
  writeFixtureFile(root, ".github/workflows/e2e-rls-matrix.yml", "name: E2E RLS Matrix\n");
  writeFixtureFile(root, "supabase/config.toml", "[db]\n");
  writeFixtureFile(root, "supabase/migrations/20260101000000_init.sql", "select 1;\n");
  writeFixtureFile(root, "src/types/database.ts", "export type Database = {};\n");
  writeFixtureFile(root, "src/types/database.generated.ts", "export type Generated = {};\n");
  writeFixtureFile(root, "src/lib/helper.ts", "export const value = 1;\n");
  writeFixtureFile(root, "scripts/run-local-supabase-ci.ts", 'import { value } from "../src/lib/helper";\nexport const run = value;\n');
  writeFixtureFile(root, "scripts/guard-supabase-migrations.ts", "export const guard = true;\n");
  writeFixtureFile(root, "src/lib/estimates/rls.e2e.test.ts", 'import { value } from "@/lib/helper";\nexport const testVal = value;\n');
  writeFixtureFile(root, "src/test/large-estimate-workbook.ts", "export const workbook = 1;\n");
  writeFixtureFile(root, "e2e/fixtures/business/optima-hydraulique-fictif.xlsx", "fixture-xlsx-v1\n");
  writeFixtureFile(root, "e2e/fixtures/business/manifest.json", '{"version":1}\n');
  writeFixtureFile(root, "docs/guide.md", "# Docs\n");

  const git = (...args: string[]) => {
    const res = spawnSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { cwd: root, encoding: "utf8" }
    );
    expect(res.status, res.stderr).toBe(0);
    return res.stdout.trim();
  };

  git("init", "-q", "--object-format=sha1");
  git("add", ".");
  const tree = git("write-tree");
  const ancestor = git("commit-tree", tree, "-m", "ancestor main");
  const base = git("commit-tree", tree, "-p", ancestor, "-m", "docs-only main tip");
  const prHead = git("commit-tree", tree, "-p", ancestor, "-m", "pr head");
  const merge = git("commit-tree", tree, "-p", base, "-p", prHead, "-m", "pr merge");
  git("update-ref", "HEAD", merge);

  return { root, ancestor, base, prHead, merge, git };
}

describe("ci-main-proof cryptographic reuse", () => {
  it("binds database proof to exactly the integration inventory executed by the runner", () => {
    const { root } = createRlsFixtureRepo();
    const digest = () => computeScopeDigest("rls-matrix", { root, runnerImage: ["ubuntu24", "1"] }).digest;
    const before = digest();
    writeFixtureFile(root, "src/components/clipboard.ts", "export const rows = 2;");
    expect(digest()).toBe(before);
    writeFixtureFile(root, "src/test/db-fixture.ts", "export const account = 2;");
    expect(digest()).not.toBe(before);
    writeFixtureFile(root, "config/database-integration-tests.json", '["src/test/missing.integration.test.ts"]');
    expect(digest).toThrow();
    writeFixtureFile(root, "config/database-integration-tests.json", "[]");
    expect(digest).toThrow();
  });

  it("extracts static/literal specifiers while ignoring strings/comments and failing closed on dynamic import()", () => {
    const code = [
      '// import("./ignored-comment")',
      'const label = "import(réservé aux administrateurs)";',
      'const jsxLike = "L\'affaire";',
      'import { a } from "@/lib/alpha";',
      'export { b } from "./beta";',
      'const mod = await import("./gamma");',
      'vi.mock("@/test/delta", () => ({}));',
    ].join("\n");
    expect(scanModuleSpecifiers(code, "sample.ts").sort()).toEqual([
      "./beta",
      "./gamma",
      "@/lib/alpha",
      "@/test/delta",
    ]);
    expect(() => scanModuleSpecifiers("const m = await import(dynamicPath);", "bad.ts")).toThrow(
      /Dynamic non-literal import\(\)/u
    );
    expect(() => scanModuleSpecifiers("const r = require(dynamicPath);", "bad.ts")).toThrow(
      /Dynamic non-literal require\(\)/u
    );
  });

  it("reads « import(s) » in JSX text as words and still refuses every computed import beside code", () => {
    for (const text of [
      "<p>Dossier partiel · {missing.length} import(s) à reprendre dans « Gérer les dépôts ».</p>",
      "<p>\n  2 import(s)\n</p>",
      "<p>Autres import(s)</p>",
    ]) expect(scanModuleSpecifiers(text, "Panel.tsx"), text).toEqual([]);
    for (const code of [
      "return import(name);", "await import(name)", "for (const part of import(name)) {}", "ready && import(name)",
      "if (ready) {} import(name)", "const page = import(name) as Promise<Page>;", "import(name)\nnext();", "previous\nimport(name)",
      "<Lazy load={() => import(name)} />", "<p>{import(name)}</p>",
      "import(name) /* comment\n*/ const next = 1;", "previous /* comment\n*/ import(name)",
    ]) expect(() => scanModuleSpecifiers(code, "bad.tsx"), code).toThrow(/Dynamic non-literal import\(\)/u);
  });

  it("invalidates the rls-matrix digest on transitive code, SQL, or runner-image changes and ignores unrelated docs", () => {
    const { root } = createRlsFixtureRepo();
    const initial = computeScopeDigest("rls-matrix", { root, runnerImage: ["ubuntu24", "20261201.1"] });
    expect(initial.digest).toMatch(/^[0-9a-f]{64}$/u);

    // Editing unrelated docs keeps the exact same digest.
    writeFixtureFile(root, "docs/guide.md", "# Updated documentation only\n");
    expect(computeScopeDigest("rls-matrix", { root, runnerImage: ["ubuntu24", "20261201.1"] }).digest).toBe(
      initial.digest
    );

    // Editing a runner image version changes the digest.
    expect(computeScopeDigest("rls-matrix", { root, runnerImage: ["ubuntu24", "20261202.1"] }).digest).not.toBe(
      initial.digest
    );

    // Editing a transitive imported module changes the digest.
    writeFixtureFile(root, "src/lib/helper.ts", "export const value = 2;\n");
    const afterHelper = computeScopeDigest("rls-matrix", { root, runnerImage: ["ubuntu24", "20261201.1"] }).digest;
    expect(afterHelper).not.toBe(initial.digest);

    // Editing a SQL migration changes the digest.
    writeFixtureFile(root, "supabase/migrations/20260101000000_init.sql", "select 2;\n");
    const afterSql = computeScopeDigest("rls-matrix", { root, runnerImage: ["ubuntu24", "20261201.1"] }).digest;
    expect(afterSql).not.toBe(afterHelper);

    // Editing the spawned workbook fixture or script invalidates the rls-matrix digest.
    writeFixtureFile(root, "e2e/fixtures/business/optima-hydraulique-fictif.xlsx", "fixture-xlsx-v2\n");
    expect(computeScopeDigest("rls-matrix", { root, runnerImage: ["ubuntu24", "20261201.1"] }).digest).not.toBe(
      afterSql
    );
  });

  it("fails closed on symlinks and unresolved local imports in the closure", () => {
    const { root } = createRlsFixtureRepo();
    const symlinkTarget = path.join(root, "docs/guide.md");
    const symlinkPath = path.join(root, "supabase/linked.sql");
    fs.symlinkSync(symlinkTarget, symlinkPath);
    expect(() => computeScopeDigest("rls-matrix", { root, runnerImage: ["ubuntu24", "1"] })).toThrow(/Symlink/u);
    fs.unlinkSync(symlinkPath);

    writeFixtureFile(root, "src/lib/helper.ts", 'import "./does-not-exist";\n');
    expect(() => collectImportClosure(["scripts/run-local-supabase-ci.ts"], root)).toThrow(/Unresolved local specifier/u);
  });

  it("reuses a verified main push proof on identical PR inputs and refuses non-push, failed, or mismatched proofs", async () => {
    const { root, ancestor, base, prHead, merge } = createRlsFixtureRepo();
    const workflow = ".github/workflows/e2e-rls-matrix.yml";
    const commonEnv: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      GITHUB_ACTIONS: "true",
      RUNNER_ENVIRONMENT: "github-hosted",
      GITHUB_REPOSITORY: REPOSITORY,
      ImageOS: "ubuntu24",
      ImageVersion: "20261201.1",
      GITHUB_TOKEN: "ghs_fixture_token",
    };

    // 1. Push to main publishes the digest (never reuses).
    const published = await evaluateMainProof("rls-matrix", {
      root,
      env: {
        ...commonEnv,
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF: "refs/heads/main",
        GITHUB_WORKFLOW_REF: `${REPOSITORY}/${workflow}@refs/heads/main`,
      },
    });
    expect(published.reused).toBe(false);
    expect(published.digest).toMatch(/^[0-9a-f]{64}$/u);

    const apiBase = `https://api.github.com/repos/${REPOSITORY}/actions`;
    const prEnv: Record<string, string> = {
      ...commonEnv,
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_REF: "refs/pull/99/merge",
      GITHUB_WORKFLOW_REF: `${REPOSITORY}/${workflow}@refs/pull/99/merge`,
      GITHUB_SHA: merge,
      PR_HEAD_SHA: prHead,
    };

    const makeFetch = (responses: Record<string, unknown>) =>
      (async (url: string | URL | Request, init?: RequestInit) => {
        const key = String(url);
        expect(init?.redirect).toBe("error");
        if (!Object.hasOwn(responses, key)) throw new Error(`Unexpected URL: ${key}`);
        return new Response(JSON.stringify(responses[key]), { status: 200 });
      }) as typeof fetch;

    const exactUrl = `${apiBase}/workflows/e2e-rls-matrix.yml/runs?event=push&branch=main&head_sha=${base}&per_page=5`;
    const recentUrl = `${apiBase}/workflows/e2e-rls-matrix.yml/runs?event=push&branch=main&per_page=5`;
    const jobsUrl = (runId: number) => `${apiBase}/runs/${runId}/attempts/1/jobs?per_page=30`;

    const validJobs = (runId: number, sha: string, digest = published.digest) => ({
      jobs: [{
        name: "rls-matrix",
        head_sha: sha,
        run_id: runId,
        status: "completed",
        conclusion: "success",
        steps: [
          { name: "Enforce append-only migration history", number: 6, status: "completed", conclusion: "success" },
          { name: "Validate and test the local database", number: 7, status: "completed", conclusion: "success" },
          { name: `RLS verified inputs ${digest}`, number: 9, status: "completed", conclusion: "success" },
        ],
      }],
    });

    // 2. Exact base hit on main -> reused=true.
    const exactHit = await evaluateMainProof("rls-matrix", {
      root,
      env: prEnv,
      request: makeFetch({
        [exactUrl]: {
          workflow_runs: [{
            id: 501, run_attempt: 1, event: "push", head_branch: "main", head_sha: base,
            status: "completed", conclusion: "success", head_repository: { full_name: REPOSITORY },
            path: `${workflow}@refs/heads/main`,
          }],
        },
        [jobsUrl(501)]: validJobs(501, base),
      }),
    });
    expect(exactHit.reused).toBe(true);
    expect(exactHit.run).toBe(501);

    // 3. Docs-only main tip (0 runs on base) -> falls back to green ancestor push run on main.
    const ancestorHit = await evaluateMainProof("rls-matrix", {
      root,
      env: prEnv,
      request: makeFetch({
        [exactUrl]: { workflow_runs: [] },
        [recentUrl]: {
          workflow_runs: [{
            id: 500, run_attempt: 1, event: "push", head_branch: "main", head_sha: ancestor,
            status: "completed", conclusion: "success", head_repository: { full_name: REPOSITORY },
            path: `${workflow}@main`,
          }],
        },
        [jobsUrl(500)]: validJobs(500, ancestor),
      }),
    });
    expect(ancestorHit.reused).toBe(true);
    expect(ancestorHit.run).toBe(500);

    // 4. Failed run on base MUST NOT fall back to an older green ancestor run (even when one exists!).
    const failedBase = await evaluateMainProof("rls-matrix", {
      root,
      env: prEnv,
      request: makeFetch({
        [exactUrl]: {
          workflow_runs: [{
            id: 502, run_attempt: 1, event: "push", head_branch: "main", head_sha: base,
            status: "completed", conclusion: "failure", head_repository: { full_name: REPOSITORY },
            path: `${workflow}@main`,
          }],
        },
        [recentUrl]: {
          workflow_runs: [{
            id: 500, run_attempt: 1, event: "push", head_branch: "main", head_sha: ancestor,
            status: "completed", conclusion: "success", head_repository: { full_name: REPOSITORY },
            path: `${workflow}@main`,
          }],
        },
        [jobsUrl(500)]: validJobs(500, ancestor),
      }),
    });
    expect(failedBase.reused).toBe(false);

    // 5. Non-push event (pull_request), mismatched PR_HEAD_SHA, or self-hosted runner -> fail closed.
    const fromPr = await evaluateMainProof("rls-matrix", {
      root,
      env: prEnv,
      request: makeFetch({
        [exactUrl]: {
          workflow_runs: [{
            id: 503, run_attempt: 1, event: "pull_request", head_branch: "main", head_sha: base,
            status: "completed", conclusion: "success", head_repository: { full_name: REPOSITORY },
            path: `${workflow}@main`,
          }],
        },
        [recentUrl]: { workflow_runs: [] },
      }),
    });
    expect(fromPr.reused).toBe(false);

    const badHead = await evaluateMainProof("rls-matrix", {
      root,
      env: { ...prEnv, PR_HEAD_SHA: base },
      request: makeFetch({}),
    });
    expect(badHead.reused).toBe(false);

    const selfHosted = await evaluateMainProof("rls-matrix", {
      root,
      env: { ...prEnv, RUNNER_ENVIRONMENT: "self-hosted" },
      request: makeFetch({}),
    });
    expect(selfHosted.reused).toBe(false);

    // 6. Single-byte SQL mutation invalidates reuse even when main's run is green.
    writeFixtureFile(root, "supabase/migrations/20260101000000_init.sql", "select 99;\n");
    const mutated = await evaluateMainProof("rls-matrix", {
      root,
      env: prEnv,
      request: makeFetch({
        [exactUrl]: {
          workflow_runs: [{
            id: 501, run_attempt: 1, event: "push", head_branch: "main", head_sha: base,
            status: "completed", conclusion: "success", head_repository: { full_name: REPOSITORY },
            path: `${workflow}@main`,
          }],
        },
        [jobsUrl(501)]: validJobs(501, base),
      }),
    });
    expect(mutated.reused).toBe(false);
  });

  it("reuses a lean Node result only when one protected main run proves both full shards", async () => {
    const { root, base, prHead, merge } = createRlsFixtureRepo();
    for (const file of NODE_PROOF_FILES) writeFixtureFile(root, file, "{}");
    const workflow = ".github/workflows/quality-gate.yml";
    const env = { PATH: process.env.PATH, GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", GITHUB_REPOSITORY: REPOSITORY,
      ImageOS: "ubuntu24", ImageVersion: "1", GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/99/merge", SHARD: "1/1",
      GITHUB_WORKFLOW_REF: `${REPOSITORY}/${workflow}@refs/pull/99/merge`, GITHUB_SHA: merge, PR_HEAD_SHA: prHead };
    const green = { status: "completed", conclusion: "success" };
    const jobs = ["1/2", "2/2"].map((SHARD) => {
      const proof = computeScopeDigest("tests-node", { root, runnerImage: ["ubuntu24", "1"], env: { ...env, SHARD } });
      return { ...green, name: proof.jobName, head_sha: base, run_id: 501, steps: [
        { ...green, number: 1, name: "Unit tests (Node)" }, { ...green, number: 2, name: `Tests Node verified inputs ${proof.digest}` },
      ] };
    });
    const check = (entries: typeof jobs) => evaluateMainProof("tests-node", { root, env, request: async (url) =>
      Response.json(String(url).includes("/jobs?") ? { jobs: entries } : { workflow_runs: [
        { ...green, id: 501, run_attempt: 1, head_branch: "main", head_sha: base, event: "push", path: workflow, head_repository: { full_name: REPOSITORY } },
      ] }) });
    expect((await check(jobs)).reused).toBe(true);
    expect((await check(jobs.slice(0, 1))).reused).toBe(false);
    expect((await check([jobs[0], { ...jobs[1], run_id: 502 }])).reused).toBe(false);
  });

  it("reuses only the receipt-independent shard of the exact green base and runner image", async () => {
    const { root, base, prHead, merge } = createRlsFixtureRepo();
    for (const file of NODE_PROOF_FILES) writeFixtureFile(root, file, "{}");
    const scope = "tests-node-code";
    const workflow = ".github/workflows/quality-gate.yml";
    const env = { PATH: process.env.PATH, GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", GITHUB_REPOSITORY: REPOSITORY,
      ImageOS: "ubuntu24", ImageVersion: "1", GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/99/merge", SHARD: "1/2",
      GITHUB_WORKFLOW_REF: `${REPOSITORY}/${workflow}@refs/pull/99/merge`, GITHUB_SHA: merge, PR_HEAD_SHA: prHead };
    const proof = computeScopeDigest(scope, { root, runnerImage: ["ubuntu24", "1"], env });
    const green = { status: "completed", conclusion: "success" };
    const run = { ...green, id: 501, run_attempt: 1, head_branch: "main", head_sha: base, event: "push",
      path: workflow, head_repository: { full_name: REPOSITORY } };
    const job = { ...green, name: proof.jobName, head_sha: base, run_id: 501, steps: [
      { ...green, number: 1, name: "Unit tests (Node)" },
      { ...green, number: 2, name: `Tests Node receipt-independent inputs ${proof.digest}` },
    ] };
    const check = (entries = [run], imageVersion = "1") => evaluateMainProof(scope, { root, env: { ...env, ImageVersion: imageVersion },
      request: async (url) => Response.json(String(url).includes("/jobs?") ? { jobs: [job] } : { workflow_runs: entries }) });
    writeFixtureFile(root, "docs/testing/shared-supabase-applications.json", '{"applications":[]}');
    expect((await check()).reused).toBe(true);
    expect((await check([])).reused).toBe(false);
    expect((await check([{ ...run, conclusion: "failure" }])).reused).toBe(false);
    expect((await check([run], "2")).reused).toBe(false);
    writeFixtureFile(root, "src/test/new-reader.test.ts", "export {};");
    expect((await check()).reused).toBe(false);
  });

  it("computes deterministic digests across all real repository scopes without closure errors", () => {
    for (const scope of ["rls-matrix", "build", "smoke", "tests-jsdom", "tests-node", "tests-node-code"] as const) {
      const result = computeScopeDigest(scope, {
        root: process.cwd(),
        runnerImage: ["ubuntu24", "20261201.1"],
        env: { SHARD: "1/2" },
      });
      expect(result.digest, scope).toMatch(/^[0-9a-f]{64}$/u);
      expect(result.fileCount, scope).toBeGreaterThan(100);
    }
  });

  it("computes build and smoke digests without next-env.d.ts and tracks test fixtures but ignores the CI guide in tests-node", () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-main-proof-clean-")));
    tempDirs.push(root);
    // Minimal clean-checkout fixture WITHOUT next-env.d.ts (gitignored on fresh CI checkouts).
    for (const [rel, content] of [
      [".nvmrc", "26.12.1\n"],
      [".npmrc", "install-links=true\n"],
      ["package.json", '{"name":"fixture"}\n'],
      ["package-lock.json", '{"lockfileVersion":3}\n'],
      ["tsconfig.json", '{"compilerOptions":{}}\n'],
      ["vitest.config.ts", "export default {};\n"],
      ["vitest.critical.config.ts", "export default {};\n"],
      ["next.config.ts", "export default {};\n"],
      ["postcss.config.mjs", "export default {};\n"],
      ["eslint.config.mjs", "export default [];\n"],
      ["e2e.config.ts", "export default {};\n"],
      [".gitignore", "node_modules\n"],
      ["openapi.json", "{}\n"],
      ["scripts/ci-main-proof.mjs", "// proof\n"],
      ["scripts/verify-production-build.ts", "export {};\n"],
      ["src/test/production-build-smoke.ts", "export {};\n"],
      ["scripts/next-build.mjs", "export {};\n"],
      ["scripts/next-build-env.mjs", "export {};\n"],
      ["scripts/validate-openapi-runner.mjs", "export {};\n"],
      ["scripts/validate-openapi.ts", "export {};\n"],
      ["scripts/check-performance-budgets.ts", "export {};\n"],
      ["scripts/check-pdf-runtime.mjs", "export {};\n"],
      ["scripts/check-xlsx-runtime.mjs", "export {};\n"],
      ["scripts/check-word-runtime.mjs", "export {};\n"],
      ["scripts/typecheck.mjs", "export {};\n"],
      ["scripts/typecheck-cache.mjs", "export {};\n"],
      ["scripts/typecheck-ci.mjs", "export {};\n"],
      ["scripts/run-tester-army.mjs", "export {};\n"],
      [".github/workflows/quality-gate.yml", "name: Quality Gate\n"],
      [".github/workflows/e2e-army-smoke.yml", "name: Smoke\n"],
      [".githooks/pre-push", "#!/bin/sh\n"],
      ["e2e/fixtures/takeoff/army-chatgpt-plan.pdf", "pdf\n"],
      ["docs/test-fixtures/fake-plan-lot-archi.pdf", "pdf\n"],
      ["docs/test-fixtures/fake-plan-lot-archi.expected.json", '{"items":1}\n'],
      ["docs/testing/shared-supabase-applications.json", "{}\n"],
      ["docs/testing/tester-army-ci.md", "# CI\n"],
    ] as const) {
      writeFixtureFile(root, rel, content);
    }
    for (const rel of NODE_PROOF_FILES) if (!fs.existsSync(path.join(root, rel))) writeFixtureFile(root, rel, "{}\n");
    expect(fs.existsSync(path.join(root, "next-env.d.ts"))).toBe(false);

    const buildDigest = computeScopeDigest("build", { root, runnerImage: ["ubuntu24", "20261201.1"] });
    const smokeDigest = computeScopeDigest("smoke", { root, runnerImage: ["ubuntu24", "20261201.1"] });
    expect(buildDigest.digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(smokeDigest.digest).toMatch(/^[0-9a-f]{64}$/u);

    const cacheScript = ".github/actions/restore-army-inputs/restore.mjs";
    writeFixtureFile(root, cacheScript, "// new cache logic\n");
    expect(computeScopeDigest("build", { root, runnerImage: ["ubuntu24", "20261201.1"] }).digest)
      .not.toBe(buildDigest.digest);
    fs.unlinkSync(path.join(root, cacheScript));

    const nodeBefore = computeScopeDigest("tests-node", {
      root, runnerImage: ["ubuntu24", "20261201.1"], env: { SHARD: "1/2" },
    }).digest;
    writeFixtureFile(root, "docs/testing/tester-army-ci.md", "# Revised CI guide\n");
    expect(computeScopeDigest("tests-node", {
      root, runnerImage: ["ubuntu24", "20261201.1"], env: { SHARD: "1/2" },
    }).digest).toBe(nodeBefore);
    writeFixtureFile(root, "docs/test-fixtures/fake-plan-lot-archi.expected.json", '{"items":2}\n');
    const nodeAfter = computeScopeDigest("tests-node", {
      root, runnerImage: ["ubuntu24", "20261201.1"], env: { SHARD: "1/2" },
    }).digest;
    expect(nodeAfter).not.toBe(nodeBefore);
  });

  it("runs the critical tests again for a new route or page, and the Node tests for a root file only a test reads", () => {
    const { root } = createRlsFixtureRepo();
    writeFixtureFile(root, "config/critical-coverage-tests.json", '["src/lib/access.test.ts"]');
    for (const file of ["src/lib/access.test.ts", "src/lib/auth/tenant-context.ts", "src/lib/auth/session-check.ts",
      "src/lib/supabase/service-role.ts", "src/test/vitest.setup.ts", "src/test/required-environment.ts",
      ".github/workflows/quality-gate.yml", ...NODE_PROOF_FILES]) writeFixtureFile(root, file, "{}\n");
    const digest = (scope: string) => computeScopeDigest(scope, { root, runnerImage: ["ubuntu24", "20261201.1"], env: { SHARD: "1/2" } }).digest;

    let before = digest("tests-jsdom");
    // Any other file of src/app counts only when a test imports it.
    writeFixtureFile(root, "src/app/api/imports/helper.ts", "export {};\n");
    expect(digest("tests-jsdom")).toBe(before);
    for (const file of ["src/app/api/imports/new/route.ts", "src/app/page.tsx"]) {
      writeFixtureFile(root, file, "export {};\n");
      expect(digest("tests-jsdom"), file).not.toBe(before);
      before = digest("tests-jsdom");
    }

    for (const file of NODE_ROOT_INPUTS) {
      before = digest("tests-node");
      writeFixtureFile(root, file, "{ }\n");
      expect(digest("tests-node"), file).not.toBe(before);
    }
  });

  it("holds every root file the impact map names, whose deletion army-impact-map.test.ts refuses", () => {
    const map = fs.readFileSync("scripts/tester-army/army-impact-map.json", "utf8");
    const named = fs.readdirSync(".", { withFileTypes: true }).filter((entry) => entry.isFile() && map.includes(`"${entry.name}"`))
      .map((entry) => entry.name);
    expect(named).toContain("components.json");
    const scope = SCOPES["tests-node"].collectFiles(process.cwd());
    expect(named.filter((file) => !scope.includes(file))).toEqual([]);
  });

  it.each(Object.keys(SCOPES))("reads the %s proof from steps its workflow really names", (scopeName) => {
    const scope = SCOPES[scopeName as keyof typeof SCOPES];
    const lines = fs.readFileSync(path.join(process.cwd(), scope.workflowPath), "utf8").split("\n");
    const stepLine = (name: string) => lines.findIndex((line) => line.trim() === `- name: ${name}`);
    const marker = lines.findIndex((line) => line.trim().startsWith(`- name: ${scope.markerPrefix} \${{ steps.`));
    expect(marker).toBeGreaterThan(-1);
    for (const checkStep of scope.checkSteps) {
      const index = stepLine(checkStep);
      expect(index, `${scope.workflowPath} has no step named "${checkStep}"`).toBeGreaterThan(-1);
      expect(index).toBeLessThan(marker);
    }
  });
});
