import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fictionalCases } from "@/lib/takeoff/bench/fictional-plans/cases";
import { FICTIONAL_PLANS_DIRECTORY, FICTIONAL_PLANS_SEED } from "@/lib/takeoff/bench/fictional-plans/dataset";
import { toPaper } from "@/lib/takeoff/bench/fictional-plans/model";
import { A3_LANDSCAPE_MM, PT_PER_MM } from "@/lib/takeoff/bench/fictional-plans/sheet";
import { formatTubeComparison, formatTubeReport, parsePreviousTubeReport, type TubeReport } from "@/lib/takeoff/bench/tube-report";
import { readTubeSheet, tubeSheetIds, type TubeSheet } from "@/lib/takeoff/bench/tube-run";
import { sumTubeSummaries } from "@/lib/takeoff/bench/tube-score";
import { sha256Hex } from "@/lib/takeoff/sha256";

// takeoff:bench:tubes on the witness sheet of the fictional plumbing set (TI-747): the reference is the axes the
// generator drew, the reading is the product's own.

const ID = "d-plan-71";
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "tube-bench-"));
  await mkdir(path.join(root, "raw"));
  await mkdir(path.join(root, "truth", "tubes"), { recursive: true });
  await copyFile(path.join(FICTIONAL_PLANS_DIRECTORY, "raw", `${ID}.pdf`), path.join(root, "raw", `${ID}.pdf`));
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** The axes of the witness sheet, in page points from the top left. */
function witnessTubes() {
  const [witness] = fictionalCases(FICTIONAL_PLANS_SEED);
  return witness.pipes.flatMap((pipe) => pipe.runs.map((run) => ({
    network: pipe.key!.network as string, dn: pipe.key!.dn as number | null,
    points: run.map((vertex) => {
      const [x, y] = toPaper(witness.views[0], vertex);
      return [x * PT_PER_MM, (A3_LANDSCAPE_MM[1] - y) * PT_PER_MM];
    }),
  })));
}

async function writeTruth(overrides: Record<string, unknown> = {}) {
  const sha256 = sha256Hex(await readFile(path.join(root, "raw", `${ID}.pdf`)));
  await writeFile(path.join(root, "truth", "tubes", `${ID}.json`), JSON.stringify({
    schema_version: 1, document: ID, sha256, scale: "1/100", method: "Fictional: the axes of the generator.", same_networks: [], tolerance_pt: 6,
    tubes: witnessTubes(), ...overrides,
  }));
}

function report(sheets: TubeSheet[]): TubeReport {
  return { schema_version: 1, created_at: "2026-12-22T10:00:00.000Z", revision: "abc1234", reading_version: 1,
    total: sumTubeSummaries(sheets.map((sheet) => sheet.summary)), sheets };
}

describe("one sheet of takeoff:bench:tubes", () => {
  it("reads the plan as the product does and finds the tubes where the reference places them", async () => {
    await writeTruth();
    expect(await tubeSheetIds(root)).toEqual([ID]);
    const sheet = await readTubeSheet(root, ID);
    expect(sheet).toMatchObject({ id: ID, failure: null });
    expect(sheet.summary.real).toBeGreaterThan(50);
    expect(sheet.summary.right / sheet.summary.real).toBeGreaterThan(0.98);
    expect(sheet.summary.read_right / sheet.summary.read).toBeGreaterThan(0.98);
    expect(sheet.summary).toMatchObject({ lines: 3, lines_5: 3 });
  });

  it("shows the gain or loss of a sheet against an older report, on the same reference only", async () => {
    await writeTruth();
    const now = await readTubeSheet(root, ID);
    const text = formatTubeReport(report([now]));
    expect(text).toContain("TOTAL");
    expect(text).not.toContain("sans code dans MergeOne");

    const { real, right } = now.summary;
    const older = report([{ ...now, summary: { ...now.summary, right: right - real / 4, lines_10: 1 } }]);
    const comparison = formatTubeComparison(report([now]), parsePreviousTubeReport(JSON.stringify(older)));
    expect(comparison).toMatch(/TOTAL .*\+25,0 .*1 → 3/);
    older.sheets[0].reference = "another";
    expect(formatTubeComparison(report([now]), parsePreviousTubeReport(JSON.stringify(older)))).toContain("sa référence a changé, non comparée");
  });

  it("leaves out of the comparison a sheet that one of the two runs could not read", async () => {
    await writeTruth();
    const now = await readTubeSheet(root, ID);
    const lost = { ...now, id: "d-plan-72", failure: "Extraction interrompue après 120 s.", summary: { ...now.summary, read: 0, right: 0, unread: now.summary.real } };
    const read = { ...now, id: "d-plan-72" };
    const compare = (current: TubeSheet, old: TubeSheet) =>
      formatTubeComparison(report([now, current]), parsePreviousTubeReport(JSON.stringify(report([now, old]))));
    for (const [text, why] of [[compare(read, lost), "non lue dans l’ancien rapport"], [compare(lost, read), "non lue cette fois"]]) {
      expect(text).toContain(`d-plan-72 : ${why}, non comparée.`);
      expect(text).toMatch(/TOTAL .* 3 → 3$/m);
      expect(text).not.toMatch(/[+−]\d/);
    }
  });

  it("says that a page covered by images was not read, whatever is drawn over them", async () => {
    await writeTruth();
    const sheet: TubeSheet = { ...await readTubeSheet(root, ID), mode: "raster" };
    expect(formatTubeReport(report([sheet]))).toContain(`${ID} : des images couvrent la page, MergeOne la traite comme une image et n’y lit aucun tube.`);
  });

  it("says which networks of the reference MergeOne has no code for", async () => {
    await writeTruth({ tubes: witnessTubes().map((tube) => (tube.network === "ECS" ? { ...tube, network: "XYZ" } : tube)) });
    const sheet = await readTubeSheet(root, ID);
    expect(sheet.summary.wrong_network).toBeGreaterThan(10);
    expect(formatTubeReport(report([sheet]))).toMatch(/jamais comptés justes : XYZ \(\d+,\d m, \d+ %\)/);
  });

  it("refuses a reference placed on another PDF or a page it does not have, out of schema or named after another plan", async () => {
    await writeTruth({ sha256: "0".repeat(64) });
    await expect(readTubeSheet(root, ID)).rejects.toThrow(/not the file its reference was placed on/);
    await writeTruth({ page: 3 });
    await expect(readTubeSheet(root, ID)).rejects.toThrow(/truth\/tubes\/d-plan-71\.json#page: page 3 is beyond the 1 page of raw\/d-plan-71\.pdf/);
    await writeTruth({ tubes: [{ network: "EF", dn: 22, points: [[0, 0]] }] });
    await expect(readTubeSheet(root, ID)).rejects.toThrow(/truth\/tubes\/d-plan-71\.json#tubes\.0\.points/);
    await writeTruth({ same_networks: [["EU", "EV"], ["EV", "EUV"]] });
    await expect(readTubeSheet(root, ID)).rejects.toThrow(/a network is listed twice/);
    await writeTruth({ document: "d-plan-72" });
    await expect(readTubeSheet(root, ID)).rejects.toThrow(/is the reference of d-plan-72/);
  });
});
