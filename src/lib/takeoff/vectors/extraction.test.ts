// Ways extractVectorPage (real child process, real PDFium and pdfjs-dist, no mock) could
// misread a page, each checked below on a fictional PDF built here with pdf-lib.
// Lengths are read back through buildPageModel and converted to site metres
// with pointsToMetres, as the measure pass does.
// 1. A stroke inside q … cm … Q measured without the CTM (wrong length and
//    position, line width not scaled), or the CTM kept after Q.
// 2. A stroke inside a Form XObject measured without its /Matrix, or the colour,
//    width or cm set inside the form leaking to the strokes after Do.
// 3. /UserUnit 2 ignored (sheet size and lengths off by 2), the MediaBox origin
//    kept, or the texts left in another space than the strokes.
// 4. /Rotate 90 changing a length, width and height not swapped, strokes and
//    texts not rotated together.
// 5. Fill-only (f) and clipping (W n) paths counted as strokes, or a
//    fill-and-stroke path (B) not measured.
// 6. A Bezier curve (c) measured by its chord: a quarter circle of radius r
//    must measure pi * r / 2 within 1 %.
// 7. The closing segment of h, s or re not counted (a square of side a must
//    measure 4a), the closed flag lost, or two subpaths of one path joined by a
//    phantom segment.
// 8. Gray (G) and CMYK (K) stroke colours not read as #rrggbb, the fill colour
//    taken for the stroke colour, the line width of an ExtGState /LW (gs) or
//    its dash /D ignored in the group key, a d dash or its reset ignored, the
//    width not restored by Q.
// 9. Layers: a stroke inside /OC /oc1 BDC … EMC not attached to its OCG, a BMC
//    nested inside it popping the layer, an inner OC not winning, a stroke
//    after the EMC still attached, a Form XObject /OC ignored, a hidden OCG
//    reported visible.
// 10. Texts: an « ECHELLE 1/50 » cartouche text without its string, page-space
//     position (y down), height or width, or a text under a cm left unscaled.
// 11. An empty or oversized input, a page beyond the document or bytes that
//     are not a PDF returning a page instead of VectorExtractionError (too_large
//     or failed); a deadline not enforced (reason timeout).
// 12. A page past the text budget returned with its texts truncated instead of
//     failing as too_large, or a page at the budget refused.
// 13. Raster: a page painted by an image over its whole surface not reported
//     as covered (imageCoverage), so a scanned plan reads as vectors.
// 14. A malformed content stream (an operator with too many arguments, a Do
//     of a missing form) recovered by pdfjs and returned as a partial page; a
//     coordinate out of range returned as a page whose lengths are NaN.
// Review of PR #145 (Codex, 3/11/2026, written before the fixes):
// 15. A clip (W n) ignored: a 100 pt pipe drawn through a clip exposing its
//     first 50 pt measured 100 pt; the clip kept after Q; a form's BBox not
//     clipping its content.
// 16. Two images over the same half page reported as covering all of it
//     (areas added instead of their union), so the page reads as raster.
// Third Codex round (written before the fix):
// 17. A full-page image on a layer hidden by the default configuration (OFF), a
//     former scan kept under the plan, by a BDC /OC, the image's own /OC, a
//     form's /OC, an OCMD of that layer, an ON layer nested in it or a BMC
//     inside it, counted as raster coverage, so the visible vector plan reads
//     as a raster page; or a printed image (ON layer, after the OFF layer's
//     EMC, under a BMC alone) no longer counted.
// Review of that round (written before the fix):
// 18. A stroke that is not printed because an outer level hides it (an ON
//     layer nested in an OFF one, an OCMD of an OFF layer) read as a visible
//     stroke of the ON layer or of its colour, and measured.
// Fourth Codex round (written before the fix):
// 19. A CropBox narrower than the drawing: a 200 pt pipe crossing a 100 pt
//     wide visible page measured 200 pt, a stroke wholly outside it extracted,
//     a text outside it (a cartouche cropped off the sheet) read; or, once
//     clipped, a closed outline inside the page losing its closed flag, a
//     turned page (/Rotate 90) clipped on the wrong axis, or a coordinate out
//     of range no longer failing the page because it lies outside the crop.
// Post-merge Codex review of PR #145 (written before the fix):
// 20. A stroke under an ExtGState /CA 0 (fully transparent, never printed)
//     extracted and measured as a pipe, or, once dropped, its path no longer
//     clipping what follows (W S); a half-transparent stroke (/CA 0.5) or a
//     stroke after the Q that ends the /CA 0 dropped too; an image painted
//     under /ca 0 counted as raster coverage, or a printed image no longer
//     counted.
// Review of that fix (written before its own fix):
// 21. A transparency group form (/Group /S /Transparency) read with the alpha
//     in force at its Do, which pdfjs's canvas resets to 1 inside a group it
//     isolates (any group painted at ca < 1): its pipe under an outer /CA 0
//     /ca 0.5 dropped although printed, or a group painted at /ca 0 measured;
//     a group at ca 1 (pdfjs's simple path) no longer inheriting the outer
//     /CA 0; the group's BBox not clipping its content; the group form of a
//     soft mask (/SMask /G), which pdfjs's canvas never paints, read as
//     printed strokes.
// TI-751:
// 22. A closed stroke drawn over its own fill (B, or a fill then a stroke of the
//     same ring as two paints) not flagged, so a pipe outline reads as a loop;
//     or a stroke alone, a stroke over a fill of another shape, the open
//     pieces of a clipped outline, or a stroke over a fill its clip hid, flagged.
// A line printed as a fill (a polyline with a width):
// 23. Its filled quadrilateral not read, so the pipe is missing, or read as four edges instead of its axis; or a wall (black
//     or grey), a pale or see-through tint, a square, a triangle, a wide panel or a radiator between two stroked pipes
//     (wide-lines.test.ts) read as a line; or a fill that a stroke outlines after read twice; or the symbol reader, which
//     asks for the fills themselves, given lines; or a stroke on a hidden layer taken for its outline, so neither is measured.

import { countLegendSymbols, DOUBTFUL_COPY } from "@/lib/takeoff/bench/count-pins/legend";
import {
  degrees, PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts, type PDFFont, type PDFObject, type PDFPage,
} from "pdf-lib";
import { describe, expect, it } from "vitest";

import { parseHexColor } from "@/lib/takeoff/vectors/colors";
import {
  createVectorDocumentReader, extractVectorPage, extractVectorPageForZones, vectorPathOfRun,
  VECTOR_EXTRACTION_LIMITS, VectorExtractionError, type VectorPageExtraction,
} from "@/lib/takeoff/vectors/extraction";
import { pointsToMetres, polylineLength } from "@/lib/takeoff/vectors/geometry";
import {
  contoursFor, glyphOf, glyphs, registerGlyphIndexFont, showGlyphs,
} from "@/lib/takeoff/vectors/glyph-index-text.test-fixtures";
import { buildPageModel, type GroupStats } from "@/lib/takeoff/vectors/page-model";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// Each synthetic PDF gets its own child process. Vitest caps the tests that
// can wait for those children concurrently within this worker.
const SPAWN = { timeout: 90_000, concurrent: true } as const;

async function buildPdf(build: (doc: PDFDocument) => Promise<void> | void) {
  const doc = await PDFDocument.create();
  await build(doc);
  return doc.save();
}

/** A page whose content stream is written verbatim, with its own resources. */
function addRawPage(doc: PDFDocument, size: [number, number], content: string[], resources: Record<string, PDFObject> = {}): PDFPage {
  const page = doc.addPage(size);
  page.node.set(PDFName.of("Resources"), doc.context.obj(resources));
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(content.join("\n"))));
  return page;
}

function fontResources(doc: PDFDocument, font: PDFFont) {
  return { Font: doc.context.obj({ F1: font.ref }) };
}

function single(groups: GroupStats[], predicate: (group: GroupStats) => boolean) {
  const found = groups.filter(predicate);
  expect(found).toHaveLength(1);
  return found[0];
}

function byColour(groups: GroupStats[], color: string) {
  return single(groups, (group) => group.colors.includes(color));
}

/** Points of every stroked subpath, in extraction order. */
function subpaths(extraction: VectorPageExtraction) {
  return extraction.paths.map((path) => Array.from({ length: path.count }, (_, index) => [
    extraction.points[2 * (path.start + index)], extraction.points[2 * (path.start + index) + 1],
  ]));
}

function expectBox(group: GroupStats, box: { x0: number; y0: number; x1: number; y1: number }) {
  expect(group.bbox.x0).toBeCloseTo(box.x0, 2);
  expect(group.bbox.y0).toBeCloseTo(box.y0, 2);
  expect(group.bbox.x1).toBeCloseTo(box.x1, 2);
  expect(group.bbox.y1).toBeCloseTo(box.y1, 2);
}

