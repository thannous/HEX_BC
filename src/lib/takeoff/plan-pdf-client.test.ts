// What « Lire les échelles » and the plan search get from plan-pdf-client.ts when a fictional title block is set in a
// font embedded without its character table: the plan opened by openPlanPdf (pdf.js's legacy build standing in for the
// modern one, as Node needs; the PDF served from a file), its page read by inspectPlanPage and readPlanTexts.
// 1. The scale « 1/100ème » and the format of the title block read only when the font file proves its glyph order.
// 2. A font of unknown order left as pdf.js read it: no scale proposed from guessed digits.
// 3. A page read with the task of another plan decoded by that plan's font: left as read.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { PDFDocument, PDFName } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { contoursFor, glyphs, registerGlyphIndexFont, showGlyphs } from "@/lib/takeoff/vectors/glyph-index-text.test-fixtures";

vi.mock("pdfjs-dist", async () => await import("pdfjs-dist/legacy/build/pdf.mjs"));

const { inspectPlanPage, openPlanPdf, readPlanTexts } = await import("@/lib/takeoff/plan-pdf-client");

const TITLE_BLOCK = ["ECHELLE 1/100ème", "FORMAT A3", "Lot 3 : sanitaires"];
let directory = "";

/** An A3 landscape sheet whose title block is set in a font coded by glyph index named `font`. */
async function sheet(font: string, ratio?: number) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([1190.55, 841.89]);
  if (ratio) page.node.set(PDFName.of("VP"), doc.context.obj([{
    Type: "Viewport", BBox: [0, 0, 1190, 841], Measure: { Type: "Measure", X: [{ C: ratio * 25.4 / 72 }] },
  }]));
  const f1 = registerGlyphIndexFont(doc, font, { contours: contoursFor(TITLE_BLOCK.join(""), 241) });
  page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: doc.context.obj({ F1: f1 }) }));
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(
    TITLE_BLOCK.map((line, index) => `BT /F1 10 Tf 980 ${120 - 20 * index} Td ${showGlyphs(line)} ET`).join("\n"))));
  const file = path.join(directory, `${font}.pdf`);
  await writeFile(file, await doc.save());
  return pathToFileURL(file).href;
}

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "plan-pdf-client-"));
  // The legacy build runs its worker in the process: the worker file openPlanPdf names is the browser's.
  // (pdf.js ships no types for its worker module.)
  const worker = "pdfjs-dist/legacy/build/pdf.worker.mjs";
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = await import(/* @vite-ignore */ worker);
  vi.stubGlobal("window", { location: { origin: "http://localhost" } });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

describe("plan-pdf-client", () => {
  it("reads the scale of a title block set in a font embedded without its character table", async () => {
    const task = await openPlanPdf(await sheet("ABCDEF+ArialMT"));
    try {
      const page = await (await task.promise).getPage(1);
      const info = await inspectPlanPage(page, task);
      expect(info).toMatchObject({ denominator: 100, candidates: [100], multiple: false, kind: "plan" });
      expect(info.words).toBe(TITLE_BLOCK.join(" "));
    } finally {
      await task.destroy();
    }
  });

  it("does not propose a printed scale contradicted by the PDF viewport", async () => {
    const task = await openPlanPdf(await sheet("ABCDEF+ArialMT", 77));
    try {
      const page = await (await task.promise).getPage(1);
      expect(await inspectPlanPage(page, task)).toMatchObject({ denominator: null, candidates: [], denied: true });
    } finally {
      await task.destroy();
    }
  });

  it("proposes no scale from a font of unknown order, nor from the font of another plan", async () => {
    const georgia = await openPlanPdf(await sheet("ABCDEF+Georgia"));
    const arial = await openPlanPdf(await sheet("GHIJKL+ArialMT"));
    try {
      const page = await (await georgia.promise).getPage(1);
      const info = await inspectPlanPage(page, georgia);
      expect(info).toMatchObject({ denominator: null, candidates: [] });
      expect(info.words).toBe(TITLE_BLOCK.map(glyphs).join(" "));
      // Read with the task of a plan whose page prints the same codes in a font that proves them: still as read.
      expect((await readPlanTexts(await (await arial.promise).getPage(1), arial)).texts.map((text) => text.str)).toEqual(TITLE_BLOCK);
      expect((await readPlanTexts(page, arial)).texts.map((text) => text.str)).toEqual(TITLE_BLOCK.map(glyphs));
    } finally {
      await georgia.destroy();
      await arial.destroy();
    }
  });
});
