import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { concatTransformationMatrix, drawObject, PDFDocument, PDFName } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FAULTS, fakeReading } from "./fake";
import { FICTION_ID, FICTION_OBJECTS, fictionalObjectSheet, writeFictionalObjectSheet } from "../fictional-plans/object-sheet";
import { ObjectReadingFileSchema, readObjectsOf } from "./reading-file";
import { formatObjectComparison, formatObjectReport, parsePreviousObjectReport, reportOf, scoreFault, scoreReading } from "./report";
import { displayedPage, emptyReading, loadObjectReadings, loadObjectTruth, prepareSheet } from "./run";
import { OBJECT_READER } from "@/lib/takeoff/object-reading/reader";
import { sha256Hex } from "@/lib/takeoff/sha256";

// The bench of the object reading, whole, on its fictional sheet: what each fault must cost is written before the score.
// Ways it could lie:
// - a perfect reading that does not find every object, a fault that costs nothing or more than it should;
// - a page where every zone said « nothing » shown as a zero;
// - requests whose picture, code or order is not what the reading file says; a zone hidden by a mask, or without a
//   line in it, that would be paid for; an earlier folder overwritten with the answers it holds;
// - a scan too large to be drawn taken for blank paper;
// - two runs compared on two references, or one sheet's answers added up twice.

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "object-bench-test-"));
  await writeFictionalObjectSheet(root);
});
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

async function sheet() {
  const { truth, page } = await fictionalObjectSheet();
  return { truth, empty: emptyReading(truth, page).file };
}
const scored = async (name: string) => {
  const { truth, empty } = await sheet();
  const fault = FAULTS.find((one) => one.name === name)!;
  const { file, expected } = (await fakeReading(truth, empty, fault))!;
  return { fault, expected, file, truth, score: scoreReading(truth, "ref", file) };
};

describe("answers made from the reference", () => {
  it("finds the 60 objects at their place, alone and without a false one, when every zone answers right", async () => {
    const { score, fault } = await scored("perfect");
    expect(score.levels["0.5"].total).toMatchObject({ real: 60, found_alone: 60, false_alone: 0, questions: 0, missed: 0, neutral: 0 });
    expect(score.zones).toMatchObject({ total: 24, read: 24, unread: [] });
    expect(scoreFault(fault, score, {}, null).gaps).toEqual([]);
    expect(FICTION_OBJECTS).toHaveLength(60);
  });

  it.each(FAULTS.slice(1).map(({ name }) => name))("costs exactly what it must: %s", async (name) => {
    const { score, fault, expected } = await scored(name);
    const { score: perfect } = await scored("perfect");
    expect(scoreFault(fault, score, expected, perfect).gaps).toEqual([]);
    // The fault did something: a scenario that changes nothing proves nothing.
    expect(Object.keys(expected).length).toBeGreaterThan(0);
  });

  it("says a page where nothing was seen is to be read again, and a cut answer is not a zero", async () => {
    const empty = await scored("empty-page"), cut = await scored("cut");
    expect(formatObjectReport(reportOf([empty.score], "test"))).toContain("À relire, ce n’est pas un zéro.");
    expect(formatObjectReport(reportOf([cut.score], "test"))).toContain("1 non lues (0 : réponse coupée)");
    expect(cut.score.levels["0.5"].total.missed_unread).toBe(cut.score.levels["0.5"].total.missed);
  });
});

describe("two runs", () => {
  it("compares the sheets scored on the same reference only", async () => {
    const [before, after] = [reportOf([(await scored("missing")).score], "avant"), reportOf([(await scored("perfect")).score], "après")];
    const previous = parsePreviousObjectReport(JSON.stringify(before));
    expect(formatObjectComparison(after, previous)).toMatch(/TOTAL +54 → 60 \(\+6\)/);
    expect(formatObjectComparison(after, { ...previous, sheets: previous.sheets.map((one) => ({ ...one, reference: "other" })) })).toContain("sa référence a changé, non comparée");
  });

  it("refuses answers about another file than the reference", async () => {
    const { file, truth } = await scored("perfect");
    expect(() => scoreReading(truth, "ref", { ...file, sha256: "0".repeat(64) })).toThrow(/another file/);
    expect(() => scoreReading(truth, "ref", { ...file, kinds: [...file.kinds, "urinoir"] })).toThrow(/urinoir/);
  });
});

