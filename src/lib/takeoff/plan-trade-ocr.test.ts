import { createCanvas } from "@napi-rs/canvas";
import { degrees, PDFDocument } from "pdf-lib";
import type { PDFPageProxy } from "pdfjs-dist";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OcrReply, ZoneRaster } from "@/lib/imports/pdf-zone-reader-ocr";
import { searchPlanSheet } from "./plan-search";
import { detectTradeLabels } from "./plan-trade-detection";
import { readTradeScan } from "./plan-trade-ocr";

vi.mock("pdfjs-dist", async () => await import("pdfjs-dist/legacy/build/pdf.mjs"));

afterEach(() => vi.unstubAllGlobals());

// Render with PDF.js. Only the recognition of ink inside the OCR worker is simulated.
function worker(reply: (image: ZoneRaster) => OcrReply) {
  const terminate = vi.fn();
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  vi.stubGlobal("Worker", class {
    terminate = terminate;
    onmessage!: (message: { data: OcrReply }) => void;
    postMessage(image: ZoneRaster) { this.onmessage({ data: reply(image) }); }
  });
  return terminate;
}

describe("readTradeScan", () => {
  it.each([
    [0, 100, 234.25, 40, 16],
    [90, 50, 100, 16, 40],
    [180, 360.25, 50, 40, 16],
    [270, 234.25, 360.25, 16, 40],
  ])("returns the printed box on a fractional CropBox rotated %i degrees", async (rotation, x, y, w, h) => {
    const doc = await PDFDocument.create();
    const sheet = doc.addPage([600, 400]);
    sheet.setCropBox(10, 20, 500.25, 300.25);
    sheet.setRotation(degrees(rotation));
    sheet.drawRectangle({ x: 110, y: 70, width: 40, height: 16 });
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({ data: await doc.save() });
    try {
      const page = await (await task.promise).getPage(1);
      const terminate = worker(({ width, rgba }) => {
        const dark = (left: number, top: number) => rgba[4 * (Math.floor(top * 3) * width + Math.floor(left * 3))] < 128;
        expect(dark(x + w / 2, y + h / 2)).toBe(true);
        expect(dark(x - 1, y + h / 2)).toBe(false);
        return { tokens: [{ str: "LAVABO", x: 3 * x, y: 3 * (y + h), w: 3 * w, h: 3 * h, confidence: 0.96 }] };
      });
      const result = await readTradeScan(page, "scan#1", new AbortController().signal);
      expect(terminate).toHaveBeenCalledOnce();
      expect(result.size).toEqual(rotation % 180 ? { width: 300.25, height: 500.25 } : { width: 500.25, height: 300.25 });
      expect(searchPlanSheet(result, "lavabo")).toMatchObject([{ sheetId: "scan#1", box: { x0: x, y0: y, x1: x + w, y1: y + h } }]);
    } finally {
      await task.destroy();
    }
  });

  const page = {
    getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 80 * scale }),
    render: () => ({ promise: Promise.resolve() }),
  } as unknown as PDFPageProxy;

  it("keeps weak boxes as obstacles and discards malformed geometry", async () => {
    const token = { str: "Porte", x: 30, y: 40, w: 30, h: 12, confidence: 0.85 };
    worker(() => ({ tokens: [token, { ...token, clipped: true }, { ...token, confidence: undefined }, { ...token, confidence: 0.84 },
      { ...token, confidence: NaN }, { ...token, w: 0 }, { ...token, x: 298 }, { ...token, y: 5 }] }));
    const result = await readTradeScan(page, "plan#2", new AbortController().signal);
    expect(result.pieces).toHaveLength(5);
    expect(result.pieces[0]).toMatchObject({ text: "Porte", x: 10, height: 4 });
    expect([...result.uncertain]).toEqual([1, 2, 3, 4]);
  });

  it("rejects a whole label with an uncertain qualifier while keeping nearby complete labels", async () => {
    const word = (str: string, x: number, y: number, confidence = 0.97) =>
      ({ str, x, y, w: 6 * str.length, h: 12, confidence });
    worker(() => ({ tokens: [
      word("Mur", 12, 24), word("béton", 33, 24), word("armé", 66, 24, 0.84), word("Mur béton", 180, 24),
      word("Mur béton", 12, 60), word("à déposer", 69, 60, 0.8),
      word("Mur béton", 12, 96), { ...word("armé", 69, 96), clipped: true },
      word("Mur béton", 12, 132), word("?", 69, 132, 0.6),
      word("Mur béton", 12, 168),
    ] }));
    const result = await readTradeScan(page, "plan#2", new AbortController().signal);
    expect(detectTradeLabels(result, "Mur béton").map(({ box }) => [box.x0, box.y1])).toEqual([[60, 8], [4, 56]]);
    expect(detectTradeLabels(result, "Mur béton armé")).toEqual([]);
  });

  it("rejects an oversized sheet before allocating a canvas", async () => {
    const oversized = { getViewport: () => ({ width: 9000, height: 1200 }) } as unknown as PDFPageProxy;
    const { ZoneRasterTooLargeError } = await import("@/lib/imports/pdf-zone-reader-ocr");
    await expect(readTradeScan(oversized, "plan#1", new AbortController().signal)).rejects.toBeInstanceOf(ZoneRasterTooLargeError);
  });

  it("cancels the worker on page change and refuses even a late reply", async () => {
    const controller = new AbortController();
    const terminate = worker(() => { controller.abort(); return { tokens: [] }; });
    await expect(readTradeScan(page, "plan#1", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(terminate).toHaveBeenCalled();
  });

  it("distinguishes a failed scan from a sheet with no matches", async () => {
    const terminate = worker(() => ({ error: "Lecture impossible." }));
    await expect(readTradeScan(page, "plan#1", new AbortController().signal)).rejects.toThrow("Lecture impossible.");
    expect(terminate).toHaveBeenCalledOnce();
  });
});
