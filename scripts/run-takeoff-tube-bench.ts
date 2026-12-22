import { execFileSync, fork } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

import { assertOwnCode } from "../src/lib/takeoff/bench/args";
import { formatTubeComparison, formatTubeReport, parsePreviousTubeReport, type TubeReport } from "../src/lib/takeoff/bench/tube-report";
import { loadTubeTruth, readTubeSheet, tubeSheetIds, type TubeSheet } from "../src/lib/takeoff/bench/tube-run";
import { sumTubeSummaries } from "../src/lib/takeoff/bench/tube-score";
import { VECTOR_READING_VERSION } from "../src/lib/takeoff/vectors/pipeline";

// `npm run takeoff:bench:tubes -- --dataset <dir>`: reads each sheet of a private dataset (raw/<id>.pdf) as the product
// does, without a model, and compares its tubes with those of its reference (truth/tubes/<id>.json, described by
// TubeTruthFileSchema in src/lib/takeoff/bench/schemas.ts). `--out` keeps a dated JSON report, `--compare` shows the
// gain or loss of each sheet against an older one. Both hold real quantities: keep them out of the repository.
// Sheets are read in processes of their own, PROCESSES at a time.

const USAGE = "Usage: npm run takeoff:bench:tubes -- --dataset <directory> [--plan <id>] [--out <directory>] [--compare <report.json>]";
const SCRIPT_ROOT = path.resolve(import.meta.dirname, "..");
const PROCESSES = 3;
/** First argument of the processes that read one sheet: this script again, with the dataset and the sheet. */
const READ_SHEET = "read-sheet";

function readInProcess(dataset: string, id: string, signal: AbortSignal) {
  return new Promise<TubeSheet>((resolve, reject) => {
    const child = fork(import.meta.filename, [READ_SHEET, dataset, id], { signal });
    let sheet: TubeSheet | null = null;
    child.once("message", (message) => { sheet = message as TubeSheet; });
    child.once("error", reject);
    child.once("close", () => (sheet ? resolve(sheet) : reject(new Error(`${id} could not be read.`))));
  });
}

async function readSheets(dataset: string, ids: readonly string[]) {
  const sheets = new Map<string, TubeSheet>();
  const queue = [...ids];
  const abort = new AbortController();
  try {
    await Promise.all(Array.from({ length: PROCESSES }, async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) sheets.set(id, await readInProcess(dataset, id, abort.signal));
    }));
  } catch (error) {
    abort.abort();
    throw error;
  }
  return ids.map((id) => sheets.get(id) as TubeSheet);
}

async function main() {
  const { values } = parseArgs({ options: {
    dataset: { type: "string" }, plan: { type: "string" }, out: { type: "string" }, compare: { type: "string" },
  } });
  if (!values.dataset) throw new Error(USAGE);
  assertOwnCode(SCRIPT_ROOT);
  const dataset = path.resolve(values.dataset);
  const previous = values.compare ? parsePreviousTubeReport(await readFile(values.compare, "utf8")) : null;
  const ids = values.plan ? [values.plan] : await tubeSheetIds(dataset);
  // A reference that does not parse stops the run before any sheet is read.
  for (const id of ids) await loadTubeTruth(dataset, id);

  const sheets = await readSheets(dataset, ids);
  const report: TubeReport = {
    schema_version: 1,
    created_at: new Date().toISOString(),
    revision: execFileSync("git", ["-C", SCRIPT_ROOT, "describe", "--always", "--dirty", "--exclude", "*"], { encoding: "utf8" }).trim(),
    reading_version: VECTOR_READING_VERSION,
    total: sumTubeSummaries(sheets.map((sheet) => sheet.summary)),
    sheets,
  };
  console.log(formatTubeReport(report));
  if (previous) console.log(`\n${formatTubeComparison(report, previous)}`);
  if (values.out) {
    await mkdir(values.out, { recursive: true });
    const file = path.join(values.out, `tubes-${report.created_at.slice(0, 19).replaceAll(":", "-")}.json`);
    await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\nRapport : ${file}`);
  }
}

async function readOne([dataset, id]: readonly string[]) {
  const sheet = await readTubeSheet(dataset, id);
  process.send?.(sheet, () => process.disconnect?.());
}

const run = process.argv[2] === READ_SHEET ? readOne(process.argv.slice(3)) : main();
run.catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
