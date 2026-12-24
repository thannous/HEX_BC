import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = process.cwd();
const verifyFastScript = path.join(root, "scripts", "verify-fast.mjs");
const checkQualityScript = path.join(root, "scripts", "check-quality.mjs");

function callGit(cwd: string, ...args: string[]) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 25_000,
    env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" },
  });
}

function git(cwd: string, ...args: string[]) {
  const result = callGit(cwd, ...args);
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
  return result.stdout.trim();
}

function createStubBin(binDir: string, name: string, scriptBody: string) {
  const executable = path.join(binDir, name);
  fs.writeFileSync(executable, `#!/bin/sh\n${scriptBody}\n`, { mode: 0o755 });
}

function setupToolStubs(stubDir: string) {
  const logFile = path.join(stubDir, "invocations.log");
  fs.writeFileSync(logFile, "");

  createStubBin(
    stubDir,
    "npm",
    [
      'printf "npm|%s|MIGRATION_BASE_SHA=%s|STRICT=%s|FRESH=%s\\n" "$*" "${MIGRATION_BASE_SHA:-}" "${DEPENDENCY_AUDIT_STRICT:-}" "${MERGEONE_AUDIT_SIGNATURES_FRESH:-}" >> "$TEST_LOG"',
      'if [ "$1" = "run" ] && [ "$2" = "${FAIL_NPM:-}" ]; then echo "failed $2" >&2; exit 31; fi',
      'if [ "$1" = "run" ] && [ "$2" = "${SECOND_FAIL_NPM:-}" ]; then echo "failed $2" >&2; exit 33; fi',
    ].join("\n"),
  );

  createStubBin(
    stubDir,
    "eslint",
    [
      'printf "eslint|%s\\n" "$*" >> "$TEST_LOG"',
      'if [ "${FAIL_ESLINT:-}" = "1" ]; then echo "eslint failure" >&2; exit 1; fi',
    ].join("\n"),
  );

  createStubBin(
    stubDir,
    "vitest",
    [
      'printf "vitest|%s|CACHE=%s\\n" "$*" "${NODE_COMPILE_CACHE:-}" >> "$TEST_LOG"',
      'if [ "${FAIL_VITEST:-}" = "1" ]; then echo "vitest failure" >&2; exit 1; fi',
      'echo "Tests  4 passed (4)"',
    ].join("\n"),
  );

  createStubBin(
    stubDir,
    "next",
    [
      'printf "next|%s\\n" "$*" >> "$TEST_LOG"',
      'if [ "${FAIL_NEXT:-}" = "1" ]; then echo "next typegen failure" >&2; exit 1; fi',
    ].join("\n"),
  );

  return logFile;
}

function withGitFixture(run: (ctx: { repo: string; stubDir: string; logFile: string; mainSha: string }) => void) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mergeone-verify-fast-test-"));
  const repo = path.join(temp, "repo");
  const stubDir = path.join(temp, "bin");
  try {
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(stubDir, { recursive: true });
    const logFile = setupToolStubs(stubDir);

    git(repo, "init", "--initial-branch=main");
    git(repo, "config", "user.name", "MergeOne Fixture");
    git(repo, "config", "user.email", "fixture@example.test");
    git(repo, "config", "commit.gpgSign", "false");

    fs.mkdirSync(path.join(repo, "src", "lib"), { recursive: true });
    fs.writeFileSync(path.join(repo, "README.md"), "# Fixture\n");
    fs.writeFileSync(path.join(repo, "src", "lib", "old.ts"), "export const oldValue = 1;\n");
    fs.writeFileSync(path.join(repo, "src", "lib", "removed.ts"), "export const gone = true;\n");
    fs.writeFileSync(path.join(repo, "package.json"), '{"name":"fixture"}\n');
    git(repo, "add", ".");
    git(repo, "commit", "-m", "Initial main");
    const mainSha = git(repo, "rev-parse", "HEAD");
    git(repo, "update-ref", "refs/remotes/origin/main", mainSha);
    git(repo, "checkout", "-b", "feat/fast-loop");

    run({ repo, stubDir, logFile, mainSha });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function runVerifyFastCli(
  repo: string,
  stubDir: string,
  logFile: string,
  args: string[] = [],
  extraEnv: Record<string, string> = {},
) {
  const result = spawnSync(process.execPath, [verifyFastScript, ...args], {
    cwd: repo,
    encoding: "utf8",
    timeout: 25_000,
    env: {
      NODE_ENV: "test",
      PATH: `${stubDir}${path.delimiter}${process.env.PATH ?? ""}`,
      TEST_LOG: logFile,
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: "1",
      ...extraEnv,
    },
  });
  const lines = fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean);
  return { result, lines };
}

