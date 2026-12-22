import { join } from "node:path";

import { GlobalFonts, createCanvas } from "@napi-rs/canvas";
import {
  concatTransformationMatrix, degrees, drawObject, PDFDocument, popGraphicsState, pushGraphicsState,
} from "pdf-lib";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { readPageImageWords, waitForOcrTurn } from "./count-mark-label-ocr-server";
import { OCR_PAGE_MAX_IMAGES } from "./count-mark-label-ocr";

GlobalFonts.registerFromPath(join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf"), "Fictive Sans");

/** A fictional sanitary schematic as a raster: labels drawn in pixels, nothing in the text layer. */
function schematicPng() {
  const canvas = createCanvas(1600, 1000);
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, 1600, 1000);
  context.strokeStyle = "#000";
  context.lineWidth = 6;
  context.strokeRect(40, 40, 1520, 920);
  context.fillStyle = "#000";
  context.font = "64px 'Fictive Sans'";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText("WC", 800, 500);
  context.fillText("LAVABO", 400, 250);
  return canvas.toBuffer("image/png");
}

/** A fictional raster with « LAVABO » on its left half and « WC » on its right half. */
function halvesPng() {
  const canvas = createCanvas(1600, 1000);
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, 1600, 1000);
  context.fillStyle = "#000";
  context.font = "64px 'Fictive Sans'";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText("LAVABO", 400, 500);
  context.fillText("WC", 1200, 500);
  return canvas.toBuffer("image/png");
}

async function planWithSchematic() {
  const document = await PDFDocument.create();
  const page = document.addPage([1000, 700]);
  const image = await document.embedPng(schematicPng());
  // 1600 × 1000 px on 400 × 250 pt (288 dpi), its top-left corner at (100, 100) of the visible page.
  page.drawImage(image, { x: 100, y: 700 - 100 - 250, width: 400, height: 250 });
  page.drawText("Plan fictif", { x: 600, y: 600, size: 12 });
  return document.save();
}

async function alignedCopies(count: number) {
  const document = await PDFDocument.create();
  const page = document.addPage([count * 450 + 100, 700]);
  const image = await document.embedPng(schematicPng());
  const name = page.node.newXObject("Im", image.ref);
  const paint = (x: number, width: number, height: number) => page.pushOperators(pushGraphicsState(),
    concatTransformationMatrix(width, 0, 0, height, x, 350), drawObject(name), popGraphicsState());
  // The first use introduces a dependency. A tiny logo below the threshold leaves the next three q/cm/Do/Q sequences
  // adjacent, so pdf.js emits a single paintImageXObjectRepeat for them (drawImage would add extra transforms).
  paint(1, 8, 5);
  page.drawLine({ start: { x: 1, y: 1 }, end: { x: 10, y: 10 } });
  for (let i = 0; i < count; i++) paint(100 + i * 450, 400, 250);
  return document.save();
}

/** A reading stopped by its deadline has no words: a busy machine gets the time to finish (#1243). */
const WHOLE_READING = { timeoutMs: 50_000 };

describe("one page's OCR at a time", () => {
  it("lets a waiter whose deadline passes go at once, out of the line, and the next one in when the turn ends", async () => {
    const first = await waitForOcrTurn(performance.now() + 10_000);
    expect(first).not.toBeNull();
    const started = performance.now();
    await expect(waitForOcrTurn(performance.now() + 50)).resolves.toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
    const third = waitForOcrTurn(performance.now() + 10_000);
    // Still waiting while the first turn holds.
    await expect(Promise.race([third.then(() => "turn"), Promise.resolve("waiting")])).resolves.toBe("waiting");
    first?.();
    const next = await third;
    expect(next).not.toBeNull();
    next?.();
    // The line is empty again: a new caller has its turn at once.
    const again = await waitForOcrTurn(performance.now() + 10);
    expect(again).not.toBeNull();
    again?.();
  });
});