describe("vector reading from a fictional PDF", () => {
  it.each([false, true])("follows a fragmented neutral leader only through an unambiguous elbow (fork: %s)", SPAWN, async (fork) => {
    const bytes = await buildPdf(async (doc) => {
      const font = await doc.embedFont(StandardFonts.Helvetica);
      addRawPage(doc, [420, 260], [
        "1 0.5 0 RG 0.5 w 70 100 m 350 100 l S",
        "0 G 0.25 w",
        // The elbow is remote from both the text and the pipe. Each leg was stroked separately.
        "98 198 m 98 144 l S 98 144 m 130 100 l S",
        "270 100 m 238 144 l S 238 144 m 238 198 l S",
        ...(fork ? ["98 144 m 70 153 l S 238 144 m 207 153 l S"] : []),
        "BT /F1 6 Tf 100 200 Td (EF - cuivre DN 20) Tj 140 0 Td (EF - cuivre DN 20) Tj ET",
      ], fontResources(doc, font));
    });
    const extraction = await extractVectorPage(bytes, 1);
    const reading = readVectorPage(extraction, { calibration: { page: 1, denominator: 50, source: "test" } });
    expect(reading.networks?.totals).toEqual(fork ? [] : [expect.objectContaining({
      network: "EF", material: "cuivre", dn: 20, runs: 1, length_pt: 280, length_m: 4.939,
    })]);
  });

  it("measures EF DN20 in both drawing orders when navy leaders end on an orange pipe", SPAWN, async () => {
    const bytes = await buildPdf(async (doc) => {
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const resources = fontResources(doc, font);
      const pipe = "1 0.5 0 RG 0.5 w 70 100 m 350 100 l S";
      const leaders = [
        "0.098039 0.098039 0.301961 RG 0.25 w",
        "98 158 m 148 158 l S", // Separate underline in the same style, joined at the label.
        "98 158 m 98 125 l 130 100 l S",
        "270 100 m 238 125 l 238 158 l S", // The source path can run towards the label.
      ];
      const labels = "BT /F1 6 Tf 100 160 Td (EF - cuivre DN 20) Tj 140 0 Td (EF - cuivre DN 20) Tj ET";
      addRawPage(doc, [420, 260], [pipe, ...leaders, labels], resources);
      addRawPage(doc, [420, 260], [...leaders, pipe, labels], resources);
    });
    const [pipeFirst, leadersFirst] = await Promise.all([1, 2].map(async (page) => {
      const extraction = await extractVectorPage(bytes, page);
      return readVectorPage(extraction, { calibration: { page, denominator: 50, source: "test" } });
    }));

    expect(pipeFirst.networks?.totals).toEqual([expect.objectContaining({
      network: "EF", material: "cuivre", dn: 20, notation: "DN", runs: 1, length_pt: 280, length_m: 4.939,
    })]);
    expect(leadersFirst.networks?.totals).toEqual(pipeFirst.networks?.totals);
  });

  it.each([
    { source: "a different stroke width", width: 0.5 },
    { source: "the same source style", width: 0.25 },
  ])("stops a navy leader on a navy pipe with $source", SPAWN, async ({ width }) => {
    const bytes = await buildPdf(async (doc) => {
      const font = await doc.embedFont(StandardFonts.Helvetica);
      addRawPage(doc, [420, 260], [
        "1 0.5 0 RG 0.5 w 20 60 m 400 60 l S",
        "0.098039 0.098039 0.301961 RG 0.25 w",
        "98 158 m 98 125 l 130 100 l S",
        "238 158 m 238 125 l 270 100 l S",
        `${width} w 130 100 m 130 62 l S 270 100 m 270 62 l S`,
        "BT /F1 6 Tf 100 160 Td (EF - cuivre DN 20) Tj 140 0 Td (EF - cuivre DN 20) Tj ET",
      ], fontResources(doc, font));
    });
    const extraction = await extractVectorPage(bytes, 1);
    const [, firstLeader, secondLeader, firstPipe, secondPipe] = subpaths(extraction);
    expect([firstLeader.at(-1), secondLeader.at(-1)]).toEqual([firstPipe[0], secondPipe[0]]);
    expect(extraction.paths.slice(1).map(({ group }) => extraction.groups[group])).toEqual([0.25, 0.25, width, width]
      .map((width) => ({ layer: null, color: "#19194d", width, dash: null })));
    const calibration = { page: 1, denominator: 50, source: "test" };
    const reading = readVectorPage(extraction, { calibration });

    const orange = reading.groups.find((group) => group.colors.includes("#ff8000"))!;
    // An independently classified pipe still must not borrow a DN from the remote leader.
    const mapped = readVectorPage(extraction, { calibration, correspondences: new Map([[orange.id, "EF"]]) });
    expect({ orange, inferred: reading.networks?.totals, mapped: mapped.networks?.totals }).toMatchObject({
      orange: { class: null, length_pt: 380 },
      inferred: [],
      mapped: [{ network: "EF", material: null, dn: null, runs: 1, length_pt: 380, length_m: 6.703 }],
    });
  });

  it("keeps dark pipes on separate layers and maps an unlisted fluid at the end of its same-colour leader", SPAWN, async () => {
    const unlistedLayer = "FICTIF_TRACES_A";
    const bytes = await buildPdf(async (doc) => {
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const parent = doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of("FICTIF_RESEAUX") }));
      const hidden = doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of("FICTIF_MASQUE") }));
      const ef = doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of("FICTIF_RES_EF") }));
      const unlisted = doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of(unlistedLayer) }));
      doc.catalog.set(PDFName.of("OCProperties"), doc.context.obj({
        OCGs: [parent, hidden, ef, unlisted], D: { Order: [parent, [hidden, ef, unlisted]], OFF: [hidden] },
      }));
      addRawPage(doc, [420, 260], [
        "0.098039 0.098039 0.301961 RG 0.5 w",
        "/OC /parent BDC /OC /hidden BDC 98 60 m 98 20 l S EMC EMC",
        // The tip lies on an earlier leg of the same leader as well as on the pipe.
        "98 108 m 98 60 l 106 60 l 106 61 l 104 60 l S",
        "238 183 m 238 160 l 255 135 l S",
        "/OC /parent BDC",
        "/OC /ef BDC 190 135 m 370 135 l S EMC",
        "/OC /unlisted BDC 70 60 m 190 60 l S EMC",
        "EMC",
        "BT /F1 6 Tf 100 110 Td (E-M. - cuivre DN 20) Tj 140 75 Td (EF - cuivre DN 25) Tj ET",
      ], { ...fontResources(doc, font), Properties: doc.context.obj({ parent, hidden, ef, unlisted }) });
    });
    const extraction = await extractVectorPage(bytes, 1);
    const calibration = { page: 1, denominator: 50, source: "test" } as const;
    const reading = readVectorPage(extraction, { calibration });
    const target = reading.groups.find((group) => group.layerName === unlistedLayer)!;
    expect(target).toMatchObject({ class: null, proposal: "Réseau à rattacher : eau mitigée · DN 20" });
    const ef = expect.objectContaining({ network: "EF", material: "cuivre", dn: 25, runs: 1, length_pt: 180, length_m: 3.175 });
    expect(reading.networks?.totals).toEqual([ef]);

    const mapped = readVectorPage(extraction, { calibration, correspondences: new Map([[target.id, "ECS"]]) });
    expect(mapped.networks?.totals).toHaveLength(2);
    expect(mapped.networks?.totals).toEqual(expect.arrayContaining([ef, expect.objectContaining({
      network: "ECS", material: "cuivre", dn: 20, notation: "DN", runs: 1, length_pt: 120, length_m: 2.117,
    })]));
  });
});

describe("one isolated vector document", () => {
  it("reads selected sheets in order, releases shared font state, and reopens after a page error or cancellation", SPAWN, async () => {
    const bytes = await buildPdf(async (pdf) => {
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      for (const width of [250, 400]) {
        const page = pdf.addPage([width, 200]);
        page.drawLine({ start: { x: 10, y: 30 }, end: { x: width - 10, y: 30 } });
        page.drawText(`Plan ${width}`, { font, size: 12, x: 10, y: 80 });
      }
    });
    const geometry = (page: VectorPageExtraction) => ({ ...page, timings: undefined, memory: undefined });
    const [first, second] = await Promise.all([1, 2].map(async (page) => geometry(await extractVectorPage(bytes, page))));
    const reader = createVectorDocumentReader(bytes);
    try {
      expect(geometry(await reader.read(2))).toEqual(second);
      expect(geometry(await reader.read(1))).toEqual(first);
      expect(geometry(await reader.read(2))).toEqual(second);
      await expect(reader.read(3)).rejects.toMatchObject({ reason: "failed" });
      expect(geometry(await reader.read(1))).toEqual(first);
      const controller = new AbortController();
      const cancelled = reader.read(2, { signal: controller.signal });
      controller.abort();
      await expect(cancelled).rejects.toMatchObject({ reason: "timeout" });
      expect(geometry(await reader.read(1))).toEqual(first);
      const pending = reader.read(2);
      const closed = reader.close();
      await expect(pending).rejects.toMatchObject({ reason: "timeout" });
      await expect(reader.read(1)).rejects.toMatchObject({ reason: "timeout" });
      await closed;
    } finally {
      await reader.close();
    }
  });
});

it("keeps a large page compact past either index limit, preserving paths, fills, geometry and text", SPAWN, async () => {
  const bytes = await buildPdf(async (pdf) => {
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([250, 200]);
    page.setRotation(degrees(90));
    for (const y of [10, 20, 30]) page.drawLine({ start: { x: 10, y }, end: { x: 220, y } });
    page.drawRectangle({ x: 24, y: 120, width: 8, height: 8 });
    page.drawText("Plan 01", { font, size: 12, x: 10, y: 80 });
  });
  const options = { includeFilledSymbols: true };
  const expected = await extractVectorPage(bytes, 1, options);
  expect(expected.paths).toHaveLength(4);
  const paths = expected.paths.length, points = expected.points.length / 2;
  const atLimit = await extractVectorPageForZones(bytes, 1, options, { paths, points });
  expect(atLimit).toEqual({ ...expected, timings: expect.anything(), memory: expect.anything() });
  for (const limits of [{ paths: paths - 1, points }, { paths, points: points - 1 }]) {
    const compact = await extractVectorPageForZones(bytes, 1, options, limits);
    if (!("pathRuns" in compact)) throw new Error("Expected a compact page");
    const { pathRuns: runs, pathCount, ...page } = compact;
    expect(compact).not.toHaveProperty("paths");
    expect(pathCount).toBe(paths);
    expect(runs).toBeInstanceOf(Uint32Array);
    expect(runs[1]).toBe(3);
    const expanded = [];
    let start = 0;
    for (let i = 0; i < runs.length; i += 4) {
      for (let n = 0; n < runs[i + 1]; n++) {
        expanded.push(vectorPathOfRun(runs[i], start, runs[i + 2], runs[i + 3]));
        start += runs[i + 2];
      }
    }
    expect({ ...page, paths: expanded }).toEqual({ ...expected, timings: expect.anything(), memory: expect.anything() });
  }
  const controller = new AbortController();
  const pending = extractVectorPageForZones(bytes, 1, { signal: controller.signal }, { paths: 0, points: 0 });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ reason: "timeout" });
});

