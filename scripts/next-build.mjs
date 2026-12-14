// Shared launcher for production `next build` via npm run build:compile
// (local builds, Vercel and the Quality Gate). It runs `next build <args>` with
// the current Node, without a shell, from the repository root, so the command
// is the same on Windows, macOS, Linux, CI and Vercel. Ordinary local builds
// check the generated routes with the project's native compiler after Next
// finishes. Other launchers keep their own build and typecheck contracts.
//
// The build starts as soon as this file runs. Other scripts import the helpers
// from next-build-env.mjs, never this file.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isLocalProductionBuild, NEXT_BUILD_HEAP_MB, oldSpaceLimitMib, shouldUseNativeBuildCheck, withNextBuildHeap } from "./next-build-env.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const relayedSignals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"];
const args = process.argv.slice(2);
const nextCli = createRequire(import.meta.url).resolve("next/dist/bin/next");

// An opt-in in .env.production.local can select a different output directory
// or tsconfig. Check the same settings Next will see, then leave both children
// their original environment. Next loads its own files at build time.
let nativeCheck = false;
if (shouldUseNativeBuildCheck(process.env, args)) {
  const { loadEnvConfig, resetEnv } = createRequire(import.meta.url)("@next/env");
  try {
    nativeCheck = shouldUseNativeBuildCheck(loadEnvConfig(repositoryRoot).combinedEnv, args);
  } finally {
    resetEnv();
  }
}

const callerLimit = oldSpaceLimitMib(process.env.NODE_OPTIONS);
const environment = withNextBuildHeap(process.env);
if (callerLimit !== undefined && !(callerLimit >= NEXT_BUILD_HEAP_MB)) {
  console.warn(`[next-build] raised NODE_OPTIONS heap from ${Math.floor(callerLimit)} to ${NEXT_BUILD_HEAP_MB} MiB`);
}
const limit = environment.NODE_OPTIONS.split(" ").filter((word) => /^"?--max[-_]old[-_]space[-_]size/u.test(word));
console.log(`[next-build] next build ${args.join(" ")} with NODE_OPTIONS ${limit.join(" ")}`.replace(/\s+/gu, " "));

// A local build takes one of the user's native places (CI, Vercel and --help
// never do; docs/testing/tester-army-local-development.md). Only a full house
// stops it; a guard that cannot load lets the build run.
let place;
if (isLocalProductionBuild(process.env, args)) {
  try {
    const { acquireBuildPlace } = await import("../src/test/native-stack-guard.ts");
    place = await acquireBuildPlace(process.env, args);
  } catch (error) {
    if (error?.name === "NativeStackLimitError") {
      console.error(`[next-build] ${error.message}`);
      // A wait cancelled by Ctrl+C or SIGTERM ends by that signal, like a build would.
      // The exit right after keeps the build from starting if delivery lags.
      if (error.signal && process.platform !== "win32") process.kill(process.pid, error.signal);
      process.exit(error.signal ? 128 + (os.constants.signals[error.signal] ?? 0) : 1);
    }
    console.warn(`[next-build] native place not reserved (${error?.message ?? error}); building anyway`);
  }
}

// Next releases its own lock on exit. A second build in this checkout can
// replace the output while our compiler is reading it. Never approve that race.
function generatedOutput() {
  const dist = path.join(repositoryRoot, ".next");
  const validator = path.join(dist, "types", "validator.ts");
  if (!existsSync(validator)) throw new Error("Next.js did not generate the route validator.");
  return [path.join(dist, "BUILD_ID"), validator].map((file) => {
    const { dev, ino, ctimeNs, size } = statSync(file, { bigint: true });
    return `${dev}:${ino}:${ctimeNs}:${size}`;
  }).join("/");
}

async function runNode(argv, env, compiler = false) {
  // The compiler wrapper starts a native executable. Give this step its own
  // POSIX process group so cancellation reaches it even during a blocking call.
  const detached = compiler && process.platform !== "win32";
  const child = spawn(process.execPath, argv, { cwd: repositoryRoot, env, stdio: "inherit", detached });
  function relay(signal) {
    // Windows shares the console and already delivers Ctrl+C to the child.
    if (process.platform === "win32" || !child.pid) return;
    if (!detached) return child.kill(signal);
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  for (const signal of relayedSignals) process.on(signal, relay);
  try {
    return await once(child, "exit");
  } finally {
    for (const signal of relayedSignals) process.off(signal, relay);
  }
}

let result;
try {
  if (nativeCheck) environment.MERGEONE_SKIP_BUILD_TYPECHECK = "1";
  result = await runNode([nextCli, "build", ...args], environment);
  if (nativeCheck && result[0] === 0 && !result[1]) {
    const compiled = generatedOutput();
    console.log("[next-build] Checking generated routes and project types with TypeScript native.");
    result = await runNode(["scripts/typecheck.mjs", "--next-build"], process.env, true);
    if (result[0] === 0 && compiled !== generatedOutput()) {
      throw new Error("The generated Next.js output changed during type checking. Run the build again.");
    }
  }
} catch (error) {
  console.error(`[next-build] ${error.message}`);
  result = [1, null];
} finally {
  place?.release();
}
const [code, signal] = result;
process.exitCode = signal ? 128 + (os.constants.signals[signal] ?? 0) : code ?? 1;
if (process.platform !== "win32" && relayedSignals.includes(signal)) process.kill(process.pid, signal);
