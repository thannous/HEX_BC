#!/usr/bin/env node
// Fast local inner-loop verification gate: `npm run verify:fast`.
//
// Runs four parallel lanes designed to give ~5-15 s feedback during coding:
//   - static : sub-second offline guards run concurrently
//   - types  : conditional `next typegen` (when `src/app/**` or `next.config.*`
//              changed vs base) followed by `npm run typecheck` (reusing the
//              TS7 verified-inputs receipt when compiler inputs are unchanged)
//              then the columns of every database query (~18 s)
//   - lint   : ESLint only on changed JS/TS/TSX/MJS/MTS/CJS/CTS/JSX files vs
//              base (committed, staged, unstaged, and untracked)
//   - tests  : `vitest run --changed <base> --passWithNoTests`
//
// Every check always runs regardless of failures in other lanes or checks so
// one pass shows every problem. A green check prints one line; a red check
// prints its full output. Pass `--verbose` for full output on all checks, or
// `--base <ref>` to override the diff base (defaults to `origin/main`).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

export const STATIC_COMMANDS = [
  "supabase:migrations:git-guard",
  "check:repository-hygiene",
  "check:database-types",
  "check:architecture",
  "check:conventions",
  "validate-openapi",
];

const DEFAULT_BASE_CANDIDATES = ["origin/main", "main", "@{upstream}"];
const LINT_EXTENSION_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx)$/u;
const NEXT_CONFIG_PATTERN = /^next\.config\.(?:ts|mjs|js|cjs)$/u;
const VITEST_GLOBAL_TRIGGER_PATTERN = /(?:^|\/)(?:package\.json|vitest(?:\.[^/]+)?\.config\.[^/]+|vite\.config\.[^/]+)$/u;
const ESLINT_BATCH_SIZE = 100;

export function parseArgs(argv) {
  let base = null;
  let verbose = false;
  const unknown = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--verbose") {
      verbose = true;
    } else if (arg === "--base") {
      const value = argv[index + 1];
      if (!value || value.startsWith("-")) {
        throw new Error("verify:fast : --base requiert une référence Git.");
      }
      base = value;
      index += 1;
    } else if (arg.startsWith("--base=")) {
      const value = arg.slice("--base=".length);
      if (!value) {
        throw new Error("verify:fast : --base requiert une référence Git.");
      }
      base = value;
    } else {
      unknown.push(arg);
    }
  }

  if (unknown.length > 0) {
    throw new Error(`verify:fast : argument inconnu ${unknown.join(" ")} (--base <ref>, --verbose).`);
  }

  return { base, verbose };
}

