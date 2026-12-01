import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

import { BENCH_USAGE, BenchRefusal, BenchUsageError, parseBenchArgs, parseBenchOwner } from "../src/lib/takeoff/bench/args";

const SCRIPT_ROOT = path.resolve(import.meta.dirname, "..");
const REPORT_FILES = ["report.json", "report.md"] as const;

function assertOwnCode() {
  const expected = path.join(SCRIPT_ROOT, "tsconfig.json");
  const effective = path.resolve(process.env.TSX_TSCONFIG_PATH ?? path.join(process.cwd(), "tsconfig.json"));
  if (effective !== expected) {
    throw new BenchRefusal(`@/ would resolve to another checkout (${path.dirname(effective)}): set TSX_TSCONFIG_PATH=${expected}.`);
  }
}

async function assertOutput(out: string) {
  const stats = await stat(out).catch(() => null);
  if (!stats?.isDirectory()) throw new BenchRefusal(`--out ${out} is not a directory (storage-guard begin creates the run_path).`);
  for (const file of REPORT_FILES) {
    if (await stat(path.join(out, file)).catch(() => null)) throw new BenchRefusal(`${path.join(out, file)} already exists: use a new run.`);
  }
}

async function main() {
  if (process.env.CI !== undefined || process.env.VERCEL !== undefined) {
    throw new BenchRefusal("takeoff:bench refuses to start with CI or VERCEL set: it reads private plans through a local ChatGPT profile.");
  }
  const args = parseBenchArgs(process.argv.slice(2));
  const command = args.pipeline === "vector"
    ? { pipeline: args.pipeline, args, owner: args.maxDecisionsTokens === null && !args.visionReview && args.groupModel !== "local"
      ? null : parseBenchOwner(process.env.TAKEOFF_BENCH_CHATGPT_OWNER) }
    : { pipeline: args.pipeline, args, owner: parseBenchOwner(process.env.TAKEOFF_BENCH_CHATGPT_OWNER) };
  assertOwnCode();
  await assertOutput(args.out);

  // Load the engine after launch validation through the CLI's tsx require hook.
  const load = createRequire(import.meta.url);
  const { runProviderBench }: typeof import("./takeoff-provider-benchmark-runtime") = load("./takeoff-provider-benchmark-runtime.ts");
  await runProviderBench(command);
}

void main().catch((error: unknown) => {
  if (error instanceof BenchUsageError) console.error(`${error.message}\n${BENCH_USAGE}`);
  else if (error instanceof BenchRefusal) console.error(error.message);
  else console.error(`takeoff:bench crashed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});
