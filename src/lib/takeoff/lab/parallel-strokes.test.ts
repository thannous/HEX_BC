import { describe, expect, it } from "vitest";
import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import { buildPageModel } from "@/lib/takeoff/vectors/page-model";
import { pairedStrokeHints } from "./parallel-strokes";

function drawing() {
  const page: VectorPageExtraction = {
    page: 1, pages: 1, width: 800, height: 600, userUnit: 1, rotate: 0, layers: [],
    groups: [{ layer: null, color: "#1177cc", width: 0.5, dash: null }],
    paths: [], points: new Float32Array(),
    texts: [
      { str: "Échelle 1/50", x: 650, y: 580, height: 8, width: 60, angle: 0 },
      { str: "EU - PVC DN 50", x: 180, y: 95, height: 8, width: 68, angle: 0 },
    ],
    counts: { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
  function add(x0: number, x1: number, y: number) {
    page.paths.push({ group: 0, start: page.points.length / 2, count: 2, closed: false });
    page.points = new Float32Array([...page.points, x0, y, x1, y]);
  }
  for (const y of [100, 175]) {
    add(100, 300, y);
    add(300, 100, y + 1 / MM_PER_POINT);
  }
  return { page, add, hints: () => pairedStrokeHints(buildPageModel(page), []) };
}

describe("paper stroke hints", () => {
  it("counts a redrawn pair only once and keeps only paper units and the nearby size", () => {
    const { hints, add } = drawing();
    add(300, 100, 100);
    expect(hints()).toEqual([{ color: "#1177cc", nearby_size: "DN 50", pairs: 2, paper_mm: 141.11, x_pct: 25, y_pct: 16.9 }]);
  });

  it("preserves printed sizes and measures proximity to the same axis in either drawing order", () => {
    const { hints, page } = drawing();
    page.texts[1].str = "EU - PVC Ø 50";
    expect(hints()).toMatchObject([{ nearby_size: "Ø 50" }]);
    page.texts[1].y = 40;
    const before = hints();
    page.paths.reverse();
    expect(hints()).toEqual(before);
    page.texts[1].y = 95;
    page.texts.push({ ...page.texts[1], str: "EU - PVC DN 50", y: 120 });
    expect(hints()).toEqual([]);
  });

  it("keeps a raster page unmeasured, but can signal separate strokes on a drawing over an image", () => {
    const { page, hints } = drawing();
    page.counts.imageCoverage = 1;
    expect(hints()).toEqual([]);
    for (let i = 0; i < 40; i++) page.texts.push({
      str: "Bureau", x: i % 2 ? 200 : 550, y: 125 + 10 * i, width: 28, height: 6, angle: 0,
    });
    expect(hints()).toMatchObject([{ pairs: 2, nearby_size: "DN 50" }]);
  });

  it("excludes legend crossings and rejects lonely strokes, ambiguous neighbours and remote marks", () => {
    const { page, hints, add } = drawing();
    expect(pairedStrokeHints(buildPageModel(page), [{ x0: 140, y0: 90, x1: 170, y1: 110 }])).toEqual([]);
    page.texts[1].y = 540;
    expect(hints()).toEqual([]);
    page.texts[1].y = 95;
    add(100, 300, 101);
    expect(hints()).toEqual([]);
  });

  it("does not use a hidden layer, a different diameter, or multiple scales", () => {
    const { page, hints } = drawing();
    page.layers.push({ id: "invisible", name: "calque", visible: false });
    expect(hints()).toEqual([]);
    page.layers = [];
    page.texts[1].str = "EU - PVC DN 40";
    expect(hints()).toEqual([]);
    page.texts[1].str = "EU - PVC DN 50";
    page.texts.push({ ...page.texts[0], str: "Échelle 1/100", x: 15 });
    expect(hints()).toEqual([]);
  });
});
