import { PDFDocument, degrees } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PDF_MAX_CANVAS_PIXELS,
  PDF_TOUCH_MAX_CANVAS_PIXELS,
  normalizePdfRotation,
  pdfBaseCanvasPixels,
  pdfCanvasPixels,
  pdfCanvasScale,
  pdfPointToVisible,
  screenPointToVisible,
  visiblePointToScreen,
  zoomedBy,
  type PdfPageRotation,
} from "@/lib/takeoff/pdf-page-geometry";

// The page reader of the review (lot 5) places what it draws on the visible page: the view box after the page's own
// rotation. Written before the reader was extracted, against pdf.js itself: a fictional plan of four pages, each with an
// off-centre CropBox and its own /Rotate, read by pdf.js's viewport at scale 1. A conversion that forgets the CropBox
// origin, turns the wrong way or swaps width and height puts a point on another part of the sheet.

async function fictionalPlan() {
  const document = await PDFDocument.create();
  for (const rotation of [0, 90, 180, 270]) {
    const page = document.addPage([600, 400]);
    page.setCropBox(10, 20, 500, 300);
    page.setRotation(degrees(rotation));
  }
  // A page turned by -90 (pdf.js reads it as 270).
  document.addPage([600, 400]).setRotation(degrees(-90));
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjs.getDocument({ data: await document.save(), useSystemFonts: true });
}

describe("pdfPointToVisible", () => {
  it("places a point of the PDF's user space where pdf.js draws it, for each rotation and an off-centre CropBox", async () => {
    const task = await fictionalPlan();
    const pdf = await task.promise;
    const points = [{ x: 10, y: 320 }, { x: 510, y: 20 }, { x: 110, y: 220 }, { x: 400, y: 50 }];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number);
      const viewport = page.getViewport({ scale: 1 });
      const rotation = normalizePdfRotation(page.rotate);
      const viewBox = page.view as [number, number, number, number];
      for (const point of points) {
        const [x, y] = viewport.convertToViewportPoint(point.x, point.y);
        const visible = pdfPointToVisible(point, { viewBox, rotation });
        expect(visible.x * viewport.width).toBeCloseTo(x, 6);
        expect(visible.y * viewport.height).toBeCloseTo(y, 6);
      }
    }
    await task.destroy();
  });

  it("reads a negative or a full turn as pdf.js does", () => {
    const cases: Array<[number, PdfPageRotation]> = [[-90, 270], [450, 90], [360, 0], [-180, 180], [0, 0]];
    for (const [rotate, expected] of cases) expect(normalizePdfRotation(rotate)).toBe(expected);
    expect(normalizePdfRotation(undefined)).toBe(0);
  });
});

describe("pdfCanvasScale", () => {
  const a0 = { width: 3370, height: 2384 };

  it("draws at the screen's scale times the device's sharpness, at most twice", () => {
    expect(pdfCanvasScale({ width: 842, height: 595 }, 0.5, 1)).toBe(0.5);
    expect(pdfCanvasScale({ width: 842, height: 595 }, 0.5, 3)).toBe(1);
  });

  it("never asks for more pixels than the ceiling: a zoomed A0 is drawn smaller and stretched", () => {
    const scale = pdfCanvasScale(a0, 8, 2);
    expect(scale).toBeLessThan(16);
    expect(Math.floor(a0.width * scale) * Math.floor(a0.height * scale)).toBeLessThanOrEqual(PDF_MAX_CANVAS_PIXELS);
  });

  it("draws nothing for a page without area or a zero scale", () => {
    expect(pdfCanvasScale({ width: 0, height: 500 }, 1, 1)).toBe(0);
    expect(pdfCanvasScale(a0, 0, 1)).toBe(0);
  });
});