describe("extractVectorPage", () => {
  it("measures a stroke inside q … cm … Q with the CTM and drops it after Q", SPAWN, async () => {
    const bytes = await buildPdf((doc) => {
      addRawPage(doc, [200, 200], [
        "q 2 0 0 2 10 20 cm",
        "0 0 m 36 0 l S",
        "Q",
        "0 0 m 36 0 l S",
      ]);
    });

    const extraction = await extractVectorPage(bytes, 1);
    const { groups } = buildPageModel(extraction);

    expect(extraction.counts.strokePaths).toBe(2);
    expect(groups).toHaveLength(2);
    const scaled = single(groups, (group) => group.width === 2);
    expect(scaled.length_pt).toBeCloseTo(72, 2);
    expect(pointsToMetres(scaled.length_pt, 50)).toBeCloseTo(1.27, 4);
    expectBox(scaled, { x0: 10, y0: 180, x1: 82, y1: 180 });
    const plain = single(groups, (group) => group.width === 1);
    expect(plain.length_pt).toBeCloseTo(36, 2);
    expect(pointsToMetres(plain.length_pt, 50)).toBeCloseTo(0.635, 4);
    expectBox(plain, { x0: 0, y0: 200, x1: 36, y1: 200 });
  });

  it("applies a Form XObject /Matrix over the CTM and restores the state after Do", SPAWN, async () => {
    const bytes = await buildPdf((doc) => {
      const form = doc.context.register(doc.context.stream(
        ["1 0 0 RG 3 w", "0 0 m 0 25 l S", "5 0 0 5 0 0 cm"].join("\n"),
        { Type: "XObject", Subtype: "Form", BBox: [0, 0, 100, 100], Matrix: [1, 0, 0, 1, 30, 40] },
      ));
      addRawPage(doc, [200, 200], [
        "q 2 0 0 2 0 0 cm",
        "/Fm1 Do",
        "0 0 m 5 0 l S",
        "Q",
        "10 10 m 30 10 l S",
      ], { XObject: doc.context.obj({ Fm1: form }) });
    });

    const extraction = await extractVectorPage(bytes, 1);
    const { groups } = buildPageModel(extraction);

    expect(groups).toHaveLength(3);
    // Form space (0,0)-(0,25) → Matrix (30,40)-(30,65) → CTM ×2 (60,80)-(60,130) → y down.
    const inForm = byColour(groups, "#ff0000");
    expect(inForm.width).toBe(6);
    expect(inForm.length_pt).toBeCloseTo(50, 2);
    expectBox(inForm, { x0: 60, y0: 70, x1: 60, y1: 120 });
    // After Do, still inside the page's ×2: neither the form's red, 3 w nor ×5 cm.
    const afterDo = single(groups, (group) => group.colors.includes("#000000") && group.width === 2);
    expect(afterDo.length_pt).toBeCloseTo(10, 2);
    expectBox(afterDo, { x0: 0, y0: 200, x1: 10, y1: 200 });
    const afterQ = single(groups, (group) => group.colors.includes("#000000") && group.width === 1);
    expect(afterQ.length_pt).toBeCloseTo(20, 2);
    expectBox(afterQ, { x0: 10, y0: 190, x1: 30, y1: 190 });
  });

  it("applies /UserUnit 2 and the MediaBox origin to strokes and texts alike", SPAWN, async () => {
    let font: PDFFont | undefined;
    const bytes = await buildPdf(async (doc) => {
      font = await doc.embedFont(StandardFonts.Helvetica);
      const page = addRawPage(doc, [200, 100], [
        "110 110 m 182 110 l S",
        "BT /F1 10 Tf 120 150 Td (ECHELLE 1/50) Tj ET",
      ], fontResources(doc, font));
      page.setMediaBox(100, 100, 200, 100);
      page.node.set(PDFName.of("UserUnit"), PDFNumber.of(2));
    });

    const extraction = await extractVectorPage(bytes, 1);
    const { groups } = buildPageModel(extraction);

    expect(extraction.userUnit).toBe(2);
    expect(extraction.width).toBeCloseTo(400, 6);
    expect(extraction.height).toBeCloseTo(200, 6);
    expect(groups).toHaveLength(1);
    expect(groups[0].width).toBe(2);
    expect(groups[0].length_pt).toBeCloseTo(144, 2);
    expect(pointsToMetres(groups[0].length_pt, 50)).toBeCloseTo(2.54, 4);
    expectBox(groups[0], { x0: 20, y0: 180, x1: 164, y1: 180 });
    expect(extraction.texts).toHaveLength(1);
    const [text] = extraction.texts;
    expect(text.str).toBe("ECHELLE 1/50");
    expect(text.x).toBeCloseTo(40, 2);
    expect(text.y).toBeCloseTo(100, 2);
    expect(text.height).toBeCloseTo(20, 2);
    expect(text.width).toBeCloseTo(2 * font!.widthOfTextAtSize("ECHELLE 1/50", 10), 1);
  });

  it("keeps lengths under /Rotate 90, swaps width and height and rotates texts with the strokes", SPAWN, async () => {
    const bytes = await buildPdf(async (doc) => {
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const page = addRawPage(doc, [200, 100], [
        "10 10 m 60 10 l S",
        "BT /F1 10 Tf 20 30 Td (ECHELLE 1/50) Tj ET",
      ], fontResources(doc, font));
      page.setRotation(degrees(90));
    });

    const extraction = await extractVectorPage(bytes, 1);
    const { groups } = buildPageModel(extraction);

    expect(extraction.rotate).toBe(90);
    expect(extraction.width).toBeCloseTo(100, 6);
    expect(extraction.height).toBeCloseTo(200, 6);
    expect(groups).toHaveLength(1);
    expect(groups[0].length_pt).toBeCloseTo(50, 2);
    expect(groups[0].width).toBe(1);
    // Turned clockwise: the sheet's x runs down the page, its y to the right.
    expect(subpaths(extraction)).toEqual([[[10, 10], [10, 60]]]);
    const [text] = extraction.texts;
    expect(text.str).toBe("ECHELLE 1/50");
    expect(text.x).toBeCloseTo(30, 2);
    expect(text.y).toBeCloseTo(20, 2);
    expect(text.height).toBeCloseTo(10, 2);
    expect(text.angle).toBeCloseTo(Math.PI / 2, 3);
  });

  it("counts fill-only and clipping paths apart and measures only the stroked ones", SPAWN, async () => {
    const bytes = await buildPdf((doc) => {
      addRawPage(doc, [200, 200], [
        "0 0 1 rg",
        "20 20 m 60 20 l 60 60 l h f",
        "q 0 0 100 100 re W n",
        "10 10 m 46 10 l S",
        "Q",
        "120 120 50 50 re B",
      ]);
    });

    const extraction = await extractVectorPage(bytes, 1);
    const model = buildPageModel(extraction);

    expect(extraction.counts.fillPaths).toBe(1);
    expect(extraction.counts.clipPaths).toBe(1);
    expect(extraction.counts.strokePaths).toBe(2);
    expect(model.groups).toHaveLength(1);
    expect(model.groups[0].length_pt).toBeCloseTo(36 + 200, 2);
    expect(model.groups[0].closed).toBe(1);
    expect(model.visibleLength_pt).toBeCloseTo(236, 2);
    // Only the line and the B square: neither the filled triangle (136.57) nor the clip box (400).
    const lengths = extraction.paths.map((path) => polylineLength(extraction.points, path.start, path.count)).sort((a, b) => a - b);
    expect(lengths).toHaveLength(2);
    expect(lengths[0]).toBeCloseTo(36, 2);
    expect(lengths[1]).toBeCloseTo(200, 2);
  });

  it("flags a closed stroke drawn over its own fill, by the same paint or an earlier fill of its ring (TI-751)", SPAWN, async () => {
    const ring = (x: number) => `${x} 100 m ${x + 100} 100 l ${x + 100} 106 l ${x} 106 l h`;
    const bytes = await buildPdf((doc) => {
      addRawPage(doc, [940, 300], [
        // Filled and stroked by one paint (B).
        "1 0 0 RG 0.8 0.8 1 rg 10 100 100 6 re B",
        // Filled, then stroked as a second paint: how a drawing tool exports a pipe.
        `q 0.8 0.8 1 rg ${ring(130)} f Q q 0 1 0 RG ${ring(130)} S Q`,
        // Stroked alone.
        `0 0 1 RG ${ring(250)} S`,
        // Stroked over a fill of another shape, from the same corner.
        `q 0.8 0.8 1 rg 370 86 100 20 re f Q q 1 0 1 RG ${ring(370)} S Q`,
        // Filled and stroked by one paint, cut by a clip into open pieces.
        "q 490 0 50 300 re W n 0 1 1 RG 0.8 0.8 1 rg 490 100 100 6 re B Q",
        // Filled under a clip that shows none of it, then stroked alone once the clip is restored.
        `q 600 0 10 10 re W n 0.8 0.8 1 rg ${ring(560)} f Q q 1 1 0 RG ${ring(560)} S Q`,
        // The clipped fill still looks like a matching ring within the fill match tolerance.
        `q 680.03 0 110 300 re W n 0.8 0.8 1 rg ${ring(680)} f Q q 0.5 0 0 RG ${ring(680)} S Q`,
        // A small offset is allowed when the entire fill is visible.
        `q 800 0 110 300 re W n 0.8 0.8 1 rg ${ring(800.03)} f Q q 0 0.5 0 RG ${ring(800)} S Q`,
      ]);
    });

    const extraction = await extractVectorPage(bytes, 1);

    expect(extraction.paths.map((path) => [extraction.groups[path.group].color, path.closed, path.filled === true])).toEqual([
      ["#ff0000", true, true],
      ["#00ff00", true, true],
      ["#0000ff", true, false],
      ["#ff00ff", true, false],
      ["#00ffff", false, false],
      ["#00ffff", false, false],
      ["#ffff00", true, false],
      ["#800000", true, false],
      ["#008000", true, true],
    ]);
  });

  it("reads a line printed as a filled quadrilateral along its axis, at its width", SPAWN, async () => {
    const ring = "10 100 m 110 100 l 110 106 l 10 106 l h";
    const bytes = await buildPdf((doc) => {
      addRawPage(doc, [400, 300], [
        // Two lines, one slanted and short: a closed rectangle and an open outline that its fill closes.
        "0.7 0.5 0 rg 10 20 200 3 re f",
        "300 20 m 330 60 l 327.6 61.8 l 297.6 21.8 l f",
        // The same line twice in one even-odd paint: nothing is printed.
        "10 40 200 3 re 10 40 200 3 re f*",
        // A radiator in its network's colour, and the two pipes that feed it.
        "1 0 0 rg 250 100 57 5.7 re f 1 0 0 RG 220 103 m 250 103 l S 307 103 m 340 103 l S",
        // A wall, a pale tint, a see-through tint, a square, a triangle and a panel.
        "0 g 10 200 60 3 re f 0.4 g 10 210 60 3 re f 1 0.7 0.7 rg 10 220 60 3 re f",
        "q /Half gs 1 0 0 rg 10 230 60 3 re f Q 1 0 0 rg 100 200 4 4 re f 110 200 m 140 200 l 140 203 l f 200 200 60 20 re f",
        // A fill its own closed stroke outlines after.
        `q 0 0 1 rg ${ring} f Q q 0 0 1 RG ${ring} S Q`,
      ], { ExtGState: doc.context.obj({ Half: doc.context.obj({ ca: 0.5 }) }) });
    });

    const extraction = await extractVectorPage(bytes, 1);

    const lines = extraction.paths.map(({ group, start, count, closed }) => [extraction.groups[group].color, extraction.groups[group].width, closed,
      Array.from(extraction.points.subarray(2 * start, 2 * (start + count)), (value) => Math.round(value * 10) / 10)]);
    expect(lines).toEqual([
      ["#ff0000", 1, false, [220, 197, 250, 197]],
      ["#ff0000", 1, false, [307, 197, 340, 197]],
      ["#0000ff", 1, true, [10, 200, 110, 200, 110, 194, 10, 194, 10, 200]],
      ["#b28000", 3, false, expect.arrayContaining([10, 278.5, 210])],
      ["#b28000", 3, false, expect.arrayContaining([298.8, 279.1, 328.8, 239.1])],
    ]);
    // The symbol reader is given the two stroked pipes, and no line for a fill.
    expect((await extractVectorPage(bytes, 1, { includeFilledSymbols: true })).paths.filter(({ count }) => count === 2)).toHaveLength(2);
  });

  it("keeps the line printed as a fill when the stroke of its ring is on a hidden layer", SPAWN, async () => {
    const ring = "10 100 m 210 100 l 210 103 l 10 103 l h";
    const bytes = await buildPdf((doc) => {
      const [off, on] = ["Contours", "EF"].map((name) => doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of(name) })));
      doc.catalog.set(PDFName.of("OCProperties"), doc.context.obj({ OCGs: [off, on], D: { Order: [off, on], ON: [on], OFF: [off] } }));
      addRawPage(doc, [400, 300], [
        `/OC /On BDC 0 0 1 rg ${ring} f EMC`,
        `/OC /Off BDC 0 0 1 RG ${ring} S EMC`,
      ], { Properties: doc.context.obj({ Off: off, On: on }) });
    });

    const { groups } = buildPageModel(await extractVectorPage(bytes, 1));

    // One pipe of 200 pt at its width: the outline is not printed, so it stands for nothing.
    expect(groups.filter(({ hidden }) => !hidden).map(({ key, layerName, length_pt }) => [layerName, key.width, Math.round(length_pt)])).toEqual([["EF", 3, 200]]);
  });

  it("keeps the short branch printed as a fill on a line that a stroke outlines", SPAWN, async () => {
    const ring = "10 100 m 390 100 l 390 103 l 10 103 l h";
    const bytes = await buildPdf((doc) => { addRawPage(doc, [400, 300], [`0 0 1 rg ${ring} f 200 103 3 80 re f`, `0 0 1 RG ${ring} S`]); });

    const { groups } = buildPageModel(await extractVectorPage(bytes, 1));

    // The line is drawn by its outline, and by nothing else; its branch of 80 pt is too short to be a line alone.
    expect(groups.map(({ key, length_pt }) => [key.width, Math.round(length_pt)])).toEqual([[1, 766], [3, 80]]);
  });

  it("measures a Bezier quarter circle along its arc, not its chord", SPAWN, async () => {
    const k = 0.5522847498;
    const bytes = await buildPdf((doc) => {
      addRawPage(doc, [300, 300], [
        `200 100 m 200 ${100 + 100 * k} ${100 + 100 * k} 200 100 200 c S`,
        `1 0 0 RG 260 250 m 260 ${250 + 10 * k} ${250 + 10 * k} 260 250 260 c S`,
      ]);
    });

    const extraction = await extractVectorPage(bytes, 1);
    const { groups } = buildPageModel(extraction);

    const large = byColour(groups, "#000000");
    expect(Math.abs(large.length_pt - (Math.PI * 100) / 2) / ((Math.PI * 100) / 2)).toBeLessThan(0.01);
    expect(pointsToMetres(large.length_pt, 50)).toBeCloseTo(pointsToMetres((Math.PI * 100) / 2, 50), 1);
    expectBox(large, { x0: 100, y0: 100, x1: 200, y1: 200 });
    const small = byColour(groups, "#ff0000");
    expect(Math.abs(small.length_pt - (Math.PI * 10) / 2) / ((Math.PI * 10) / 2)).toBeLessThan(0.01);
  });

  it("counts the closing segment of h, s and re, keeps the closed flag and never joins two subpaths", SPAWN, async () => {
    const bytes = await buildPdf((doc) => {
      addRawPage(doc, [300, 300], [
        "1 0 0 RG 10 10 m 60 10 l 60 60 l 10 60 l h S",
        "0 1 0 RG 100 10 m 150 10 l 150 60 l 100 60 l s",
        "0 0 1 RG 200 10 50 50 re S",
        "0 0 0 RG 10 100 m 60 100 l 60 150 l 10 150 l S",
        "1 0 1 RG 10 200 m 46 200 l 100 200 m 136 200 l S",
      ]);
    });

    const extraction = await extractVectorPage(bytes, 1);
    const { groups } = buildPageModel(extraction);

    for (const color of ["#ff0000", "#00ff00", "#0000ff"]) {
      const square = byColour(groups, color);
      expect(square.length_pt).toBeCloseTo(4 * 50, 2);
      expect(pointsToMetres(square.length_pt, 100)).toBeCloseTo(7.0556, 3);
      expect(square.closed).toBe(1);
    }
    const open = byColour(groups, "#000000");
    expect(open.length_pt).toBeCloseTo(150, 2);
    expect(open.closed).toBe(0);
    const twoRuns = byColour(groups, "#ff00ff");
    expect(twoRuns.paths).toBe(2);
    expect(twoRuns.length_pt).toBeCloseTo(72, 2);
    expect(extraction.paths.filter((path) => path.closed)).toHaveLength(3);
  });

  it("reads gray and CMYK colours as #rrggbb and keys groups on ExtGState and d widths and dashes", SPAWN, async () => {
    const bytes = await buildPdf((doc) => {
      addRawPage(doc, [300, 300], [
        "0.5 G 10 10 m 46 10 l S",
        "0 1 1 0 K 10 20 m 46 20 l S",
        "0 0 1 RG 0 1 0 rg 10 30 m 46 30 l S",
        "q /GS1 gs 10 40 m 46 40 l S Q",
        "q /GS2 gs 10 50 m 46 50 l S Q",
        "q [4 2] 1 d 10 60 m 46 60 l S [] 0 d 10 70 m 82 70 l S Q",
      ], {
        ExtGState: doc.context.obj({
          GS1: doc.context.obj({ Type: "ExtGState", LW: 3 }),
          GS2: doc.context.obj({ Type: "ExtGState", D: [[6, 3], 0] }),
        }),
      });
    });

    const extraction = await extractVectorPage(bytes, 1);
    const { groups } = buildPageModel(extraction);

    expect(groups).toHaveLength(6);
    for (const group of groups) expect(group.colors[0]).toMatch(/^#[0-9a-f]{6}$/);
    const grey = byColour(groups, "#808080");
    expect(grey.length_pt).toBeCloseTo(36, 2);
    expect(grey.grey).toBe(true);
    const cmyk = single(groups, (group) => group.colors.every((color) => !["#808080", "#0000ff"].includes(color)));
    const red = parseHexColor(cmyk.colors[0])!;
    expect(red.r).toBeGreaterThan(200);
    expect(red.g).toBeLessThan(80);
    expect(red.b).toBeLessThan(80);
    expect(cmyk.grey).toBe(false);
    const blue = (width: number, dash: string | null) => single(groups, (group) => group.colors.includes("#0000ff") && group.width === width && group.dash === dash);
    // The fill colour set after RG is not the stroke colour; the dash reset joins the plain blue group.
    expect(blue(1, null).length_pt).toBeCloseTo(36 + 72, 2);
    expect(blue(3, null).length_pt).toBeCloseTo(36, 2);
    expect(blue(1, "6,3@0").length_pt).toBeCloseTo(36, 2);
    expect(blue(1, "4,2@1").length_pt).toBeCloseTo(36, 2);
  });

  it("attaches strokes to the innermost OCG through nested BMC, inner OC and Form /OC, and none after EMC", SPAWN, async () => {
    const bytes = await buildPdf((doc) => {
      const ef = doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of("EF") }));
      const eu = doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of("EU") }));
      doc.catalog.set(PDFName.of("OCProperties"), doc.context.obj({ OCGs: [ef, eu], D: { Order: [ef, eu], ON: [ef], OFF: [eu] } }));
      const form = doc.context.register(doc.context.stream("100 100 m 100 104 l S", {
        Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 200], OC: eu,
      }));
      addRawPage(doc, [200, 200], [
        "1 0 0 RG",
        "/OC /oc1 BDC",
        "10 10 m 82 10 l S",
        "/Span BMC",
        "10 20 m 46 20 l S",
        "EMC",
        "/OC /oc2 BDC",
        "10 30 m 28 30 l S",
        "EMC",
        "10 40 m 19 40 l S",
        "EMC",
        "10 50 m 110 50 l S",
        "/Fm1 Do",
      ], { Properties: doc.context.obj({ oc1: ef, oc2: eu }), XObject: doc.context.obj({ Fm1: form }) });
    });

    const extraction = await extractVectorPage(bytes, 1);
    const { groups } = buildPageModel(extraction);

    expect(extraction.layers.map(({ name, visible }) => ({ name, visible })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: "EF", visible: true },
      { name: "EU", visible: false },
    ]);
    expect(groups).toHaveLength(3);
    const efLayer = single(groups, (group) => group.layerName === "EF");
    expect(efLayer.layer).toBe(extraction.layers.find((layer) => layer.name === "EF")!.id);
    expect(efLayer.length_pt).toBeCloseTo(72 + 36 + 9, 2);
    expect(pointsToMetres(efLayer.length_pt, 50)).toBeCloseTo(2.0638, 3);
    const euLayer = single(groups, (group) => group.layerName === "EU");
    expect(euLayer.layer).toBe(extraction.layers.find((layer) => layer.name === "EU")!.id);
    expect(euLayer.length_pt).toBeCloseTo(18 + 4, 2);
    const noLayer = single(groups, (group) => group.layer === null);
    expect(noLayer.length_pt).toBeCloseTo(100, 2);
    expect(noLayer.colors).toEqual(["#ff0000"]);
  });

  it("extracts a cartouche text with its string, page-space position, height and width, a cm included", SPAWN, async () => {
    let font: PDFFont | undefined;
    const bytes = await buildPdf(async (doc) => {
      font = await doc.embedFont(StandardFonts.Helvetica);
      addRawPage(doc, [400, 300], [
        "BT /F1 10 Tf 100 50 Td (ECHELLE 1/50) Tj ET",
        "q 0.5 0 0 0.5 200 100 cm BT /F1 20 Tf 0 0 Td (DN 50) Tj ET Q",
      ], fontResources(doc, font));
    });

    const extraction = await extractVectorPage(bytes, 1);

    expect(extraction.texts).toHaveLength(2);
    const scale = extraction.texts.find((text) => text.str === "ECHELLE 1/50");
    expect(scale).toBeDefined();
    expect(scale!.x).toBeCloseTo(100, 2);
    expect(scale!.y).toBeCloseTo(250, 2);
    expect(scale!.height).toBeCloseTo(10, 2);
    expect(scale!.angle).toBeCloseTo(0, 4);
    expect(scale!.width).toBeCloseTo(font!.widthOfTextAtSize("ECHELLE 1/50", 10), 1);
    const label = extraction.texts.find((text) => text.str === "DN 50");
    expect(label).toBeDefined();
    expect(label!.x).toBeCloseTo(200, 2);
    expect(label!.y).toBeCloseTo(200, 2);
    expect(label!.height).toBeCloseTo(10, 2);
    expect(label!.width).toBeCloseTo(font!.widthOfTextAtSize("DN 50", 10), 1);
    expect(extraction.paths).toHaveLength(0);
  });

  it("reads the texts of a font embedded without its character table only when its file proves its glyph order", SPAWN, async () => {
    // A CID TrueType font coded by glyph index, without ToUnicode; its file has neither cmap nor glyph names.
    const lines = ["ECHELLE 1/100ème", "14.02 m²", "Lot 3 : sanitaires"];
    const coded = lines.map(glyphs).sort();
    const build = (name: string, contours: number[] | null, embed: { cidToGid?: Record<number, number>; toUnicode?: Record<number, string> } = {}) => buildPdf((doc) => {
      const font = registerGlyphIndexFont(doc, name, { contours, ...embed });
      addRawPage(doc, [400, 300], lines.map((line, index) => `BT /F1 10 Tf 100 ${50 + 30 * index} Td ${showGlyphs(line)} ET`),
        { Font: doc.context.obj({ F1: font }) });
    });
    const drawn = contoursFor(lines.join(""), 241);
    const strs = async (bytes: Uint8Array) => (await extractVectorPage(bytes, 1)).texts.map((text) => text.str).sort();

    const known = await extractVectorPage(await build("ABCDEF+ArialMT", drawn), 1);
    expect(known.texts.map((text) => text.str).sort()).toEqual([...lines].sort());
    expect(Object.keys(known.texts[0]!).sort()).toEqual(["angle", "height", "str", "width", "x", "y"]);

    // Another font, no font file, and a file whose « 1 » is drawn with two contours: left as pdfjs read them.
    expect(await strs(await build("ABCDEF+Georgia", drawn))).toEqual(coded);
    expect(await strs(await build("ABCDEF+ArialMT", null))).toEqual(coded);
    expect(await strs(await build("ABCDEF+ArialMT", drawn.map((count, glyph) => (glyph === glyphOf("1") ? 2 : count))))).toEqual(coded);

    // Codes that are not the glyphs drawn, in a font whose file proves its order: a CIDToGIDMap that draws « 1 » with
    // the glyph of « 3 », and a ToUnicode that maps « E » alone.
    expect(await strs(await build("ABCDEF+ArialMT", drawn, { cidToGid: { [glyphOf("1")]: glyphOf("3") } }))).toEqual(coded);
    expect(await strs(await build("ABCDEF+ArialMT", drawn, { toUnicode: { [glyphOf("E")]: "E" } })))
      .toEqual(lines.map((line) => glyphs(line).replaceAll(String.fromCharCode(glyphOf("E")), "E")).sort());
  });

  it("files the glyphs of a font an ExtGState sets under that font, not under the font of the last Tf", SPAWN, async () => {
    // X draws only « 0 » and « 1 », its codes are its glyphs. Y's file proves Arial's order, but its CIDToGIDMap draws
    // code 20 (« 1 ») with glyph 19 (« 0 »). Each is set once by Tf and then replaced by the other through gs.
    const bytes = await buildPdf((doc) => {
      const ctx = doc.context;
      const font = (name: string, contours: number[], cidToGid: Record<number, number> | null) =>
        registerGlyphIndexFont(doc, name, { contours, ...(cidToGid ? { cidToGid } : {}), widths: false });
      const ascii = Array.from({ length: 94 }, (_, index) => String.fromCharCode(33 + index)).join("");
      const moved: Record<number, number> = { [glyphOf("1")]: glyphOf("0"), [glyphOf("2")]: glyphOf("1") };
      for (let cid = 0; cid < 256; cid += 1) moved[cid] ??= 1;
      // Without .notdef outline, as the producer of such a pair would embed them.
      const empty0 = (contours: number[]) => contours.map((count, glyph) => (glyph === 0 ? 0 : count));
      const x = font("ABCDEF+ArialMT", empty0(contoursFor("01", 242)), null), y = font("GHIJKL+ArialMT", empty0(contoursFor(ascii, 242)), moved);
      const state = (set: PDFObject) => ctx.obj({ Type: "ExtGState", Font: [set, PDFNumber.of(10)] });
      addRawPage(doc, [400, 300], [
        "BT /FY 10 Tf /GX gs 50 200 Td <0014> Tj ET",
        "BT /FX 10 Tf /GY gs 50 100 Td <0014> Tj ET",
      ], { Font: ctx.obj({ FX: x, FY: y }), ExtGState: ctx.obj({ GX: state(x), GY: state(y) }) });
    });

    // Neither is read: X's file proves nothing, Y's code 20 does not draw glyph 20.
    expect((await extractVectorPage(bytes, 1)).texts.map((text) => text.str)).toEqual(["\u0014", "\u0014"]);
  });

  it("rejects an empty or oversized input as too_large before reading it", async () => {
    await expect(extractVectorPage(new Uint8Array(0), 1)).rejects.toMatchObject({ name: "VectorExtractionError", reason: "too_large" });
    const oversized = new Uint8Array(VECTOR_EXTRACTION_LIMITS.maxInputBytes + 1);
    await expect(extractVectorPage(oversized, 1)).rejects.toBeInstanceOf(VectorExtractionError);
    await expect(extractVectorPage(oversized, 1)).rejects.toMatchObject({ reason: "too_large" });
  });

  it("fails a page beyond the document and bytes that are not a PDF, never returning a page", SPAWN, async () => {
    const bytes = await buildPdf((doc) => {
      addRawPage(doc, [200, 200], ["10 10 m 46 10 l S"]);
    });

    const outcomes = await Promise.allSettled([
      extractVectorPage(bytes, 2),
      extractVectorPage(bytes, 0),
      extractVectorPage(new TextEncoder().encode("not a plan, only text"), 1),
    ]);

    for (const outcome of outcomes) {
      expect(outcome.status).toBe("rejected");
      if (outcome.status === "rejected") {
        expect(outcome.reason).toBeInstanceOf(VectorExtractionError);
        expect(outcome.reason).toMatchObject({ reason: "failed" });
      }
    }
  });

  it("stops at the deadline with reason timeout on a valid PDF", { timeout: SPAWN.timeout }, async () => {
    const bytes = await buildPdf((doc) => {
      addRawPage(doc, [200, 200], ["10 10 m 46 10 l S"]);
    });

    await expect(extractVectorPage(bytes, 1, { timeoutMs: 1 })).rejects.toMatchObject({ name: "VectorExtractionError", reason: "timeout" });
    // The same bytes read within the default deadline: the timeout came from the deadline, not the PDF.
    const extraction = await extractVectorPage(bytes, 1);
    expect(buildPageModel(extraction).groups[0].length_pt).toBeCloseTo(36, 2);
  });

  it("reads a page at the text budget whole and fails one text past it as too_large", SPAWN, async () => {
    const textsPdf = (count: number) => buildPdf(async (doc) => {
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const content = Array.from({ length: count }, (_, index) => `BT /F1 1 Tf ${(index % 200) * 10} ${Math.floor(index / 200) * 4 + 1} Td (a) Tj ET`);
      addRawPage(doc, [2000, 2000], content, fontResources(doc, font));
    });
    const [atBudget, pastBudget] = await Promise.all([
      textsPdf(VECTOR_EXTRACTION_LIMITS.maxTexts), textsPdf(VECTOR_EXTRACTION_LIMITS.maxTexts + 1),
    ]);

    const [whole, refused] = await Promise.allSettled([extractVectorPage(atBudget, 1), extractVectorPage(pastBudget, 1)]);

    expect(whole.status).toBe("fulfilled");
    if (whole.status === "fulfilled") expect(whole.value.texts).toHaveLength(VECTOR_EXTRACTION_LIMITS.maxTexts);
    expect(refused.status).toBe("rejected");
    if (refused.status === "rejected") expect(refused.reason).toMatchObject({ name: "VectorExtractionError", reason: "too_large" });
  });
});

