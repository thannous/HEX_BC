import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { checkTakeoffBenchDataset } from "@/lib/takeoff/bench/check";
import { datasetSha256 } from "@/lib/takeoff/bench/dataset";
import {
  buildFictionalPlans, FICTIONAL_PLANS_DIRECTORY, FICTIONAL_PLANS_SEED, listFiles, writeFictionalPlans, type FictionalControl,
} from "@/lib/takeoff/bench/fictional-plans/dataset";
import { fictionalCases, witnessCases } from "@/lib/takeoff/bench/fictional-plans/cases";
import { toPaper, type Pipe, type PlanView } from "@/lib/takeoff/bench/fictional-plans/model";
import { strokedSegments } from "@/lib/takeoff/bench/fictional-plans/pdf-strokes.test-utils";
import type { Pt } from "@/lib/takeoff/bench/fictional-plans/sheet";
import { OVERVIEW_DETAIL_PLANS } from "@/lib/takeoff/bench/fictional-plans/overview-detail";

// The fictional plumbing set of the repository (TI-747): what could go wrong with it, each checked below.
// 1. The files of the repository drift from the generator (a sheet edited without a new draw, or a draw that is
//    not the same twice): the set is rebuilt here and compared byte for byte.
// 2. The set stops being a dataset of the bench (takeoff:bench:check).
// 3. The truth says another length than the PDF draws: every pipe drawn with one stroke is measured again from the
//    operators of its PDF by a second reading (pdf-strokes.test-utils.ts), and must give the generator's length to
//    a twentieth of a millimetre on paper. The mandate asks for 1 mm on the witness sheet; a truth that were off
//    would make every verdict on the reading wrong.
// 4. A seed that changes nothing, or a draw that leaves the bench format.
// 5. A sheet that changes more than its case: its networks drawn elsewhere than the witness's, or, for some seed, a
//    pipe ending on or running along a pipe of another network, so that a wrong length no longer names one cause.
// 6. The writer deleting a file it did not write, or leaving one of its own behind.

const ROOT = path.resolve(FICTIONAL_PLANS_DIRECTORY);
const MM_PER_POINT = 25.4 / 72;

