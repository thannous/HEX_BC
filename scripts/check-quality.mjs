#!/usr/bin/env node
// Local quality gate: `npm run check:quality`, so `npm run verify:pr` and the
// first half of `npm run check:release`.
//
// The checks run in parallel lanes, in order inside a lane. Every check
// always runs, whatever the others return: one pass shows every problem. The
// gate returns the first failing lane's code, with lint ahead of Army recipes.
//
// A green check prints one line; a red one prints its whole output. Pass
// --verbose to print every output, --with-build to also run verify:production,
// or --strict-audit to force live blocking dependency & fresh signature audits.
//
// On workstations with spare cores and memory, start both Vitest projects
// immediately and give the larger Node project more workers.
//
// Guarded by src/test/ci-guardrails.test.ts: every check exactly once, a red
// check never hidden by, nor hiding, another one.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { availableParallelism, loadavg, totalmem } from "node:os";
import { dirname, resolve as resolvePath } from "node:path";

const gib = 1024 ** 3;
const cores = availableParallelism();
// Reserve capacity for jsdom, ESLint and static checks. A Node worker can
// hold native parser allocations in addition to its V8 heap.
const nodeWorkers = Math.min(8, cores - 10, Math.floor((totalmem() - 12 * gib) / (1.5 * gib)));
// Other worktrees and builds share this host. Keep the regular lanes under
// sustained load, and on Windows where Node cannot report load averages.
const workstation = !process.env.CI && process.platform !== "win32" && nodeWorkers > 4 && loadavg()[0] < cores / 2;
const coldLint = workstation && !existsSync(".next/cache/eslint/.eslintcache");
const jsdomChecks = ["test:ci:jsdom", "test:critical-coverage"];

const LANES = [
  {
    name: "static",
    commands: [
      "supabase:migrations:git-guard",
      "audit:dependencies", "audit:signatures", "check:repository-hygiene", "check:database-types",
      "check:architecture", "check:conventions", "validate-openapi", ...(workstation ? [] : ["typecheck", "check:database-queries"]),
      "check:army-recipes",
    ],
  },
  { name: "lint", commands: ["lint", ...(workstation ? [] : jsdomChecks)] },
  ...(workstation ? [{ name: "types", commands: ["typecheck", "check:database-queries"] }, { name: "jsdom", commands: jsdomChecks }] : []),
  { name: "node", commands: ["test:ci:node"] },
];

const ALLOWED_ARGS = new Set(["--verbose", "--with-build", "--strict-audit"]);
const args = new Set(process.argv.slice(2));
const unknown = [...args].filter((arg) => !ALLOWED_ARGS.has(arg));
if (unknown.length) {
  console.error(`check:quality : argument inconnu ${unknown.join(" ")} (--verbose, --with-build, --strict-audit).`);
  process.exit(2);
}
const verbose = args.has("--verbose");
const withBuild = args.has("--with-build");
const strictAudit = args.has("--strict-audit");

const NEXT_CONFIG_PATTERN = /^next\.config\.(?:ts|mjs|js|cjs)$/u;

