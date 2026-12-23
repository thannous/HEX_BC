import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { assertOwnCode } from "../src/lib/takeoff/bench/args";
import { FAULTS, fakeReading } from "../src/lib/takeoff/bench/objects/fake";
import { writeFictionalObjectSheet } from "../src/lib/takeoff/bench/fictional-plans/object-sheet";
import { formatFaults, formatObjectComparison, formatObjectReport, parsePreviousObjectReport, reportOf, scoreFault, scoreReading } from "../src/lib/takeoff/bench/objects/report";
import { displayedPage, emptyReading, loadObjectReadings, loadObjectTruth, objectSheetIds, prepareSheet } from "../src/lib/takeoff/bench/objects/run";

// `npm run takeoff:bench:objects`: the objects an image model reads on a sheet, against their places. Three modes, none
// of which can send anything or spend:
// --prepare <folder>  writes the pictures, the exact requests and the estimate of each sheet;
// --answers <file>    scores answers: a reading.json filled in by whoever sent the requests, or a folder of them;
// --fake              answers from the reference, with one fault at a time, and checks what each costs.
//                     On a real sheet a gap is not always an error: two real valves on either side of a border are asked.
// The dataset is the private folder of takeoff:bench:tubes (raw/<id>.pdf, truth/objects/<id>.json); without it, the
// fictional sheet. Everything written holds the plan or its quantities: keep it out of the repository.

const USAGE = "Usage: npm run takeoff:bench:objects -- [--dataset <directory>] [--plan <id>] "
  + "(--prepare <directory> [--book-last] | --answers <reading.json or directory> [--out <directory>] [--compare <report.json>] | --fake)";
const SCRIPT_ROOT = path.resolve(import.meta.dirname, "..");
const git = (...args: string[]) => execFileSync("git", ["-C", SCRIPT_ROOT, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const usd = (nano: number) => `${(nano / 1e9).toFixed(2).replace(".", ",")} $`;

/** The repository is public: what is written there must be ignored by Git. */
function assertPrivate(folder: string) {
  const inside = path.relative(SCRIPT_ROOT, path.resolve(folder));
  if (inside.startsWith("..") || path.isAbsolute(inside)) return;
  try {
    git("check-ignore", "-q", path.join(inside, "x"));
  } catch {
    throw new Error(`${folder} is in the public repository: give a folder outside it.`);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    dataset: { type: "string" }, plan: { type: "string" }, prepare: { type: "string" }, "book-last": { type: "boolean" },
    answers: { type: "string" }, out: { type: "string" }, compare: { type: "string" }, fake: { type: "boolean" },
  } });
  if ([values.prepare, values.answers, values.fake].filter((mode) => mode !== undefined).length !== 1) throw new Error(USAGE);
  assertOwnCode(SCRIPT_ROOT);
  for (const folder of [values.prepare, values.out]) if (folder) assertPrivate(folder);

  const fiction = values.dataset ? null : await mkdtemp(path.join(tmpdir(), "object-bench-"));
  try {
    if (fiction) await writeFictionalObjectSheet(fiction);
    const dataset = path.resolve(fiction ?? values.dataset!);
    const ids = values.plan ? [values.plan] : await objectSheetIds(dataset);
    // A reference that does not parse stops the run before any sheet is drawn.
    const truths = new Map(await Promise.all(ids.map(async (id) => [id, await loadObjectTruth(dataset, id)] as const)));

    if (values.prepare) {
      for (const id of ids) {
        const { file, estimate, examples, folder, renderSeconds } = await prepareSheet(dataset, id, path.resolve(values.prepare), { bookLast: values["book-last"] });
        const count = (state: string) => file.tiles.filter((tile) => tile.state === state).length;
        console.log(`${id} : ${estimate.zones} zones à envoyer sur ${file.tiles.length} (${count("blank")} sans trait, ${count("masked")} masquées, ${count("image_missing")} sans leur image), `
          + `${examples} exemples, images faites en ${Math.round(renderSeconds)} s.\n`
          + `  Coût prévu ${usd(estimate.expectedNanoUsd)}, sans cache ${usd(estimate.withoutCacheNanoUsd)}. Plafond conseillé ${usd(estimate.ceilingNanoUsd)}, dont ${usd(estimate.boundPerCallNanoUsd)} retenus par appel.\n`
          + `  Rien n’a été envoyé. Dossier : ${folder}`);
      }
      return;
    }

    if (values.fake) {
      let wrong = 0;
      for (const id of ids) {
        const { truth, sha256 } = truths.get(id)!;
        const { file: empty } = emptyReading(truth, await displayedPage(await readFile(path.join(dataset, "raw", `${id}.pdf`)), truth.page));
        const perfect = scoreReading(truth, sha256, (await fakeReading(truth, empty, FAULTS[0]))!.file);
        const rows = await Promise.all(FAULTS.map(async (fault) => {
          const faked = await fakeReading(truth, empty, fault);
          return faked && scoreFault(fault, scoreReading(truth, sha256, faked.file), faked.expected, fault === FAULTS[0] ? null : perfect);
        }));
        const scored = rows.filter((row) => row !== null);
        console.log(formatFaults(id, scored));
        wrong += scored.filter((row) => row.gaps.length > 0).length;
      }
      if (wrong > 0) throw new Error(`${wrong} faults did not cost what they must.`);
      return;
    }

    const previous = values.compare ? parsePreviousObjectReport(await readFile(values.compare, "utf8")) : null;
    const readings = (await loadObjectReadings(path.resolve(values.answers!))).filter((reading) => !values.plan || reading.document === values.plan);
    const report = reportOf(readings.map((reading) => {
      const reference = truths.get(reading.document);
      if (!reference) throw new Error(`No reference for ${reading.document} in truth/objects.`);
      return scoreReading(reference.truth, reference.sha256, reading);
    }), git("describe", "--always", "--dirty", "--exclude", "*"));
    console.log(formatObjectReport(report));
    if (previous) console.log(`\n${formatObjectComparison(report, previous)}`);
    if (values.out) {
      await mkdir(values.out, { recursive: true });
      const file = path.join(values.out, `objets-${report.created_at.slice(0, 19).replaceAll(":", "-")}.json`);
      await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
      console.log(`\nRapport : ${file}`);
    }
  } finally {
    if (fiction) await rm(fiction, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