async function withTemporaryDirectory<T>(run: (directory: string) => Promise<T>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "takeoff-fictional-plans-"));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe("the fictional plumbing set", () => {
  it("is, file for file and byte for byte, what the generator writes for its seed", async () => {
    const plans = await buildFictionalPlans(FICTIONAL_PLANS_SEED);
    expect(await listFiles(ROOT)).toEqual(plans.files.map((file) => file.path));
    for (const file of plans.files) {
      expect(Buffer.from(file.bytes).equals(await readFile(path.join(ROOT, file.path))), `${file.path} differs: run npm run takeoff:fictional-plans`).toBe(true);
    }
  });

  it("is a dataset takeoff:bench:check accepts, every sheet with its PDF, its truth and its reference lengths", async () => {
    const control = JSON.parse(await readFile(path.join(ROOT, "generator.json"), "utf8")) as FictionalControl;
    const result = await checkTakeoffBenchDataset(ROOT);
    expect(result.errors).toEqual([]);
    expect(result.summary).toMatchObject({
      documents: control.cases.length, verifiedBinaries: control.cases.length, truthFiles: control.cases.length, measuredFiles: control.cases.length,
      truthLines: control.cases.reduce((total, entry) => total + entry.lengths.length, 0),
    });
  });

  it("draws, for every pipe of one stroke, the length its truth gives", async () => {
    const control = JSON.parse(await readFile(path.join(ROOT, "generator.json"), "utf8")) as FictionalControl;
    const pipes: Array<{ sheet: string; pipe: string; drawn_mm: number; truth_mm: number }> = [];
    for (const entry of control.cases) {
      const segments = await strokedSegments(await readFile(path.join(ROOT, "raw", `${entry.document}.pdf`)));
      for (const length of entry.lengths) {
        if (length.style !== "solid" && length.style !== "pdf_dash") continue;
        const view = entry.views.find((candidate) => candidate.name === length.view);
        if (!view) throw new Error(`${entry.case} has no view ${length.view}.`);
        const [x0, y0, x1, y1] = view.frame_mm.map((value) => value / MM_PER_POINT);
        const inside = (x: number, y: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
        const drawn = segments.filter((segment) => segment.color === length.color && segment.dashed === (length.style === "pdf_dash")
          && inside(segment.x0, segment.y0) && inside(segment.x1, segment.y1));
        const points = drawn.reduce((total, segment) => total + Math.hypot(segment.x1 - segment.x0, segment.y1 - segment.y0), 0);
        pipes.push({ sheet: entry.case, pipe: `${length.network} ${length.dn}`, drawn_mm: points * MM_PER_POINT,
          truth_mm: (length.length_m * 1000) / Number(view.scale.slice(2)) });
      }
    }
    // Every length of the witness sheet is among them.
    expect(pipes.filter((entry) => entry.sheet === control.cases[0].case)).toHaveLength(control.cases[0].lengths.length);
    expect(pipes.filter((entry) => !(Math.abs(entry.drawn_mm - entry.truth_mm) <= 0.05))).toEqual([]);
  });

  it("draws other pipes for another seed, still in the bench format", async () => {
    await withTemporaryDirectory(async (directory) => {
      const other = await writeFictionalPlans(directory, FICTIONAL_PLANS_SEED + 1);
      const own = await buildFictionalPlans(FICTIONAL_PLANS_SEED);
      expect((await checkTakeoffBenchDataset(directory)).errors).toEqual([]);
      const witness = (plans: typeof own) => plans.control.cases[0].lengths.map((length) => length.length_m);
      expect(witness(other)).not.toEqual(witness(own));
    });
  });

  it("publishes the proven TI-699 witness for the development seed only and records the fingerprint of the fourteen-sheet set", async () => {
    await withTemporaryDirectory(async (directory) => {
      const generate = promisify(execFile);
      const command = ["--import", "tsx", "scripts/generate-takeoff-fictional-plans.ts", "--out", directory];
      const { stdout } = await generate(process.execPath, command);
      const witness = "ti-699-ensemble-detail";
      const { runs, sheets, expected } = OVERVIEW_DETAIL_PLANS;
      const overview = `${witness}/${sheets.overview.fileName}`;
      const detail = `${witness}/${sheets.detail.fileName}`;
      const truth = `${witness}/truth.json`;
      expect((await listFiles(directory)).filter((file) => file.startsWith(`${witness}/`))).toEqual([detail, overview, truth].sort());
      const control = JSON.parse(await readFile(path.join(directory, "generator.json"), "utf8"));
      expect(control.overview_detail).toEqual({ sheets: { overview, detail }, truth });
      for (const file of [overview, detail, truth]) expect(stdout).toContain(file);

      const published = JSON.parse(await readFile(path.join(directory, truth), "utf8"));
      expect(published).toMatchObject({ runs, expected });
      expect(Object.fromEntries(Object.entries(published.runs as Record<string, { status: string }>).map(([name, run]) => [name, run.status])))
        .toEqual({ common: "shared", return: "shared", riser: "shared", dashed: "shared", missing: "missing_from_detail",
          notch: "outside_detail", beyondDetail: "outside_detail", legend: "legend_sample" });

      // These hashes were taken before publishing the two PDFs and the shared truth.
      const pdfSha256 = async (file: string) => createHash("sha256").update(await readFile(path.join(directory, file))).digest("hex");
      expect(await pdfSha256(overview)).toBe("fe1fe6286f5093fe184bcafaa1d334d09d59967469ced87d15f49da37fc3a89c");
      expect(await pdfSha256(detail)).toBe("05a9fc708e3ca9b4de1467ebe778dbbac105bc6870926f390a460b09a86b0493");
      // The insulated-pipe sheet, then the sheet of the out-of-list pipe along the hot water (TI-704), then the two air
      // duct sheets (lot 1), extend the original ten-sheet dataset.
      expect(await datasetSha256(directory)).toBe("7ba334e45fc7329cf16bb6122df422ed86015c81b9c38ab1691c302bf11e9476");
      expect(await checkTakeoffBenchDataset(directory)).toMatchObject({ ok: true, summary: { documents: 14, verifiedBinaries: 14 } });

      const heldOut = await generate(process.execPath, [...command, "--seed", String(FICTIONAL_PLANS_SEED + 1)]);
      expect(heldOut.stdout).not.toContain(witness);
      expect((await listFiles(directory)).filter((file) => file.startsWith(`${witness}/`))).toEqual([]);
      const heldOutControl = JSON.parse(await readFile(path.join(directory, "generator.json"), "utf8"));
      expect(heldOutControl.overview_detail).toBeUndefined();
    });
  });
});

/** Distance on paper, in millimetres, from a point to a segment. */
function distanceToSegment([x, y]: Pt, [x0, y0]: Pt, [x1, y1]: Pt) {
  const length = (x1 - x0) ** 2 + (y1 - y0) ** 2;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / length));
  return Math.hypot(x - (x0 + t * (x1 - x0)), y - (y0 + t * (y1 - y0)));
}

