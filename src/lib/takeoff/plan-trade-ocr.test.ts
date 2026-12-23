import { createHash } from "node:crypto";
import { createCanvas } from "@napi-rs/canvas";
import { degrees, PDFDocument } from "pdf-lib";
import type { PDFPageProxy } from "pdfjs-dist";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OcrReply, ZoneRaster } from "@/lib/imports/pdf-zone-reader-ocr";
import { searchPlanSheet } from "./plan-search";
import { detectTradeLabels } from "./plan-trade-detection";
import { readPrintedViews } from "./read-printed-views";
import { readTradeScan } from "./plan-trade-ocr";

vi.mock("pdfjs-dist", async () => await import("pdfjs-dist/legacy/build/pdf.mjs"));

afterEach(() => vi.unstubAllGlobals());

// Render with PDF.js. Only the recognition of ink inside the OCR worker is simulated.
function worker(reply: (image: ZoneRaster) => OcrReply) {
  const terminate = vi.fn();
  vi.stubGlobal("navigator", { hardwareConcurrency: 4 });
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

  it("reuses a trade scan for the scale picker after PDF.js has released and reopened the same bytes", async () => {
    const canvas = createCanvas(400, 220);
    const ink = canvas.getContext("2d");
    ink.fillStyle = "white";
    ink.fillRect(0, 0, 400, 220);
    ink.strokeStyle = ink.fillStyle = "black";
    ink.lineWidth = 2;
    ink.strokeRect(10, 10, 380, 200);
    ink.font = "20px sans-serif";
    for (const [label, y] of [["PLAN RDC", 50], ["ECHELLE 1/100", 100], ["LAVABO", 150]] as const) {
      ink.fillText(label, 45, y);
    }
    const document = await PDFDocument.create();
    const sheet = document.addPage([400, 220]);
    sheet.drawImage(await document.embedPng(canvas.toBuffer("image/png")), { width: 400, height: 220 });
    const data = await document.save();
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const token = (str: string, y: number) => ({ str, x: 45 * 3, y: y * 3, w: 150 * 3, h: 20 * 3, confidence: 0.99 });
    const terminate = worker(() => ({ tokens: [token("PLAN RDC", 50), token("ECHELLE 1/100", 100), token("LAVABO", 150)] }));
    for (const tool of ["poste", "scale"]) {
      const task = pdfjs.getDocument({ data: data.slice() });
      try {
        const pdf = await task.promise;
        const page = await pdf.getPage(1);
        const hash = async () => createHash("sha256").update(await pdf.getData()).digest("hex");
        const { signal } = new AbortController();
        if (tool === "poste") {
          const index = await readTradeScan(page, "scan#1", signal, hash);
          expect(detectTradeLabels(index, "Lavabo")).toHaveLength(1);
        } else {
          const result = await readPrintedViews(page, canvas as unknown as HTMLCanvasElement, signal, hash);
          expect(result.views).toMatchObject([{ ratio: 100, ocr: true }]);
        }
      } finally {
        await task.destroy();
      }
    }
    expect(terminate).toHaveBeenCalledOnce();
  });

  const newScan = () => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 80 * scale }),
    render: () => ({ promise: Promise.resolve() }),
  }) as unknown as PDFPageProxy;

  it("keeps weak boxes as obstacles and discards malformed geometry", async () => {
    const token = { str: "Porte", x: 30, y: 40, w: 30, h: 12, confidence: 0.9 };
    worker(() => ({ tokens: [token, { ...token, clipped: true }, { ...token, confidence: undefined }, { ...token, confidence: 0.89 },
      { ...token, confidence: NaN }, { ...token, w: 0 }, { ...token, x: 298 }, { ...token, y: 5 }] }));
    const result = await readTradeScan(newScan(), "plan#2", new AbortController().signal);
    expect(result.pieces).toHaveLength(5);
    expect(result.pieces[0]).toMatchObject({ text: "Porte", x: 10, height: 4 });
    expect([...result.uncertain]).toEqual([1, 2, 3, 4]);
  });

  it("rejects a whole label with an uncertain qualifier while keeping nearby complete labels", async () => {
    const word = (str: string, x: number, y: number, confidence = 0.97) =>
      ({ str, x, y, w: 6 * str.length, h: 12, confidence });
    worker(() => ({ tokens: [
      word("Mur", 12, 24), word("béton", 33, 24), word("armé", 66, 24, 0.89), word("Mur béton", 180, 24),
      word("Mur béton", 12, 60), word("à déposer", 69, 60, 0.8),
      word("Mur béton", 12, 96), { ...word("armé", 69, 96), clipped: true },
      word("Mur béton", 12, 132), word("?", 69, 132, 0.6),
      word("Mur béton", 12, 168),
    ] }));
    const result = await readTradeScan(newScan(), "plan#2", new AbortController().signal);
    expect(detectTradeLabels(result, "Mur béton").map(({ box }) => [box.x0, box.y1])).toEqual([[60, 8], [4, 56]]);
    expect(detectTradeLabels(result, "Mur béton armé")).toEqual([]);
  });

  it("reads a sheet too large for one image part by part, each word where it is printed, a word shared by two parts once", async () => {
    // Three parts side by side, 737 points wide, each begun before the last one ends.
    const wide = { ...newScan(), getViewport: ({ scale = 1 }) => ({ width: 1500 * scale, height: 700 * scale }) } as unknown as PDFPageProxy;
    const zoom = 200 / 72, last = 1500 - 2048 / zoom;
    const word = (str: string, x: number) => ({ str, x: x * zoom, y: 100 * zoom, w: 40 * zoom, h: 10 * zoom, confidence: 0.97 });
    const parts = [[word("LAVABO", 50), word("ÉVIER", 600)], [word("ÉVIER", 600 - last / 2)], [word("BAC", 1200 - last)]];
    const terminate = worker(() => ({ tokens: parts.shift()! }));
    const seen: Array<[number, number]> = [];
    const result = await readTradeScan(wide, "plan#1", new AbortController().signal, undefined,
      { onRead: ({ pieces }, share) => seen.push([pieces.length, share]) });
    expect(seen).toEqual([[2, 1 / 3], [2, 2 / 3]]);
    expect(result.pieces.map(({ text, x, y }) => [text, Math.round(x), Math.round(y)]).sort()).toEqual([["BAC", 1200, 100], ["LAVABO", 50, 100], ["ÉVIER", 600, 100]]);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it("cancels the worker on page change and refuses even a late reply", async () => {
    const controller = new AbortController();
    const terminate = worker(() => { controller.abort(); return { tokens: [] }; });
    await expect(readTradeScan(newScan(), "plan#1", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(terminate).toHaveBeenCalled();
  });

  it("distinguishes a failed scan from a sheet with no matches", async () => {
    const terminate = worker(() => ({ error: "Lecture impossible." }));
    await expect(readTradeScan(newScan(), "plan#1", new AbortController().signal)).rejects.toThrow("Lecture impossible.");
    expect(terminate).toHaveBeenCalledOnce();
  });
});
