import { describe, expect, it } from "vitest";

import {
  OCR_IMAGE_MAX_PAGE_SHARE, OCR_IMAGE_MIN_SIDE_PT, OCR_MIN_SOURCE_DPI, OCR_MIN_VISIBLE_SHARE, OCR_PAGE_MAX_IMAGES, OCR_RENDER_DPI, OCR_RENDER_MAX_PIXELS,
  OCR_RENDER_MAX_SIDE_PX, ocrPageTexts,
} from "./count-mark-label-ocr";
import { imageRgba, ocrImagePlacements, ocrRenderScale } from "./count-mark-label-ocr-child.mjs";

// Fictional operator codes and lists, in the shape pdf.js gives them (fnArray, argsArray).
const OPS = { save: 10, restore: 11, transform: 12, paintFormXObjectBegin: 74, paintFormXObjectEnd: 75, paintImageXObject: 85,
  paintInlineImageXObject: 86, paintImageXObjectRepeat: 88, clip: 29, eoClip: 30, constructPath: 91, beginGroup: 76, endGroup: 77, setGState: 9 };
const limits = { minSidePt: OCR_IMAGE_MIN_SIDE_PT, maxPageShare: OCR_IMAGE_MAX_PAGE_SHARE, minSourceDpi: OCR_MIN_SOURCE_DPI,
  maxImages: OCR_PAGE_MAX_IMAGES, minVisibleShare: OCR_MIN_VISIBLE_SHARE };
type Op = [number, unknown[] | null];
const placed = (matrix: number[], pixels: [number, number], id = "img"): Op[] =>
  [[OPS.save, null], [OPS.transform, matrix], [OPS.paintImageXObject, [id, ...pixels]], [OPS.restore, null]];
const read = (ops: Op[], transform: number[], page: { width: number; height: number }) =>
  ocrImagePlacements(ops.map(([fn]) => fn), ops.map(([, args]) => args), OPS, transform, page, limits).placements;

// A sheet of 1200 × 800 points (y up in PDF space), seen upright: the viewport turns it so that y goes down.
const upright = [1, 0, 0, -1, 0, 800];
// A clipping path (pdf.js path data: 0 moveTo, 1 lineTo, 2 curveTo, 4 closePath) and the image it clips.
const clipped = (path: number[], image: Op[]): Op[] => [[OPS.save, null], [OPS.clip, null],
  [OPS.constructPath, [0, [new Float32Array(path)], null]], ...image, [OPS.restore, null]];
const rectangle = (x0: number, y0: number, x1: number, y1: number) => [0, x0, y0, 1, x1, y0, 1, x1, y1, 1, x0, y1, 4];