describe("pdfCanvasPixels", () => {
  // Review of PR 2 (written before the fix): the short side of a sliver floored to zero and raised to one let the long
  // side pass the ceiling.
  it("never gives a canvas over the ceiling, for any finite viewport, and says how much to scale down", () => {
    for (const [width, height] of [[0.0005, 18_317_868], [18_317_868, 0.4], [4_870.9, 3_444.6], [0.2, 0.3], [5_000, 5_000],
      [1, 16_777_217], [Number.NaN, 10], [Number.POSITIVE_INFINITY, 1]]) {
      const pixels = pdfCanvasPixels(width, height);
      expect(pixels.width * pixels.height, `${width} × ${height}`).toBeLessThanOrEqual(PDF_MAX_CANVAS_PIXELS);
      expect(pixels.width).toBeGreaterThanOrEqual(1);
      expect(pixels.height).toBeGreaterThanOrEqual(1);
    }
    expect(pdfCanvasPixels(4_870.9, 3_444.6)).toEqual({ width: 4_870, height: 3_444, ratio: 1 });
    expect(pdfCanvasPixels(0.0005, 18_317_868)).toEqual({ width: 1, height: PDF_MAX_CANVAS_PIXELS, ratio: PDF_MAX_CANVAS_PIXELS / 18_317_868 });
  });
});

describe("visiblePointToScreen and screenPointToVisible", () => {
  const size = { width: 300, height: 500 };
  const view = { scale: 2, offset: { x: -40, y: 25 } };

  it("go one way and back at a zoom and a pan", () => {
    for (const point of [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.25, y: 0.8 }]) {
      const screen = visiblePointToScreen(point, size, view);
      const back = screenPointToVisible(screen, size, view)!;
      expect(back.x).toBeCloseTo(point.x, 9);
      expect(back.y).toBeCloseTo(point.y, 9);
    }
    expect(visiblePointToScreen({ x: 0.5, y: 0.5 }, size, view)).toEqual({ x: 260, y: 525 });
  });

  it("finds no point of the page outside it", () => {
    expect(screenPointToVisible({ x: -41, y: 30 }, size, view)).toBeNull();
    expect(screenPointToVisible({ x: 100, y: 25 + 1001 }, size, view)).toBeNull();
    expect(screenPointToVisible({ x: 100, y: 100 }, size, { ...view, scale: 0 })).toBeNull();
  });
});

describe("zoomedBy", () => {
  it("lets the member zoom past 16 × the fitted size, up to 64 ×, and back out to a quarter", () => {
    let zoom = 1;
    for (let step = 0; step < 40; step += 1) zoom = zoomedBy(zoom, 1.25);
    expect(zoom).toBe(64);
    expect(zoomedBy(16, 1.25)).toBe(20);
    for (let step = 0; step < 60; step += 1) zoom = zoomedBy(zoom, 1 / 1.25);
    expect(zoom).toBe(0.25);
  });

  it("keeps a lower ceiling when one is given", () => {
    expect(zoomedBy(12, 2, 16)).toBe(16);
  });
});

// Measured on a fictional A0 (2026-12-09): the tab held 1.4 to 1.6 GB, and an iPad's Safari closes a tab far sooner than a
// Mac's Chrome. A touch device draws the base canvas under half the ceiling; the visible part is drawn sharp beyond it.
describe("the base canvas's ceiling on this device", () => {
  afterEach(() => vi.unstubAllGlobals());

  const device = (coarse: boolean, maxTouchPoints: number) => {
    vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: coarse && query === "(any-pointer: coarse)" }) });
    vi.stubGlobal("navigator", { maxTouchPoints });
  };

  it("is lower on a touch device, an iPad that says it is a Mac included, and the full ceiling on a server", () => {
    expect(pdfBaseCanvasPixels()).toBe(PDF_MAX_CANVAS_PIXELS);
    device(false, 0);
    expect(pdfBaseCanvasPixels()).toBe(PDF_MAX_CANVAS_PIXELS);
    device(true, 0);
    expect(pdfBaseCanvasPixels()).toBe(PDF_TOUCH_MAX_CANVAS_PIXELS);
    device(false, 5);
    expect(pdfBaseCanvasPixels()).toBe(PDF_TOUCH_MAX_CANVAS_PIXELS);
  });

  it("bounds the canvas by the ceiling given", () => {
    const a0 = { width: 3370, height: 2384 };
    const scale = pdfCanvasScale(a0, 4, 2, PDF_TOUCH_MAX_CANVAS_PIXELS);
    const pixels = pdfCanvasPixels(a0.width * scale, a0.height * scale, PDF_TOUCH_MAX_CANVAS_PIXELS);
    expect(pixels.width * pixels.height).toBeLessThanOrEqual(PDF_TOUCH_MAX_CANVAS_PIXELS);
    expect(pixels.width * pixels.height).toBeGreaterThan(0.99 * PDF_TOUCH_MAX_CANVAS_PIXELS);
  });
});