describe("clipping (review of PR #145)", () => {
  it("preserves which end was cut at a printed vertex, including reversed strokes", SPAWN, async () => {
    const bytes = await buildPdf(doc => {
      addRawPage(doc, [200, 200], [
        "q 50 0 100 200 re W n",
        "10 20 m 50 20 l 120 20 l S",
        "120 40 m 50 40 l 10 40 l S",
        "10 60 m 50 60 l 150 60 l 180 60 l S",
        "50 80 m 150 80 l S Q",
      ], {});
    });
    const extracted = await extractVectorPage(bytes, 1);
    expect(extracted.paths.map(path => path.clipped)).toEqual([1, 2, 3, undefined]);
    expect(extracted.paths.map(path => path.count)).toEqual([2, 2, 2, 2]);
  });

  it("measures only what a clip shows, forgets it after Q, and clips a form to its BBox", SPAWN, async () => {
    const bytes = await buildPdf((doc) => {
      const form = doc.context.register(doc.context.stream("0 0 m 100 0 l S", { Type: "XObject", Subtype: "Form", BBox: [0, -5, 30, 5] }));
      addRawPage(doc, [200, 200], [
        "q 0 0 60 200 re W n",
        "10 20 m 110 20 l S", // 100 pt drawn, 50 pt shown (x 10 to 60)
        "Q",
        "10 40 m 110 40 l S", // after Q: 100 pt
        "q 1 0 0 1 10 60 cm /Fm1 Do Q", // 100 pt in a 30 pt wide form
        "q 20 80 m 80 80 l 50 140 l h W n 0 100 m 200 100 l S Q", // triangle clip: kept within its box (x 20 to 80)
      ], { XObject: doc.context.obj({ Fm1: form }) });
    });
    const extraction = await extractVectorPage(bytes, 1);
    const lengths = extraction.paths.map((path) => Math.round(polylineLength(extraction.points, path.start, path.count) * 100) / 100).sort((a, b) => a - b);
    expect(lengths).toEqual([30, 50, 60, 100]);
  });
});

