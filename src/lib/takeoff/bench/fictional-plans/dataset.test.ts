import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { checkTakeoffBenchDataset } from "@/lib/takeoff/bench/check";
import {
  buildFictionalPlans, FICTIONAL_PLANS_DIRECTORY, FICTIONAL_PLANS_SEED, listFiles, writeFictionalPlans, type FictionalControl,
} from "@/lib/takeoff/bench/fictional-plans/dataset";
import { strokedSegments } from "@/lib/takeoff/bench/fictional-plans/pdf-strokes.test-utils";

// The fictional plumbing set of the repository (TI-747): what could go wrong with it, each checked below.
// 1. The files of the repository drift from the generator (a sheet edited without a new draw, or a draw that is
//    not the same twice): the set is rebuilt here and compared byte for byte.
// 2. The set stops being a dataset of the bench (takeoff:bench:check).
// 3. The truth says another length than the PDF draws: every pipe drawn with one stroke is measured again from the
//    operators of its PDF by a second reading (pdf-strokes.test-utils.ts), and must give the generator's length to
//    a twentieth of a millimetre on paper. The mandate asks for 1 mm on the witness sheet; a truth that were off
//    would make every verdict on the reading wrong.
// 4. A seed that changes nothing, or a draw that leaves the bench format.
// 5. The writer emptying a folder that is not one of its own.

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
    // The three lengths of the witness sheet are among them.
    expect(pipes.filter((entry) => entry.sheet === "temoin").map((entry) => entry.pipe)).toEqual(["EF DN 22", "ECS DN 16", "EU DN 100"]);
    expect(pipes.filter((entry) => !(Math.abs(entry.drawn_mm - entry.truth_mm) <= 0.05))).toEqual([]);
  });

  it("draws other pipes for another seed, still in the bench format", async () => {
    await withTemporaryDirectory(async (directory) => {
      const other = await writeFictionalPlans(directory, FICTIONAL_PLANS_SEED + 1);
      const own = await buildFictionalPlans(FICTIONAL_PLANS_SEED);
      expect((await checkTakeoffBenchDataset(directory)).errors).toEqual([]);
      const witness = (plans: typeof own) => plans.control.cases[0].lengths.map((length) => length.length_m);
      expect(witness(other)).not.toEqual(witness(own));
      expect(other.control.cases.map((entry) => entry.case)).toEqual(own.control.cases.map((entry) => entry.case));
    });
  });

  it("refuses to write into a folder that holds anything but a set of its own", async () => {
    await withTemporaryDirectory(async (directory) => {
      await writeFile(path.join(directory, "notes.txt"), "kept");
      await expect(writeFictionalPlans(directory)).rejects.toThrow(/holds no fictional set/);
      expect(await listFiles(directory)).toEqual(["notes.txt"]);
    });
  });
});
