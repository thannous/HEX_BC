import { PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { extractVectorPage, type VectorPageExtraction, type VectorPath, type VectorText } from "@/lib/takeoff/vectors/extraction";
import { isRasterExtraction, isScannedPage } from "@/lib/takeoff/vectors/page-images";
import { vectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// Pages covered by images (page-images.ts). What could go wrong, written before the tests:
// - a drawing printed over a full-page picture is taken for a scan, and none of its pipes is measured;
// - a scan with the text layer of an OCR, a frame and a few marks is measured from those marks;
// - a scan under strokes nobody sees (near-white), or stroked in one corner, is taken for a drawing;
// - a room of that drawing is filled between the few walls stroked over the picture, which holds the others.
// Pages whose letters are drawn, as filled outlines or as strokes (hasDrawnLetters):
// - such a page is stored as any other, and the screen cannot say why nothing is measured on it;
// - a sheet with few drawn letters is not told as the other sheets of its file are;
// - a plan with its texts and many marks, a scan or a page almost empty is said to have drawn letters.
// Every page is fictional.

/** An A3 page covered by a picture: labels and grey hatches spread over it, or not, one blue pipe, and a room of 4 m by 3 m at 1/50 when asked. */
function page(options: { coverage?: number; labels?: boolean; strokes?: number; color?: string; corner?: boolean; room?: boolean; fills?: number } = {}): VectorPageExtraction {
  const { coverage = 1, labels = true, strokes = 1_600, color = "#606060", corner = false, room = false, fills = 0 } = options;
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
  if (room) {
    const [x0, y0, x1, y1] = [500, 500, 726.77, 670.08];
    for (const wall of [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]]) add(2, ...wall);
    texts.push({ str: "Bureau 12,00 m²", x: 560, y: 600, width: 60, height: 6, angle: 0 });
  }
  return {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0, layers: room ? [{ id: "mur", name: "FICTIF_MUR", visible: true }] : [],
    texts, paths, points: Float32Array.from(coordinates),
    groups: [{ layer: null, color: "#0000ff", width: 0.7, dash: null }, { layer: null, color, width: 0.3, dash: null },
      ...(room ? [{ layer: "mur", color: "#000000", width: 1, dash: null }] : [])],
    counts: { operators: 0, strokePaths: paths.length, fillPaths: fills, clipPaths: 0, images: 1, imageCoverage: coverage },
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

  it("gives its pipes, never a room filled between the walls stroked over the picture", () => {
    const [covered, bare] = [1, 0].map((coverage) => read(page({ coverage, room: true })));
    for (const { networks } of [covered, bare]) expect(networks?.totals).toEqual([expect.objectContaining({ network: "EF", length_pt: 800 })]);
    expect(bare.surfaces).toEqual([expect.objectContaining({ room: "Bureau", method: "fill" })]);
    expect(covered.surfaces).toEqual([expect.objectContaining({ room: "Bureau", printed_m2: 12, polygon_m2: null })]);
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

describe("a page whose letters are drawn", () => {
  const stored = (extraction: VectorPageExtraction) => vectorPageRecord(readVectorPage(extraction), { zone: null, level: null, source: null });

  it.each([
    ["letters drawn as outlines", { coverage: 0, labels: false, strokes: 0, fills: 2_136 }, true],
    ["letters drawn as strokes", { coverage: 0, labels: false, strokes: 5_525 }, true],
    ["its texts among many marks", { coverage: 0, strokes: 5_525, fills: 55_998 }, undefined],
    ["a scan, many marks over it", { coverage: 1, labels: false, strokes: 5_525, fills: 6_877 }, undefined],
    ["a page almost empty", { coverage: 0, labels: false, strokes: 999, fills: 1_000 }, undefined],
  ])("is stored as such, and no other: %s", (_, options, expected) => {
    expect(stored(page(options)).drawn_letters).toBe(expected);
  });

  it("is told from a PDF's own content, its letters filled one by one", { timeout: 90_000 }, async () => {
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([1190.55, 841.89]);
    const letters = Array.from({ length: 2_000 }, (_, index) => {
      const x = 20 + (index % 100) * 11, y = 20 + Math.floor(index / 100) * 15;
      return `${x} ${y} m ${x + 4} ${y} l ${x + 2} ${y + 6} l h f`;
    });
    sheet.node.set(PDFName.of("Contents"), pdf.context.register(pdf.context.stream(`100 800 m 900 800 l S ${letters.join(" ")}`)));
    expect(stored(await extractVectorPage(await pdf.save(), 1)).drawn_letters).toBe(true);
  });
});