describe("a folder of answers", () => {
  it("is refused when it holds one sheet twice, and says which files", async () => {
    const folder = path.join(root, "answers"), { file } = await scored("perfect");
    await mkdir(folder);
    await writeFile(path.join(folder, "devant.json"), JSON.stringify(file));
    expect(await loadObjectReadings(folder)).toHaveLength(1);
    await writeFile(path.join(folder, "derriere.json"), JSON.stringify(file));
    await expect(loadObjectReadings(folder)).rejects.toThrow(/derriere\.json.*devant\.json/);
  });
});

describe("what a reading would send", () => {
  it("writes the zones, the book and one request a zone, sends nothing and never writes twice", { timeout: 180_000 }, async () => {
    const out = path.join(root, "prepared");
    const { file, estimate, folder } = await prepareSheet(root, FICTION_ID, out);
    const { truth } = await loadObjectTruth(root, FICTION_ID);
    const waiting = file.tiles.filter(({ state }) => state === "waiting");
    // Two zones hold no line once the legend and the title block are masked.
    expect([file.tiles.length, waiting.length, estimate.zones]).toEqual([24, 22, 22]);
    expect(file.tiles.filter(({ state }) => state === "blank")).toHaveLength(2);
    expect(await readdir(path.join(folder, "examples"))).toHaveLength(truth.book.length);
    expect((await readdir(path.join(folder, "requests"))).length).toBe(waiting.length);
    expect(ObjectReadingFileSchema.parse(JSON.parse(await readFile(path.join(folder, "reading.json"), "utf8")))).toEqual(file);
    expect(estimate.expectedNanoUsd).toBeLessThan(estimate.withoutCacheNanoUsd);

    // Every request: the same constant part, then its own zone, whose picture is the one written beside it.
    const requests = await Promise.all(waiting.map(async ({ tile }) => {
      const name = String(tile).padStart(2, "0");
      const body = JSON.parse(await readFile(path.join(folder, "requests", `${name}.json`), "utf8")) as { model: string; input: Array<{ content: Array<Record<string, unknown>> }> };
      const image = await readFile(path.join(folder, "zones", `${name}.png`));
      return { model: body.model, content: body.input[1].content, image: `data:image/png;base64,${image.toString("base64")}`, png: image };
    }));
    const prefix = JSON.stringify(requests[0].content.slice(0, -2));
    for (const { model, content, image } of requests) {
      expect(model).toBe(OBJECT_READER.model);
      expect(JSON.stringify(content.slice(0, -2))).toBe(prefix);
      expect(content.at(-1)).toMatchObject({ type: "input_image", image_url: image, detail: "original" });
      expect(content.at(-3)).toHaveProperty("prompt_cache_breakpoint");
    }

    // The picture has the size the file says, and its symbols lie where the reference puts them once back in pixels.
    const index = waiting.findIndex(({ tile }) => tile === 0), { picture, frame } = waiting[index];
    const drawn = await loadImage(requests[index].png);
    expect([drawn.width, drawn.height]).toEqual([picture.width, picture.height]);
    const canvas = createCanvas(drawn.width, drawn.height).getContext("2d");
    canvas.drawImage(drawn, 0, 0);
    const { width, height } = file.page_size, [x0, y0, x1, y1] = picture.frame;
    for (const { point: [x, y] } of truth.objects.filter(({ kind, point: [px, py] }) => kind === "wc" && px < frame[2] * width && py < frame[3] * height)) {
      const left = x0 + (x / width - frame[0]) / (frame[2] - frame[0]) * (x1 - x0), top = y0 + (y / height - frame[1]) / (frame[3] - frame[1]) * (y1 - y0);
      // A toilet: two circles centred 8 cm below its point, the outer one 19 cm in radius.
      const edge = canvas.getImageData(Math.round(left + 0.19 * OBJECT_READER.pxPerM) - 4, Math.round(top + 0.08 * OBJECT_READER.pxPerM), 9, 1).data;
      expect(Math.min(...edge.filter((_, i) => i % 4 === 0))).toBeLessThan(120);
    }

    // Sent by hand, the answers come back in the same file.
    const filled = path.join(root, "answers.json");
    const reply = { text: JSON.stringify({ code: file.tiles[0].code, objets: [], nombres: Object.fromEntries(file.kinds.map((kind) => [kind, 0])) }), complete: true, cost_nano_usd: 120_000_000 };
    await writeFile(filled, JSON.stringify({ ...file, tiles: file.tiles.map((tile, i) => (i === 0 ? { ...tile, reply } : tile)) }));
    const [read] = await loadObjectReadings(filled);
    expect(readObjectsOf(read, 0.5).zones).toMatchObject({ read: 1, blank: 2, unread: expect.arrayContaining([{ tile: 1, reason: "stopped" }]) });
    expect(scoreReading(truth, "ref", read).cost_usd).toBe(0.12);
    await expect(prepareSheet(root, FICTION_ID, out)).rejects.toThrow(/already exists/);
  });

  it("says the zones of a scan it cannot draw are not read, never without a line", { timeout: 120_000 }, async () => {
    // An A3 at 1:50 that holds one image of 45 million pixels, 1 bit each and white, and nothing else.
    const doc = await PDFDocument.create(), size = [1190.55, 841.89] as const, [width, height] = [8_000, 5_600];
    const page = doc.addPage([...size]);
    page.node.setXObject(PDFName.of("Im0"), doc.context.register(doc.context.flateStream(new Uint8Array((width / 8) * height).fill(0xff),
      { Type: "XObject", Subtype: "Image", Width: width, Height: height, ColorSpace: "DeviceGray", BitsPerComponent: 1 })));
    page.pushOperators(concatTransformationMatrix(size[0], 0, 0, size[1], 0, 0), drawObject("Im0"));
    const pdf = await doc.save();
    const { truth } = await loadObjectTruth(root, FICTION_ID);
    const dataset = path.join(root, "scan");
    await mkdir(path.join(dataset, "raw"), { recursive: true });
    await mkdir(path.join(dataset, "truth", "objects"), { recursive: true });
    await writeFile(path.join(dataset, "raw", "scan.pdf"), pdf);
    const scan = { ...truth, document: "scan", sha256: sha256Hex(pdf), masks: [], book: [], objects: [{ kind: "wc", point: [300, 300], drawn: "yes" }] };
    await writeFile(path.join(dataset, "truth", "objects", "scan.json"), JSON.stringify(scan));

    const { file, estimate } = await prepareSheet(dataset, "scan", path.join(dataset, "prepared"));
    expect(file.tiles.map(({ state }) => state)).toEqual(Array(6).fill("image_missing"));
    expect(estimate).toMatchObject({ zones: 0, ceilingNanoUsd: 0 });
    const { levels, zones } = scoreReading((await loadObjectTruth(dataset, "scan")).truth, "ref", file);
    expect([zones.unread.length, levels["0.5"].total.missed, levels["0.5"].total.missed_unread]).toEqual([6, 1, 1]);

    // Nor does it give an example.
    await writeFile(path.join(dataset, "truth", "objects", "scan.json"), JSON.stringify({ ...scan, book: [{ kind: "wc", document: "scan", page: 1, box: [280, 280, 320, 320], sentence: "cuvette" }] }));
    await expect(prepareSheet(dataset, "scan", path.join(dataset, "with-example"))).rejects.toThrow(/could not be drawn/);
  });

  it("measures the displayed page the reference's positions are given in", { timeout: 60_000 }, async () => {
    const { page } = await fictionalObjectSheet();
    const read = await displayedPage(await readFile(path.join(root, "raw", `${FICTION_ID}.pdf`)), 1);
    // The page reader rounds to a tenth of a point: 2 mm of building at 1:50.
    expect(Math.abs(read.width - page.width)).toBeLessThan(0.1);
    expect(Math.abs(read.height - page.height)).toBeLessThan(0.1);
  });
});