describe("the visible page (fourth Codex round of PR #145)", () => {
  it("measures and reads only what the CropBox shows, on an upright and a turned page", SPAWN, async () => {
    const bytes = await buildPdf(async (doc) => {
      const font = await doc.embedFont(StandardFonts.Helvetica);
      for (const rotation of [0, 90]) {
        const page = addRawPage(doc, [300, 200], [
          "0 20 m 200 20 l S", // 200 pt drawn, 100 pt shown (x 50 to 150)
          "1 0 0 RG 200 60 m 290 60 l S", // wholly right of the crop
          "0 0 1 RG 60 80 m 100 80 l 100 120 l 60 120 l h S", // inside: a closed 40 pt square
          "BT /F1 10 Tf 70 150 Td (ECHELLE 1/50) Tj ET",
          "BT /F1 10 Tf 200 150 Td (ECHELLE 1/20) Tj ET", // a cartouche cropped off the sheet
        ], fontResources(doc, font));
        page.setCropBox(50, 0, 100, 200);
        page.setRotation(degrees(rotation));
      }
    });

    for (const [pageNumber, size] of [[1, [100, 200]], [2, [200, 100]]] as const) {
      const extraction = await extractVectorPage(bytes, pageNumber);
      expect([extraction.width, extraction.height]).toEqual(size);
      const lengths = extraction.paths.map((path) => Math.round(polylineLength(extraction.points, path.start, path.count) * 100) / 100)
        .sort((a, b) => a - b);
      expect(lengths).toEqual([100, 160]);
      expect(extraction.paths.map(path => path.clipped)).toEqual([3, undefined]);
      expect(extraction.paths.filter((path) => path.closed)).toHaveLength(1);
      expect(buildPageModel(extraction).groups.map((group) => group.colors[0]).sort()).toEqual(["#000000", "#0000ff"]);
      for (const path of subpaths(extraction)) {
        for (const [x, y] of path) {
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(size[0]);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y).toBeLessThanOrEqual(size[1]);
        }
      }
      expect(extraction.texts.map((entry) => entry.str)).toEqual(["ECHELLE 1/50"]);
    }
  });
});

