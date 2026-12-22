import { describe, expect, it } from "vitest";

import type { VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { isRasterExtraction, isScannedPage } from "@/lib/takeoff/vectors/page-images";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// Pages covered by images (page-images.ts). What could go wrong, written before the tests:
// - a drawing printed over a full-page picture is taken for a scan, and none of its pipes is measured;
// - a scan with the text layer of an OCR, a frame and a few marks is measured from those marks;
// - a scan under strokes nobody sees (near-white), or stroked in one corner, is taken for a drawing.
// Every page is fictional.

/** An A3 page covered by a picture: labels and grey hatches spread over it, or not, and one blue pipe. */
function page(options: { coverage?: number; labels?: boolean; strokes?: number; color?: string; corner?: boolean } = {}): VectorPageExtraction {
  const { coverage = 1, labels = true, strokes = 1_600, color = "#606060", corner = false } = options;
  const paths: VectorPath[] = [], coordinates: number[] = [];
  const add = (group: number, ...points: number[]) => {
    paths.push({ group, start: coordinates.length / 2, count: 2, closed: false });
    coordinates.push(...points);
  };
  add(0, 200, 400, 1000, 400);
  const columns = 40, rows = Math.ceil(strokes / columns);
  for (let index = 0; index < strokes; index += 1) {
    const x = (corner ? 190 : 185) + (index % columns) * (corner ? 5 : 20), y = 135 + Math.floor(index / columns) * ((corner ? 200 : 560) / rows);
    add(1, x, y, x + 3, y + 3);
  }
  const texts: VectorText[] = labels ? Array.from({ length: 60 }, (_, index) => ({ str: `Local ${index}`, x: 200 + (index % 10) * 80,
    y: 140 + Math.floor(index / 10) * 90, width: 30, height: 6, angle: 0 })) : [];
  return {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0, layers: [], texts, paths, points: Float32Array.from(coordinates),
    groups: [{ layer: null, color: "#0000ff", width: 0.7, dash: null }, { layer: null, color, width: 0.3, dash: null }],
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 1, imageCoverage: coverage },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

const read = (extraction: VectorPageExtraction) => readVectorPage(extraction, { calibration: { page: 1, denominator: 50, source: "fiction" },
  correspondences: new Map([["c:#0000ff|w:0.7|d:", "EF"]]) });

describe("a page covered by images", () => {
  it("is measured when a drawing is stroked over the picture, though its images cover it for every other reader", () => {
    const drawn = page();
    expect(isRasterExtraction(drawn)).toBe(true);
    expect(isScannedPage(drawn)).toBe(false);
    const reading = read(drawn);
    expect(reading.mode).toBe("colours");
    expect(reading.networks?.totals).toEqual([expect.objectContaining({ network: "EF", length_pt: 800 })]);
  });

  it("stays a scan with the characters of an OCR and a few marks over it", () => {
    const scan = page({ strokes: 80 });
    expect(isScannedPage(scan)).toBe(true);
    expect(read(scan)).toMatchObject({ mode: "raster", networks: null });
  });

  it("stays a scan without a drawing's text, under near-white strokes, or stroked in one place only", () => {
    for (const scan of [page({ labels: false }), page({ color: "#fafafa" }), page({ corner: true })]) expect(isScannedPage(scan)).toBe(true);
  });

  it("is no scan when its images leave part of it uncovered", () => {
    expect(isScannedPage(page({ coverage: 0.89, labels: false, strokes: 0 }))).toBe(false);
  });
});
