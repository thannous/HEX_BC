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
const extraArgs = process.argv.slice(2);
const env = { GOMAXPROCS: String(Math.min(availableParallelism(), 4)), ...process.env };
const allowProof = !env.CI || env.MERGEONE_TYPECHECK_CI === "1";
if (extraArgs.length === 0 && allowProof && !env.NODE_OPTIONS && !env.NODE_PATH) {
  const { typecheckWithCache } = await import("./typecheck-cache.mjs");
  const cached = await typecheckWithCache({ tsc, manifest, env });
  if (cached !== null) process.exit(cached);
}
const args = [tsc, "-p", "tsconfig.json", "--noEmit", ...extraArgs, "--incremental", "false"];
const result = spawnSync(process.execPath, args, { stdio: "inherit", env });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