describe("raster coverage", () => {
  it("reports a page covered by an image, and half of it for an image on half the page", SPAWN, async () => {
    // A 1 x 1 white PNG, stretched by the image matrix.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==", "base64");
    const bytes = await buildPdf(async (doc) => {
      const image = await doc.embedPng(png);
      doc.addPage([200, 100]).drawImage(image, { x: 0, y: 0, width: 200, height: 100 });
      doc.addPage([200, 100]).drawImage(image, { x: 0, y: 0, width: 100, height: 100 });
    });
    const full = await extractVectorPage(new Uint8Array(bytes), 1);
    const half = await extractVectorPage(new Uint8Array(bytes), 2);
    expect(full.counts).toMatchObject({ images: 1 });
    expect(full.counts.imageCoverage).toBeCloseTo(1, 3);
    expect(half.counts.imageCoverage).toBeCloseTo(0.5, 3);
  });

  it("counts two images over the same half page once (their union, review of PR #145)", SPAWN, async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==", "base64");
    const bytes = await buildPdf(async (doc) => {
      const image = await doc.embedPng(png);
      const page = doc.addPage([200, 100]);
      page.drawImage(image, { x: 0, y: 0, width: 100, height: 100 });
      page.drawImage(image, { x: 0, y: 0, width: 100, height: 100 });
    });
    const extraction = await extractVectorPage(new Uint8Array(bytes), 1);
    expect(extraction.counts.images).toBe(2);
    expect(extraction.counts.imageCoverage).toBeCloseTo(0.5, 3);
  });

  it("never counts an image on a layer hidden by the default configuration (third review of PR #145)", SPAWN, async () => {
    const scan = "q 200 0 0 100 0 0 cm /Im1 Do Q";
    const plan = "/OC /on BDC 0 0 1 RG 10 50 m 190 50 l S EMC";
    const bytes = await buildPdf((doc) => {
      const off = doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of("FICTIF_SCAN_ANCIEN") }));
      const on = doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of("FICTIF_RES_EF") }));
      doc.catalog.set(PDFName.of("OCProperties"), doc.context.obj({ OCGs: [off, on], D: { Order: [off, on], ON: [on], OFF: [off] } }));
      // A 1 x 1 grey image, stretched over the whole page by the cm.
      const pixel = { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ColorSpace: "DeviceGray", BitsPerComponent: 8 };
      const image = doc.context.register(doc.context.stream(new Uint8Array([128]), pixel));
      const ownOc = doc.context.register(doc.context.stream(new Uint8Array([128]), { ...pixel, OC: off }));
      const form = doc.context.register(doc.context.stream(scan, {
        Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 100], OC: off, Resources: { XObject: { Im1: image } },
      }));
      const ocmd = doc.context.register(doc.context.obj({ Type: "OCMD", OCGs: [off], P: "AllOn" }));
      const properties = doc.context.obj({ off, on, md: ocmd });
      const pages: Array<[string[], Record<string, PDFObject>]> = [
        // Not printed: a BDC /OC, the image's own /OC, a Form /OC, an OCMD of the OFF layer, an ON layer nested in it, a BMC inside it.
        [[`/OC /off BDC ${scan} EMC`], { Im1: image }],
        [[scan], { Im1: ownOc }],
        [["/Fm1 Do"], { Fm1: form }],
        [[`/OC /md BDC ${scan} EMC`], { Im1: image }],
        [[`/OC /off BDC /OC /on BDC ${scan} EMC EMC`], { Im1: image }],
        [[`/OC /off BDC /Artifact BMC ${scan} EMC EMC`], { Im1: image }],
        // Printed: on the ON layer, after the OFF layer's EMC, under a BMC alone.
        [[`/OC /on BDC ${scan} EMC`], { Im1: image }],
        [["/OC /off BDC 0 0 m 10 0 l S EMC", scan], { Im1: image }],
        [[`/Artifact BMC ${scan} EMC`], { Im1: image }],
      ];
      for (const [content, xobjects] of pages) {
        addRawPage(doc, [200, 100], [...content, plan], { Properties: properties, XObject: doc.context.obj(xobjects) });
      }
    });

    const extractions = await Promise.all(Array.from({ length: 9 }, (_, index) => extractVectorPage(bytes, index + 1)));

    expect(extractions.map((extraction) => Math.round(extraction.counts.imageCoverage * 1000) / 1000)).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1]);
    // Still one image of the page; the visible plan is read on its layers, not as a raster page.
    expect(extractions.map((extraction) => extraction.counts.images)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(extractions.map((extraction) => readVectorPage(extraction, { clock: () => 0 }).mode)).toEqual([
      "layers", "layers", "layers", "layers", "layers", "layers", "raster", "raster", "raster",
    ]);
  });

  it("never extracts a stroke or an image an ExtGState makes fully transparent, and keeps its clip (post-merge review of PR #145)", SPAWN, async () => {
    const bytes = await buildPdf((doc) => {
      const states = doc.context.obj({
        Clear: doc.context.obj({ Type: "ExtGState", CA: 0 }),
        Half: doc.context.obj({ Type: "ExtGState", CA: 0.5 }),
        Opaque: doc.context.obj({ Type: "ExtGState", CA: 1 }),
        ClearFill: doc.context.obj({ Type: "ExtGState", ca: 0 }),
      });
      // Page 1: a transparent blue pipe; a transparent black outline that clips (W S) a red pipe drawn opaque after it,
      // so that only its first 50 pt print; a green pipe at /CA 0.5; a black stroke after the Q.
      addRawPage(doc, [200, 100], [
        "q /Clear gs 0 0 1 RG 10 20 m 110 20 l S Q",
        "q /Clear gs 0 0 50 100 re W S /Opaque gs 1 0 0 RG 0 50 m 200 50 l S Q",
        "q /Half gs 0 1 0 RG 10 80 m 60 80 l S Q",
        "10 90 m 30 90 l S",
      ], { ExtGState: states });
      // Pages 2 and 3: a full-page image painted under /ca 0, then the same image printed.
      const pixel = { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ColorSpace: "DeviceGray", BitsPerComponent: 8 };
      const image = doc.context.register(doc.context.stream(new Uint8Array([128]), pixel));
      addRawPage(doc, [200, 100], ["q /ClearFill gs 200 0 0 100 0 0 cm /Im1 Do Q"], { ExtGState: states, XObject: doc.context.obj({ Im1: image }) });
      addRawPage(doc, [200, 100], ["q 200 0 0 100 0 0 cm /Im1 Do Q"], { ExtGState: states, XObject: doc.context.obj({ Im1: image }) });
    });

    const extraction = await extractVectorPage(bytes, 1);
    const { groups } = buildPageModel(extraction);
    expect(groups.filter((group) => group.colors.includes("#0000ff"))).toEqual([]);
    expect(byColour(groups, "#ff0000").length_pt).toBeCloseTo(50, 2);
    expect(byColour(groups, "#00ff00").length_pt).toBeCloseTo(50, 2);
    // Black is the stroke after Q alone (20 pt), not the transparent 300 pt outline.
    expect(byColour(groups, "#000000").length_pt).toBeCloseTo(20, 2);
    const images = await Promise.all([2, 3].map((page) => extractVectorPage(bytes, page)));
    expect(images.map((entry) => [entry.counts.images, Math.round(entry.counts.imageCoverage * 1000) / 1000])).toEqual([[1, 0], [1, 1]]);
  });

  it("reads a transparency group's strokes at the opacity pdfjs prints them with, clipped to its BBox (review of the post-merge fix)", SPAWN, async () => {
    const pipe = "1 0 0 RG 4 w 10 50 m 190 50 l S";
    const bytes = await buildPdf((doc) => {
      const states = doc.context.obj({
        Isolating: doc.context.obj({ Type: "ExtGState", CA: 0, ca: 0.5 }),
        Clear: doc.context.obj({ Type: "ExtGState", ca: 0 }),
        NoStroke: doc.context.obj({ Type: "ExtGState", CA: 0 }),
      });
      const group = (bbox: number[]) => doc.context.register(doc.context.stream(pipe, {
        Type: "XObject", Subtype: "Form", BBox: bbox, Group: doc.context.obj({ Type: "Group", S: "Transparency" }),
      }));
      const whole = group([0, 0, 200, 100]);
      const half = group([0, 0, 100, 100]);
      // 1: painted at ca 0.5, its content reset to CA 1 (printed); 2: painted at ca 0 (nothing printed);
      // 3: at ca 1 the group keeps the outer CA 0 (nothing printed); 4: its BBox keeps x 10 to 100 of the pipe.
      for (const content of ["q /Isolating gs /Fm1 Do Q", "q /Clear gs /Fm1 Do Q", "q /NoStroke gs /Fm1 Do Q", "/Fm2 Do"]) {
        addRawPage(doc, [200, 100], [content], { ExtGState: states, XObject: doc.context.obj({ Fm1: whole, Fm2: half }) });
      }
      // 5: a soft mask whose group form draws the red pipe; only the blue stroke it masks is printed.
      const mask = doc.context.obj({ Type: "ExtGState", SMask: doc.context.obj({ Type: "Mask", S: "Luminosity", G: whole }) });
      addRawPage(doc, [200, 100], ["q /SM gs 0 0 1 RG 4 w 10 80 m 190 80 l S Q"], { ExtGState: doc.context.obj({ SM: mask }) });
    });

    const models = await Promise.all([1, 2, 3, 4, 5].map(async (page) => buildPageModel(await extractVectorPage(bytes, page))));
    expect(models.map((model) => Math.round(model.visibleLength_pt))).toEqual([180, 0, 0, 90, 180]);
    expect(models[4].groups.map((group) => group.colors)).toEqual([["#0000ff"]]);
  });

  it("never measures a stroke an outer optional content hides (review of the third round of PR #145)", SPAWN, async () => {
    const pipe = "0 0 1 RG 10 50 m 190 50 l S";
    const bytes = await buildPdf((doc) => {
      const off = doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of("FICTIF_ANCIEN") }));
      const on = doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of("FICTIF_RES_EF") }));
      doc.catalog.set(PDFName.of("OCProperties"), doc.context.obj({ OCGs: [off, on], D: { Order: [off, on], ON: [on], OFF: [off] } }));
      const ocmd = doc.context.register(doc.context.obj({ Type: "OCMD", OCGs: [off], P: "AllOn" }));
      const properties = doc.context.obj({ off, on, md: ocmd });
      // Not printed: an ON layer nested in the OFF one, an OCMD of the OFF layer, the OFF layer itself. Printed: the ON layer.
      for (const content of [`/OC /off BDC /OC /on BDC ${pipe} EMC EMC`, `/OC /md BDC ${pipe} EMC`, `/OC /off BDC ${pipe} EMC`, `/OC /on BDC ${pipe} EMC`]) {
        addRawPage(doc, [200, 100], [content], { Properties: properties });
      }
    });

    const models = await Promise.all([1, 2, 3, 4].map(async (page) => buildPageModel(await extractVectorPage(bytes, page))));

    expect(models.map((model) => Math.round(model.visibleLength_pt))).toEqual([0, 0, 0, 180]);
    expect(models.map((model) => model.segments.length)).toEqual([0, 0, 0, 1]);
  });
});

