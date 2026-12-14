import { beforeAll, describe, expect, it } from "vitest";

import { fictionalSheets } from "./bench/count-pins/fiction";
import { COPY_FAMILIES, fictionalCopySheets } from "./bench/count-pins/fiction-copies";
import { indexSymbolPage } from "./bench/count-pins/symbols";
import { installationOf } from "./count-marks-symbol-reader-server";
import { symbolPattern, symbolPatternOrNull, vectorSymbolHits, vectorSymbolHitsInSlices } from "./count-marks-symbol-vector";
import { denseFictionalSheet, fictionalRingsPage, fictionalStrokesPage } from "./identical-symbols-dense.test-utils";
import { identicalRasterSymbols, identicalSymbolsAtPoint, identicalSymbolsInBox, symbolNeighbourhood } from "./identical-symbols-match";
import { extractVectorPage, type VectorPageExtraction } from "./vectors/extraction";

type Sheet = Awaited<ReturnType<typeof fictionalSheets>>[number];
let sheets: Sheet[];
const readings = new Map<string, { page: VectorPageExtraction; index: ReturnType<typeof indexSymbolPage>;
  area: ReturnType<typeof symbolNeighbourhood>; onInstallation: (point: { x: number; y: number }) => boolean }>();

async function reading(sheet: Sheet) {
  const key = sheet.id + ":" + sheet.page;
  if (!readings.has(key)) {
    const page = await extractVectorPage(sheet.bytes, sheet.page, { includeFilledSymbols: true });
    readings.set(key, { page, index: indexSymbolPage(page), area: symbolNeighbourhood(page),
      onInstallation: installationOf(page, Infinity) });
  }
  return readings.get(key)!;
}

const tap = (sheet: Sheet, point: { x: number; y: number }, pixels = 12, pagePixels = 960) =>
  ({ x: point.x / sheet.size.width, y: point.y / sheet.size.height, tolerance: pixels / pagePixels });
const centreOf = ({ box }: { box: { x0: number; y0: number; x1: number; y1: number } }, sheet: Sheet) =>
  ({ x: (box.x0 + box.x1) / 2 * sheet.size.width, y: (box.y0 + box.y1) / 2 * sheet.size.height });
const near = (sheet: Sheet, occurrence: { box: { x0: number; y0: number; x1: number; y1: number } }, point: { x: number; y: number }) => {
  const centre = centreOf(occurrence, sheet);
  return Math.hypot(centre.x - point.x, centre.y - point.y) < 2;
};

beforeAll(async () => {
  sheets = await fictionalSheets();
}, 30_000);