describe("reading the labels printed in a page's images", () => {
  it("finds all three labels at their own positions in a repeated XObject", async () => {
    const result = await readPageImageWords(await alignedCopies(3), 1, WHOLE_READING);
    expect(result.failure).toBeNull();
    expect(result.complete).toBe(true);
    const wc = result.texts.filter(({ text }) => text.str.trim().toUpperCase() === "WC")
      .map(({ text }) => text.x + text.width / 2).sort((a, b) => a - b);
    expect(wc).toHaveLength(3);
    wc.forEach((x, i) => expect(Math.abs(x - (300 + i * 450))).toBeLessThan(3));
  }, 120_000);

  it("keeps the first twelve equal placements but reports that the page was not all read", async () => {
    const result = await readPageImageWords(await alignedCopies(OCR_PAGE_MAX_IMAGES + 1), 1, { timeoutMs: 60_000 });
    expect(result.complete).toBe(false);
    expect(result.failure).toMatch(/^crop:/);
    expect(result.schematics?.map(({ box }) => box.x0)).toEqual(Array.from({ length: OCR_PAGE_MAX_IMAGES }, (_, i) => 100 + i * 450));
  }, 90_000);

  it("finds a label drawn in an embedded raster, at its place on the visible page", async () => {
    const result = await readPageImageWords(await planWithSchematic(), 1, WHOLE_READING);
    expect(result.complete).toBe(true);
    const centre = (str: string) => result.texts.filter(({ text }) => text.str.trim().toUpperCase() === str)
      .map(({ text, confidence }) => ({ x: text.x + text.width / 2, y: text.y - text.height / 2, confidence }));
    const [wc] = centre("WC");
    expect(wc.confidence).toBeGreaterThan(0.8);
    expect(Math.abs(wc.x - 300)).toBeLessThan(3);
    expect(Math.abs(wc.y - 225)).toBeLessThan(3);
    const [lavabo] = centre("LAVABO");
    expect(Math.abs(lavabo.x - 200)).toBeLessThan(3);
    expect(Math.abs(lavabo.y - 162.5)).toBeLessThan(3);
  }, 120_000);

  it("reads every place one image is painted at, not only the first", async () => {
    const document = await PDFDocument.create();
    const page = document.addPage([1000, 700]);
    const image = await document.embedPng(schematicPng());
    // The same image object painted twice: left at (100, 100), right at (550, 100) of the visible page.
    page.drawImage(image, { x: 100, y: 700 - 100 - 250, width: 400, height: 250 });
    page.drawImage(image, { x: 550, y: 700 - 100 - 250, width: 400, height: 250 });
    const result = await readPageImageWords(await document.save(), 1, WHOLE_READING);
    expect(result.complete).toBe(true);
    const wcs = result.texts.filter(({ text }) => text.str.trim().toUpperCase() === "WC")
      .map(({ text }) => text.x + text.width / 2).sort((a, b) => a - b);
    expect(wcs).toHaveLength(2);
    expect(Math.abs(wcs[0] - 300)).toBeLessThan(3);
    expect(Math.abs(wcs[1] - 750)).toBeLessThan(3);
  }, 120_000);

  it("places the labels of a turned sheet with a crop box in the visible page's frame", async () => {
    const document = await PDFDocument.create();
    const page = document.addPage([1000, 700]);
    page.setCropBox(50, 40, 900, 600);
    page.setRotation(degrees(90));
    // Drawn a quarter turn counter-clockwise, so that the sheet turned clockwise shows it upright: 400 × 250 pt at 288 dpi.
    page.drawImage(await document.embedPng(schematicPng()), { x: 600, y: 150, width: 400, height: 250, rotate: degrees(90) });
    const result = await readPageImageWords(await document.save(), 1, WHOLE_READING);
    expect(result.complete).toBe(true);
    const centre = (str: string) => result.texts.filter(({ text }) => text.str.trim().toUpperCase() === str)
      .map(({ text }) => ({ x: text.x + text.width / 2, y: text.y - text.height / 2 }));
    // A pixel (u, v from the bottom) of the image is the sheet's point (600 − 250 v, 150 + 400 u), seen at (y − 40, x − 50).
    const [wc] = centre("WC");
    expect(Math.abs(wc.x - 310)).toBeLessThan(3);
    expect(Math.abs(wc.y - 425)).toBeLessThan(3);
    const [lavabo] = centre("LAVABO");
    expect(Math.abs(lavabo.x - 210)).toBeLessThan(3);
    expect(Math.abs(lavabo.y - 362.5)).toBeLessThan(3);
  }, 120_000);

  it("stops a program whose memory passes its budget, and says the page was not all read", async () => {
    // The crops get all the memory they need; the reader, which loads its models first, is stopped before its first word.
    const result = await readPageImageWords(await planWithSchematic(), 1, { timeoutMs: 30_000,
      memoryBytes: { crop: 4 * 1024 ** 3, read: 16 * 1024 ** 2 } });
    expect(result.complete).toBe(false);
    expect(result.texts).toEqual([]);
    expect(result.failure).toMatch(/^read: \d+ MB resident$/);
  }, 30_000);

  it("reads a schematic's type letter, printed in a cyan circle after a black « TYPE: », as the schematic's letter", async () => {
    const canvas = createCanvas(1600, 1000);
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, 1600, 1000);
    context.fillStyle = "#000";
    context.font = "64px 'Fictive Sans'";
    context.textBaseline = "middle";
    context.fillText("TYPE:", 200, 150);
    const after = 200 + context.measureText("TYPE:").width + 40;
    context.strokeStyle = "#00ffff";
    context.lineWidth = 3;
    context.beginPath();
    context.arc(after + 20, 150, 44, 0, Math.PI * 2);
    context.stroke();
    context.fillStyle = "#00ffff";
    context.textAlign = "center";
    context.fillText("E", after + 20, 152);
    context.textAlign = "left";
    context.fillStyle = "#000";
    context.fillText("WC", 800, 600);
    const document = await PDFDocument.create();
    const page = document.addPage([1000, 700]);
    page.drawImage(await document.embedPng(canvas.toBuffer("image/png")), { x: 100, y: 700 - 100 - 250, width: 400, height: 250 });
    const result = await readPageImageWords(await document.save(), 1, WHOLE_READING);
    expect(result.failure).toBeNull();
    expect(result.schematics).toHaveLength(1);
    expect(result.schematics![0].letter).toBe("E");
    const box = result.schematics![0].box;
    expect([box.x0, box.y0, box.x1, box.y1].map((value) => Math.round(value))).toEqual([100, 100, 500, 350]);
  }, 120_000);

  it("reads an image only where its form's box shows it, and the same image whole where nothing clips it", async () => {
    const document = await PDFDocument.create();
    const image = await document.embedPng(halvesPng());
    // A form whose BBox shows the left half of the 400 × 250 pt image it paints.
    const form = document.context.register(document.context.formXObject([pushGraphicsState(),
      concatTransformationMatrix(400, 0, 0, 250, 0, 0), drawObject("Im0"), popGraphicsState()],
    { BBox: [0, 0, 200, 250], Resources: { XObject: { Im0: image.ref } } }));
    const clippedPage = document.addPage([1000, 700]);
    const name = clippedPage.node.newXObject("Fm", form);
    clippedPage.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 100, 350), drawObject(name), popGraphicsState());
    document.addPage([1000, 700]).drawImage(image, { x: 100, y: 350, width: 400, height: 250 });
    const bytes = await document.save();
    const words = async (page: number) => {
      const result = await readPageImageWords(bytes, page, WHOLE_READING);
      expect(result.failure).toBeNull();
      return result.texts.map(({ text }) => text.str.trim().toUpperCase());
    };
    const clipped = await words(1);
    expect(clipped).toContain("LAVABO");
    expect(clipped).not.toContain("WC");
    expect(await words(2)).toEqual(expect.arrayContaining(["LAVABO", "WC"]));
  }, 120_000);

  it("reads no image painted at fill opacity 0, and the same image painted opaque", async () => {
    const document = await PDFDocument.create();
    const image = await document.embedPng(schematicPng());
    // drawImage's opacity is an ExtGState ca.
    for (const opacity of [0, 1]) document.addPage([1000, 700]).drawImage(image, { x: 100, y: 350, width: 400, height: 250, opacity });
    const bytes = await document.save();
    const words = async (page: number) => {
      const result = await readPageImageWords(bytes, page, WHOLE_READING);
      expect(result.failure).toBeNull();
      return result.texts.map(({ text }) => text.str.trim().toUpperCase());
    };
    expect(await words(1)).toEqual([]);
    expect(await words(2)).toContain("WC");
  }, 120_000);

  it("reads nothing, and loads no model, on a page without an image or an empty page", async () => {
    const document = await PDFDocument.create();
    document.addPage([600, 400]).drawText("WC fictif", { x: 100, y: 200, size: 12 });
    document.addPage([600, 400]);
    const bytes = await document.save();
    await expect(readPageImageWords(bytes, 1, WHOLE_READING)).resolves.toEqual({ texts: [], complete: true, failure: null });
    await expect(readPageImageWords(bytes, 2, WHOLE_READING)).resolves.toEqual({ texts: [], complete: true, failure: null });
  }, 120_000);
});
