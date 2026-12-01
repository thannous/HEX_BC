#!/usr/bin/env node
// Local quality gate: `npm run check:quality`, so `npm run verify:pr` and the
// first half of `npm run check:release`.
//
// The checks run in parallel lanes, in order inside a lane. Every check
// always runs, whatever the others return: one pass shows every problem. The
// gate returns the first failing lane's code, with lint ahead of Army recipes.
//
// A green check prints one line; a red one prints its whole output. Pass
// --verbose to print every output.
//
// On workstations with spare cores and memory, start both Vitest projects
// immediately and give the larger Node project more workers.
//
// Guarded by src/test/ci-guardrails.test.ts: every check exactly once, a red
// check never hidden by, nor hiding, another one.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { availableParallelism, loadavg, totalmem } from "node:os";
import { resolve as resolvePath } from "node:path";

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
      "audit:dependencies", "audit:signatures", "check:repository-hygiene", "check:database-types",
      "check:architecture", "validate-openapi", ...(workstation ? [] : ["typecheck"]),
      "check:army-recipes",
    ],
  },
  { name: "lint", commands: ["lint", ...(workstation ? [] : jsdomChecks)] },
  ...(workstation ? [{ name: "types", commands: ["typecheck"] }, { name: "jsdom", commands: jsdomChecks }] : []),
  { name: "node", commands: ["test:ci:node"] },
];

const args = new Set(process.argv.slice(2));
const unknown = [...args].filter((arg) => arg !== "--verbose");
if (unknown.length) {
  console.error(`check:quality : argument inconnu ${unknown.join(" ")} (--verbose).`);
  process.exit(2);
}
const verbose = args.has("--verbose");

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
    if (command === "test:ci:node") {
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

async function runLane(lane) {
  const results = [];
  for (const command of lane.commands) {
    const result = await run(command);
    results.push(result);
    const status = result.code === 0 ? "ok" : `échec (code ${result.code})`;
    // Vitest's own count, kept on the line of a green suite: the figure a report quotes.
    const tests = /^\s*Tests\s+(.+)$/mu.exec(result.output)?.[1].trim();
    console.log(`check:quality [${lane.name}] ${command} : ${status}, ${result.seconds.toFixed(1)} s${tests ? `, tests ${tests}` : ""}`);
    if (result.code !== 0 || verbose) process.stdout.write(result.output.endsWith("\n") || !result.output ? result.output : `${result.output}\n`);
  }
  return results;
}

const startedAt = Date.now();
const results = (await Promise.all(LANES.map(runLane))).flat();
const red = results.filter((result) => result.code !== 0);
const total = LANES.reduce((count, lane) => count + lane.commands.length, 0);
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
