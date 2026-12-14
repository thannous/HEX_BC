import { describe, expect, it } from "vitest";

import { indexRasterPage } from "./count-marks-symbol-bits";
import { prepareCompleteSymbols, type ExcludedOrigins } from "./count-marks-symbol-occurrences";

describe("choosing between complete symbol alignments", () => {
  it("stops rescoring dense hatching without accepting the undecided candidate", () => {
    const width = 336, height = 12;
    const page = { width, height, ink: new Uint8Array(width * height).fill(1) };
    const { countInk } = indexRasterPage(page);
    const row = new Uint32Array(2 * Math.ceil(width / 32));
    for (let x = 132; x < 214; x++) {
      if (x !== 170) row[2 * (x >>> 5) + 1] |= 1 << (x & 31);
    }
    let scored = 0, polls = 0;
    const excluded: ExcludedOrigins = {
      rows: [row], width: 95, height, score: () => { scored++; return 0.95; },
    };
    const candidates = [0, 170].map(x => ({
      box: { x0: x, y0: 0, x1: x + 95, y1: height }, x: x + 47.5, y: 6, confidence: 0.96,
    }));
    const selected = prepareCompleteSymbols([], candidates, countInk, page, () => ++polls > 1, [excluded])([]);
    expect(scored).toBeGreaterThan(0);
    expect(scored).toBeLessThan(80);
    expect(selected).toEqual([candidates[0]]);
    const complete = prepareCompleteSymbols([], candidates, countInk, page, () => false, [excluded])([]);
    expect(complete).toEqual(candidates);
  });

  it("keeps an approximation with its own ink between two complete copies", () => {
    const width = 32, height = 10;
    const hit = (x0: number, x1: number, confidence = 1) => ({
      box: { x0, y0: 0, x1, y1: height }, x: (x0 + x1) / 2, y: 5, confidence,
    });
    const exact = [hit(0, 10), hit(20, 30)];
    const crossing = hit(7, 23, 0.9);
    const ink = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      for (const x of [0, 9, 20, 29]) ink[y * width + x] = 1;
    }
    function select() {
      const page = { width, height, ink };
      const { countInk } = indexRasterPage(page);
      return prepareCompleteSymbols(exact, [], countInk, page, () => false)([crossing]);
    }
    expect(select()).toEqual(exact);
    ink[5 * width + 15] = 1;
    expect(select()).toEqual([...exact, crossing]);
  });

  it("keeps the original order of unrelated copies even if one cuts a pipe", () => {
    const width = 68, height = 36, ink = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) ink[y * width + 1] = 1;
    const page = { width, height, ink };
    const { countInk } = indexRasterPage(page);
    const hits = [1, 25, 50].map(x => ({
      box: { x0: x, y0: 12, x1: x + 12, y1: 24 }, x: x + 6, y: 18, confidence: 1,
    }));
    const result = prepareCompleteSymbols(hits, [], countInk, page, () => false)([]);
    expect(result).toEqual(hits);
  });
});