/** Ends of the runs of `pipe` that lie within `limit` millimetres on paper of a pipe of another network of its view. */
function contacts(pipes: readonly Pipe[], views: readonly PlanView[], limit: number) {
  const found: string[] = [];
  for (const pipe of pipes) {
    const view = views.find((candidate) => candidate.name === pipe.view) as PlanView;
    for (const other of pipes) {
      if (other === pipe || other.view !== pipe.view || other.legend.code === pipe.legend.code) continue;
      if (pipe.connects?.includes(other.label) || other.connects?.includes(pipe.label)) continue;
      for (const run of pipe.runs) {
        for (const end of [run[0], run[run.length - 1]]) {
          const near = other.runs.some((line) => line.slice(1).some((vertex, index) => distanceToSegment(toPaper(view, end), toPaper(view, line[index]), toPaper(view, vertex)) < limit));
          if (near) found.push(`${pipe.label} ends at ${end.join(", ")} on ${other.label}`);
        }
      }
    }
  }
  return found;
}

describe("the sheets of a draw", () => {
  it("draw on every sheet the witness's networks, to which a case only adds", () => {
    for (const seed of [0, FICTIONAL_PLANS_SEED, 1_000_000]) {
      const [witness, ...others] = witnessCases(seed);
      for (const entry of others) {
        for (const pipe of witness.pipes) {
          const same = entry.pipes.find((candidate) => candidate.label === pipe.label && candidate.view === pipe.view);
          expect(same?.runs.slice(0, pipe.runs.length), `${entry.slug} ${pipe.label}, seed ${seed}`).toEqual(pipe.runs);
        }
      }
    }
  });

  it("end no pipe within 3 mm on paper of a pipe of another network it is not meant to join, whatever the seed", () => {
    const found: string[] = [];
    for (let seed = 0; seed <= 400; seed += 1) {
      for (const entry of fictionalCases(seed)) found.push(...contacts(entry.pipes, entry.views, 3).map((contact) => `seed ${seed}, ${entry.slug}: ${contact}`));
    }
    expect(found).toEqual([]);
  });
});

describe("the writer of the set", () => {
  it("refuses a folder that holds no set of its own, and leaves it as it was", async () => {
    await withTemporaryDirectory(async (directory) => {
      await writeFile(path.join(directory, "notes.txt"), "kept");
      await expect(writeFictionalPlans(directory)).rejects.toThrow(/holds no fictional set/);
      expect(await listFiles(directory)).toEqual(["notes.txt"]);
    });
  });

  it("refuses a set's folder that also holds files the set did not write, and deletes none of them", async () => {
    await withTemporaryDirectory(async (directory) => {
      const first = await writeFictionalPlans(directory, 1);
      await mkdir(path.join(directory, "runs", "a"), { recursive: true });
      await writeFile(path.join(directory, "runs", "a", "report.json"), "{}");
      await writeFile(path.join(directory, "raw", "other-plan.pdf"), "kept");
      await expect(writeFictionalPlans(directory, 2)).rejects.toThrow(/did not write \(raw\/other-plan\.pdf, runs\/a\/report\.json\)/);
      expect(await listFiles(directory)).toEqual([...first.files.map((file) => file.path), "raw/other-plan.pdf", "runs/a/report.json"].sort());
      expect(JSON.parse(await readFile(path.join(directory, "generator.json"), "utf8"))).toMatchObject({ seed: 1 });
    });
  });

  it("replaces its own set, removes the files the new set no longer has, and keeps hidden entries", async () => {
    await withTemporaryDirectory(async (directory) => {
      await writeFictionalPlans(directory, 1);
      // A set of an earlier version that had one more sheet.
      const control = JSON.parse(await readFile(path.join(directory, "generator.json"), "utf8")) as FictionalControl;
      await writeFile(path.join(directory, "generator.json"), JSON.stringify({ ...control, files: [...control.files, "raw/d-plan-99.pdf"] }));
      await writeFile(path.join(directory, "raw", "d-plan-99.pdf"), "old");
      await writeFile(path.join(directory, ".DS_Store"), "finder");
      const second = await writeFictionalPlans(directory, 2);
      expect(await listFiles(directory)).toEqual(second.files.map((file) => file.path));
      expect(await readFile(path.join(directory, ".DS_Store"), "utf8")).toBe("finder");
      expect(JSON.parse(await readFile(path.join(directory, "generator.json"), "utf8"))).toMatchObject({ seed: 2 });
    });
  });
});
