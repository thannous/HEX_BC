import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";

import { drawFixture, type FixtureCopy } from "@/lib/takeoff/count-marks-symbol-fixture.test-utils";
import { indexInkPage, inkPattern, inkSymbolHits, withPrintedCopies, type InkPage } from "@/lib/takeoff/count-marks-symbol-ink";
import { COPY_FAMILIES, fictionalCopySheets } from "@/lib/takeoff/bench/count-pins/fiction-copies";
import { vectorPattern } from "@/lib/takeoff/count-marks-symbol-vector";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";

// The copies of a fictional fixture (count-marks-symbol-fixture.test-utils.ts), one kind of difference a row.
const WIDTH = 900, HEIGHT = 700;
const GREY = rgb(0.6, 0.6, 0.6);
const MODEL = { x: 60, y: 60 };
const HALF = 17;

const COPIES: Record<"same" | "hidden" | "pen" | "size" | "extra" | "filled", FixtureCopy[]> = {
  same: [
    { x: 160, y: 60 }, { x: 260, y: 60, angle: 90 }, { x: 360, y: 60, angle: 180 }, { x: 460, y: 60, angle: 37 },
    { x: 560, y: 60, mirrored: true }, { x: 660, y: 60, angle: -65, mirrored: true },
    // The same curve cut into other chords, as an export does once the block is turned.
    { x: 760, y: 60, angle: 25, chords: 77 },
    // Under a pipe and against a wall.
    { x: 160, y: 160 },
  ],
  hidden: [{ x: 60, y: 260, without: "seat" }, { x: 160, y: 260, without: "seat", angle: 90 }],
  pen: [{ x: 60, y: 360, pen: GREY }, { x: 160, y: 360, pen: GREY, angle: 45 }],
  size: [{ x: 60, y: 460, scale: 0.6 }, { x: 160, y: 460, scale: 1.5, angle: 90 }],
  extra: [{ x: 60, y: 560, extra: true }],
  filled: [{ x: 160, y: 560, filled: true }],
};

let page: InkPage;
const box = (x: number, y: number, half = HALF) => ({ x0: x - half, y0: y - half, x1: x + half, y1: y + half });