function resolveNextBin() {
  const pkgPath = resolvePath("node_modules/next/package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const rel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.next;
    if (!rel) return null;
    const resolved = resolvePath(dirname(pkgPath), rel);
    return existsSync(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

/**
 * Runs `next typegen` before `typecheck` when `src/app/**` or `next.config.*`
 * changed relative to `origin/main` and `.next/types` is absent (for example in
 * a fresh worktree). Generated route types are deterministic and remain
 * compatible with `scripts/typecheck-cache.mjs`.
 */
function needsRouteTypegen() {
  if (existsSync(resolvePath(".next/types"))) return false;
  if (!resolveNextBin()) return false;
  try {
    const git = (gitArgs) =>
      spawnSync("git", ["--no-replace-objects", ...gitArgs], {
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
    const base = git(["rev-parse", "--verify", "origin/main^{commit}"]);
    if (base.status !== 0 || !base.stdout.trim()) return false;
    const baseSha = base.stdout.trim();
    const mergeBaseResult = git(["merge-base", baseSha, "HEAD"]);
    const diffBase = mergeBaseResult.status === 0 && mergeBaseResult.stdout.trim() ? mergeBaseResult.stdout.trim() : baseSha;
    const diff = git(["diff", "--name-only", "-z", diffBase, "--"]);
    const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"]);
    const changed = [
      ...(diff.status === 0 ? diff.stdout.split("\0") : []),
      ...(untracked.status === 0 ? untracked.stdout.split("\0") : []),
    ]
      .filter(Boolean)
      .map((file) => file.replace(/\\/gu, "/"));
    return changed.some((file) => file.startsWith("src/app/") || NEXT_CONFIG_PATTERN.test(file));
  } catch {
    return false;
  }
}

const runRouteTypegen = needsRouteTypegen();

const running = new Set();
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const child of running) child.kill(signal);
    process.exit(130);
  });
}

/** Runs one npm script and resolves with its exit code, merged output and duration. */
function run(command) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const chunks = [];
    const env = { ...process.env };
    if (strictAudit) {
      env.DEPENDENCY_AUDIT_STRICT = "1";
      env.MERGEONE_AUDIT_SIGNATURES_FRESH = "1";
    }
    if (command === "test:ci:node") {
      env.MERGEONE_SEPARATE_CRITICAL_COVERAGE = "1";
      if (process.env.NODE_COMPILE_CACHE === undefined) {
        env.NODE_COMPILE_CACHE = resolvePath(".next/cache/verify-pr-node-compile");
      }
      if (workstation && !env.VITEST_MAX_WORKERS) {
        env.VITEST_MAX_WORKERS = String(nodeWorkers);
      }
    }
    // A populated content cache makes warmed lint runs quicker on one worker.
    const flags = coldLint && command === "lint" ? ["--", "--concurrency", "4"] : [];
    const child = spawn("npm", ["run", command, ...flags], { env, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
    running.add(child);
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    const done = (code, extra = "") => {
      running.delete(child);
      resolve({ command, code, output: `${Buffer.concat(chunks).toString("utf8")}${extra}`, seconds: (Date.now() - startedAt) / 1000 });
    };
    child.on("error", (error) => done(1, `${error.message}\n`));
    child.on("close", (code, signal) => done(code ?? 1, signal ? `Interrompu par ${signal}.\n` : ""));
  });
}

function runNextTypegen() {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const chunks = [];
    const nextBin = resolveNextBin();
    const child = spawn(process.execPath, [nextBin, "typegen"], {
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    running.add(child);
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    const done = (code, extra = "") => {
      running.delete(child);
      resolve({ command: "next typegen", code, output: `${Buffer.concat(chunks).toString("utf8")}${extra}`, seconds: (Date.now() - startedAt) / 1000 });
    };
    child.on("error", (error) => done(1, `${error.message}\n`));
    child.on("close", (code, signal) => done(code ?? 1, signal ? `Interrompu par ${signal}.\n` : ""));
  });
}

function logResult(laneName, result) {
  const status = result.code === 0 ? "ok" : `échec (code ${result.code})`;
  // Vitest's own count, kept on the line of a green suite: the figure a report quotes.
  const tests = /^\s*Tests\s+(.+)$/mu.exec(result.output)?.[1].trim();
  console.log(`check:quality [${laneName}] ${result.command} : ${status}, ${result.seconds.toFixed(1)} s${tests ? `, tests ${tests}` : ""}`);
  if (result.code !== 0 || verbose) process.stdout.write(result.output.endsWith("\n") || !result.output ? result.output : `${result.output}\n`);
}

async function runLane(lane) {
  const results = [];
  for (const command of lane.commands) {
    if (command === "typecheck" && runRouteTypegen) {
      const typegenResult = await runNextTypegen();
      results.push(typegenResult);
      logResult(lane.name, typegenResult);
    }
    const result = await run(command);
    results.push(result);
    logResult(lane.name, result);
  }
  return results;
}

const startedAt = Date.now();
const results = (await Promise.all(LANES.map(runLane))).flat();
if (withBuild) {
  results.push(...await runLane({ name: "build", commands: ["verify:production"] }));
}
const red = results.filter((result) => result.code !== 0);
const total = results.length;
const seconds = ((Date.now() - startedAt) / 1000).toFixed(0);
if (red.length === 0) {
  console.log(`check:quality : ${total} contrôles au vert en ${seconds} s.`);
} else {
  for (const result of red) console.log(`check:quality : échec : ${result.command} (code ${result.code})`);
  console.log(`check:quality : ${red.length} échec(s) sur ${total} contrôles, ${seconds} s.`);
  let failure = red[0];
  if (failure.command === "check:army-recipes") {
    failure = red.find((result) => result.command === "lint") ?? failure;
  }
  process.exitCode = failure.code;
}