// The fictional sheets of the count bench (bench/count-pins/fiction.ts): valves, pumps and check valves on pipes, with
// labels and leaders, a rotated and a mirrored copy, a legend and a « DETAIL TYPE » repeating a pump.
describe("the symbol under a tap on a vector page", () => {
  it("finds the pump tapped and its copies, the mirrored one included, the detail's copy shown apart", async () => {
    const sheet = sheets[0];
    const pumps = sheet.truth.filter((pin) => pin.organ === "pompe");
    const result = await identicalSymbolsAtPoint(await reading(sheet), tap(sheet, { x: pumps[0].x + 1, y: pumps[0].y + 2 }), Infinity);
    expect(result.status).toBe("vector");
    const counted = result.occurrences.filter(({ legend }) => !legend);
    expect(counted).toHaveLength(pumps.length);
    expect(pumps.every((pump) => counted.some((occurrence) => near(sheet, occurrence, pump)))).toBe(true);
    // The tapped pump comes first; the detail's pump is shown, never counted.
    expect(near(sheet, result.occurrences[0], pumps[0])).toBe(true);
    expect(result.occurrences.filter(({ legend }) => legend)).toHaveLength(1);
    expect(result.example).not.toBeNull();
  }, 20_000);

  it("finds a valve's copy turned a quarter on the same page", async () => {
    const sheet = sheets[0];
    // The same drawing twice: the first example, and a copy turned a quarter. The other valves are another drawing.
    const [first, rotated] = ["first example", "rotated"].map((scenario) => sheet.truth.find((pin) => pin.scenario === scenario)!);
    const result = await identicalSymbolsAtPoint(await reading(sheet), tap(sheet, first), Infinity);
    expect(result.status).toBe("vector");
    expect(result.occurrences).toHaveLength(2);
    expect(near(sheet, result.occurrences[0], first)).toBe(true);
    expect(near(sheet, result.occurrences[1], rotated)).toBe(true);
  }, 20_000);

  it("answers no symbol on the paper, on a long pipe and on a label's leader alone", async () => {
    const sheet = sheets[0];
    const read = await reading(sheet);
    expect((await identicalSymbolsAtPoint(read, tap(sheet, { x: 200, y: 400 }), Infinity)).status).toBe("no_symbol");
    const pump = sheet.truth.find((pin) => pin.organ === "pompe")!;
    // Along the pipe, 30 points left of the pump: far from any symbol.
    expect((await identicalSymbolsAtPoint(read, tap(sheet, { x: pump.x - 30, y: pump.y }), Infinity)).status).toBe("no_symbol");
    // On the leader, halfway to its label.
    expect((await identicalSymbolsAtPoint(read, tap(sheet, { x: pump.x + 9, y: pump.y - 15 }, 4), Infinity)).status).toBe("no_symbol");
  }, 20_000);

  it("searches from a framed box when the tap is not enough", async () => {
    const sheet = sheets[0];
    const [example] = sheet.examples;
    const box = { x0: example.box.x0 / sheet.size.width, y0: example.box.y0 / sheet.size.height,
      x1: example.box.x1 / sheet.size.width, y1: example.box.y1 / sheet.size.height };
    const result = await identicalSymbolsInBox(await reading(sheet), box, Infinity);
    expect(result?.status).toBe("vector");
    expect(near(sheet, result!.occurrences[0], sheet.truth[example.truthIndex])).toBe(true);
  }, 20_000);

  it("on a dense sheet, finds in slices the copies the search across sheets' budget misses", async () => {
    const sheet = await denseFictionalSheet(130_000);
    const page = await extractVectorPage(sheet.bytes, 1, { includeFilledSymbols: true, timeoutMs: 30_000 });
    const read = { page, index: indexSymbolPage(page), area: symbolNeighbourhood(page), onInstallation: installationOf(page, Infinity) };
    const [valve] = sheet.valves;
    const at = { x: (valve.x + 8) / sheet.size.width, y: valve.y / sheet.size.height, tolerance: 12 / 3000 };
    // The search across sheets' budget of 250,000 attempts is spent on the hatch's strokes: it finds nothing there.
    const tapped = (await identicalSymbolsAtPoint(read, at, performance.now() + 8_000)).example!;
    const seed = read.index.inside({ x0: tapped.x0 * page.width - 0.3, y0: tapped.y0 * page.height - 0.3,
      x1: tapped.x1 * page.width + 0.3, y1: tapped.y1 * page.height + 0.3 });
    expect(vectorSymbolHits(page, read.index.pattern(seed), performance.now() + 8_000, { index: read.index }))
      .toMatchObject({ limited: true, hits: [] });
    const found = await identicalSymbolsAtPoint(read, at, performance.now() + 8_000);
    expect(found.status).toBe("vector");
    expect(found.occurrences).toHaveLength(sheet.valves.length);
  }, 60_000);
});