function defaultRunGit(cwd, args) {
  const result = spawnSync("git", ["--no-replace-objects", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function normalizeGitPath(filePath) {
  return filePath.replace(/\\/gu, "/");
}

function splitNullSeparated(text) {
  return text.split("\0").filter(Boolean).map(normalizeGitPath);
}

/** Hooks installed in Git's default folder. They stop running once `core.hooksPath` points elsewhere. */
function localHooks(cwd, runGit) {
  const folder = runGit(cwd, ["rev-parse", "--git-path", "hooks"]).stdout.trim();
  if (!folder) return [];
  try {
    return readdirSync(resolvePath(cwd, folder)).filter((name) => !name.endsWith(".sample"));
  } catch {
    return [];
  }
}

/**
 * A clone runs scripts/pre-push.mjs once `core.hooksPath` points at .githooks. The fast gate sets it where
 * nothing is configured, so nobody has to remember to; a path somebody chose, or hooks somebody installed
 * in the default folder, are left alone.
 */
export function enablePrePushHook(cwd, env = process.env, runGit = defaultRunGit, fileExists = existsSync) {
  if (env.CI || !fileExists(join(cwd, ".githooks", "pre-push"))) return "skipped";
  const current = runGit(cwd, ["config", "--get", "core.hooksPath"]).stdout.trim();
  if (current) return current === ".githooks" ? "enabled" : "foreign";
  if (localHooks(cwd, runGit).length > 0) return "local-hooks";
  return runGit(cwd, ["config", "core.hooksPath", ".githooks"]).status === 0 ? "enabled-now" : "skipped";
}

export function resolveBase(cwd, requestedBase, runGit = defaultRunGit) {
  const verifyCommit = (ref) => {
    const res = runGit(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]);
    return res.status === 0 ? res.stdout.trim() : null;
  };

  const resolveMergeBase = (baseCommit) => {
    const res = runGit(cwd, ["merge-base", baseCommit, "HEAD"]);
    return res.status === 0 && res.stdout.trim() ? res.stdout.trim() : baseCommit;
  };

  if (requestedBase !== null) {
    const baseCommit = verifyCommit(requestedBase);
    if (!baseCommit) {
      throw new Error(`verify:fast : référence de base introuvable (${requestedBase}).`);
    }
    return {
      mode: "base",
      ref: requestedBase,
      baseCommit,
      mergeBase: resolveMergeBase(baseCommit),
    };
  }

  for (const candidate of DEFAULT_BASE_CANDIDATES) {
    const baseCommit = verifyCommit(candidate);
    if (baseCommit) {
      return {
        mode: "base",
        ref: candidate,
        baseCommit,
        mergeBase: resolveMergeBase(baseCommit),
      };
    }
  }

  const headCommit = verifyCommit("HEAD");
  if (headCommit) {
    return {
      mode: "head-only",
      ref: "HEAD",
      baseCommit: null,
      mergeBase: null,
    };
  }

  return {
    mode: "none",
    ref: null,
    baseCommit: null,
    mergeBase: null,
  };
}

export function collectChangedFiles(cwd, baseInfo, runGit = defaultRunGit, fileExists = existsSync) {
  if (baseInfo.mode === "none") {
    return { allChanged: [], lintFiles: [] };
  }

  const diffTarget = baseInfo.mode === "base" ? baseInfo.mergeBase : "HEAD";
  const allDiff = runGit(cwd, ["diff", "--name-only", "-z", diffTarget, "--"]);
  const existingDiff = runGit(cwd, ["diff", "--name-only", "--diff-filter=ACMRT", "-z", diffTarget, "--"]);
  const untracked = runGit(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);

  const allSet = new Set([
    ...(allDiff.status === 0 ? splitNullSeparated(allDiff.stdout) : []),
    ...(untracked.status === 0 ? splitNullSeparated(untracked.stdout) : []),
  ]);

  const existingSet = new Set([
    ...(existingDiff.status === 0 ? splitNullSeparated(existingDiff.stdout) : []),
    ...(untracked.status === 0 ? splitNullSeparated(untracked.stdout) : []),
  ]);

  const allChanged = [...allSet].sort();
  const lintFiles = [...existingSet]
    .filter((file) => LINT_EXTENSION_PATTERN.test(file) && fileExists(resolvePath(cwd, file)))
    .sort();

  return { allChanged, lintFiles };
}

export function shouldRunNextTypegen(allChanged) {
  return allChanged.some((file) => file.startsWith("src/app/") || NEXT_CONFIG_PATTERN.test(file));
}

export function planVitestRun(cwd, baseInfo, allChanged, fileExists = existsSync) {
  if (baseInfo.mode === "none") {
    return { mode: "skip", command: "vitest --changed", reason: "aucune référence Git de base" };
  }
  if (allChanged.length === 0) {
    return { mode: "skip", command: "vitest --changed", reason: "aucun fichier modifié" };
  }

  const hasGlobalTrigger = allChanged.some((file) => VITEST_GLOBAL_TRIGGER_PATTERN.test(file));
  if (!hasGlobalTrigger) {
    return {
      mode: "run",
      command: "vitest --changed",
      args: baseInfo.mergeBase
        ? ["run", "--changed", baseInfo.mergeBase, "--passWithNoTests"]
        : ["run", "--changed", "--passWithNoTests"],
      detail: undefined,
    };
  }

  // Vitest's default forceRerunTriggers re-runs all 1,000+ test files whenever
  // package.json or vitest.config.* changes. Keep verify:fast focused on
  // files related to the remaining changed paths (verify:pr runs the full suite).
  const relatedTargets = allChanged.filter(
    (file) => !VITEST_GLOBAL_TRIGGER_PATTERN.test(file) && fileExists(resolvePath(cwd, file)),
  );
  if (relatedTargets.length === 0) {
    return {
      mode: "skip",
      command: "vitest --related",
      reason: "seul package.json/config Vitest modifié (verify:pr pour la suite complète)",
    };
  }
  return {
    mode: "run",
    command: "vitest --related",
    args: ["related", "--run", "--passWithNoTests", ...relatedTargets],
    detail: "hors déclencheurs globaux (verify:pr pour la suite complète)",
  };
}

function resolvePackageBin(cwd, packageName, binName = packageName) {
  const pkgPath = join(cwd, "node_modules", packageName, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const rel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.[binName];
    if (!rel) return null;
    const resolved = resolvePath(dirname(pkgPath), rel);
    return existsSync(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

function createCompileCacheEnv(cwd, baseEnv) {
  const env = { ...baseEnv };
  if (env.NODE_COMPILE_CACHE === undefined) {
    env.NODE_COMPILE_CACHE = resolvePath(cwd, ".next/cache/verify-pr-node-compile");
  }
  return env;
}

function spawnCheck({ lane, command, bin, args, cwd, env, running, detail }) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const chunks = [];
    const useShell = process.platform === "win32" && bin !== process.execPath;
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      shell: useShell,
    });
    running.add(child);
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    const finish = (code, extra = "") => {
      running.delete(child);
      resolve({
        lane,
        command,
        code,
        detail,
        skipped: false,
        output: `${Buffer.concat(chunks).toString("utf8")}${extra}`,
        seconds: (Date.now() - startedAt) / 1000,
      });
    };
    child.on("error", (error) => finish(1, `${error.message}\n`));
    child.on("close", (code, signal) => finish(code ?? 1, signal ? `Interrompu par ${signal}.\n` : ""));
  });
}