beforeAll(async () => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([WIDTH, HEIGHT]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  drawFixture(sheet, MODEL);
  for (const copy of Object.values(COPIES).flat()) drawFixture(sheet, copy);
  const blue = rgb(0, 0, 1);
  for (const dy of [-1.5, 1.5]) sheet.drawLine({ start: { x: 100, y: HEIGHT - 162 + dy }, end: { x: 300, y: HEIGHT - 158 + dy }, thickness: 0.4, color: blue });
  sheet.drawLine({ start: { x: 145.5, y: HEIGHT - 120 }, end: { x: 145.5, y: HEIGHT - 200 }, thickness: 1, color: GREY });
  // Drawings of the same sizes that are not the fixture: a table's cells, a hatch, concentric circles.
  for (let i = 0; i < 12; i++) {
    sheet.drawRectangle({ x: 400 + 40 * i, y: HEIGHT - 480, width: 28, height: 16, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
    sheet.drawEllipse({ x: 420 + 40 * i, y: HEIGHT - 420, xScale: 10, yScale: 7, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
  }
  for (let i = 0; i < 120; i++) sheet.drawLine({ start: { x: 400 + i * 3, y: 60 }, end: { x: 430 + i * 3, y: 140 }, thickness: 0.3, color: rgb(0, 0, 0) });
  sheet.drawText("LOCAL", { x: 250, y: HEIGHT - 300, size: 9, font });
  page = indexInkPage(await extractVectorPage(await pdf.save(), 1, { includeFilledSymbols: true }));
}, 30_000);

const search = (scale?: number) => {
  const pattern = inkPattern(page, box(MODEL.x, MODEL.y))!;
  return inkSymbolHits(page, pattern, { deadline: performance.now() + 20_000, model: box(MODEL.x, MODEL.y), scale });
};
const near = <T extends { x: number; y: number }>(hits: readonly T[], { x, y }: { x: number; y: number }) =>
  hits.find((hit) => Math.hypot(hit.x - x, hit.y - y) < 3);

describe("inkSymbolHits", () => {
  it("finds a fixture of too many strokes for the vertex matcher, turned, mirrored, cut elsewhere, under a pipe", () => {
    const { x0, y0, x1, y1 } = box(MODEL.x, MODEL.y);
    expect(vectorPattern(page.page, { x0: x0 / WIDTH, y0: y0 / HEIGHT, x1: x1 / WIDTH, y1: y1 / HEIGHT })).toBeNull();
    const { hits, limited } = search();
    expect(limited).toBe(false);
    for (const copy of COPIES.same) expect(near(hits, copy)?.doubts, JSON.stringify(copy)).toEqual([]);
    // Nothing else is counted: every other drawing is asked, or not found at all.
    expect(hits.filter(({ doubts, model }) => !doubts.length && !model)).toHaveLength(COPIES.same.length);
    expect(hits.filter(({ model }) => model)).toHaveLength(1);
  });

  it.each([
    ["hidden", "hidden"], ["pen", "pen"], ["size", "size"], ["extra", "text"], ["filled", "fill"],
  ] as const)("asks about the copies that differ: %s", (family, doubt) => {
    const { hits } = search();
    for (const copy of COPIES[family]) expect(near(hits, copy)?.doubts, JSON.stringify(copy)).toContain(doubt);
  });

  it("finds nothing among tables, hatches and ellipses", () => {
    const { hits } = search();
    expect(hits.filter(({ x, y }) => x > 380 && y > 200)).toEqual([]);
  });

  it("refuses what is no symbol: a line, an empty frame, a hatch, a piece of outline", () => {
    expect(inkPattern(page, box(240, 158, 8))).toBeNull();
    expect(inkPattern(page, box(850, 300))).toBeNull();
    expect(inkPattern(page, box(560, HEIGHT - 100, 12))).toBeNull();
    // An arc of an ellipse, a corner of a table's cell.
    expect(inkPattern(page, { x0: 415, y0: 410, x1: 432, y1: 420 })).toBeNull();
    expect(inkPattern(page, { x0: 395, y0: 470, x1: 410, y1: 485 })).toBeNull();
  });

  it("judges the bench's fictional copies as expected, without the vertex matcher", async () => {
    const bytes = await fictionalCopySheets();
    for (const [index, { id, copies }] of COPY_FAMILIES.entries()) {
      const sheet = indexInkPage(await extractVectorPage(bytes, index + 1, { includeFilledSymbols: true }));
      const model = box(copies[0].x, copies[0].y, 13);
      const { hits } = inkSymbolHits(sheet, inkPattern(sheet, model)!, { deadline: performance.now() + 20_000, model });
      for (const copy of copies) {
        const hit = near(hits, copy), where = id + " · " + copy.scenario;
        if (copy.expected === "counted") expect(hit?.doubts, where).toEqual([]);
        // Another symbol is never counted; one it cannot tell apart by its lettering is asked.
        else if (hit) expect(hit.doubts.length, where).toBeGreaterThan(0);
        if (copy.expected === "question") expect(hit, where).toBeDefined();
      }
      expect(hits.filter((hit) => !copies.some((copy) => near([hit], copy))), id).toEqual([]);
    }
  }, 30_000);

  it("stops at its deadline or when told to, and says so", () => {
    const pattern = inkPattern(page, box(MODEL.x, MODEL.y))!;
    expect(inkSymbolHits(page, pattern, { deadline: performance.now() - 1 })).toMatchObject({ limited: true });
    expect(inkSymbolHits(page, pattern, { deadline: Infinity, aborted: () => true })).toMatchObject({ limited: true });
  });

  it("keeps the vertex matcher's judgement where it has one, and never brings back a copy it set aside", () => {
    const [first, second, third] = search().hits.filter(({ doubts }) => !doubts.length);
    const asked = { x: first.x + 1, y: first.y, box: first.box, method: "symbol_vector" as const, confidence: 0.4, doubts: ["stroke" as const] };
    expect(withPrintedCopies({ hits: [asked], setAsideAt: [{ x: second.x, y: second.y }] }, [first, second, third])).toEqual([
      { x: third.x, y: third.y, box: third.box, method: "symbol_vector", confidence: 1, doubts: [] }, asked,
    ]);
  });
});