describe("answers that never fail a legitimate tap", () => {
  // A drawing of two strokes, three copies, the last one 0.01 pt past the page's right edge (the extraction keeps a subpath
  // that far past its clip).
  function page(width: number) {
    const copies = [[10, 10], [40, 10], [width - 4.99, 30]];
    const strokes = copies.flatMap(([x, y]) => [[x, y, x + 5, y], [x + 5, y, x + 5, y + 3]]);
    let start = 0;
    return {
      width, height: 50, page: 1, texts: [], layers: [], groups: [{ layer: null, color: "#000000" }],
      paths: strokes.map(() => { const path = { group: 0, start, count: 2, closed: false }; start += 2; return path; }),
      points: Float32Array.from(strokes.flat()),
    } as unknown as VectorPageExtraction;
  }
  const readingOf = (extraction: VectorPageExtraction) => ({ page: extraction, index: indexSymbolPage(extraction),
    area: symbolNeighbourhood(extraction), onInstallation: () => true });

  it("keeps every box on the page, a copy drawn past its edge included", async () => {
    const extraction = page(60);
    const result = await identicalSymbolsAtPoint(readingOf(extraction), { x: 12.5 / 60, y: 10 / 50, tolerance: 0.02 }, Infinity);
    expect(result.occurrences).toHaveLength(3);
    for (const { box } of result.occurrences) for (const value of [box.x0, box.y0, box.x1, box.y1]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  it("answers no pattern, never a failure, for a drawing the matcher refuses", () => {
    const extraction = page(60);
    expect(symbolPatternOrNull(extraction, indexSymbolPage(extraction), [0, 0])).toBeNull();
  });
});

describe("the symbol tapped, not what is drawn against it", () => {
  // Two identical diamonds (10 pt), each with a straight pipe of the same style leaving one of its corners, 20 and 30 pt
  // long; the second diamond also crossed by a stroke of its own.
  const diamond = (cx: number, cy: number): [number, number][] => [[cx - 5, cy], [cx, cy - 5], [cx + 5, cy], [cx, cy + 5]];
  const pipe = (cx: number, cy: number, length: number): [number, number][] => [[cx + 5, cy], [cx + 5 + length, cy]];

  it("leaves out a pipe that only meets the symbol at a corner, so its copies on other pipes match", async () => {
    const page = fictionalStrokesPage([
      { points: diamond(100, 100), closed: true }, { points: pipe(100, 100, 20) },
      { points: diamond(300, 300), closed: true }, { points: pipe(300, 300, 30) },
    ]);
    const reading = { page, index: indexSymbolPage(page), area: symbolNeighbourhood(page), onInstallation: null };
    const answer = await identicalSymbolsAtPoint(reading, { x: 100 / 600, y: 100 / 600, tolerance: 2 / 600 }, performance.now() + 5_000);
    expect(answer.status).toBe("vector");
    expect(answer.occurrences).toHaveLength(2);
    expect(answer.example!.x1 * 600).toBeCloseTo(105, 0);
  });

  it("keeps a straight stroke inside the symbol's own outline", async () => {
    const across = (cx: number, cy: number): [number, number][] => [[cx - 5, cy], [cx + 5, cy]];
    const page = fictionalStrokesPage([
      { points: diamond(100, 100), closed: true }, { points: across(100, 100) },
      { points: diamond(300, 300), closed: true }, { points: across(300, 300) },
      { points: diamond(500, 500), closed: true },
    ]);
    const reading = { page, index: indexSymbolPage(page), area: symbolNeighbourhood(page), onInstallation: null };
    const answer = await identicalSymbolsAtPoint(reading, { x: 100 / 600, y: 98 / 600, tolerance: 2 / 600 }, performance.now() + 5_000);
    // The crossed diamonds, not the plain one.
    expect(answer.occurrences).toHaveLength(2);
  });
});

describe("a match in slices that never holds the process long", () => {
  it("resumes each slice where the last one paused, never skipping an anchor", () => {
    const page = fictionalRingsPage(64, 32);
    const index = indexSymbolPage(page);
    const pattern = symbolPattern(page, index, [0])!;
    const whole = index.matchPattern(pattern, { onePerPathSet: true });
    const found = new Set<string>();
    let resume: { id: number; orientation: number } | undefined;
    let slices = 0;
    // A pause already past: each slice tries one orientation through, then stops and says where.
    do {
      const slice = index.matchPattern(pattern, { onePerPathSet: true, pause: 0, resume });
      for (const pin of slice.pins) found.add(pin.pathIds!.join(","));
      resume = slice.resume ?? undefined;
      slices++;
    } while (resume);
    expect(slices).toBeGreaterThan(64);
    expect([...found].sort()).toEqual(whole.pins.map((pin) => pin.pathIds!.join(",")).sort());
  });

  it("finds every ring of a page whose anchors align in every orientation, in slices", async () => {
    const page = fictionalRingsPage(256);
    const index = indexSymbolPage(page);
    const found = await vectorSymbolHitsInSlices(page, symbolPattern(page, index, [0])!, performance.now() + 15_000,
      { index, aborted: () => false });
    expect(found).toMatchObject({ limited: false });
    expect(found.hits).toHaveLength(256);
  });

  it("keeps the tapped copy, first, on a sheet of more copies than the matcher's cap", async () => {
    const page = fictionalRingsPage(1_300, 32, 4);
    const reading = { page, index: indexSymbolPage(page), area: symbolNeighbourhood(page), onInstallation: null };
    // The last ring in the drawing's order, past the 1,200 matches the matcher keeps.
    const { start } = page.paths[1_299];
    const at = { x: (page.points[2 * start] - 4) / page.width, y: page.points[2 * start + 1] / page.height, tolerance: 2 / page.width };
    const answer = await identicalSymbolsAtPoint(reading, at, performance.now() + 15_000);
    expect(answer.status).toBe("limited");
    const [first] = answer.occurrences;
    expect(Math.abs((first.box.x0 + first.box.x1) / 2 - at.x)).toBeLessThan(1 / page.width);
    expect(Math.abs((first.box.y0 + first.box.y1) / 2 - at.y)).toBeLessThan(1 / page.height);
  }, 30_000);
});

describe("the copy framed on a scan of many", () => {
  it("preserves two nearby frames whose strokes were distinguished on the scan", () => {
    const width = 160, height = 90, ink = new Uint8Array(width * height);
    for (const [left, top] of [[0, 0], [60, 40], [70, 40]]) {
      for (let y = 0; y < 24; y++) for (let x = 0; x < 40; x++) {
        if (x === 0 || x === 39 || y === 0 || y === 23) ink[(top + y) * width + left + x] = 1;
      }
    }
    const box = { x0: 0, y0: 0, x1: 41 / width, y1: 25 / height };
    const answer = identicalRasterSymbols({ width, height, ink }, box, performance.now() + 10_000, undefined, undefined, true);
    expect(answer.status).toBe("raster");
    expect(answer.occurrences.map(hit => Math.round(hit.box.x0 * width))).toEqual([0, 60, 70]);
  });

  it("keeps the framed copy, first, past the raster matcher's 200 results", () => {
    // 225 separated L shapes on a fictional scan (15 by 15, 30 px apart), each 12 by 12 px, strokes 2 px thick.
    const side = 15, pitch = 30, size = side * pitch;
    const ink = new Uint8Array(size * size);
    for (let row = 0; row < side; row++) for (let column = 0; column < side; column++) {
      const x = 8 + column * pitch, y = 8 + row * pitch;
      for (let k = 0; k < 12; k++) for (let t = 0; t < 2; t++) {
        ink[(y + k) * size + x + t] = 1;
        ink[(y + 10 + t) * size + x + k] = 1;
      }
    }
    // The bottom right one, framed with a little room around it.
    const x = 8 + (side - 1) * pitch, y = 8 + (side - 1) * pitch;
    const box = { x0: (x - 3) / size, y0: (y - 3) / size, x1: (x + 15) / size, y1: (y + 15) / size };
    const answer = identicalRasterSymbols({ width: size, height: size, ink }, box, performance.now() + 10_000);
    expect(answer.occurrences).toHaveLength(200);
    const [first] = answer.occurrences;
    const centre = { x: (first.box.x0 + first.box.x1) / 2, y: (first.box.y0 + first.box.y1) / 2 };
    expect(centre.x).toBeGreaterThan(box.x0);
    expect(centre.x).toBeLessThan(box.x1);
    expect(centre.y).toBeGreaterThan(box.y0);
    expect(centre.y).toBeLessThan(box.y1);
  }, 30_000);
});

describe("the copies framed on a drawn page", () => {
  // Four labels (a 40 × 24 px frame around a bar between two posts) and four look-alikes: the same label crossed by a
  // table's rules (two rows and a column), as a table's cell resembles a label at a glance.
  function sheet() {
    const size = 400;
    const ink = new Uint8Array(size * size);
    const dot = (x: number, y: number) => { ink[y * size + x] = 1; };
    const label = (x: number, y: number, ruled: boolean) => {
      for (let k = 0; k < 40; k++) { dot(x + k, y); dot(x + k, y + 23); }
      for (let k = 0; k < 24; k++) { dot(x, y + k); dot(x + 39, y + k); }
      for (let k = 10; k < 30; k++) { dot(x + k, y + 11); dot(x + k, y + 12); }
      for (let k = 6; k < 18; k++) { dot(x + 10, y + k); dot(x + 29, y + k); }
      if (!ruled) return;
      for (let k = 1; k < 39; k++) { dot(x + k, y + 5); dot(x + k, y + 18); }
      for (let k = 1; k < 23; k++) dot(x + 20, y + k);
    };
    [[20, 20], [220, 20], [20, 220], [220, 220]].forEach(([x, y]) => label(x, y, false));
    [[120, 20], [320, 20], [120, 220], [320, 220]].forEach(([x, y]) => label(x, y, true));
    return { page: { width: size, height: size, ink }, box: { x0: 17 / size, y0: 17 / size, x1: 63 / size, y1: 47 / size } };
  }
  /** The column of each copy found: labels stand in columns 0 and 2, look-alikes in 1 and 3. */
  const columns = (answer: ReturnType<typeof identicalRasterSymbols>) =>
    answer.occurrences.map(({ box }) => Math.floor((box.x0 * 400) / 100)).sort();

  it("keeps the labels and leaves out the look-alikes crossed by rules", () => {
    const { page, box } = sheet();
    const answer = identicalRasterSymbols(page, box, performance.now() + 10_000, undefined, undefined, true);
    expect(columns(answer)).toEqual([0, 0, 2, 2]);
  });

  it("keeps the look-alikes too on a scan, whose noise the first tuning allows for", () => {
    const { page, box } = sheet();
    const answer = identicalRasterSymbols(page, box, performance.now() + 10_000);
    expect(columns(answer)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });
});

describe("the copies judged against the symbol framed (the count bench's fictional copies)", () => {
  async function framed(family: string) {
    const index = COPY_FAMILIES.findIndex(({ id }) => id === family);
    const { x, y } = COPY_FAMILIES[index].copies[0];
    const page = await extractVectorPage(await fictionalCopySheets(), index + 1, { includeFilledSymbols: true });
    const box = { x0: (x - 10) / page.width, y0: (y - 10) / page.height, x1: (x + 10) / page.width, y1: (y + 10) / page.height };
    const vector = { page, index: indexSymbolPage(page), area: symbolNeighbourhood(page), onInstallation: null };
    return (await identicalSymbolsInBox(vector, box, Infinity))!;
  }

  it("shows the copies of another pen after the copies counted, each with its doubt", async () => {
    const answer = await framed("plume");
    expect(answer.occurrences.map(({ doubts }) => doubts ?? [])).toEqual([[], [], [], [], ["pen"], ["pen"], ["pen"]]);
    expect(answer.setAside).toBeUndefined();
  });

  it("sets aside the bubbles of another text, counts them apart, and asks of the empty one", async () => {
    const answer = await framed("bulle-texte");
    expect(answer.occurrences.filter(({ doubts }) => !doubts)).toHaveLength(4);
    expect(answer.occurrences.filter(({ doubts }) => doubts).map(({ doubts }) => doubts)).toEqual([["notext"]]);
    expect(answer.setAside).toBe(3);
  });
});
