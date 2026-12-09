import type { PDFPageProxy, RenderParameters } from "pdfjs-dist/types/src/display/api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PDF_TOUCH_MAX_CANVAS_PIXELS } from "@/lib/takeoff/pdf-page-geometry";

import { pdfDetailCovers, preparePdfDetail, type PdfOperationBounds } from "./pdf-visible-detail";

afterEach(() => vi.unstubAllGlobals());

/** A square page of 2,048 points on a 2× screen; `bounds`: what pdf.js recorded of its operations, if it did. */
function setup(bounds?: PdfOperationBounds) {
  vi.stubGlobal("devicePixelRatio", 2);
  const render = vi.fn<(options: RenderParameters) => unknown>();
  const pdf = { getViewport: ({ scale }: { scale: number }) => ({ width: 2048 * scale, height: 2048 * scale }), render,
    recordedBBoxes: bounds ?? null };
  return { page: pdf as unknown as PDFPageProxy, render };
}

/** Operations at normalised boxes of the page, as pdf.js's BBoxReader reads them. */
function boundsOf(boxes: Array<[number, number, number, number] | null>): PdfOperationBounds {
  return {
    isEmpty: (index) => boxes[index] === null,
    minX: (index) => boxes[index]![0], minY: (index) => boxes[index]![1],
    maxX: (index) => boxes[index]![2], maxY: (index) => boxes[index]![3],
  };
}

describe("visible PDF detail", () => {
  it("places the clipped raster at the same screen coordinates as the panned sheet's marks", () => {
    const { page, render } = setup();
    // A positive y offset shows some empty space above the sheet, whereas its left edge is outside the frame.
    const detail = preparePdfDetail(page, 4, { width: 850, height: 700 }, { x: -330.5, y: 120 })!;
    const target = document.createElement("canvas");
    detail.render(target);
    expect(detail.visible).toEqual({ left: 330.5, top: 0, width: 850, height: 580 });
    expect(detail.bytes).toBe(target.width * target.height * 4);
    // The tile's style is written to the hundredth of a pixel.
    expect(parseFloat(target.style.left)).toBeCloseTo(detail.area.left, 2);
    expect(parseFloat(target.style.top)).toBeCloseTo(detail.area.top, 2);
    const { canvas, viewport, transform } = render.mock.calls[0]![0];
    expect(canvas).toBe(target);
    expect(viewport).toMatchObject({ width: 8192, height: 8192 });
    const [sx, , , sy, dx, dy] = transform!;
    // Source point (430.5, 95) on the scaled page, after translating the bitmap and the common panned container.
    const onScreenX = ((430.5 * sx + dx) / target.width) * parseFloat(target.style.width) + parseFloat(target.style.left) - 330.5;
    const onScreenY = ((95 * sy + dy) / target.height) * parseFloat(target.style.height) + parseFloat(target.style.top) + 120;
    expect(onScreenX).toBeCloseTo(100, 1);
    expect(onScreenY).toBeCloseTo(215, 1);
  });

  it("draws a margin around the part shown, within the tile's budget, so that a short pan draws nothing", () => {
    const { page } = setup();
    const detail = preparePdfDetail(page, 4, { width: 850, height: 700 }, { x: -2000, y: -2000 })!;
    expect(detail.area.left).toBeLessThan(detail.visible.left);
    expect(detail.area.top).toBeLessThan(detail.visible.top);
    expect(detail.area.left + detail.area.width).toBeGreaterThan(detail.visible.left + detail.visible.width);
    expect(detail.bytes).toBeLessThanOrEqual(4 * 4 * 1024 * 1024);
    const tile = { scale: detail.scale, area: detail.area };
    // Panned by 60 pixels: still inside the tile. Panned by a frame's width, or zoomed: drawn again.
    expect(pdfDetailCovers(tile, preparePdfDetail(page, 4, { width: 850, height: 700 }, { x: -2060, y: -1960 })!)).toBe(true);
    expect(pdfDetailCovers(tile, preparePdfDetail(page, 4, { width: 850, height: 700 }, { x: -2900, y: -2000 })!)).toBe(false);
    expect(pdfDetailCovers(tile, preparePdfDetail(page, 4.5, { width: 850, height: 700 }, { x: -2000, y: -2000 })!)).toBe(false);
  });

  it("bounds the visible pixels even on a large Retina monitor and skips work at fit or entirely off screen", () => {
    const { page } = setup();
    const frame = { width: 4000, height: 2000 };
    const detail = preparePdfDetail(page, 4, frame, { x: -800, y: -900 })!;
    const target = document.createElement("canvas");
    detail.render(target);
    expect(target.width * target.height).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(detail.bytes).toBe(target.width * target.height * 4);
    expect(preparePdfDetail(page, 1, frame, { x: 0, y: 0 })).toBeNull();
    expect(preparePdfDetail(page, 4, frame, { x: 5000, y: 0 })).toBeNull();
  });

  it("draws a tile from a lower zoom where the base canvas's ceiling is lower (a touch device)", () => {
    const { page } = setup();
    const frame = { width: 1000, height: 700 };
    // At 1.6 the page needs 43 MP at 2×: past both ceilings. At 0.9, 13.6 MP: only past the touch device's.
    expect(preparePdfDetail(page, 1.6, frame, { x: 0, y: 0 })).not.toBeNull();
    expect(preparePdfDetail(page, 0.9, frame, { x: 0, y: 0 })).toBeNull();
    expect(preparePdfDetail(page, 0.9, frame, { x: 0, y: 0 }, PDF_TOUCH_MAX_CANVAS_PIXELS)).not.toBeNull();
  });

  it("runs only the operations that reach the tile once pdf.js recorded their bounds", () => {
    const { page, render } = setup(boundsOf([[0, 0, 1, 1], [0.9, 0.9, 0.95, 0.95], null, [0.01, 0.01, 0.02, 0.02]]));
    const detail = preparePdfDetail(page, 8, { width: 800, height: 600 }, { x: 0, y: 0 })!;
    detail.render(document.createElement("canvas"));
    const filter = render.mock.calls[0]![0].operationsFilter!;
    // The page's frame, an operation far off the tile, an empty one, one in the tile's corner.
    expect([0, 1, 2, 3].map((index) => filter(index, undefined as never))).toEqual([true, false, false, true]);
  });

  it("runs every operation while their bounds are unknown", () => {
    const { page, render } = setup();
    preparePdfDetail(page, 8, { width: 800, height: 600 }, { x: 0, y: 0 })!.render(document.createElement("canvas"));
    expect(render.mock.calls[0]![0].operationsFilter).toBeUndefined();
  });
});
