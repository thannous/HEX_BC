import { PDFDocument, rgb, StandardFonts, type PDFPage } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";

import { drawFixture, type FixtureCopy } from "@/lib/takeoff/count-marks-symbol-fixture.test-utils";
import { indexInkPage, inkPattern, inkSymbolHits, withPrintedCopies, type InkPage } from "@/lib/takeoff/count-marks-symbol-ink";
import { COPY_FAMILIES, fictionalCopySheets } from "@/lib/takeoff/bench/count-pins/fiction-copies";
import { sizedHits, vectorPattern, vectorSymbolHits } from "@/lib/takeoff/count-marks-symbol-vector";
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
  page = indexInkPage(await extractVectorPage(await pdf.save(), 1, { includeFilledSymbols: true }))!;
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
      const sheet = indexInkPage(await extractVectorPage(bytes, index + 1, { includeFilledSymbols: true }))!;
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
    expect(indexInkPage(page.page, () => true)).toBeNull();
    const pattern = inkPattern(page, box(MODEL.x, MODEL.y))!;
    expect(inkSymbolHits(page, pattern, { deadline: performance.now() - 1 })).toMatchObject({ limited: true });
    expect(inkSymbolHits(page, pattern, { deadline: Infinity, aborted: () => true })).toMatchObject({ limited: true });
  });

  it("adds to the vertex matcher's copies those it did not answer for, wherever each centres them", async () => {
    // A square with its lead, a separate path: the vertex matcher takes both, this one leaves out the lead, which goes on.
    const pdf = await PDFDocument.create(), sheet = pdf.addPage([400, 300]);
    const line = (x0: number, y0: number, x1: number, y1: number) =>
      sheet.drawLine({ start: { x: x0, y: 300 - y0 }, end: { x: x1, y: 300 - y1 }, thickness: 0.4, color: rgb(0, 0, 0) });
    for (const x of [60, 150, 240]) {
      for (const size of [8, 4]) sheet.drawRectangle({ x: x - size / 2, y: 200 - size / 2, width: size, height: size, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
      line(x + 4, 100, x + 20, 100);
    }
    for (const x of [60, 150, 240]) line(x + 20, 100, x + 56, 100);
    // And one the vertex matcher cannot pair: its sides are cut in two.
    for (const h of [4, 2]) for (const [a, b, u, v] of [[-h, -h, 0, -h], [0, -h, h, -h], [-h, h, 0, h], [0, h, h, h], [-h, -h, -h, 0], [-h, 0, -h, h], [h, -h, h, 0], [h, 0, h, h]]) {
      line(60 + a, 200 + b, 60 + u, 200 + v);
    }
    const page = await extractVectorPage(await pdf.save(), 1, { includeFilledSymbols: true }), ink = indexInkPage(page)!;
    const model = { x0: 54, y0: 92, x1: 82, y1: 108 };
    const paired = vectorSymbolHits(page, vectorPattern(page, { x0: 54 / 400, y0: 92 / 300, x1: 82 / 400, y1: 108 / 300 })!, performance.now() + 20_000);
    const inked = inkSymbolHits(ink, inkPattern(ink, model)!, { deadline: performance.now() + 20_000, model, taken: paired.judged, paired: paired.copies });
    const merged = withPrintedCopies(sizedHits(paired.copies, inked.reference), inked.hits).map(({ x, y }) => [Math.round(x), Math.round(y)]);
    expect(merged.sort((a, b) => a[1] - b[1] || a[0] - b[0])).toEqual([[68, 100], [158, 100], [248, 100], [60, 200]]);
  });

  it("counts a turned row of long symbols, whichever matcher finds each", async () => {
    const pdf = await PDFDocument.create(), sheet = pdf.addPage([400, 300]);
    const put = (x: number, y: number, angle: number, whole: boolean) => {
      for (const [w, h] of [[15, 4], [10, 2]]) {
        const at = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([a, b]) => ({ x: x + a * Math.cos(angle) - b * Math.sin(angle), y: y + a * Math.sin(angle) + b * Math.cos(angle) }));
        if (whole) sheet.drawSvgPath(at.map((p, i) => (i ? "L" : "M") + p.x + " " + p.y).join(" ") + " Z", { x: 0, y: 300, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
        else for (const i of [0, 2, 1, 3]) sheet.drawLine({ start: { x: at[i].x, y: 300 - at[i].y }, end: { x: at[(i + 1) % 4].x, y: 300 - at[(i + 1) % 4].y }, thickness: 0.4, color: rgb(0, 0, 0) });
      }
    };
    put(50, 50, 0, true);
    const row = Array.from({ length: 9 }, (_, i) => ({ x: 250 - 11 * i * Math.SQRT1_2, y: 80 + 11 * i * Math.SQRT1_2 }));
    row.forEach(({ x, y }, i) => put(x, y, Math.PI / 4, i % 2 === 0));
    const page = await extractVectorPage(await pdf.save(), 1, { includeFilledSymbols: true }), ink = indexInkPage(page)!;
    const model = box(50, 50);
    const paired = vectorSymbolHits(page, vectorPattern(page, { x0: 33 / 400, y0: 33 / 300, x1: 67 / 400, y1: 67 / 300 })!, performance.now() + 20_000);
    const inked = inkSymbolHits(ink, inkPattern(ink, model)!, { deadline: performance.now() + 20_000, model, taken: paired.judged, paired: paired.copies });
    const merged = withPrintedCopies(sizedHits(paired.copies, inked.reference), inked.hits);
    expect(merged).toHaveLength(10);
    for (const copy of row) expect(merged.filter((hit) => Math.hypot(hit.x - copy.x, hit.y - copy.y) < 1)).toHaveLength(1);
  });

  it("asks about a copy crossed by a bar when every side is a separate stroke", async () => {
    const pdf = await PDFDocument.create(), sheet = pdf.addPage([400, 300]);
    const line = (x0: number, y0: number, x1: number, y1: number) =>
      sheet.drawLine({ start: { x: x0, y: 300 - y0 }, end: { x: x1, y: 300 - y1 }, thickness: 0.4, color: rgb(0, 0, 0) });
    for (const x of [60, 150, 240]) for (const h of [9, 4]) {
      for (const [a, b, u, v] of [[-h, -h, h, -h], [h, -h, h, h], [h, h, -h, h], [-h, h, -h, -h]]) line(x + a, 100 + b, x + u, 100 + v);
    }
    line(231, 100, 249, 100);
    const page = await extractVectorPage(await pdf.save(), 1, { includeFilledSymbols: true }), ink = indexInkPage(page)!;
    const paired = vectorSymbolHits(page, vectorPattern(page, { x0: 50 / 400, y0: 90 / 300, x1: 70 / 400, y1: 110 / 300 })!, performance.now() + 20_000);
    expect(near(paired.hits, { x: 240, y: 100 })?.doubts).toEqual([]);
    const model = box(60, 100, 10);
    const inked = inkSymbolHits(ink, inkPattern(ink, model)!, { deadline: performance.now() + 20_000, model, taken: paired.judged, paired: paired.copies });
    const merged = withPrintedCopies(sizedHits(paired.copies, inked.reference), inked.hits);
    expect(merged.map(({ x, doubts }) => [Math.round(x), doubts])).toEqual([[60, []], [150, []], [240, ["text"]]]);
    expect(merged[2].confidence).toBeLessThan(1);
  });

  it("measures the copies of both matchers against one size", async () => {
    // On another page: a copy drawn whole, three times the example, and one of its size cut into strokes only the ink reads.
    const square = (sheet: PDFPage, x: number, y: number, size: number, cut = false) => {
      for (const h of [size, size / 2]) {
        const at = [[-h, -h], [h, -h], [h, h], [-h, h]].map(([a, b]) => ({ x: x + a, y: 300 - (y + b) }));
        if (!cut) sheet.drawRectangle({ x: x - h, y: 300 - y - h, width: 2 * h, height: 2 * h, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
        else for (const i of [0, 2, 1, 3]) sheet.drawLine({ start: at[i], end: at[(i + 1) % 4], thickness: 0.4, color: rgb(0, 0, 0) });
      }
    };
    const read = async (draw: (sheet: PDFPage) => void) => {
      const pdf = await PDFDocument.create();
      draw(pdf.addPage([400, 300]));
      return extractVectorPage(await pdf.save(), 1, { includeFilledSymbols: true });
    };
    const source = await read((sheet) => square(sheet, 60, 60, 8));
    const other = await read((sheet) => { square(sheet, 100, 100, 24); square(sheet, 250, 100, 8, true); });
    const paired = vectorSymbolHits(other, vectorPattern(source, { x0: 50 / 400, y0: 50 / 300, x1: 70 / 400, y1: 70 / 300 })!, performance.now() + 20_000);
    expect(near(paired.hits, { x: 100, y: 100 })?.doubts).toEqual([]);
    const inked = inkSymbolHits(indexInkPage(other)!, inkPattern(indexInkPage(source)!, box(60, 60, 10))!,
      { deadline: performance.now() + 20_000, taken: paired.judged, paired: paired.copies });
    const merged = withPrintedCopies(sizedHits(paired.copies, inked.reference), inked.hits);
    expect(near(merged, { x: 250, y: 100 })?.doubts).toEqual([]);
    expect(near(merged, { x: 100, y: 100 })?.doubts).toEqual(["size"]);
  });

  describe("on small drawings of a few strokes", () => {
    async function drawing(draw: (page: PDFPage, line: (x0: number, y0: number, x1: number, y1: number) => void) => void) {
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([400, 300]);
      draw(sheet, (x0, y0, x1, y1) => sheet.drawLine({ start: { x: x0, y: 300 - y0 }, end: { x: x1, y: 300 - y1 }, thickness: 0.4, color: rgb(0, 0, 0) }));
      return indexInkPage(await extractVectorPage(await pdf.save(), 1, { includeFilledSymbols: true }))!;
    }
    const find = (sheet: InkPage, model: ReturnType<typeof box>, deadline = performance.now() + 20_000) =>
      inkSymbolHits(sheet, inkPattern(sheet, model)!, { deadline, model });

    it("counts two long symbols side by side", async () => {
      const sheet = await drawing((page) => {
        for (const y of [60, 96]) page.drawRectangle({ x: 50, y: 300 - y - 2.5, width: 100, height: 5, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
      });
      const { hits } = find(sheet, { x0: 45, y0: 55, x1: 155, y1: 65 });
      expect(near(hits, { x: 100, y: 96 })?.doubts).toEqual([]);
    });

    it("counts every narrow symbol of a tight row", async () => {
      const at = Array.from({ length: 20 }, (_, i) => 60 + 6 * i);
      const sheet = await drawing((page, line) => {
        for (const x of at) {
          page.drawRectangle({ x: x - 2.5, y: 230, width: 5, height: 20, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
          line(x - 2.5, 55, x + 2.5, 65);
        }
      });
      const { hits } = find(sheet, { x0: 57, y0: 48, x1: 63, y1: 72 });
      expect(hits.filter(({ doubts }) => !doubts.length).map(({ x }) => Math.round(x)).sort((a, b) => a - b)).toEqual(at);
    });

    it("counts copies standing edge to edge, or against a wall", async () => {
      const at = [...Array.from({ length: 5 }, (_, i) => ({ x: 120 + 20 * i, y: 60 })), { x: 120, y: 150 }, { x: 180, y: 150 }];
      const sheet = await drawing((page, line) => {
        for (const { x, y } of [{ x: 60, y: 60 }, ...at]) {
          page.drawRectangle({ x: x - 10, y: 300 - y - 6, width: 20, height: 12, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
          page.drawEllipse({ x, y: 300 - y, xScale: 4, yScale: 4, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
        }
        line(80, 144, 300, 144);
      });
      const { hits } = find(sheet, box(60, 60, 13));
      for (const copy of at) expect(near(hits, copy)?.doubts, JSON.stringify(copy)).toEqual([]);
    });

    it("asks about the cells of a grid of the symbol's size", async () => {
      const sheet = await drawing((page, line) => {
        for (const x of [60, 100]) page.drawRectangle({ x: x - 8, y: 232, width: 16, height: 16, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
        for (let i = 0; i <= 6; i++) line(150, 100 + 16 * i, 310, 100 + 16 * i);
        // Every other bay, then the others: each tee is a stroke of its own.
        for (const odd of [0, 1]) for (let i = 0; i <= 10; i++) for (let j = odd; j < 6; j += 2) line(150 + 16 * i, 100 + 16 * j, 150 + 16 * i, 116 + 16 * j);
      });
      const { hits } = find(sheet, box(60, 60, 12));
      expect(near(hits, { x: 100, y: 60 })?.doubts).toEqual([]);
      const cells = hits.filter(({ y }) => y > 90);
      expect(cells.length).toBeGreaterThan(0);
      expect(cells.every(({ doubts }) => doubts.includes("stroke"))).toBe(true);
    });

    it("measures no size against the cells of a grid", async () => {
      const sheet = await drawing((page, line) => {
        page.drawRectangle({ x: 40, y: 220, width: 40, height: 40, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
        for (let i = 0; i <= 6; i++) line(150, 100 + 20 * i, 350, 100 + 20 * i);
        for (const odd of [0, 1]) for (let i = 0; i <= 10; i++) for (let j = odd; j < 6; j += 2) line(150 + 20 * i, 100 + 20 * j, 150 + 20 * i, 120 + 20 * j);
      });
      const source = await drawing((page) => page.drawRectangle({ x: 50, y: 230, width: 20, height: 20, borderColor: rgb(0, 0, 0), borderWidth: 0.4 }));
      const { hits, limited, reference } = inkSymbolHits(sheet, inkPattern(source, box(60, 60, 13))!, { deadline: performance.now() + 20_000 });
      expect(limited).toBe(false);
      expect(reference).toBeCloseTo(2, 1);
      expect(near(hits, { x: 60, y: 60 })?.doubts).toEqual([]);
      expect(hits.filter(({ doubts }) => !doubts.length)).toHaveLength(1);
    });

    it("asks about an outline in another colour around the same fill", async () => {
      const sheet = await drawing((page) => {
        for (const [x, outline] of [[60, rgb(0, 0, 0)], [120, rgb(0, 0, 0)], [180, rgb(0.6, 0.6, 0.6)]] as const) {
          page.drawRectangle({ x: x - 10, y: 230, width: 20, height: 20, color: rgb(1, 0, 0) });
          const at = [[-10, 230], [10, 230], [10, 250], [-10, 250]].map(([a, y]) => ({ x: x + a, y }));
          for (const i of [0, 2, 1, 3]) page.drawLine({ start: at[i], end: at[(i + 1) % 4], thickness: 0.4, color: outline });
        }
      });
      const { hits } = find(sheet, box(60, 60, 13));
      expect(near(hits, { x: 120, y: 60 })?.doubts).toEqual([]);
      expect(near(hits, { x: 180, y: 60 })?.doubts).toEqual(["pen"]);
    });

    it("counts a symmetrical symbol turned with the colour drawn over two of its sides", async () => {
      const sheet = await drawing((page) => {
        for (const [i, x] of [60, 120, 180, 240].entries()) {
          page.drawRectangle({ x: x - 10, y: 230, width: 20, height: 20, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
          const at = [[-10, 230], [10, 230], [10, 250], [-10, 250]].map(([a, y]) => ({ x: x + a, y }));
          for (const side of [i, i + 1]) page.drawLine({ start: at[side % 4], end: at[(side + 1) % 4], thickness: 0.4, color: rgb(1, 0, 0) });
        }
      });
      const { hits } = find(sheet, box(60, 60, 13));
      for (const x of [120, 180, 240]) expect(near(hits, { x, y: 60 })?.doubts, String(x)).toEqual([]);
    });

    it("leaves out of a symbol's lettering an annotation taller than it", async () => {
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([400, 300]), font = await pdf.embedFont(StandardFonts.Helvetica);
      for (const x of [60, 160]) {
        sheet.drawRectangle({ x: x - 10, y: 230, width: 20, height: 20, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
        sheet.drawText("A", { x: x - 8, y: 238, size: 5, font });
      }
      sheet.drawText("I", { x: 155, y: 225, size: 40, font });
      const page = indexInkPage(await extractVectorPage(await pdf.save(), 1, { includeFilledSymbols: true }))!;
      const { hits, setAside } = find(page, box(60, 60, 13));
      expect(setAside).toBe(0);
      expect(near(hits, { x: 160, y: 60 })?.doubts).toEqual([]);
    });

    it("reads the lettering of a symmetrical symbol in the turn that fits it", async () => {
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([400, 300]), font = await pdf.embedFont(StandardFonts.Helvetica);
      const corners = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
      for (const [x, order] of [[60, [0, 1, 2, 3, 0]], [160, [0, 3, 2, 1, 0]], [260, [2, 1, 0, 3, 2]]] as const) {
        for (let i = 1; i < order.length; i++) {
          const [p, q] = [corners[order[i - 1]], corners[order[i]]];
          sheet.drawLine({ start: { x: x + p[0], y: 240 - p[1] }, end: { x: x + q[0], y: 240 - q[1] }, thickness: 0.4, color: rgb(0, 0, 0) });
        }
        sheet.drawText("R1", { x: x - 4, y: 242, size: 5, font });
        sheet.drawText("R2", { x: x - 4, y: 233, size: 5, font });
      }
      const page = indexInkPage(await extractVectorPage(await pdf.save(), 1, { includeFilledSymbols: true }))!;
      const { hits, setAside } = find(page, box(60, 60, 13));
      expect(setAside).toBe(0);
      for (const x of [160, 260]) expect(near(hits, { x, y: 60 })?.doubts, String(x)).toEqual([]);
    });

    it("reads the lettering of a turned copy in its own outline, not in the page's box around it", async () => {
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([400, 300]), font = await pdf.embedFont(StandardFonts.Helvetica);
      const corners = [[-15, -5], [15, -5], [15, 5], [-15, 5], [-15, -5], [15, 5]];
      for (const [x, angle] of [[60, 0], [160, Math.PI / 4]]) {
        const at = corners.map(([a, b]) => ({ x: x + a * Math.cos(angle) - b * Math.sin(angle), y: 240 - (a * Math.sin(angle) + b * Math.cos(angle)) }));
        for (let i = 1; i < at.length; i++) sheet.drawLine({ start: at[i - 1], end: at[i], thickness: 0.4, color: rgb(0, 0, 0) });
        sheet.drawText("V", { x: x - 2, y: 238, size: 5, font });
      }
      sheet.drawText("R1", { x: 165, y: 246, size: 4, font });
      const page = indexInkPage(await extractVectorPage(await pdf.save(), 1, { includeFilledSymbols: true }))!;
      const { hits, setAside } = find(page, { x0: 43, y0: 53, x1: 77, y1: 67 });
      expect(near(hits, { x: 160, y: 60 })?.doubts).toEqual([]);
      expect(setAside).toBe(0);
    });

    it("reads lettering kept upright in a turned symbol", async () => {
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([400, 300]), font = await pdf.embedFont(StandardFonts.Helvetica);
      // No turn of this outline fits another.
      const corners = [[-12, -10], [12, -10], [12, 10], [-6, 10], [-12, 2], [-12, -10]];
      for (const [x, sign, rows] of [[60, 1, ["R1", "R2"]], [160, -1, ["R1", "R2"]], [260, -1, ["R2", "R1"]]] as const) {
        for (let i = 1; i < corners.length; i++) {
          const [p, q] = [corners[i - 1], corners[i]];
          sheet.drawLine({ start: { x: x + sign * p[0], y: 240 - sign * p[1] }, end: { x: x + sign * q[0], y: 240 - sign * q[1] }, thickness: 0.4, color: rgb(0, 0, 0) });
        }
        rows.forEach((row, i) => sheet.drawText(row, { x: x - 3, y: 241 - 7 * i, size: 5, font }));
      }
      const page = indexInkPage(await extractVectorPage(await pdf.save(), 1, { includeFilledSymbols: true }))!;
      const { hits, setAside } = find(page, box(60, 60, 14));
      expect(near(hits, { x: 160, y: 60 })?.doubts).toEqual([]);
      expect(near(hits, { x: 260, y: 60 })).toBeUndefined();
      expect(setAside).toBe(1);
    });

    it("asks about a copy that rests on overlapping contours of one fill", async () => {
      const sheet = await drawing((page) => {
        for (const x of [60, 120]) for (const at of [-10, -4]) {
          page.drawRectangle({ x: x + at, y: 240 + at, width: 14, height: 14, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
        }
        // The union of the same two squares, painted in one go: their sides inside it are not seen.
        page.drawSvgPath("M 170 56 H 184 V 70 H 170 Z M 176 50 H 190 V 64 H 176 Z", { x: 0, y: 300, color: rgb(0, 0, 0) });
      });
      const { hits } = find(sheet, box(60, 60, 13));
      expect(near(hits, { x: 120, y: 60 })?.doubts).toEqual([]);
      expect(near(hits, { x: 180, y: 60 })?.doubts).toEqual(["fill"]);
    });

    it("asks about a bar drawn in one stroke across the symbol's own, up to its outline", async () => {
      const sheet = await drawing((page, line) => {
        for (const x of [60, 160]) {
          page.drawRectangle({ x: x - 10, y: 230, width: 20, height: 20, borderColor: rgb(0, 0, 0), borderWidth: 0.4 });
          line(x, 52, x, 68);
        }
        line(150, 60, 170, 60);
      });
      const { hits } = find(sheet, box(60, 60, 13));
      expect(near(hits, { x: 160, y: 60 })?.doubts).toContain("text");
    });

    it("tells a filled ring from a filled square, and from one whose hole is painted over in white", async () => {
      const ring = (x: number) => `M ${x - 10} 50 H ${x + 10} V 70 H ${x - 10} Z M ${x - 5} 55 V 65 H ${x + 5} V 55 Z`;
      const sheet = await drawing((page) => {
        const paint = (path: string, color = rgb(0, 0, 0)) => page.drawSvgPath(path, { x: 0, y: 300, color });
        paint(ring(60));
        paint(ring(120));
        paint("M 170 50 H 190 V 70 H 170 Z");
        paint("M 230 50 H 250 V 70 H 230 Z");
        paint("M 235 55 H 245 V 65 H 235 Z", rgb(1, 1, 1));
      });
      const { hits } = find(sheet, box(60, 60, 13));
      expect(near(hits, { x: 120, y: 60 })?.doubts).toEqual([]);
      expect(near(hits, { x: 180, y: 60 })?.doubts ?? ["none"]).not.toEqual([]);
      expect(near(hits, { x: 240, y: 60 })?.doubts ?? ["none"]).not.toContain("fill");
    });
  });
});
