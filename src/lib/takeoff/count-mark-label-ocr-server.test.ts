import { join } from "node:path";

import { GlobalFonts, createCanvas } from "@napi-rs/canvas";
import { degrees, PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { readPageImageWords } from "./count-mark-label-ocr-server";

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

async function planWithSchematic() {
  const document = await PDFDocument.create();
  const page = document.addPage([1000, 700]);
  const image = await document.embedPng(schematicPng());
  // 1600 × 1000 px on 400 × 250 pt (288 dpi), its top-left corner at (100, 100) of the visible page.
  page.drawImage(image, { x: 100, y: 700 - 100 - 250, width: 400, height: 250 });
  page.drawText("Plan fictif", { x: 600, y: 600, size: 12 });
  return document.save();
}

describe("reading the labels printed in a page's images", () => {
  it("finds a label drawn in an embedded raster, at its place on the visible page", async () => {
    const result = await readPageImageWords(await planWithSchematic(), 1, { timeoutMs: 30_000 });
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
  }, 60_000);

  it("places the labels of a turned sheet with a crop box in the visible page's frame", async () => {
    const document = await PDFDocument.create();
    const page = document.addPage([1000, 700]);
    page.setCropBox(50, 40, 900, 600);
    page.setRotation(degrees(90));
    // Drawn a quarter turn counter-clockwise, so that the sheet turned clockwise shows it upright: 400 × 250 pt at 288 dpi.
    page.drawImage(await document.embedPng(schematicPng()), { x: 600, y: 150, width: 400, height: 250, rotate: degrees(90) });
    const result = await readPageImageWords(await document.save(), 1, { timeoutMs: 30_000 });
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
  }, 60_000);

  it("stops a program whose memory passes its budget, and says the page was not all read", async () => {
    const result = await readPageImageWords(await planWithSchematic(), 1, { timeoutMs: 30_000,
      memoryBytes: { crop: 16 * 1024 ** 2, read: 16 * 1024 ** 2 } });
    expect(result.complete).toBe(false);
    expect(result.texts).toEqual([]);
    expect(result.failure).toMatch(/^crop: \d+ MB resident$/);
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
    const result = await readPageImageWords(await document.save(), 1, { timeoutMs: 30_000 });
    expect(result.schematics).toHaveLength(1);
    expect(result.schematics![0].letter).toBe("E");
    const box = result.schematics![0].box;
    expect([box.x0, box.y0, box.x1, box.y1].map((value) => Math.round(value))).toEqual([100, 100, 500, 350]);
  }, 60_000);

  it("reads nothing, and loads no model, on a page without an image or an empty page", async () => {
    const document = await PDFDocument.create();
    document.addPage([600, 400]).drawText("WC fictif", { x: 100, y: 200, size: 12 });
    document.addPage([600, 400]);
    const bytes = await document.save();
    await expect(readPageImageWords(bytes, 1, { timeoutMs: 15_000 })).resolves.toEqual({ texts: [], complete: true, failure: null });
    await expect(readPageImageWords(bytes, 2, { timeoutMs: 15_000 })).resolves.toEqual({ texts: [], complete: true, failure: null });
  }, 30_000);
});