describe("verify:fast and check-quality CLI contracts", () => {
  it("runs all 4 lanes against base, lints only existing changed JS/TS files, and skips next typegen outside src/app", () => {
    withGitFixture(({ repo, stubDir, logFile, mainSha }) => {
      fs.writeFileSync(path.join(repo, "src", "lib", "calc.ts"), "export const total = 42;\n");
      fs.rmSync(path.join(repo, "src", "lib", "removed.ts"));
      git(repo, "add", "-A");
      git(repo, "commit", "-m", "Update calc and remove obsolete file");

      // Unstaged modification + untracked file + non-JS doc change.
      fs.writeFileSync(path.join(repo, "src", "lib", "calc.ts"), "export const total = 43;\n");
      fs.writeFileSync(path.join(repo, "src", "lib", "helper.mts"), "export const help = () => 1;\n");
      fs.writeFileSync(path.join(repo, "README.md"), "# Updated\n");

      const { result, lines } = runVerifyFastCli(repo, stubDir, logFile);
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);

      const npmCalls = lines
        .filter((line) => line.startsWith("npm|"))
        .map((line) => line.split("|")[1])
        .sort();
      expect(npmCalls).toEqual([
        "run check:architecture",
        "run check:conventions",
        "run check:database-queries",
        "run check:database-types",
        "run check:repository-hygiene",
        "run supabase:migrations:git-guard",
        "run typecheck",
        "run validate-openapi",
      ]);

      const migrationGuardLine = lines.find((line) => line.includes("run supabase:migrations:git-guard"));
      expect(migrationGuardLine).toContain(`MIGRATION_BASE_SHA=${mainSha}`);

      expect(lines.some((line) => line.startsWith("next|"))).toBe(false);

      const eslintLines = lines.filter((line) => line.startsWith("eslint|"));
      expect(eslintLines).toHaveLength(1);
      expect(eslintLines[0]).toContain("--max-warnings=0");
      expect(eslintLines[0]).toContain("--no-warn-ignored");
      expect(eslintLines[0]).toContain(".next/cache/eslint/.eslintcache-fast");
      expect(eslintLines[0]).toContain("src/lib/calc.ts");
      expect(eslintLines[0]).toContain("src/lib/helper.mts");
      expect(eslintLines[0]).not.toContain("src/lib/old.ts");
      expect(eslintLines[0]).not.toContain("src/lib/removed.ts");
      expect(eslintLines[0]).not.toContain("README.md");

      const vitestLines = lines.filter((line) => line.startsWith("vitest|"));
      expect(vitestLines).toHaveLength(1);
      expect(vitestLines[0]).toContain(`run --changed ${mainSha} --passWithNoTests`);
      expect(vitestLines[0]).toContain(".next/cache/verify-pr-node-compile");
      expect(result.stdout).toContain("tests 4 passed (4)");
    });
  });

  it("points a clone without hooks at the repository's pre-push hook, and leaves CI, a chosen path or local hooks alone", () => {
    const hooksPath = (repo: string) => callGit(repo, "config", "--get", "core.hooksPath").stdout.trim();
    const withHook = (run: (ctx: { repo: string; stubDir: string; logFile: string }) => void) =>
      withGitFixture((ctx) => {
        fs.mkdirSync(path.join(ctx.repo, ".githooks"));
        fs.writeFileSync(path.join(ctx.repo, ".githooks", "pre-push"), "#!/bin/sh\n", { mode: 0o755 });
        run(ctx);
      });

    withHook(({ repo, stubDir, logFile }) => {
      runVerifyFastCli(repo, stubDir, logFile, [], { CI: "true" });
      expect(hooksPath(repo)).toBe("");
      const { result } = runVerifyFastCli(repo, stubDir, logFile);
      expect(hooksPath(repo)).toBe(".githooks");
      expect(result.stdout).toContain("crochet pre-push activé");
    });
    withHook(({ repo, stubDir, logFile }) => {
      git(repo, "config", "core.hooksPath", ".husky");
      const { result } = runVerifyFastCli(repo, stubDir, logFile);
      expect(hooksPath(repo)).toBe(".husky");
      expect(result.stdout).toContain("le crochet pre-push du dépôt ne tourne pas");
    });
    // Redirecting core.hooksPath would silence a hook the contributor installed in the default folder.
    withHook(({ repo, stubDir, logFile }) => {
      const hooks = path.resolve(repo, callGit(repo, "rev-parse", "--git-path", "hooks").stdout.trim());
      fs.mkdirSync(hooks, { recursive: true });
      fs.writeFileSync(path.join(hooks, "pre-commit"), "#!/bin/sh\n", { mode: 0o755 });
      const { result } = runVerifyFastCli(repo, stubDir, logFile);
      expect(hooksPath(repo)).toBe("");
      expect(result.stdout).toContain("ce clone a ses propres crochets Git");
    });
    withGitFixture(({ repo, stubDir, logFile }) => {
      runVerifyFastCli(repo, stubDir, logFile);
      expect(hooksPath(repo)).toBe("");
    });
  });

  it("runs next typegen before typecheck when src/app/** or next.config.ts changes", () => {
    withGitFixture(({ repo, stubDir, logFile }) => {
      fs.mkdirSync(path.join(repo, "src", "app", "dashboard"), { recursive: true });
      fs.writeFileSync(path.join(repo, "src", "app", "dashboard", "page.tsx"), "export default function Page() { return null; }\n");

      const { result, lines } = runVerifyFastCli(repo, stubDir, logFile);
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);

      const nextIndex = lines.findIndex((line) => line === "next|typegen");
      const typecheckIndex = lines.findIndex((line) => line.startsWith("npm|run typecheck|"));
      expect(nextIndex).toBeGreaterThanOrEqual(0);
      expect(typecheckIndex).toBeGreaterThan(nextIndex);
    });

    withGitFixture(({ repo, stubDir, logFile }) => {
      fs.writeFileSync(path.join(repo, "next.config.ts"), "export default {};\n");

      const { result, lines } = runVerifyFastCli(repo, stubDir, logFile);
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);

      const nextIndex = lines.findIndex((line) => line === "next|typegen");
      const typecheckIndex = lines.findIndex((line) => line.startsWith("npm|run typecheck|"));
      expect(nextIndex).toBeGreaterThanOrEqual(0);
      expect(typecheckIndex).toBeGreaterThan(nextIndex);
    });
  });

  it("reports every failing check without hiding one red lane behind another", () => {
    withGitFixture(({ repo, stubDir, logFile }) => {
      fs.writeFileSync(path.join(repo, "src", "lib", "broken.ts"), "export const x = 1;\n");

      const { result, lines } = runVerifyFastCli(repo, stubDir, logFile, [], {
        FAIL_NPM: "check:architecture",
        FAIL_ESLINT: "1",
        FAIL_VITEST: "1",
      });

      expect(result.status).toBe(31);
      expect(result.stdout).toContain("échec : check:architecture (code 31)");
      expect(result.stdout).toContain("échec : lint (code 1)");
      expect(result.stdout).toContain("échec : vitest --changed (code 1)");
      expect(result.stdout).toContain("eslint failure");
      expect(result.stdout).toContain("vitest failure");
      // Every static guard and typecheck still ran.
      expect(lines.some((line) => line.startsWith("npm|run validate-openapi|"))).toBe(true);
      expect(lines.some((line) => line.startsWith("npm|run typecheck|"))).toBe(true);
    });
  });

  it("falls back safely when base refs are absent, skips lint when no JS/TS changed, and rejects invalid flags/base", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mergeone-verify-fast-nobase-"));
    const repo = path.join(temp, "repo");
    const stubDir = path.join(temp, "bin");
    try {
      fs.mkdirSync(repo, { recursive: true });
      fs.mkdirSync(stubDir, { recursive: true });
      const logFile = setupToolStubs(stubDir);

      git(repo, "init", "--initial-branch=topic");
      git(repo, "config", "user.name", "MergeOne Fixture");
      git(repo, "config", "user.email", "fixture@example.test");
      git(repo, "config", "commit.gpgSign", "false");
      fs.writeFileSync(path.join(repo, "notes.md"), "# Note\n");
      git(repo, "add", ".");
      git(repo, "commit", "-m", "Initial topic");

      // Only a markdown file modified in working tree; no origin/main or main ref exists.
      fs.writeFileSync(path.join(repo, "notes.md"), "# Note updated\n");

      const { result, lines } = runVerifyFastCli(repo, stubDir, logFile);
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
      expect(lines.some((line) => line.startsWith("eslint|"))).toBe(false);
      expect(result.stdout).toContain("ignoré (aucun fichier JS/TS modifié)");
      expect(lines.some((line) => line.startsWith("vitest|run --changed --passWithNoTests|"))).toBe(true);

      const badBase = runVerifyFastCli(repo, stubDir, logFile, ["--base", "does-not-exist"]);
      expect(badBase.result.status).toBe(2);
      expect(badBase.result.stderr).toContain("référence de base introuvable");

      const badFlag = runVerifyFastCli(repo, stubDir, logFile, ["--unknown-flag"]);
      expect(badFlag.result.status).toBe(2);
      expect(badFlag.result.stderr).toContain("argument inconnu");
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it("uses vitest related instead of full-suite rerun when package.json changes alongside code", () => {
    withGitFixture(({ repo, stubDir, logFile }) => {
      fs.writeFileSync(path.join(repo, "package.json"), '{"name":"fixture","version":"1.0.1"}\n');
      fs.writeFileSync(path.join(repo, "src", "lib", "feature.ts"), "export const ok = true;\n");

      const { result, lines } = runVerifyFastCli(repo, stubDir, logFile);
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);

      const vitestLines = lines.filter((line) => line.startsWith("vitest|"));
      expect(vitestLines).toHaveLength(1);
      expect(vitestLines[0]).toContain("related --run --passWithNoTests src/lib/feature.ts");
      expect(vitestLines[0]).not.toContain("package.json");
    });
  });

  it("supports --with-build and --strict-audit in scripts/check-quality.mjs while keeping defaults intact", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mergeone-check-quality-flags-"));
    const stubDir = path.join(temp, "bin");
    try {
      fs.mkdirSync(stubDir, { recursive: true });
      const logFile = setupToolStubs(stubDir);

      const runQuality = (flags: string[]) => {
        fs.writeFileSync(logFile, "");
        const res = spawnSync(process.execPath, [checkQualityScript, ...flags], {
          cwd: temp,
          encoding: "utf8",
          timeout: 25_000,
          env: {
            NODE_ENV: "test",
            PATH: `${stubDir}${path.delimiter}${process.env.PATH ?? ""}`,
            TEST_LOG: logFile,
          },
        });
        return {
          result: res,
          lines: fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean),
        };
      };

      const defaultRun = runQuality([]);
      expect(defaultRun.result.status, `${defaultRun.result.stdout}${defaultRun.result.stderr}`).toBe(0);
      expect(defaultRun.lines.some((line) => line.includes("run supabase:migrations:git-guard"))).toBe(true);
      expect(defaultRun.lines.some((line) => line.includes("run verify:production"))).toBe(false);
      expect(defaultRun.lines.find((line) => line.includes("run audit:dependencies"))).toContain("STRICT=|");

      const strictBuildRun = runQuality(["--with-build", "--strict-audit"]);
      expect(strictBuildRun.result.status, `${strictBuildRun.result.stdout}${strictBuildRun.result.stderr}`).toBe(0);
      const buildIndex = strictBuildRun.lines.findIndex((line) => line.includes("run verify:production"));
      expect(buildIndex).toBe(strictBuildRun.lines.length - 1);
      expect(strictBuildRun.lines.find((line) => line.includes("run audit:dependencies"))).toContain("STRICT=1|");
      expect(strictBuildRun.lines.find((line) => line.includes("run audit:signatures"))).toContain("FRESH=1");

      const badFlag = runQuality(["--not-a-flag"]);
      expect(badFlag.result.status).toBe(2);
      expect(badFlag.result.stderr).toContain("argument inconnu");
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it("forwards CLI flags from npm run verify:pr -- <flag> through to scripts/check-quality.mjs", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mergeone-verify-pr-forward-"));
    try {
      const rootPackage = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
        scripts: Record<string, string>;
      };
      fs.writeFileSync(
        path.join(temp, "package.json"),
        JSON.stringify({
          name: "verify-pr-forward-fixture",
          private: true,
          scripts: {
            "verify:pr": rootPackage.scripts["verify:pr"],
            "check:quality": `node ${JSON.stringify(checkQualityScript)}`,
          },
        }),
      );
      const result = spawnSync("npm", ["run", "verify:pr", "--", "--not-a-flag"], {
        cwd: temp,
        encoding: "utf8",
        timeout: 25_000,
        shell: process.platform === "win32",
      });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("check:quality : argument inconnu --not-a-flag");
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
