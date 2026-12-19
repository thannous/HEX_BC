import { describe, expect, it } from "vitest";

import { indexRasterPage, readBits } from "./count-marks-symbol-bits";
import { cropRasterSymbol, matchRasterSymbol, symbolBitmap } from "./count-marks-symbol-raster";

const options = { scale: 1, deadline: Infinity, maxHits: 200, drawing: true, eligible: () => true };

function sheet(width: number, height: number, positions: number[][], pipe = false) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (const [left, top] of positions) {
    for (let y = 0; y < 24; y++) for (let x = 0; x < 40; x++) {
      if (x === 0 || x === 39 || y === 0 || y === 23 ||
        ((x === 10 || x === 29) && y >= 6 && y < 18) ||
        ((y === 11 || y === 12) && x >= 10 && x < 30)) {
        rgba[4 * ((top + y) * width + left + x) + 3] = 255;
      }
    }
  }
  if (pipe) for (let x = 46; x < 101; x++) rgba[4 * (68 * width + x) + 3] = 255;
  const page = symbolBitmap(width, height, rgba);
  const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 41 / width, y1: 25 / height })!;
  return { page, symbol };
}

describe("symbol searches on a binary page", () => {
  it.each([
    { paper: 173, stroke: 34 }, { paper: 244, stroke: 181 },
  ])("separates ink from uneven paper on a scan (paper $paper, stroke $stroke)", ({ paper, stroke }) => {
    const width = 193, height = 88;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const shade = paper + (i * 13) % 23 - 11;
      rgba.set([shade, shade, shade, 255], i * 4);
    }
    const positions = [[0, 0], [65, 33], [width - 24, height - 24]];
    for (const [left, top] of positions) {
      for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) {
        if (x && x !== 23 && y && y !== 23 && Math.hypot(x - 11.5, y - 11.5) > 9) continue;
        const shade = stroke + (x + left + y) % 9;
        rgba.set([shade, shade, shade, 255], 4 * ((top + y) * width + left + x));
      }
    }
    const page = symbolBitmap(width, height, rgba);
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 26 / width, y1: 26 / height })!;
    expect(symbol).toMatchObject({ width: 24, height: 24 });
    const matches = matchRasterSymbol(page, symbol, { ...options, drawing: false });
    expect(matches.limited).toBe(false);
    expect(matches.occurrences.map(hit => [hit.box.x0, hit.box.y0])).toEqual(positions);
  });

  it("keeps the holes of a dense scan symbol distinct from a solid wall before reaching the hit limit", () => {
    const width = 280, height = 152;
    const ink = new Uint8Array(width * height);
    for (let y = 0; y < 80; y++) ink.fill(1, y * width, (y + 1) * width);
    for (const x0 of [0, 85, 204]) {
      for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) {
        if ((x + 1) % 4 !== 0 || y === 0 || y === 19) ink[(110 + y) * width + x0 + x] = 1;
      }
    }
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0.7, x1: 21 / width, y1: 1 })!;
    const matches = matchRasterSymbol(page, symbol, { ...options, drawing: false });
    expect(matches.limited).toBe(false);
    expect(matches.occurrences.map(hit => hit.box.x0)).toEqual([0, 85, 204]);
  });

  it.each([-1, 1])("recovers a diagonal copy on a scan, respecting the selection (sign %i)", sign => {
    const { symbol } = sheet(48, 28, [[0, 0]]);
    const width = 120, height = 62;
    const ink = new Uint8Array(width * height);
    // At 45° the 40 × 24 frame fits into 45 × 45 pixels.
    for (let y = -22; y <= 22; y++) for (let x = -22; x <= 22; x++) {
      const u = Math.floor((x + sign * y) / Math.SQRT2 + 20);
      const v = Math.floor((y - sign * x) / Math.SQRT2 + 12);
      if (u < 0 || u >= 40 || v < 0 || v >= 24 || !symbol.ink[40 * v + u]) continue;
      for (const centre of [22, 97]) ink[(y + 27) * width + x + centre] = 1;
    }
    const result = matchRasterSymbol({ width, height, ink }, symbol, {
      ...options, drawing: false, eligible: p => p.x > 0.5,
    });
    expect(result.limited).toBe(false);
    expect(result.occurrences).toHaveLength(1);
    expect(result.occurrences[0]).toMatchObject({
      method: "symbol_keypoints", box: { x0: 75, y0: 5, x1: 120, y1: 50 },
    });
  });

  it("packs unaligned rows with the same opacity and darkness cutoffs, including a partial last byte", () => {
    const width = 37, height = 13;
    const rgba = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => (i * 13 + (i % 5)) % 256);
    rgba.set([0, 0, 0, 127, 0, 0, 0, 128, 170, 170, 169, 255, 170, 170, 170, 255]);
    rgba.set([0, 0, 0, 255], rgba.length - 4);
    const page = symbolBitmap(width, height, rgba);
    expect(page.ink.byteLength).toBe(Math.ceil(width * height / 8) + 4);
    const { original } = indexRasterPage(page);
    expect(original).toBe(page.ink);
    const pixels = Array.from({ length: width * height }, (_, i) => readBits(original, i) & 1);
    expect(pixels.slice(0, 4)).toEqual([0, 1, 1, 0]);
    expect(pixels.at(-1)).toBe(1);
    expect(pixels).toEqual(pixels.map((_, i) => {
      const [r, g, b, a] = rgba.subarray(4 * i, 4 * (i + 1));
      return Number(a >= 128 && 3 * r + 6 * g + b < 1700);
    }));
  });

  it.each([false, true])("counts every exact copy once on all parities and edges, exclusion %s", (exclude) => {
    const positions = [[0, 0], [64, 0], [128, 0], [217, 0], [0, 103], [217, 103], [53, 53], [144, 53], [105, 76]];
    const { page, symbol } = sheet(257, 127, positions);
    const result = matchRasterSymbol(page, symbol, { ...options, eligible: p => !exclude || p.x > 0.5 });
    const wanted = positions.filter(([x]) => !exclude || x + 20 > 257 / 2);
    expect(result.limited).toBe(false);
    expect(result.occurrences.map(hit => [hit.box.x0, hit.box.y0])).toHaveLength(wanted.length);
    for (const [x, y] of wanted) {
      expect(result.occurrences.map(hit => hit.box)).toContainEqual({ x0: x, y0: y, x1: x + 40, y1: y + 24 });
    }
  });

  it.each([false, true])("keeps overlapping frames without shifting a copy across the boundary (exclude %s)", exclude => {
    const positions = [[0, 0], [31, 51], [49, 75], [32, 93]];
    const { page, symbol } = sheet(102, 143, positions);
    // The second centre is right on the line. An approximation at x=32
    // must not move it across that line. The final two intersect.
    const result = matchRasterSymbol(page, symbol, { ...options, eligible: p => !exclude || p.x > 0.5 });
    const wanted = exclude ? positions.slice(2) : positions;
    expect(result.limited).toBe(false);
    expect(result.occurrences).toHaveLength(wanted.length);
    expect(result.occurrences.map(hit => [hit.box.x0, hit.box.y0])).toEqual(expect.arrayContaining(wanted));
  });

  it.each([
    { gap: 10, exclude: "none", dust: false, bars: [] },
    { gap: 20, exclude: "none", dust: false, bars: [] },
    { gap: 20, exclude: "left", dust: true, bars: [] },
    { gap: 20, exclude: "right", dust: true, bars: [] },
    { gap: 14, exclude: "none", dust: true, bars: [] },
    { gap: 20, exclude: "none", dust: false, bars: [20] },
    { gap: 20, exclude: "left", dust: false, bars: [20] },
    { gap: 20, exclude: "right", dust: false, bars: [19] },
    { gap: 13, exclude: "none", dust: true, bars: [13, 26] },
    { gap: 10, exclude: "none", dust: false, bars: [10, 20, 30] },
  ])("keeps overlapping frames (gap $gap, bars $bars, exclude $exclude)", ({ gap, exclude, dust, bars }) => {
    const width = 160, height = 90, ink = new Uint8Array(width * height);
    const positions = [[0, 0], [60, 40], [60 + gap, 40]];
    for (const [left, top] of positions) {
      for (let y = 0; y < 24; y++) for (let x = 0; x < 40; x++) {
        if (x === 0 || x === 39 || y === 0 || y === 23 || bars.includes(x)) ink[(top + y) * width + left + x] = 1;
      }
    }
    // A divider can coincide with a border of the other frame.
    // The overlap may then leave one copy exact and the other noisy.
    if (dust) ink[43 * width + 63] = 1;
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 41 / width, y1: 25 / height })!;
    const matches = matchRasterSymbol(page, symbol, {
      ...options, eligible: ({ x }) => {
        if (x * width < 60 || exclude === "none") return true;
        return exclude === "left" ? x * width > 80 + gap / 2 : x * width < 80 + gap / 2;
      },
    });
    const wanted = positions.filter((_, i) => !(i === 1 && exclude === "left" || i === 2 && exclude === "right"));
    expect(matches.limited).toBe(false);
    expect(matches.occurrences).toHaveLength(wanted.length);
    for (const [x0, y0] of wanted) {
      expect(matches.occurrences.map(hit => hit.box)).toContainEqual({ x0, y0, x1: x0 + 40, y1: y0 + 24 });
    }
  });

  it.each([
    { w: 80, h: 12, drawing: true, shape: "thick", exclude: false },
    { w: 80, h: 12, drawing: true, shape: "pinholes", exclude: false },
    { w: 80, h: 12, drawing: true, shape: "pair", exclude: false },
    { w: 80, h: 12, drawing: true, shape: "pipe", exclude: false },
    { w: 80, h: 12, drawing: true, shape: "pipe", exclude: true },
    { w: 90, h: 8, drawing: false, shape: "thick", exclude: false },
    { w: 90, h: 8, drawing: false, shape: "pinholes", exclude: false },
    { w: 90, h: 8, drawing: false, shape: "pair", exclude: false },
  ])("separates $w × $h frames ($shape, exclude $exclude)", ({ w, h, drawing, shape, exclude }) => {
    const split = shape === "pair" || shape === "pipe";
    const width = 200, height = 70, ink = new Uint8Array(width * height);
    for (let y = 0; y < h; y++) for (let x = 0; x < w + 3; x++) {
      const rail = y === 0 || y === h - 1;
      if (x < w && (rail || x === 0 || x === w - 1)) ink[y * width + x] = 1;
      // Either one frame with thick sides or two frames three pixels apart.
      const side = split ? [0, 3, w - 1, w + 2].includes(x) : x < 4 || x >= w - 1;
      if (rail || side) ink[(30 + y) * width + 100 + x] = 1;
    }
    if (shape === "pinholes") {
      ink[(h === 8 ? 32 : 33) * width + 102] = 0;
      ink[(h === 8 ? 35 : 38) * width + 102] = 0;
    }
    // A crossing pipe fills the gap on the left. Only the two
    // right sides now show that these are two separate frames.
    if (shape === "pipe") for (let y = 20; y <= 52; y++) ink.fill(1, y * width + 101, y * width + 103);
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: (w + 1) / width, y1: (h + 1) / height })!;
    const matches = matchRasterSymbol(page, symbol, { ...options, drawing, eligible: p => !exclude || p.x * width < 141 });
    expect(matches.limited).toBe(false);
    const origins = matches.occurrences.map(hit => hit.box.x0).sort((a, b) => a - b);
    if (split) expect(origins).toEqual(exclude ? [0, 100] : [0, 100, 103]);
    else {
      expect(origins).toHaveLength(2);
      expect(origins[0]).toBe(0);
      expect(origins[1]).toBeGreaterThanOrEqual(100);
      expect(origins[1]).toBeLessThanOrEqual(103);
    }
  });

  it.each(["none", "left", "right"])("rejects a third grid assembled from two stronger grids, excluding %s", exclude => {
    const width = 160, height = 90, ink = new Uint8Array(width * height);
    // A placement at x=66 has its own bars relative to either copy
    // alone. The grids at x=60 and x=75 together supply all its ink.
    for (const [left, top] of [[0, 0], [60, 40], [75, 40]]) {
      for (let y = 0; y < 8; y++) for (let x = 0; x < 25; x++) {
        if (y === 0 || y === 7 || [0, 6, 9, 12, 15, 18, 24].includes(x)) ink[(top + y) * width + left + x] = 1;
      }
    }
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 26 / width, y1: 9 / height })!;
    const matches = matchRasterSymbol(page, symbol, {
      ...options, eligible: ({ x }) => x * width < 60 || exclude === "none" || (exclude === "left" ? x * width > 80 : x * width < 80),
    });
    const wanted = exclude === "left" ? [0, 75] : exclude === "right" ? [0, 60] : [0, 60, 75];
    expect(matches.limited).toBe(false);
    expect(matches.occurrences.map(hit => hit.box.x0).sort((a, b) => a - b)).toEqual(wanted);
  });

  it.each(["none", "left", "right"])("ignores an alignment made of two exact combs and a speck, excluding %s", exclude => {
    const width = 100, height = 30, ink = new Uint8Array(width * height);
    for (const left of [1, 46]) {
      for (let x = left; x < left + 43; x += 3) {
        for (let y = 10; y < 15; y++) ink[y * width + x] = 1;
      }
    }
    // A shifted match at x=7 borrows thirteen teeth from one comb
    // and two from the other. The speck alone is not a new symbol.
    ink[12 * width + 44] = 1;
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 44 / width, y1: 16 / height })!;
    const matches = matchRasterSymbol(page, symbol, {
      ...options, eligible: p => exclude === "none" || (exclude === "left" ? p.x > 0.45 : p.x < 0.45),
    });
    const wanted = exclude === "left" ? [46] : exclude === "right" ? [1] : [1, 46];
    expect(matches.limited).toBe(false);
    expect(matches.occurrences.map(hit => hit.box.x0).sort((a, b) => a - b)).toEqual(wanted);
  });

  it("finds the complete frame crossed by one horizontal line without using rotation fallback", () => {
    const positions = [[0, 0], [70, 0], [0, 97], [53, 53]];
    const { page, symbol } = sheet(128, 128, positions, true);
    const result = matchRasterSymbol(page, symbol, options);
    expect(result.limited).toBe(false);
    expect(result.occurrences).toHaveLength(4);
    expect(result.occurrences.map(hit => [hit.box.x0, hit.box.y0])).toEqual(expect.arrayContaining(positions));
  });

  it.each([false, true])("counts two full shapes and the rotated copy without duplicating a smaller angle (notch %s)", (notch) => {
    const width = 400, height = 180, ink = new Uint8Array(width * height);
    for (let y = 0; y < 24; y++) for (let x = 0; x < 40; x++) {
      if (x < 4 || y < 3 || (notch && x > 21 && x < 26 && y < 13)) {
        ink[y * width + x] = 1;
        ink[(101 + y) * width + 157 + x] = 1;
        ink[(96 + x) * width + 323 - y] = 1;
      }
    }
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 42 / width, y1: 28 / height })!;
    const result = matchRasterSymbol(page, symbol, options);
    expect(result.occurrences).toHaveLength(3);
    expect(result.occurrences).toContainEqual(expect.objectContaining({
      box: { x0: 300, y0: 96, x1: 324, y1: 136 }, method: "symbol_keypoints",
    }));
  });

  it.each([
    { turns: 1, copies: 3 }, { turns: 2, copies: 3 }, { turns: 3, copies: 3 },
    { turns: 2, copies: 1 },
  ])("finds a quarter-turned symbol without moving it into the selection ($turns turns, $copies copies)", ({
    turns, copies,
  }) => {
    const width = 503, height = 282, ink = new Uint8Array(width * height);
    const x0 = turns === 2 ? 371 : width - 24;
    const y0 = turns === 2 ? 101 : height - 40;
    const x1 = x0 + (turns === 2 ? 40 : 24), y1 = y0 + (turns === 2 ? 24 : 40);
    for (let y = 0; y < 24; y++) for (let x = 0; x < 40; x++) {
      if (x >= 4 && y >= 3) continue;
      ink[y * width + x] = 1;
      for (let i = 0; i < copies; i++) ink[(51 + i * 47 + y) * width + 107 + 77 * i + x] = 1;
      const dx = turns === 1 ? 23 - y : turns === 2 ? 39 - x : y;
      const dy = turns === 1 ? x : turns === 2 ? 23 - y : 39 - x;
      ink[(y0 + dy) * width + x0 + dx] = 1;
    }
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 42 / width, y1: 26 / height })!;
    const full = matchRasterSymbol(page, symbol, { ...options, drawing: false });
    expect(full.limited).toBe(false);
    expect(full.occurrences).toHaveLength(copies + 2);
    expect(full.occurrences.map(hit => hit.box)).toContainEqual({ x0, y0, x1, y1 });
    const filtered = matchRasterSymbol(page, symbol, {
      ...options, drawing: false, eligible: p => p.x * width < (x0 + x1) / 2 - 1,
    });
    expect(filtered.limited).toBe(false);
    expect(filtered.occurrences).toHaveLength(copies + 1);
    expect(filtered.occurrences.every(hit => hit.box.x1 < x0)).toBe(true);
  });

  it("still finds exact turns after the feature-point limit is reached in a legend", () => {
    const width = 503, height = 282, ink = new Uint8Array(width * height);
    for (let y = 0; y < 24; y++) for (let x = 0; x < 40; x++) {
      if (x >= 4 && y >= 3) continue;
      ink[y * width + x] = 1;
      ink[(168 + y) * width + 100 + x] = ink[(168 + y) * width + 210 + x] = 1;
      ink[(242 + x) * width + 502 - y] = 1;
    }
    for (let y = 30; y <= 145; y += 4) {
      for (let x = 2; x <= 498; x += 4) ink[y * width + x] = ink[y * width + x + 1] = 1;
    }
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 42 / width, y1: 28 / height })!;
    const selected = matchRasterSymbol(page, symbol, { ...options, eligible: p => p.y * height > 26 });
    expect(selected.limited).toBe(true);
    expect(selected.occurrences.map(hit => [hit.box.x0, hit.box.y0])).toEqual([[100, 168], [210, 168], [479, 242]]);
  });

  it.each([
    { teeth: 18, step: 5, top: 11, noise: 1, drawing: true, neighbour: false },
    { teeth: 15, step: 5, top: 10, noise: 0, drawing: false, neighbour: false },
    { teeth: 18, step: 5, top: 11, noise: 1, drawing: true, neighbour: true },
    { teeth: 15, step: 3, top: 10, noise: 5, drawing: false, neighbour: true },
  ])("separates adjacent repeating shapes from shifted matches ($teeth, $noise, $neighbour)", ({
    teeth, step, top, noise, drawing, neighbour,
  }) => {
    const width = 300, height = 72, ink = new Uint8Array(width * height);
    const span = (teeth - 1) * step + 1;
    const boxes = [];
    for (const y0 of [top, top + 20, top + 40]) {
      for (const x0 of neighbour ? [1, span + 2] : [1]) {
        for (let y = y0; y < y0 + 5; y++) {
          for (let i = 0; i < teeth; i++) ink[y * width + x0 + i * step] = 1;
        }
        boxes.push({ x0, y0, x1: x0 + span, y1: y0 + 5 });
      }
    }
    // A speck or a short stroke next to the middle symbol, including on the neighbouring one.
    for (let i = 0; i < noise; i++) ink[(top + 20 + (noise === 1 ? 2 : i)) * width + span + 3] = 1;
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: (1 + span) / width, y1: 17 / height })!;
    const result = matchRasterSymbol(page, symbol, { ...options, drawing });
    expect(result.limited).toBe(false);
    expect(result.occurrences).toHaveLength(boxes.length);
    expect(result.occurrences.map(hit => hit.box)).toEqual(expect.arrayContaining(boxes));
  });

  it("counts two noisy shapes once after excluding the only perfect copy in the legend", () => {
    const width = 300, height = 72, ink = new Uint8Array(width * height);
    for (const top of [10, 30, 50]) {
      for (let y = top; y < top + 5; y++) {
        for (let i = 0; i < 15; i++) ink[y * width + 1 + 5 * i] = 1;
      }
      if (top !== 10) ink[(top + 2) * width + 2] = 1;
    }
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, x1: 0.32, y0: 9 / height, y1: 17 / height })!;
    const result = matchRasterSymbol(page, symbol, { ...options, drawing: false, eligible: p => p.y > 20 / height });
    expect(result.limited).toBe(false);
    expect(result.occurrences.map(hit => hit.box)).toEqual([30, 50].map(y0 => ({ x0: 1, y0, x1: 72, y1: y0 + 5 })));
  });

  it.each([0, 1, 4])("reserves the page budget for included copies with a stray pixel on row %i", (row) => {
    const width = 600, height = 600, ink = new Uint8Array(width * height);
    function paint(x: number, y: number, noise: boolean) {
      for (let i = 0; i < 5; i++) ink.set([1, 0, 1, 0, 1], (y + i) * width + x);
      if (noise) ink[(y + row) * width + x + (row === 4 ? 3 : 1)] = 1;
    }
    for (let i = 0; i < 50; i++) for (let j = 0; j < 36; j++) paint(1 + 10 * i, 1 + 10 * j, true);
    for (const x of [2, 12, 22]) paint(x, 450, false);
    paint(401, 501, true);
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 1 / width, x1: 11 / width, y0: 449 / height, y1: 456 / height })!;
    const selected = matchRasterSymbol(page, symbol, { ...options, eligible: p => p.y > 0.7 });
    expect(selected.limited).toBe(false);
    expect(selected.occurrences).toHaveLength(4);
    expect(selected.occurrences.map(hit => hit.box)).toContainEqual({ x0: 401, y0: 501, x1: 406, y1: 506 });
    const full = matchRasterSymbol(page, symbol, { ...options, maxHits: 4000 });
    expect(full.limited).toBe(true);
    expect(full.occurrences.map(hit => hit.box)).toContainEqual({ x0: 22, y0: 450, x1: 27, y1: 455 });
  });

  it.each([
    { step: 5, through: true }, { step: 5, through: false }, { step: 4, through: true },
  ])("keeps the better noisy copy on either side of an exclusion ($step, $through)", ({ step, through }) => {
    const width = 300, height = 72, ink = new Uint8Array(width * height);
    for (const top of [11, 31, 51]) {
      for (let y = top; y < top + 5; y++) {
        for (let i = 0; i < 18; i++) ink[y * width + 1 + step * i] = 1;
      }
    }
    const last = 1 + step * 18;
    for (let y = through ? 25 : 31; y <= (through ? 41 : 35); y++) ink[y * width + last] = 1;
    ink[33 * width + 2 + step] = 1;
    if (step === 5) ink[33 * width + last - 2] = 1;
    else for (let y = 31; y <= 35; y++) ink[y * width + last - 2] = ink[y * width + last - 1] = 1;
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, x1: 0.32, y0: 9 / height, y1: 17 / height })!;
    const boundary = (1 + 9 * step) / width;
    const inside = matchRasterSymbol(page, symbol, { ...options, eligible: p => p.x < boundary });
    expect(inside.limited).toBe(false);
    expect(inside.occurrences).toHaveLength(3);
    expect(inside.occurrences.map(hit => [hit.box.x0, hit.box.y0])).toEqual(expect.arrayContaining([[1, 11], [1, 31], [1, 51]]));
    const outside = matchRasterSymbol(page, symbol, { ...options, eligible: p => p.x > boundary });
    expect(outside.limited).toBe(false);
    expect(outside.occurrences).toEqual([]);
  });

  it.each([
    { n: 18, depth: 5, noise: false }, { n: 18, depth: 5, noise: true },
    { n: 7, depth: 5, noise: false }, { n: 7, depth: 15, noise: false },
  ])("keeps the repeating symbol off a pipe ($n stripes, height $depth, noise $noise)", ({ n, depth, noise }) => {
    const width = 140, height = 72, ink = new Uint8Array(width * height);
    for (const top of [11, 31, 51]) {
      for (let y = top; y < top + depth; y++) {
        for (let i = 0; i < n; i++) ink[y * width + 10 + 5 * i] = 1;
      }
    }
    // Both positions fit the same pixels. Only x=5 cuts out a segment of the pipe.
    for (let y = 29; y <= 32 + depth; y++) ink[y * width + 5] = 1;
    if (noise) ink[33 * width + 16] = 1;
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, x1: 1, y0: 9 / height, y1: (12 + depth) / height })!;
    const found = matchRasterSymbol(page, symbol, options);
    expect(found.occurrences).toHaveLength(3);
    expect(found.occurrences.map(hit => hit.box.x0)).toEqual([10, 10, 10]);
    const boundary = (8 + symbol.width / 2) / width;
    const shifted = matchRasterSymbol(page, symbol, { ...options, eligible: p => p.x < boundary });
    expect(shifted.occurrences).toEqual([]);
    // Without a continuation there is no evidence to reject the admitted alignment.
    ink[30 * width + 5] = ink[(31 + depth) * width + 5] = 0;
    const tied = matchRasterSymbol(page, symbol, { ...options, eligible: p => p.x < boundary });
    expect(tied.occurrences.map(hit => hit.box)).toEqual([{ x0: 5, y0: 31, x1: 5 + symbol.width, y1: 31 + depth }]);
  });

  it("does not count a small crop again at the edge of a full scan symbol", () => {
    const width = 300, height = 72, ink = new Uint8Array(width * height);
    for (const top of [10, 30, 50]) {
      for (let y = top; y < top + 15; y++) {
        for (let i = 0; i < 4; i++) ink[y * width + 298 - 3 * i] = 1;
      }
    }
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0.9, x1: 1, y0: 9 / height, y1: 26 / height })!;
    const result = matchRasterSymbol(page, symbol, { ...options, drawing: false, eligible: p => p.x > 295 / width });
    expect(result.occurrences).toEqual([]);
  });

  it.each([
    { width: 14, height: 61, w: 8, h: 25, positions: [[4, 0], [6, 36]] },
    { width: 109, height: 16, w: 29, h: 11, positions: [[0, 0], [44, 0], [80, 0]] },
  ])("rejects stripe fragments wholly explained by full symbols (width $w)", ({ width, height, w, h, positions }) => {
    const ink = new Uint8Array(width * height);
    for (const [left, top] of positions) {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (x % 3 === 0 || x === w - 1) ink[(top + y) * width + left + x] = 1;
      }
    }
    const page = { width, height, ink };
    const [left, top] = positions[0];
    const symbol = cropRasterSymbol(page, {
      x0: left / width, y0: top / height, x1: (left + w) / width, y1: (top + h) / height,
    })!;
    const result = matchRasterSymbol(page, symbol, { ...options, drawing: false });
    expect(result.limited).toBe(false);
    expect(result.occurrences.map(hit => [hit.box.x0, hit.box.y0])).toEqual(positions);
  });

  it.each([0, 1])("counts a faint copy once after losing a stripe pixel, offset %i", dx => {
    const width = 124, height = 78, ink = new Uint8Array(width * height);
    const positions = [[0, 0], [44 + dx, 34], [80, 40]];
    for (const [left, top] of positions) {
      for (let y = top; y < top + 10; y++) {
        for (const x of [0, 4, 8, 12, 13]) ink[y * width + left + x] = 1;
      }
    }
    ink[39 * width + 52 + dx] = 0;
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 15 / width, y1: 11 / height })!;
    const matches = matchRasterSymbol(page, symbol, { ...options, drawing: false });
    expect(matches.limited).toBe(false);
    expect(matches.occurrences).toHaveLength(3);
    expect(matches.occurrences.map(hit => [hit.box.x0, hit.box.y0])).toEqual(expect.arrayContaining(positions));
    const faint = matches.occurrences.find(hit => hit.box.x0 === 44 + dx)!;
    expect(faint.confidence).toBeLessThan(1);
    expect(faint.box.x1).toBe(58 + dx);
  });

  it.each([[63, 37, 3], [63, 38, 1], [64, 37, 2]])("checks the smaller neighbour at (%i, %i) once", (x0, y0, count) => {
    const width = 153, height = 98, ink = new Uint8Array(width * height);
    const frame = (left: number, top: number, w: number, h: number) => {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!x || x === w - 1 || !y || y === h - 1 || (w === 24 && x === 10 && y > 4 && y < 12)) {
          ink[(top + y) * width + left + x] = 1;
        }
      }
    };
    frame(0, 0, 24, 18);
    frame(36, 39, 24, 18);
    // Scaling to 68% drops the thin central stroke.
    frame(x0, y0, 16, 12);
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 25 / width, y1: 19 / height })!;
    // A neighbouring grid cell can score below the threshold or
    // be excluded even when the small frame itself is admitted.
    let checked = 0;
    const matches = matchRasterSymbol(page, symbol, {
      ...options, drawing: false, eligible: ({ x, y }) => {
        if (Math.abs(x * width - x0 - 8) < 0.01 && Math.abs(y * height - y0 - 6) < 0.01) checked++;
        if (y0 === 38) return x * width > 70;
        if (x0 === 64) return y * height > 42;
        return true;
      },
    });
    expect(checked).toBe(1);
    expect(matches.limited).toBe(false);
    expect(matches.occurrences).toHaveLength(count);
    expect(matches.occurrences.map(hit => hit.box)).toContainEqual({ x0, y0, x1: x0 + 16, y1: y0 + 12 });
  });

  it.each([
    { omit: [], dust: false }, { omit: [34], dust: false }, { omit: [0, 34, 68], dust: false },
    { omit: [], dust: true }, { omit: [34], dust: true }, { omit: [0, 34, 68], dust: true },
  ])("rejects a faint bridge with $omit omitted and dust $dust", ({ omit, dust }) => {
    const width = 89, height = 11, ink = new Uint8Array(width * height);
    const origins = [0, 34, 68];
    for (const left of origins) {
      for (const x of [0, 3, 17, 20]) {
        for (const y of [1, 5, 9]) ink[y * width + left + x] = 1;
      }
      ink[5 * width + left + 10] = 1;
    }
    if (dust) ink[4 * width + 44] = 1;
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 22 / width, y1: 1 })!;
    const matches = matchRasterSymbol(page, symbol, {
      ...options, eligible: ({ x }) => !omit.includes(Math.round(x * width - 10.5)),
    });
    expect(matches.limited).toBe(false);
    // Perfect copies precede the dusty centre even if their scores tie.
    const expected = dust ? [0, 68, 34] : origins;
    expect(matches.occurrences.map(hit => hit.box.x0)).toEqual(expected.filter(x => !omit.includes(x)));
  });

  it.each([[171, 67], [171, 0], [0, 67]])("finds isolated dots on a smaller copy at (%i, %i)", (left, top) => {
    const width = 240, height = 120, ink = new Uint8Array(width * height);
    for (const [x0, y0] of [[26, 0], [48, 32], [96, 64]]) {
      for (const x of [0, 7, 15, 22]) for (const y of [0, 6, 12, 16]) {
        for (const dy of [0, 1]) {
          const start = (y0 + y + dy) * width + x0 + x;
          ink.fill(1, start, start + 2);
        }
      }
    }
    // The 2×2 blocks become isolated dots at 68%. They need not
    // touch any of the grid's probes, even after cardinal dilation.
    for (const x of [0, 5, 10, 15]) for (const y of [0, 4, 8, 11]) ink[(top + y) * width + left + x] = 1;
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 25 / width, y0: 0, x1: 51 / width, y1: 19 / height })!;
    const matches = matchRasterSymbol(page, symbol, options);
    expect(matches.limited).toBe(false);
    expect(matches.occurrences).toHaveLength(4);
    expect(matches.occurrences.map(hit => hit.box)).toContainEqual({ x0: left, y0: top, x1: left + 16, y1: top + 12 });
  });

  it("does not mistake a straight pipe for a striped symbol after downsampling", () => {
    const width = 117, height = 49, ink = new Uint8Array(width * height);
    for (let y = 0; y < 17; y++) {
      for (const x of [0, 3, 6, 7, 25]) ink[y * width + x] = 1;
    }
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 9 / width, y1: 18 / height })!;
    const matches = matchRasterSymbol(page, symbol, { ...options, drawing: false });
    expect(matches.limited).toBe(false);
    expect(matches.occurrences.map(hit => hit.box)).toEqual([{ x0: 0, y0: 0, x1: 8, y1: 17 }]);
  });

  it.each([false, true])("rejects stripes reduced to one pipe on a different sheet, horizontal %s", horizontal => {
    const width = 117, height = 49, ink = new Uint8Array(width * height);
    const target = new Uint8Array(ink.length);
    for (let y = 0; y < 17; y++) {
      for (const x of [0, 3, 6, 7]) ink[y * width + x] = 1;
      target[horizontal ? 25 * width + y : y * width + 25] = 1;
    }
    const symbol = cropRasterSymbol({ width, height, ink }, { x0: 0, y0: 0, x1: 9 / width, y1: 18 / height })!;
    const matches = matchRasterSymbol({ width, height, ink: target }, symbol, {
      ...options, drawing: false, scale: 0.68,
    });
    expect(matches.limited).toBe(false);
    expect(matches.occurrences).toEqual([]);
  });

  it("prefers the full six rows to a five-row crop at the same confidence", () => {
    const width = 40, height = 15, ink = new Uint8Array(width * height);
    for (const x of [0, 20, 35]) for (let row = 5; row < 11; row++) ink.set([1, 0, 0, 1, 1], row * width + x);
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 6 / width, y1: 1 })!;
    const result = matchRasterSymbol(page, symbol, options);
    expect(result.occurrences.map(hit => hit.box)).toEqual([0, 20, 35].map(x => ({ x0: x, y0: 5, x1: x + 5, y1: 11 })));
  });

  it("uses the candidate budget once for pixels shared by adjacent grid cells", () => {
    const width = 102, height = 56, ink = new Uint8Array(width * height);
    const expected: number[][] = [];
    for (const top of [0, 28]) for (const left of [0, 34, 68]) {
      expected.push([left, top]);
      for (let y = 0; y < 17; y++) for (let x = 0; x < 21; x++) {
        if ((x + y) % 3 !== 1) ink[(top + y) * width + left + x] = 1;
      }
    }
    const page = { width, height, ink };
    const symbol = cropRasterSymbol(page, { x0: 0, y0: 0, x1: 22 / width, y1: 18 / height })!;
    const matches = matchRasterSymbol(page, symbol, { ...options, drawing: false });
    expect(matches.limited).toBe(false);
    expect(matches.occurrences.map(hit => [hit.box.x0, hit.box.y0])).toEqual(expected);
  });

  it.each([{ side: 11, limited: true }, { side: 16, limited: false }])(
    "keeps the exact lower-right copy on a noisy scan (side $side)", ({ side, limited }) => {
    const width = 101, height = 101;
    let state = 42;
    const pixel = () => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return Number(state < 0x86000000);
    };
    const page = { width, height, ink: Uint8Array.from({ length: width * height }, pixel) };
    const ink = Uint8Array.from({ length: side * side }, pixel);
    ink[0] = ink[ink.length - 1] = 1;
    const x0 = width - side, y0 = height - side;
    for (let y = 0; y < side; y++) page.ink.set(ink.subarray(y * side, (y + 1) * side), (y0 + y) * width + x0);
    const symbol = { width: side, height: side, ink, pageWidth: width, pageHeight: height };
    const result = matchRasterSymbol(page, symbol, { ...options, drawing: false });
    // With sufficient detail, the paper test rejects the noise before the
    // budget runs out. The small example still exercises the interruption.
    expect(result.limited).toBe(limited);
    if (!limited) expect(result.occurrences).toHaveLength(1);
    expect(result.occurrences[0].box).toEqual({ x0, y0, x1: width, y1: height });
  });

  it("keeps all complete matches when the later search is interrupted", () => {
    const positions = [[0, 0], [64, 0], [128, 0], [217, 103]];
    const { page, symbol } = sheet(257, 127, positions);
    let visits = 0;
    const stopped = matchRasterSymbol(page, symbol, {
      ...options,
      eligible: p => {
        if (p.x === 20 / page.width && p.y === 12 / page.height) visits++;
        return true;
      },
      aborted: () => visits >= 2,
    });
    expect(visits).toBeGreaterThanOrEqual(2);
    expect(stopped.limited).toBe(true);
    expect(stopped.occurrences.map(hit => [hit.box.x0, hit.box.y0])).toEqual(positions);
  });

  it("bounds and interrupts the exact pass even when earlier copies were found", () => {
    const { page, symbol } = sheet(257, 127, [[0, 0], [64, 0], [128, 0], [217, 103]]);
    const capped = matchRasterSymbol(page, symbol, { ...options, maxHits: 3 });
    expect(capped.occurrences).toHaveLength(3);
    expect(capped.limited).toBe(true);
    let cancel = false;
    const stopped = matchRasterSymbol(page, symbol, { ...options, aborted: () => cancel, eligible(point) {
      if (point.x === 237 / page.width && point.y === 115 / page.height) cancel = true;
      return true;
    } });
    expect(cancel).toBe(true);
    expect(stopped.limited).toBe(true);
    expect(stopped.occurrences.some(hit => hit.box.x0 === 217)).toBe(false);
  });
});
