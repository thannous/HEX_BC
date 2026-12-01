import type { PDFPageProxy, RenderParameters } from "pdfjs-dist/types/src/display/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preparePdfDetail } from "./pdf-visible-detail";

afterEach(() => vi.unstubAllGlobals());

function setup(frameWidth: number, frameHeight: number) {
  vi.stubGlobal("devicePixelRatio", 2);
  const base = document.createElement("canvas");
  base.width = 4096;
  base.height = 4096;
  const frame = document.createElement("div");
  Object.defineProperties(frame, { clientWidth: { value: frameWidth }, clientHeight: { value: frameHeight } });
  const render = vi.fn<(options: RenderParameters) => unknown>();
  const pdf = { getViewport: ({ scale }: { scale: number }) => ({ width: 2048 * scale, height: 2048 * scale }), render };
  return { page: pdf as unknown as PDFPageProxy, base, frame, render };
}

describe("visible PDF detail", () => {
  it("places the clipped raster at the same screen coordinates as the panned sheet's marks", () => {
    const { page, base, frame, render } = setup(850, 700);
    // A positive y offset shows some empty space above the sheet, whereas its left edge is outside the frame.
    const detail = preparePdfDetail(page, 4, base, frame, { x: -330.5, y: 120 })!;
    const target = document.createElement("canvas");
    detail.render(target);
    expect(detail.bytes).toBe(1700 * 1160 * 4);
    expect([target.width, target.height, target.style.left, target.style.top]).toEqual([1700, 1160, "330.5px", "0px"]);
    const { canvas, viewport, transform } = render.mock.calls[0]![0];
    expect(canvas).toBe(target);
    expect(viewport).toMatchObject({ width: 8192, height: 8192 });
    const [sx, , , sy, dx, dy] = transform!;
    // Source point (430.5, 95) on the scaled page, after translating the bitmap and the common panned container.
    const onScreenX = ((430.5 * sx + dx) / target.width) * parseFloat(target.style.width) + parseFloat(target.style.left) - 330.5;
    const onScreenY = ((95 * sy + dy) / target.height) * parseFloat(target.style.height) + parseFloat(target.style.top) + 120;
    expect([onScreenX, onScreenY]).toEqual([100, 215]);
  });

  it("bounds the visible pixels even on a large Retina monitor and skips work at fit or entirely off screen", () => {
    const { page, base, frame } = setup(4000, 2000);
    const detail = preparePdfDetail(page, 4, base, frame, { x: -800, y: -900 })!;
    const target = document.createElement("canvas");
    detail.render(target);
    expect(target.width * target.height).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(detail.bytes).toBe(target.width * target.height * 4);
    expect(preparePdfDetail(page, 1, base, frame, { x: 0, y: 0 })).toBeNull();
    expect(preparePdfDetail(page, 4, base, frame, { x: 5000, y: 0 })).toBeNull();
  });
});