/** A one-page PDF written byte by byte, so that its content may be malformed. */
function rawPdf(content: string, extra: string[] = [], resources = "<< >>") {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources ${resources} >>`,
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`, ...extra,
  ];
  let out = "%PDF-1.7\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(out));
    out += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}

it("counts the two filled plan symbols against their legend without measuring their shape as pipe", SPAWN, async () => {
  const valve = "0 0 0.8 rg -4 -3 m -4 3 l 0 0 l h 4 -3 m 4 3 l 0 0 l h f";
  const at = (x: number, y: number) => `q 1 0 0 1 ${x} ${y} cm ${valve} Q`;
  const pdf = rawPdf(`10 50 m 160 50 l S ${at(20,170)} ${at(75,120)} ${at(115,100)}`);
  const measured = await extractVectorPage(pdf, 1);
  const symbols = await extractVectorPage(pdf, 1, { includeFilledSymbols: true });
  expect(measured.paths).toHaveLength(1);
  const report = countLegendSymbols(symbols, { page: 1, legend_boxes: { vanne: [14, 25, 26, 35] } });
  expect(report.counts).toEqual({ vanne: 2 });
  expect(report.proposals.map(({ x, y }) => [Math.round(x), Math.round(y)]).sort((a, b) => a[0] - b[0]))
    .toEqual([[75, 80], [115, 100]]);
  expect(report.ambiguities).toEqual([]);
});

it("counts a rotated symbol once, keeps scaled curves, and abstains on holes and white fills", SPAWN, async () => {
  const triangle = "-5 -2.88675 m 5 -2.88675 l 0 5.7735 l h f";
  const curved = "-4 -4 m -4 5 4 5 4 -4 c h f";
  const placed = (shape: string, a: number, b: number, c: number, d: number, x: number, y: number) =>
    `q ${a} ${b} ${c} ${d} ${x} ${y} cm ${shape} Q`;
  const pdf = rawPdf([
    "0 g 16 166 8 8 re f",
    "q /TransparentStroke gs 56 115 8 8 re B Q",
    "q 1 g 102 110 8 8 re f Q",
    "111 12 88 85 re 129 62 8 8 re f*",
    placed(triangle, 1, 0, 0, 1, 44, 170),
    placed(triangle, 0, 1, -1, 0, 50, 80),
    placed(curved, 1, 0, 0, 1, 74, 170),
    placed(curved, 2, 0, 0, 2, 76, 80),
  ].join("\n"), [], "<< /ExtGState << /TransparentStroke << /Type /ExtGState /CA 0 >> >> >>");
  const extraction = await extractVectorPage(pdf, 1, { includeFilledSymbols: true });
  const result = countLegendSymbols(extraction, { page: 1, legend_boxes: {
    regard: [14, 25, 26, 36], vanne: [37, 23, 51, 35], pompe: [68, 23, 80, 36],
  } });
  expect(result.counts).toEqual({ regard: 1, vanne: 1, pompe: 1 });
  expect(result.ambiguities).toEqual([]);
  expect(result.undecodable).toEqual([]);
});

it("marks competing legend types that reuse a printed path despite different centers", SPAWN, async () => {
  const part = "0 0 m 7 0 l 7 5 l S";
  const composite = part + " 10 1 4 3 re f";
  const pdf = rawPdf(`q 1 0 0 1 16 168 cm ${part} Q q 1 0 0 1 46 168 cm ${composite} Q q 1 0 0 1 95 85 cm ${composite} Q`);
  const page = await extractVectorPage(pdf, 1, { includeFilledSymbols: true });
  const result = countLegendSymbols(page, { page: 1, legend_boxes: {
    regard: [14, 25, 27, 35], vanne: [44, 25, 62, 35],
  } });
  expect(result.counts).toEqual({ regard: 0, vanne: 0 });
  expect(result.ambiguities.map(({ candidates }) => candidates)).toEqual([["regard", "vanne"]]);
});

it("counts a crossed filled valve even when it shares a paint operation with hundreds of other paths", SPAWN, async () => {
  const unrelated = Array.from({ length: 270 }, (_, index) => {
    const x = 70 + (index % 25) * 4;
    const y = 35 + Math.floor(index / 25) * 4;
    return `${x} ${y} 2 2 re`;
  });
  const bowTie = (x: number, y: number) => `${x} ${y} m ${x + 8} ${y + 6} l ${x + 8} ${y} l ${x} ${y + 6} l h`;
  const pdf = rawPdf([bowTie(20, 165), bowTie(55, 110), ...unrelated, "f*"].join(" "));
  const page = await extractVectorPage(pdf, 1, { includeFilledSymbols: true });
  const result = countLegendSymbols(page, { page: 1, legend_boxes: { vanne: [18, 27, 30, 37] } });
  expect(result.counts).toEqual({ vanne: 1 });
  expect(result.undecodable).toEqual([]);
});

it("counts the printed fill after coincident contours cancel under their paint rule", SPAWN, async () => {
  const page = await extractVectorPage(rawPdf([
    "16 166 8 8 re f",
    "80 80 8 8 re 84 88 m 80 88 l 80 80 l 88 80 l 88 88 l h f*",
    "110 80 8 8 re 118 88 m 118 80 l 110 80 l 110 88 l h f",
    "140 80 8 8 re 140 80 8 8 re f",
    "170 80 8 8 re 170 80 8 8 re 170 80 8 8 re f*",
  ].join("\n")), 1, { includeFilledSymbols: true });
  const result = countLegendSymbols(page, { page: 1, legend_boxes: { regard: [14, 25, 26, 36] } });
  expect(result.counts).toEqual({ regard: 2 });
  expect(result.proposals.map(({ x }) => Math.round(x)).sort((a, b) => a - b)).toEqual([144, 174]);
});

it("uses the opaque fill of a white-stroked symbol only for symbol matching", SPAWN, async () => {
  const pdf = rawPdf([
    "16 166 8 8 re f",
    "q 1 G 80 80 8 8 re B Q",
    "q 1 G 8 w 110 80 8 8 re B Q",
  ].join("\n"));
  const measured = await extractVectorPage(pdf, 1);
  expect(measured.paths.map(({ group }) => measured.groups[group].color)).toEqual(["#ffffff", "#ffffff"]);
  expect(buildPageModel(measured).visibleLength_pt).toBe(0);
  const page = await extractVectorPage(pdf, 1, { includeFilledSymbols: true });
  const result = countLegendSymbols(page, { page: 1, legend_boxes: { regard: [14, 25, 26, 36] } });
  expect(result.proposals).toEqual([{ organ: "regard", x: 84, y: 116 }]);
});

it("counts the painted outline when a nested contour shares an outer edge", SPAWN, async () => {
  const page = await extractVectorPage(rawPdf([
    "16 166 8 8 re f",
    "80 80 8 8 re 80 80 4 4 re f",
    "110 80 8 8 re 114 84 4 4 re f",
    "140 80 8 8 re 150 82 4 4 re f",
  ].join("\n")), 1, { includeFilledSymbols: true });
  const result = countLegendSymbols(page, { page: 1, legend_boxes: { regard: [14, 25, 26, 36] } });
  expect(result.counts).toEqual({ regard: 3 });
  expect(result.proposals.map(({ x }) => Math.round(x)).sort((a, b) => a - b)).toEqual([84, 114, 144]);
  // The lone square at half the size of the plan's others is another size: a question, never a count.
  expect(result.ambiguities).toEqual([{ x: 152, y: 116, candidates: ["regard"], reason: DOUBTFUL_COPY, doubts: ["size"] }]);
});

