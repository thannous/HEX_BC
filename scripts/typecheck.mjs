// TypeScript 7 runs the CLI. The separate `typescript` dependency still
// exposes the JavaScript API used by ESLint, OpenAPI and the test guards.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import path from "node:path";

const manifest = createRequire(import.meta.url).resolve("typescript-native/package.json");
const tsc = path.join(path.dirname(manifest), "lib", "tsc.js");
// TypeScript 7.0 can miss diagnostics when incremental state survives a
// global declaration change (microsoft/TypeScript#64809).
const nextBuild = process.argv.length === 3 && process.argv[2] === "--next-build";
// The standard local check benefits from two checkers on larger machines.
// Keep the original scheduler for smaller hosts, CI and caller overrides.
const capacity = availableParallelism();
const tuneLocal = process.argv.length === 2 && capacity >= 6 &&
  !process.env.CI && !process.env.VERCEL && !process.env.MERGEONE_TYPECHECK_CI && !process.env.GOMAXPROCS;
// Same emit flags as Next's production check. One checker keeps the cold
// build under its memory budget. Parsing and binding can still run in parallel.
const extraArgs = nextBuild
  ? ["--declarationMap", "false", "--emitDeclarationOnly", "false", "--checkers", "1"]
  : tuneLocal ? ["--checkers", "2"] : process.argv.slice(2);
const env = { GOMAXPROCS: String(Math.min(capacity, 4)), ...process.env };
if (tuneLocal) env.GOMAXPROCS = "6";
const allowProof = !env.CI || env.MERGEONE_TYPECHECK_CI === "1";
if ((nextBuild || process.argv.length === 2) && allowProof && !env.NODE_OPTIONS && !env.NODE_PATH) {
  const { typecheckWithCache } = await import("./typecheck-cache.mjs");
  const cached = await typecheckWithCache({ tsc, manifest, env, extraArgs, nextBuild });
  if (cached !== null) process.exit(cached);
}
const args = [tsc, "-p", "tsconfig.json", "--noEmit", ...extraArgs, "--incremental", "false"];
const result = spawnSync(process.execPath, args, { stdio: "inherit", env });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
