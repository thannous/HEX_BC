import path from "node:path";

import { FICTIONAL_PLANS_DIRECTORY, FICTIONAL_PLANS_SEED, writeFictionalPlans } from "../src/lib/takeoff/bench/fictional-plans/dataset";

// `npm run takeoff:fictional-plans -- [--out <directory>] [--seed <n>]`: writes the fictional plumbing set of the
// takeoff bench (TI-747). Without option, it rewrites the development set of the repository with its own seed.
// Exit 0 when the set is written, 2 on a usage error, 1 on any other error.

const USAGE = "Usage: npm run takeoff:fictional-plans -- [--out <directory>] [--seed <whole number>]";

function usageError(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}

function parseArgs(args: readonly string[]) {
  let out = path.resolve(import.meta.dirname, "..", FICTIONAL_PLANS_DIRECTORY);
  let seed = FICTIONAL_PLANS_SEED;
  for (let index = 0; index < args.length; index += 1) {
    const [name, inline] = args[index].split("=", 2);
    if (name !== "--out" && name !== "--seed") usageError(`Unknown argument: ${args[index]}`);
    const value = inline ?? args[index += 1];
    if (!value || value.startsWith("--")) usageError(`${name} needs a value.`);
    if (name === "--out") out = path.resolve(value);
    else if (/^\d{1,7}$/.test(value)) seed = Number(value);
    else usageError("--seed is a whole number.");
  }
  return { out, seed };
}

async function main() {
  const { out, seed } = parseArgs(process.argv.slice(2));
  const plans = await writeFictionalPlans(out, seed);
  for (const entry of plans.control.cases) {
    console.log(`${entry.document}  ${entry.case}: ${entry.lengths.map((length) => `${length.network} ${length.dn} ${length.length_m} m`).join(", ")}`);
  }
  console.log(`${plans.control.cases.length} sheets (seed ${seed}) written to ${out}.`);
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