describe("which images of a page are read", () => {
  const repeated: Op = [OPS.paintImageXObjectRepeat, ["g_1", 150, 100, new Float32Array([0, 0, 160, 0, 320, 0])]];
  const select = (ops: Op[], maxImages = 12) => ocrImagePlacements(ops.map(([fn]) => fn), ops.map(([, args]) => args),
    OPS, upright, { width: 1200, height: 800 }, { ...limits, maxImages }, id => id === "g_1" ? { width: 900, height: 600 } : null);
  const form: Op[] = [[OPS.paintFormXObjectBegin, [[2, 0, 0, 2, 100, 100], [40, 0, 480, 200]]], repeated, [OPS.paintFormXObjectEnd, null]];

  it("composes every repeated placement with its form and clip, using the decoded pixel size", () => {
    const selected = select(form);
    expect(selected.complete).toBe(true);
    expect(selected.placements.map(p => [p.x0, p.y0, p.x1, p.y1, Math.round(p.sourceDpi)])).toEqual([
      [420, 500, 720, 700, 216], [740, 500, 1040, 700, 216], [180, 500, 400, 700, 216],
    ]);
    expect(select([[OPS.setGState, [[["ca", 0]]]], ...form])).toEqual({ complete: true, placements: [] });
  });

  it("ranks ordinary and repeated images together before applying the page limit", () => {
    const selected = select([...form, ...placed([300, 0, 0, 200, 200, 450], [1200, 800], "sharp")], 2);
    expect(selected.placements.map(p => [p.image, p.x0])).toEqual([["sharp", 200], ["g_1", 420]]);
    expect(selected.complete).toBe(false);
    expect(select(form, 3).complete).toBe(true);
  });

  it("does not claim completeness when the repeated image or its coordinates are missing", () => {
    for (const args of [["missing", 300, 200, [0, 0]], ["g_1", 300, 200, [0, 0, 100]]]) {
      expect(select([[OPS.paintImageXObjectRepeat, args]])).toEqual({ complete: false, placements: [] });
    }
  });

  it("places each image on the visible page, sharpest first, through saved matrices and forms", () => {
    const ops: Op[] = [
      ...placed([300, 0, 0, 200, 100, 500], [900, 600], "coarse"),
      [OPS.paintFormXObjectBegin, [[1, 0, 0, 1, 400, 0], null]],
      ...placed([400, 0, 0, 300, 100, 100], [4000, 3000], "sharp"),
      [OPS.paintFormXObjectEnd, null],
    ];
    const found = read(ops, upright, { width: 1200, height: 800 });
    expect(found.map(({ x0, y0, x1, y1 }) => [x0, y0, x1, y1])).toEqual([[500, 400, 900, 700], [100, 100, 400, 300]]);
    expect(found[0].sourceDpi).toBeCloseTo(720);
    expect(found[1].sourceDpi).toBeCloseTo(216);
    expect(found[0].op).toBe(7);
  });

  it("leaves out an image under two inches on its shorter side, a page-sized one (a scan) and one under 150 dpi", () => {
    const ops: Op[] = [
      ...placed([595, 0, 0, 842, 600, 0], [595, 842], "table at 72 dpi"),
      ...placed([500, 0, 0, OCR_IMAGE_MIN_SIDE_PT - 1, 0, 0], [2000, 400], "logo"),
      ...placed([1200, 0, 0, 800, 0, 0], [4800, 3200], "scan"),
      ...placed([400, 0, 0, OCR_IMAGE_MIN_SIDE_PT, 0, 0], [1600, 600], "kept"),
    ];
    expect(read(ops, upright, { width: 1200, height: 800 })).toHaveLength(1);
  });

  it("reads only what a rectangular clip or a form's box shows, and its clip ends with its save", () => {
    // An image of 400 × 300 pt at (100, 100) whose clip shows its left half.
    const image = placed([400, 0, 0, 300, 100, 100], [4000, 3000]);
    const half = read(clipped(rectangle(100, 100, 300, 400), image), upright, { width: 1200, height: 800 });
    expect(half.map(({ x0, y0, x1, y1 }) => [x0, y0, x1, y1])).toEqual([[100, 400, 300, 700]]);
    const form: Op[] = [[OPS.paintFormXObjectBegin, [[1, 0, 0, 1, 0, 0], [100, 100, 300, 400]]], ...image, [OPS.paintFormXObjectEnd, null]];
    expect(read(form, upright, { width: 1200, height: 800 }).map(({ x0, x1 }) => [x0, x1])).toEqual([[100, 300]]);
    // After the restore, the same image is whole again.
    const after = read([...clipped(rectangle(100, 100, 300, 400), []), ...image], upright, { width: 1200, height: 800 });
    expect(after.map(({ x0, x1 }) => [x0, x1])).toEqual([[100, 500]]);
  });

  it("leaves out an image whose clip the crop cannot reproduce, or that shows less than 5 % of itself", () => {
    const image = placed([400, 0, 0, 300, 100, 100], [4000, 3000]);
    const curved = [0, 100, 100, 2, 200, 100, 300, 200, 300, 400, 1, 100, 400, 4];
    expect(read(clipped(curved, image), upright, { width: 1200, height: 800 })).toEqual([]);
    const turned: Op[] = [[OPS.paintFormXObjectBegin, [[0.8, 0.6, -0.6, 0.8, 0, 0], [0, 0, 2000, 2000]]], ...image,
      [OPS.paintFormXObjectEnd, null]];
    expect(read(turned, upright, { width: 1200, height: 800 })).toEqual([]);
    // A sliver of 19 × 300 pt: under 5 % of the image (and under two inches).
    expect(read(clipped(rectangle(100, 100, 119, 400), image), upright, { width: 1200, height: 800 })).toEqual([]);
  });

  it("leaves out an image painted invisible (fill opacity 0, a soft mask's group), and finds it again after the restore", () => {
    const image = placed([400, 0, 0, 300, 100, 100], [4000, 3000]);
    const transparent: Op[] = [[OPS.save, null], [OPS.setGState, [[["ca", 0]]]], ...image, [OPS.restore, null]];
    expect(read(transparent, upright, { width: 1200, height: 800 })).toEqual([]);
    expect(read([...transparent, ...image], upright, { width: 1200, height: 800 })).toHaveLength(1);
    const faint: Op[] = [[OPS.setGState, [[["ca", 0.3]]]], ...image];
    expect(read(faint, upright, { width: 1200, height: 800 })).toHaveLength(1);
    const mask: Op[] = [[OPS.beginGroup, [{ smask: {}, bbox: null }]], ...image, [OPS.endGroup, null]];
    expect(read(mask, upright, { width: 1200, height: 800 })).toEqual([]);
  });

  it("follows the page's rotation: a sheet turned a quarter is read in its turned frame", () => {
    // A portrait sheet of 800 × 1200 turned 90°: the visible page is 1200 wide, 800 high, and x' = y, y' = x.
    const found = read(placed([200, 0, 0, 300, 50, 30], [2000, 3000]), [0, 1, 1, 0, 0, 0], { width: 1200, height: 800 });
    expect(found.map(({ x0, y0, x1, y1 }) => [x0, y0, x1, y1])).toEqual([[30, 50, 330, 250]]);
    expect(found[0].sourceDpi).toBeCloseTo(720);
  });

  it("draws an image's place at the reading resolution, lowered so no side passes the cap nor the crop its pixels", () => {
    const scale = (x1: number, y1: number) => ocrRenderScale({ x0: 0, y0: 0, x1, y1 }, OCR_RENDER_DPI, OCR_RENDER_MAX_SIDE_PX,
      OCR_RENDER_MAX_PIXELS);
    // A measured schematic (774 × 547 pt) keeps its 144 dpi: about 1550 × 1100 px.
    expect(scale(774, 547)).toBe(2);
    expect(scale(4096, 100)).toBe(0.5);
    const square = scale(2400, 2400);
    expect((2400 * square) ** 2).toBeCloseTo(OCR_RENDER_MAX_PIXELS);
  });

  it("turns a decoded image of each kind into RGBA pixels", () => {
    expect([...imageRgba({ width: 2, height: 1, kind: 2, data: new Uint8Array([1, 2, 3, 4, 5, 6]) }) ?? []])
      .toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
    expect([...imageRgba({ width: 1, height: 1, kind: 3, data: new Uint8Array([9, 8, 7, 6]) }) ?? []]).toEqual([9, 8, 7, 6]);
    // One bit per pixel, rows padded to a byte: 1 is white.
    expect([...imageRgba({ width: 2, height: 2, kind: 1, data: new Uint8Array([0b10000000, 0b01000000]) }) ?? []])
      .toEqual([255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
    expect(imageRgba({ width: 2, height: 2, kind: 2, data: new Uint8Array(3) })).toBeNull();
  });
});

describe("the words read, on the page", () => {
  const word = (text: string, confidence: number, x: number, y: number) => ({ text, confidence, box: { x, y, width: 40, height: 20 } });

  it("maps a render's pixels back to visible-page points, baseline at the bottom of the box", () => {
    const [wc] = ocrPageTexts([{ x0: 100, y0: 50, scale: 2, sourceDpi: 400, words: [word("WC", 0.9, 20, 40)] }]);
    expect(wc).toEqual({ text: { str: "WC", x: 110, y: 80, width: 20, height: 10, angle: 0 }, confidence: 0.9 });
  });

  it("keeps a word read with 0.5 confidence or more", () => {
    const words = [word("WC", 0.6, 0, 0), word("LAVABO", 0.5, 0, 40), word("LM", 0.4, 0, 80)];
    expect(ocrPageTexts([{ x0: 0, y0: 0, scale: 2, sourceDpi: 461, words }]).map(({ text }) => text.str)).toEqual(["WC", "LAVABO"]);
  });
});
