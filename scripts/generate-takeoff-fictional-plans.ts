import path from "node:path";

import { FICTIONAL_PLANS_DIRECTORY, FICTIONAL_PLANS_SEED, writeFictionalPlans } from "../src/lib/takeoff/bench/fictional-plans/dataset";

// `npm run takeoff:fictional-plans -- [--out <directory>] [--seed <n>]`: writes the fictional plumbing set of the
// takeoff bench (TI-747). Without option, it rewrites the development set of the repository with its own seed.
// Another seed is a held-out draw: it needs --out, a directory outside this checkout, so that it never lands in the
// public repository. Exit 0 when the set is written, 2 on a usage error, 1 on any other error.

const USAGE = "Usage: npm run takeoff:fictional-plans -- [--out <directory>] [--seed <whole number> --out <directory outside the repository>]";
const REPOSITORY = path.resolve(import.meta.dirname, "..");

function usageError(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}

function parseArgs(args: readonly string[]) {
  let out: string | null = null;
  let seed = FICTIONAL_PLANS_SEED;
  for (let index = 0; index < args.length; index += 1) {
    const equals = args[index].indexOf("=");
    const name = equals < 0 ? args[index] : args[index].slice(0, equals);
    if (name !== "--out" && name !== "--seed") usageError(`Unknown argument: ${args[index]}`);
    const value = equals < 0 ? args[index += 1] : args[index].slice(equals + 1);
    if (!value || value.startsWith("--")) usageError(`${name} needs a value.`);
    if (name === "--out") out = path.resolve(value);
    else if (/^\d{1,7}$/.test(value)) seed = Number(value);
    else usageError("--seed is a whole number.");
  }
  if (seed !== FICTIONAL_PLANS_SEED) {
    if (out === null) usageError(`--seed ${seed} draws a held-out set: give its --out, outside the repository.`);
    const inside = path.relative(REPOSITORY, out);
    if (inside === "" || (inside !== ".." && !inside.startsWith(`..${path.sep}`) && !path.isAbsolute(inside))) {
      usageError(`--out ${out} is inside the repository: a held-out draw is written outside it.`);
    }
  }
  return { out: out ?? path.join(REPOSITORY, FICTIONAL_PLANS_DIRECTORY), seed };
}

async function main() {
  const { out, seed } = parseArgs(process.argv.slice(2));
  const plans = await writeFictionalPlans(out, seed);
  for (const entry of plans.control.cases) {
    console.log(`${entry.document}  ${entry.case}: ${entry.lengths.map((length) => `${length.network} ${length.dn} ${length.length_m} m`).join(", ")}`);
  }
  console.log(`${plans.control.cases.length} sheets (seed ${seed}) written to ${out}.`);
  const witness = plans.control.overview_detail;
  if (witness) {
    console.log(`TI-699 cross-plan witness (${witness.sheets.overview}, ${witness.sheets.detail}) with shared truth in ${witness.truth}.`);
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
