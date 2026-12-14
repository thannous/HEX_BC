import { describe, expect, it } from "vitest";

import { indexRasterPage, patternWindows, probeCandidates, readBits, WINDOW } from "./count-marks-symbol-bits";
import { cropRasterSymbol, matchRasterSymbol } from "./count-marks-symbol-raster";

describe("packed symbol matching", () => {
  it.each([5, 23, 24, 25, 73])("preserves the four borders and all probe offsets at width %i", (width) => {
    const height = 17;
    const ink = Uint8Array.from({ length: width * height }, (_, i) => Number((i * 13 + (i % 7)) % 17 < 3));
    const { original, tolerant } = indexRasterPage({ width, height, ink });
    const spread = ink.map((pixel, i) => {
      const x = i % width;
      if (!x || x === width - 1 || i < width || i >= (height - 1) * width) return pixel;
      return pixel | ink[i - 1] | ink[i + 1] | ink[i - width] | ink[i + width];
    });
    const unpack = (view: DataView) => ink.map((_, i) => readBits(view, i) & 1);
    expect(unpack(original)).toEqual(ink);
    expect(unpack(tolerant)).toEqual(spread);
    const probes = [0, 3, 4, width + 1, width + 3, width * 2, width * 2 + 2, width * 2 + 3, width * 3, width * 3 + 4];
    for (let y = 0; y + 4 <= height; y++) {
      for (let x = 0; x + 5 <= width; x += WINDOW) {
        const base = y * width + x;
        let expected = 0;
        const span = Math.min(WINDOW, width - x - 4);
        for (let p = 0; p < span; p += 2) {
          if (probes.reduce((n, k) => n + spread[base + p + k], 0) >= 8) expected |= 1 << p;
        }
        expect(probeCandidates(tolerant, base, probes) & ((1 << span) - 1)).toBe(expected);
      }
    }
  });

  it("counts repeated offsets at a page-width pattern boundary", () => {
    const offsets = [0, 1, 23, 24, 24, 25, 47, 42, 43];
    const blocks = patternWindows(offsets);
    const unpacked = blocks.flatMap(({ start, mask }) =>
      Array.from({ length: WINDOW }, (_, i) => i).filter(i => mask & (1 << i)).map(i => start + i));
    expect(unpacked).toEqual(offsets);
    expect(blocks.at(-1)?.remaining).toBe(0);
  });

  it("counts three repeated combs once each even when a shifted crop also matches", () => {
    const width = 300, height = 300;
    const ink = new Uint8Array(width * height);
    for (const top of [11, 31, 51]) {
      for (let y = top; y < top + 5; y++) {
        for (let i = 0; i < 18; i++) ink[y * width + 1 + 5 * i] = 1;
      }
    }
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, x1: 0.32, y0: 9 / height, y1: 17 / height })!;
    const result = matchRasterSymbol(page, symbol, {
      scale: 1, deadline: Infinity, maxHits: 20, drawing: true, eligible: () => true,
    });
    expect(result.limited).toBe(false);
    expect(result.occurrences.map(hit => hit.box.y0)).toEqual([11, 31, 51]);
  });

  it("counts odd strips across several prefix wraps on an unaligned last row", () => {
    const width = 471, height = 385;
    const ink = Uint8Array.from({ length: width * height }, (_, i) => Number((i * 3 + (i % 7)) % 17 > 2));
    const { countInk } = indexRasterPage({ width, height, ink });
    const check = (x: number, y: number, w: number, h: number) => {
      let expected = 0;
      for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) expected += ink[j * width + i];
      expect(countInk(x, y, w, h)).toBe(expected);
    };
    // First force the dense index. Then query both row parities and bypass it above the 16-bit range.
    for (let i = 0; i < 96; i++) countInk(0, 0, 96, 96);
    for (const w of [1, 23, 24, 25, 95, 96]) for (const h of [1, 2, 95, 96]) {
      check(width - w, height - h, w, h);
      check(0, height - h - 1, w, h);
    }
    check(0, 0, width, height);
  });

  it("counts a window across a prefix wrap and keeps the lower-right drawing", () => {
    const width = 353, height = 241;
    const ink = new Uint8Array(width * height).fill(1);
    const page = { width, height, ink };
    const x = width - 17, y = height - 19;
    for (let j = y; j < height; j++) for (let i = x; i < width; i++) {
      ink[j * width + i] = Number(i === x || j === y || i === width - 1 || j === height - 1);
    }
    const { countInk } = indexRasterPage(page);
    for (let i = 0; i < 80; i++) {
      expect(countInk(width - 96, height - 96, 96, 96)).toBe(96 * 96 - 15 * 17);
      expect(countInk(x, y, 17, 19)).toBe(68);
    }
    const symbol = cropRasterSymbol(page, { x0: x / width, y0: y / height, x1: 1, y1: 1 })!;
    const options = { scale: 1, deadline: Infinity, maxHits: 20, drawing: true, eligible: () => true };
    const match = matchRasterSymbol(page, symbol, options);
    expect(match.occurrences.map(hit => hit.box)).toContainEqual({ x0: x, y0: y, x1: width, y1: height });
    let checked = 0;
    const interrupted = matchRasterSymbol(page, symbol, { ...options, aborted: () => ++checked === 3 });
    expect(interrupted).toEqual({ searched: true, occurrences: [], limited: true });
    expect(checked).toBe(3);
  });
});