it("reports interacting fill outlines and keeps symbols that touch at one point", SPAWN, async () => {
  const page = await extractVectorPage(rawPdf([
    "16 166 8 8 re f",
    "80 80 8 8 re 84 80 8 8 re f*",
    "110 80 8 8 re 118 80 8 8 re f",
    "150 80 8 8 re 158 88 8 8 re f",
    "180 80 8 8 re f",
  ].join("\n")), 1, { includeFilledSymbols: true });
  const result = countLegendSymbols(page, { page: 1, legend_boxes: { regard: [14, 25, 26, 36] } });
  expect(result.proposals.map(({ x }) => Math.round(x)).sort((a, b) => a - b)).toEqual([154, 162, 184]);
  expect(result.ambiguities.sort((a, b) => a.x - b.x)).toEqual([84, 88, 114, 122].map((x) =>
    ({ x, y: 116, candidates: ["regard"], reason: "interacting_fill_contours" })));
});

it("rejects a hollow installed shape for the solid legend but accepts its complete ring", SPAWN, async () => {
  const page = await extractVectorPage(rawPdf([
    "16 166 8 8 re f",
    "56 166 8 8 re 58 168 4 4 re f*",
    "80 80 8 8 re 82 82 4 4 re f*",
    "120 80 8 8 re f",
  ].join("\n")), 1, { includeFilledSymbols: true });
  const solidOnly = countLegendSymbols(page, {
    page: 1, legend_boxes: { regard: [14, 25, 26, 36] }, legend_regions: [[12, 22, 68, 38]],
  });
  expect(solidOnly.proposals).toEqual([{ organ: "regard", x: 124, y: 116 }]);
  const result = countLegendSymbols(page, { page: 1, legend_boxes: {
    regard: [14, 25, 26, 36], "tampon-visite": [54, 25, 66, 36],
  } });
  expect(result.counts).toEqual({ regard: 1, "tampon-visite": 1 });
  expect(result.ambiguities).toEqual([]);
  expect(result.proposals).toContainEqual({ organ: "tampon-visite", x: 84, y: 116 });
});

it("matches the same curve whether the painter fills it or fills and strokes it", SPAWN, async () => {
  const curve = "-4 -4 m -4 5 4 5 4 -4 c h";
  const pdf = rawPdf(`q 1 0 0 1 20 170 cm ${curve} f Q q 1 0 0 1 80 110 cm ${curve} B Q`);
  const page = await extractVectorPage(pdf, 1, { includeFilledSymbols: true });
  const result = countLegendSymbols(page, { page: 1, legend_boxes: { regard: [14, 25, 26, 36] } });
  expect(result.counts).toEqual({ regard: 1 });
  expect(result.ambiguities).toEqual([]);
});

it("counts filled interiors with either paint operator and excludes stroke-only frames", SPAWN, async () => {
  const page = await extractVectorPage(rawPdf([
    "16 166 8 8 re f",
    "80 80 8 8 re f",
    "110 80 8 8 re B",
    "140 80 8 8 re S",
    "q 1 g 170 80 8 8 re B Q",
  ].join("\n")), 1, { includeFilledSymbols: true });
  const result = countLegendSymbols(page, { page: 1, legend_boxes: { regard: [14, 25, 26, 36] } });
  expect(result.proposals.map(({ x }) => Math.round(x)).sort((a, b) => a - b)).toEqual([84, 114]);
});

it("keeps visible line components of a combined fill-and-stroke operation", SPAWN, async () => {
  const page = await extractVectorPage(rawPdf([
    "16 170 m 24 170 l S",
    "80 80 m 88 80 l B",
    "110 80 8 8 re 130 80 m 138 80 l B",
    "155 80 m 163 80 l S",
  ].join("\n")), 1, { includeFilledSymbols: true });
  const result = countLegendSymbols(page, { page: 1, legend_boxes: { regard: [14, 25, 26, 36] } });
  expect(result.proposals.map(({ x }) => Math.round(x)).sort((a, b) => a - b)).toEqual([84, 134, 159]);
});

it("keeps a single visible outline when a compound fill cancels but still strokes", SPAWN, async () => {
  const page = await extractVectorPage(rawPdf([
    "16 166 8 8 re S",
    "80 80 8 8 re 80 80 8 8 re B*",
    "110 80 8 8 re 118 88 m 118 80 l 110 80 l 110 88 l h B",
    "140 80 8 8 re 140 80 8 8 re f*",
    "170 80 8 8 re 170 80 8 8 re B",
  ].join("\n")), 1, { includeFilledSymbols: true });
  const result = countLegendSymbols(page, { page: 1, legend_boxes: { regard: [14, 25, 26, 36] } });
  expect(result.proposals.map(({ x }) => Math.round(x)).sort((a, b) => a - b)).toEqual([84, 114]);
  const strokes = page.paths.filter(({ group }) => !page.groups[group].fill);
  expect(strokes).toHaveLength(3);
});

it("distinguishes the fill rule at self-intersections and keeps ordinary outline matches", SPAWN, async () => {
  const star = "0 6 m 3.5 -4.8 l -5.7 1.8 l 5.7 1.8 l -3.5 -4.8 l h";
  const page = await extractVectorPage(rawPdf([
    `q 1 0 0 1 20 168 cm ${star} f Q`,
    "56 166 8 8 re f",
    `q 1 0 0 1 80 110 cm ${star} f* Q`,
    `q 1 0 0 1 120 110 cm ${star} B Q`,
    "146 106 8 8 re f*",
  ].join("\n")), 1, { includeFilledSymbols: true });
  const result = countLegendSymbols(page, { page: 1, legend_boxes: {
    regard: [12, 24, 28, 40], "tampon-visite": [54, 25, 66, 36],
  } });
  expect(result.counts).toEqual({ regard: 1, "tampon-visite": 1 });
  expect(result.proposals.map(({ x }) => Math.round(x)).sort((a, b) => a - b)).toEqual([120, 150]);
});

it("preserves the same clipped length with and without symbol extraction", SPAWN, async () => {
  const pdf = rawPdf("q 50 50 m 60 50 l W f 10 10 m 150 10 l S Q 15 100 m 90 100 l S");
  const measured = await extractVectorPage(pdf, 1);
  const symbols = await extractVectorPage(pdf, 1, { includeFilledSymbols: true });
  expect(buildPageModel(measured).visibleLength_pt).toBe(75);
  expect(buildPageModel(symbols).visibleLength_pt).toBe(75);
});

describe("malformed pages", () => {
  it("fails a page whose content pdfjs would only read in part, and a page with out-of-range coordinates", SPAWN, async () => {
    const control = await extractVectorPage(rawPdf("0 0 m 100 0 l S\n0 50 m 100 50 l S\n0 90 m 100 90 l S"), 1);
    expect(control.counts.strokePaths).toBe(3);
    const many = Array.from({ length: 34 }, (_, index) => String(index)).join(" ");
    for (const bytes of [
      rawPdf(`0 0 m 100 0 l S\n${many} w\n0 50 m 100 50 l S`),
      rawPdf("0 0 m 100 0 l S\n/Fm1 Do\n0 90 m 100 90 l S", [], "<< /XObject << /Fm1 99 0 R >> >>"),
      rawPdf("1000000000000 0 0 1000000000000 0 0 cm\n0 0 m 100 0 l S"),
    ]) {
      await expect(extractVectorPage(bytes, 1)).rejects.toMatchObject({ name: "VectorExtractionError", reason: "incomplete" });
    }
  });
});

describe("the pipes printed as fills on a real sheet (relecture 1699)", () => {
  const TEN_M = 566.929;
  const bar = (x: number, y: number, long: number, wide: number) => `${x} ${y - wide / 2} ${long} ${wide} re f`;
  const pipe = (x: number, y: number, long: number, wide = 0.7) => `${wide} w ${x} ${y} m ${x + long} ${y} l S`;
  const CALIBRATED = { calibration: { page: 1, denominator: 50, source: "test" as const } };
  async function metresOf(content: string[], names: string[] = ["PLB_EF"], resources: (doc: PDFDocument) => Record<string, PDFObject> = () => ({})) {
    const bytes = await buildPdf((doc) => {
      const refs = names.map((name) => doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFString.of(name) })));
      doc.catalog.set(PDFName.of("OCProperties"), doc.context.obj({ OCGs: refs, D: { Order: refs, ON: refs } }));
      addRawPage(doc, [1190.55, 841.89], ["0 0 1 RG 0 0 1 rg", ...content], { Properties: doc.context.obj(Object.fromEntries(refs.map((ref, k) => [`L${k}`, ref]))), ...resources(doc) });
    });
    const { networks } = readVectorPage(await extractVectorPage(bytes, 1), CALIBRATED);
    return Math.round((networks?.totals ?? []).reduce((sum, { length_m }) => sum + (length_m ?? 0), 0) * 10) / 10;
  }
  const on = (layer: number, content: string) => `/OC /L${layer} BDC ${content} EMC`;
  it("counts once a pipe whose body and axis stand on two layers", SPAWN, async () => {
    expect(await metresOf([on(0, bar(100, 300, TEN_M, 5)), on(1, pipe(100, 300, TEN_M))], ["PLB_EF_FOND", "PLB_EF"])).toBe(10);
  });
  it("counts once a wide body drawn with its two edges", SPAWN, async () => {
    expect(await metresOf([on(0, [bar(100, 300, TEN_M, 6.8), pipe(100, 296.6, TEN_M), pipe(100, 303.4, TEN_M)].join(" "))])).toBe(10);
  });
  it("keeps the coloured body inside a black closed contour", SPAWN, async () => {
    expect(await metresOf([on(0, `${bar(100, 300, TEN_M, 5)} 0 0 0 RG 0.25 w 100 297.5 ${TEN_M} 5 re S`)])).toBe(10);
  });
  it("counts what its clip shows of a filled pipe", SPAWN, async () => {
    expect(await metresOf([on(0, `q 100 200 ${TEN_M / 2} 200 re W n ${bar(100, 300, TEN_M, 2)} Q`)])).toBe(5);
  });
  it("measures no band of a group painted see-through", SPAWN, async () => {
    const band = (doc: PDFDocument) => doc.context.register(doc.context.stream(`0 0 1 rg ${bar(100, 400, TEN_M, 5)}`, {
      Type: "XObject", Subtype: "Form", BBox: [0, 0, 1190, 841], Group: doc.context.obj({ Type: "Group", S: "Transparency" }),
    }));
    const tinted = (alpha: number) => metresOf([on(0, `${pipe(100, 300, TEN_M)} q /Tint gs /Fm1 Do Q`)], ["PLB_EF"], (doc) => ({
      ExtGState: doc.context.obj({ Tint: doc.context.obj({ Type: "ExtGState", ca: alpha }) }), XObject: doc.context.obj({ Fm1: band(doc) }),
    }));
    expect([await tinted(0.3), await tinted(1)]).toEqual([10, 20]);
  });
});