function reportResult(result, verbose) {
  if (result.skipped) {
    console.log(`verify:fast [${result.lane}] ${result.command} : ignoré (${result.reason}), ${result.seconds.toFixed(1)} s`);
    return;
  }
  const status = result.code === 0 ? "ok" : `échec (code ${result.code})`;
  const tests = /^\s*Tests\s+(.+)$/mu.exec(result.output)?.[1].trim();
  const extraParts = [];
  if (result.detail) extraParts.push(result.detail);
  if (tests) extraParts.push(`tests ${tests}`);
  const extra = extraParts.length > 0 ? `, ${extraParts.join(", ")}` : "";
  console.log(`verify:fast [${result.lane}] ${result.command} : ${status}, ${result.seconds.toFixed(1)} s${extra}`);
  if (result.code !== 0 || verbose) {
    process.stdout.write(result.output.endsWith("\n") || !result.output ? result.output : `${result.output}\n`);
  }
}

export async function runVerifyFast(argv = process.argv.slice(2), options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const baseEnv = options.env ?? process.env;
  const { base, verbose } = parseArgs(argv);
  const hook = enablePrePushHook(cwd, baseEnv);
  if (hook === "enabled-now") console.log("verify:fast · crochet pre-push activé pour ce clone (core.hooksPath = .githooks)");
  if (hook === "foreign") console.log("verify:fast · core.hooksPath pointe ailleurs que .githooks : le crochet pre-push du dépôt ne tourne pas");
  if (hook === "local-hooks") {
    console.log(
      "verify:fast · ce clone a ses propres crochets Git : core.hooksPath reste inchangé et le crochet pre-push du dépôt ne tourne pas. " +
        "Appelez .githooks/pre-push depuis le vôtre, ou remplacez-les par `git config core.hooksPath .githooks`.",
    );
  }
  const baseInfo = resolveBase(cwd, base);
  const { allChanged, lintFiles } = collectChangedFiles(cwd, baseInfo);
  const needsNextTypegen = shouldRunNextTypegen(allChanged);

  const running = new Set();
  const onSignal = (signal) => {
    for (const child of running) child.kill(signal);
    process.exit(130);
  };
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, onSignal);

  const compileCacheEnv = createCompileCacheEnv(cwd, baseEnv);

  const runNpmScript = (lane, command, extraEnv = {}) =>
    spawnCheck({
      lane,
      command,
      bin: "npm",
      args: ["run", command],
      cwd,
      env: { ...compileCacheEnv, ...extraEnv },
      running,
    });

  const runStaticLane = async () => {
    const staticResults = await Promise.all(
      STATIC_COMMANDS.map(async (command) => {
        const extraEnv =
          command === "supabase:migrations:git-guard" &&
          baseInfo.baseCommit &&
          baseEnv.MIGRATION_BASE_SHA === undefined
            ? { MIGRATION_BASE_SHA: baseInfo.baseCommit }
            : {};
        const result = await runNpmScript("static", command, extraEnv);
        reportResult(result, verbose);
        return result;
      }),
    );
    return staticResults;
  };

  const runTypesLane = async () => {
    const laneResults = [];
    if (needsNextTypegen) {
      const nextBin = resolvePackageBin(cwd, "next");
      const typegenResult = await spawnCheck({
        lane: "types",
        command: "next typegen",
        bin: nextBin ? process.execPath : "next",
        args: nextBin ? [nextBin, "typegen"] : ["typegen"],
        cwd,
        env: compileCacheEnv,
        running,
      });
      reportResult(typegenResult, verbose);
      laneResults.push(typegenResult);
    }
    // One after the other: together with the tests they need more memory than a CI runner has.
    for (const command of ["typecheck", "check:database-queries"]) {
      const result = await runNpmScript("types", command);
      reportResult(result, verbose);
      laneResults.push(result);
    }
    return laneResults;
  };

  const runLintLane = async () => {
    if (lintFiles.length === 0) {
      const skipped = {
        lane: "lint",
        command: "lint",
        code: 0,
        skipped: true,
        reason: "aucun fichier JS/TS modifié",
        output: "",
        seconds: 0,
      };
      reportResult(skipped, verbose);
      return [skipped];
    }

    const eslintBin = resolvePackageBin(cwd, "eslint");
    const startedAt = Date.now();
    const outputs = [];
    let code = 0;

    for (let offset = 0; offset < lintFiles.length; offset += ESLINT_BATCH_SIZE) {
      const batch = lintFiles.slice(offset, offset + ESLINT_BATCH_SIZE);
      const eslintArgs = [
        "--max-warnings=0",
        "--no-warn-ignored",
        "--cache",
        "--cache-strategy",
        "content",
        "--cache-location",
        ".next/cache/eslint/.eslintcache-fast",
        "--",
        ...batch,
      ];
      const batchResult = await spawnCheck({
        lane: "lint",
        command: "lint",
        bin: eslintBin ? process.execPath : "eslint",
        args: eslintBin ? [eslintBin, ...eslintArgs] : eslintArgs,
        cwd,
        env: compileCacheEnv,
        running,
      });
      if (batchResult.output) outputs.push(batchResult.output);
      if (batchResult.code !== 0 && code === 0) code = batchResult.code;
    }

    const result = {
      lane: "lint",
      command: "lint",
      code,
      skipped: false,
      detail: `${lintFiles.length} fichier${lintFiles.length > 1 ? "s" : ""}`,
      output: outputs.join(""),
      seconds: (Date.now() - startedAt) / 1000,
    };
    reportResult(result, verbose);
    return [result];
  };

  const runTestsLane = async () => {
    const plan = planVitestRun(cwd, baseInfo, allChanged);
    if (plan.mode === "skip") {
      const skipped = {
        lane: "tests",
        command: plan.command,
        code: 0,
        skipped: true,
        reason: plan.reason,
        output: "",
        seconds: 0,
      };
      reportResult(skipped, verbose);
      return [skipped];
    }

    const vitestBin = resolvePackageBin(cwd, "vitest");
    const result = await spawnCheck({
      lane: "tests",
      command: plan.command,
      bin: vitestBin ? process.execPath : "vitest",
      args: vitestBin ? [vitestBin, ...plan.args] : plan.args,
      cwd,
      env: compileCacheEnv,
      running,
      detail: plan.detail,
    });
    reportResult(result, verbose);
    return [result];
  };

  const startedAt = Date.now();
  try {
    const results = (await Promise.all([
      runStaticLane(),
      runTypesLane(),
      runLintLane(),
      runTestsLane(),
    ])).flat();

    const red = results.filter((result) => result.code !== 0);
    const total = results.length;
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);

    if (red.length === 0) {
      console.log(`verify:fast : ${total} contrôles au vert en ${seconds} s.`);
      return 0;
    }

    for (const result of red) {
      console.log(`verify:fast : échec : ${result.command} (code ${result.code})`);
    }
    console.log(`verify:fast : ${red.length} échec(s) sur ${total} contrôles, ${seconds} s.`);
    return red[0].code;
  } finally {
    for (const signal of ["SIGINT", "SIGTERM"]) process.off(signal, onSignal);
  }
}

const isDirectExecution = process.argv[1] && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  try {
    process.exitCode = await runVerifyFast(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
