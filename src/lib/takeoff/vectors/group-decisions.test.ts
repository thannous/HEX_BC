import { describe, expect, it } from "vitest";

import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { decisionBatches, GROUP_DECISIONS_LIMITS, selectDecisionCandidates } from "@/lib/takeoff/vectors/group-decisions";
import { readAirDuctLegend } from "@/lib/takeoff/vectors/legend";
import { buildPageModel } from "@/lib/takeoff/vectors/page-model";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import type { VectorClass } from "@/lib/takeoff/vectors/vocabulary";
import { cpuNow } from "@/test/cpu-time.test-utils";

// Ways the Decisions batches of vector groups (TI-662 L3c, group-decisions.ts)
// could misreport a page or break the call, written before the code. Every
// page, colour, layer and label is fictional (generic trade codes only).
// Candidates:
// - a group already classed (keyword, legend, label, document), a shared legend
//   colour the labels decide per run, a near-white group, a layer hidden by the
//   default configuration (OFF), or the groups of a raster page are sent to
//   Decisions;
// - the 0.1 % share is taken of the stroke length with its near-white strokes
//   (the architecture background), so a group of 0.13 % of the visible
//   strokes is left out; or a group of 0.08 % is sent;
// - candidates are not longest first, or more than 360 are kept without
//   counting the left-out tail (which stays « à revoir »); a call holds more
//   than 20 questions (TI-704: the v2 questions, group-evidence.test.ts).
// Candidate filter (TI-704, written before the code): on the development plans,
// 135 of the 171 groups sent could never be a network, at 0 networks found.
// - a grey or black group (background, frames, insulation hatches drawn in
//   grey), a pattern stroke, a frame or title-block layer, a furniture or
//   joinery layer, a legend sample (inside the legend box, or a short thin strip
//   beside a text) or an air-duct colour (the colour of an air legend row, or a
//   tint of it) is still sent; or the filter loses a network: a shade of an air
//   colour (a dark red heating pipe beside a red extract duct), a pale tint of
//   an air colour that is also the tint of a network classed on the page, a long
//   straight pipe beside its label, a layer coloured like an air duct;
// - a filtered group gets a class instead of staying « à revoir », or is not
//   counted, so the review cannot tell why it was not asked.
// Review of the filter (written before its fix):
// - a plumbing legend row « EA » (softened water, EFA) reads as an air row, and
//   its unclassed pipes are filtered; one lone air code on a page (an
//   equipment tag « AS » with a stroke after it) is taken for an air legend;
// - the network guard protects a tint of a network colour, not the base colour
//   of a network drawn as a tint: a band pipe's outline in an air colour, whose
//   tinted fill the labels class, is filtered;
// - a short pipe run beside its own label (« QRS DN 22 ») is a legend sample.
// Codex review of PR 289 (written before the fix):
// - the same label split by the PDF into « QRS » and « DN 22 », or written on two
//   lines, makes its first piece the text of a legend sample, and the pipe is
//   filtered;
// - on a page with layers and colour strokes, an air legend whose samples lie
//   on a layer of several colours takes every colour of that layer, so an
//   unlayered pipe in an unrelated colour of it is filtered as a duct.
// Re-check of that fix (written before its own fix): a label piece that names a
// network after a word that does not (« C.12 » then « EF »), or a size glued to
// a material (« PVC » then « DN 40 », read « PVCDN 40 »), leaves no label block,
// and its other piece makes the pipe a legend sample again; a label with a
// corrupt text matrix (far off the sheet, or 1e5 pt high) makes the label index
// loop or fill memory, and the page never gets its candidates.

const A3 = { width: 1190.55, height: 841.89 };
const MAGENTA = "#ff00ff";
const GREEN = "#00aa00";
const TEAL = "#00cccc";
const GREY = "#808080";
const NEAR_WHITE = "#e0e0e0";
const BLUE = "#0000ff";
const RED = "#ff0000";

type Stroke = { color: string; points: readonly number[]; width?: number; dash?: string | null; layer?: string | null };

function line(color: string, x0: number, y0: number, x1: number, y1: number, style: Omit<Partial<Stroke>, "color" | "points"> = {}): Stroke {
  return { color, points: [x0, y0, x1, y1], ...style };
}

function text(str: string, x: number, y: number, height = 6): VectorText {
  return { str, x, y, width: Math.round(0.55 * height * str.length * 100) / 100, height, angle: 0 };
}

function page(strokes: readonly Stroke[], texts: readonly VectorText[] = [], options: {
  layers?: ReadonlyArray<{ id: string; name: string; visible?: boolean }>; imageCoverage?: number;
} = {}): VectorPageExtraction {
  const groups: VectorGroupKey[] = [];
  const index = new Map<string, number>();
  const paths: VectorPath[] = [];
  const coordinates: number[] = [];
  for (const stroke of strokes) {
    const key: VectorGroupKey = { layer: stroke.layer ?? null, color: stroke.color, width: stroke.width ?? 0.5, dash: stroke.dash ?? null };
    const id = JSON.stringify(key);
    let group = index.get(id);
    if (group === undefined) {
      group = groups.length;
      index.set(id, group);
      groups.push(key);
    }
    paths.push({ group, start: coordinates.length / 2, count: stroke.points.length / 2, closed: false });
    coordinates.push(...stroke.points);
  }
  const imageCoverage = options.imageCoverage ?? 0;
  return {
    page: 1, pages: 1, width: A3.width, height: A3.height, userUnit: 1, rotate: 0,
    layers: (options.layers ?? []).map((layer) => ({ id: layer.id, name: layer.name, visible: layer.visible ?? true })),
    groups, texts: [...texts], paths, points: Float32Array.from(coordinates),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: imageCoverage > 0 ? 1 : 0, imageCoverage },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

/** A legend row: the code alone (8 pt), then a 40 pt sample per colour on its row. */
function legendRow(code: string, row: number, colors: readonly string[]) {
  const label = text(code, 40, 60 + 24 * row, 8);
  const cy = label.y - label.height / 2;
  const x0 = label.x + label.width + 10;
  return { texts: [label], strokes: colors.map((color) => line(color, x0, cy, x0 + 40, cy)) };
}

const LEGEND = [legendRow("EF", 0, [BLUE]), legendRow("ECS", 1, [RED]), legendRow("CS", 2, [RED])];
const CALIBRATION = { page: 1, denominator: 50, source: "test" } as const;

/** Strokes of `length` pt along y, cut into pieces of at most 800 pt. */
function long(color: string, y: number, length: number, style: Omit<Partial<Stroke>, "color" | "points"> = {}): Stroke[] {
  const strokes: Stroke[] = [];
  for (let start = 0, row = 0; start < length; start += 800, row += 1) {
    strokes.push(line(color, 200, y + 4 * row, 200 + Math.min(800, length - start), y + 4 * row, style));
  }
  return strokes;
}

function prepared(extraction: VectorPageExtraction, correspondences?: ReadonlyMap<string, VectorClass>) {
  const model = buildPageModel(extraction);
  const reading = readVectorPage(extraction, { calibration: CALIBRATION, correspondences, clock: () => 0 });
  return { model, reading };
}

function groupIndex(model: ReturnType<typeof buildPageModel>, color: string, width = 0.5) {
  const index = model.groups.findIndex((group) => group.key.color === color && group.key.width === width && group.layer === null);
  if (index < 0) throw new Error(`no group ${color} ${width}`);
  return index;
}

describe("Decisions candidates (group-decisions.ts selectDecisionCandidates)", () => {
  it("sends only unclassed, visible groups of at least 0.1 % of the visible strokes, longest first", () => {
    const base = [
      ...LEGEND.flatMap((row) => row.strokes),
      ...long(MAGENTA, 300, 1000), ...long(GREEN, 340, 400), ...long(GREY, 380, 600, { width: 1 }),
      ...long(BLUE, 420, 300), ...long(RED, 460, 200), ...long(NEAR_WHITE, 500, 8000),
    ];
    const texts = LEGEND.flatMap((row) => row.texts);
    const visible = buildPageModel(page(base, texts)).visibleLength_pt;
    // 0.08 % and 0.13 % of the visible strokes: out and in, whatever the near-white background adds.
    const extraction = page([...base, line(TEAL, 200, 700, 200 + 0.0008 * visible, 700), line(TEAL, 200, 720, 200 + 0.0013 * visible, 720, { width: 1 })], texts);
    const { model, reading } = prepared(extraction);
    const selection = selectDecisionCandidates(model, reading);
    const colours = selection.candidates.map((candidate) => [model.groups[candidate.group].key.color, model.groups[candidate.group].key.width]);
    // TI-704: the grey group (600 pt, second longest) is no longer sent; it is counted as filtered and stays « à revoir ».
    expect(colours).toEqual([[MAGENTA, 0.5], [GREEN, 0.5], [TEAL, 1]]);
    expect(selection.candidates.map((candidate) => candidate.alias)).toEqual(["groupe_01", "groupe_02", "groupe_03"]);
    expect(selection.candidates[0].share).toBeCloseTo(1000 / model.visibleLength_pt, 6);
    expect(selection.candidates.map((candidate) => candidate.id)).toEqual(selection.candidates.map((candidate) => model.groups[candidate.group].id));
    expect(selection).toMatchObject({ eligible: 3, left_out: 0 });
    expect(selection.filtered).toEqual([{ group: groupIndex(model, GREY, 1), id: model.groups[groupIndex(model, GREY, 1)].id, reason: "grey" }]);
  });

  it("never sends a hidden layer, a classed layer, or any group of a raster page", () => {
    const layers = [{ id: "1R", name: "FICTIF_XYZ" }, { id: "2R", name: "FICTIF_EF" }, { id: "3R", name: "FICTIF_ABC", visible: false }];
    const strokes = [...long(MAGENTA, 300, 500, { layer: "1R" }), ...long(BLUE, 400, 500, { layer: "2R" }), ...long(GREEN, 500, 500, { layer: "3R" })];
    const { model, reading } = prepared(page(strokes, [], { layers }));
    expect(selectDecisionCandidates(model, reading).candidates.map((candidate) => candidate.id)).toEqual(["oc:1R"]);
    const raster = prepared(page(strokes, [], { layers, imageCoverage: 0.95 }));
    expect(selectDecisionCandidates(raster.model, raster.reading)).toEqual({ candidates: [], eligible: 0, left_out: 0, filtered: [], unclassed: [] });
  });

  it("keeps at most 360 candidates for the rules and Decisions, counts the tail left out, and asks them 20 per call (TI-704)", () => {
    // 400 magenta groups told apart by their width, the first the longest.
    const strokes = Array.from({ length: 400 }, (_, index) => line(MAGENTA, 100, 1 + 2 * index, 1100 - index, 1 + 2 * index, { width: 0.01 * (index + 1) }));
    const { model, reading } = prepared({ ...page(strokes), height: 900 });
    const selection = selectDecisionCandidates(model, reading);
    expect(GROUP_DECISIONS_LIMITS.maxCandidates).toBe(360);
    expect(selection.candidates).toHaveLength(360);
    expect(selection).toMatchObject({ eligible: 400, left_out: 40 });
    expect(selection.unclassed).toHaveLength(400);
    expect(model.groups[selection.candidates[0].group].key.width).toBe(0.01);
    expect(selection.candidates[359].alias).toBe("groupe_360");
    const batches = decisionBatches(selection.candidates);
    expect(batches.map((batch) => batch.length)).toEqual(Array.from({ length: 18 }, () => 20));
    expect(new Set(selection.candidates.map((candidate) => candidate.alias)).size).toBe(360);
  });
});

describe("Decisions candidate filter (TI-704, group-decisions.ts selectDecisionCandidates)", () => {
  const ORANGE = "#ff8000";
  const AIR_BLUE = "#0000ff";
  const AIR_RED = "#ff0000";
  const AIR_CYAN = "#00ffff";
  /** 30 % white over AIR_BLUE, as a duct's band is shaded: an air-duct colour. */
  const AIR_BLUE_TINT = "#4d4dff";
  /** 30 % white over AIR_RED, and no tint of the network red below: an air-duct colour. */
  const AIR_RED_TINT = "#ff4d4d";
  /** A shade (13 % black) of AIR_RED: a heating pipe, never taken for the red extract duct. */
  const NETWORK_RED = "#dd0000";
  /** A pale pink, the tint of AIR_RED and of NETWORK_RED alike: kept, NETWORK_RED being a network of this page. */
  const NETWORK_PALE = "#f7abae";
  const NETWORK_TEAL = "#00cccc";

  function filteredReasons(model: ReturnType<typeof buildPageModel>, selection: ReturnType<typeof selectDecisionCandidates>) {
    return new Map(selection.filtered.map((entry) => [entry.id, entry.reason]));
  }

  it("keeps every network of a page with an air legend, and sends none of its ducts, greys, hatches or legend samples", () => {
    // Legend: a network row (ECS, orange) and three air rows (AN, AEX, AS): their codes are no network.
    const rows = [legendRow("ECS", 0, [ORANGE]), legendRow("AN", 1, [AIR_BLUE]), legendRow("AEX", 2, [AIR_RED]), legendRow("AS", 3, [AIR_CYAN])];
    const legendStrokes = rows.flatMap((row) => row.strokes);
    const legendTexts = rows.flatMap((row) => row.texts);
    const sampleText = text("XYZ - Réseau fictif", 600, 720, 8);
    const strokes: Stroke[] = [
      ...legendStrokes,
      // Air ducts, in a legend colour (another width) and a white tint of one.
      ...long(AIR_BLUE, 300, 900, { width: 0.57 }), ...long(AIR_BLUE_TINT, 340, 600), ...long(AIR_RED_TINT, 380, 500),
      // Networks: a shade of the extract red, the same red classed at another width, its pale tint, a straight pipe beside its label.
      ...long(NETWORK_RED, 420, 700), ...long(NETWORK_RED, 460, 650, { width: 1 }), ...long(NETWORK_PALE, 500, 550),
      line(NETWORK_TEAL, 200, 560, 900, 560),
      // Background and hatches: mid grey, black, a pattern stroke.
      ...long(GREY, 600, 600, { width: 1 }), ...long("#000000", 640, 500, { width: 0.3 }), ...long("pattern", 680, 450, { width: 0.2 }),
      // A legend sample: a short thin strip just above a text, in no legend row.
      line(GREEN, 600, 709, 760, 709), line(GREEN, 600, 711, 760, 711), line(GREEN, 600, 710, 760, 710),
    ];
    const texts = [...legendTexts, text("QRS DN 22", 300, 556), sampleText];
    const extraction = page(strokes, texts);
    const classed = new Map<string, VectorClass>([[buildPageModel(extraction).groups.find((group) => group.key.color === NETWORK_RED
      && group.key.width === 1)?.id as string, "HW-S"]]);
    const { model, reading } = prepared(extraction, classed);
    const selection = selectDecisionCandidates(model, reading);
    const sent = new Set(selection.candidates.map((candidate) => candidate.id));
    const id = (color: string, width = 0.5) => model.groups[groupIndex(model, color, width)].id;
    expect([...sent].sort()).toEqual([id(NETWORK_RED), id(NETWORK_PALE), id(NETWORK_TEAL)].sort());
    const reasons = filteredReasons(model, selection);
    // Air ducts, lot 1: a duct in the exact ink of an air row is classed by the legend (measured as evidence, never
    // asked); its tints are no legend ink and stay filtered.
    expect(reading.groups[groupIndex(model, AIR_BLUE, 0.57)]).toMatchObject({ class: "AN", source: "legend" });
    expect(reasons.has(id(AIR_BLUE, 0.57))).toBe(false);
    expect(reasons.get(id(AIR_BLUE_TINT))).toBe("air_duct");
    expect(reasons.get(id(AIR_RED_TINT))).toBe("air_duct");
    expect(reasons.get(id(GREY, 1))).toBe("grey");
    expect(reasons.get(id("#000000", 0.3))).toBe("grey");
    expect(reasons.get(id("pattern", 0.2))).toBe("pattern");
    expect(reasons.get(id(GREEN))).toBe("legend_sample");
    // The air legend's own samples (AN, AEX, AS at 0.5) are classed by their rows, never sent (the measure leaves the
    // legend's box out).
    expect([AIR_BLUE, AIR_RED, AIR_CYAN].map((color) => reading.groups[groupIndex(model, color)].class)).toEqual(["AN", "AEX", "AS"]);
    for (const color of [AIR_BLUE, AIR_RED, AIR_CYAN]) expect(sent.has(id(color))).toBe(false);
    // Filtered groups stay « à revoir »: no class, and counted by the reading as before.
    for (const entry of selection.filtered) expect(reading.groups[entry.group].class).toBeNull();
    expect(reading.counts.to_review).toBe(selection.eligible + selection.filtered.length);
  });

  it("never filters a layer by an air colour, and keeps a pale or straight network layer beside a legend sample layer", () => {
    const layers = [
      { id: "1R", name: "FICTIF_CARTOUCHE" }, { id: "2R", name: "Fictif frame" }, { id: "3R", name: "FICTIF_MOBILIER" },
      { id: "4R", name: "FICTIF_MENUISERIES" }, { id: "5R", name: "FICTIF_EQUIPEMENT" }, { id: "6R", name: "FICTIF_QRS-S" },
      { id: "7R", name: "FICTIF_LMN" }, { id: "8R", name: "FICTIF_TUV" },
    ];
    const air = [legendRow("AS", 0, [MAGENTA]), legendRow("AN", 1, [TEAL])];
    const sample = text("LMN - Réseau fictif", 900, 743, 11.4);
    const strokes: Stroke[] = [
      ...air.flatMap((row) => row.strokes),
      ...long(RED, 300, 900, { layer: "1R" }), ...long(GREEN, 340, 600, { layer: "2R" }), ...long("#0037dd", 380, 700, { layer: "3R" }),
      ...long(BLUE, 420, 650, { layer: "4R" }), ...long("#000000", 460, 800, { layer: "5R" }), ...long(GREY, 470, 300, { layer: "5R" }),
      // A straight vertical pipe, 12 pt wide and 650 pt long, in a pale colour, beside its label.
      line("#f7abae", 500, 120, 500, 770, { layer: "6R" }), line("#f7abae", 512, 120, 512, 770, { layer: "6R" }),
      // A legend sample on its own layer: 230 × 3 pt just above its text (11.4 pt).
      ...Array.from({ length: 4 }, (_, row) => line("#33ccff", 860, 727 + row, 1090, 727 + row, { layer: "7R" })),
      // A network layer drawn in the air legend's magenta.
      ...long(MAGENTA, 600, 700, { layer: "8R" }),
    ];
    const { model, reading } = prepared(page(strokes, [...air.flatMap((row) => row.texts), text("QRS-S DN 50", 520, 300), sample], { layers }));
    expect(reading.mode).toBe("layers");
    const selection = selectDecisionCandidates(model, reading);
    expect(selection.candidates.map((candidate) => candidate.id).sort()).toEqual(["oc:6R", "oc:8R"]);
    expect(Object.fromEntries(selection.filtered.filter((entry) => entry.id.startsWith("oc:")).map((entry) => [entry.id, entry.reason]))).toEqual({
      "oc:1R": "frame_layer", "oc:2R": "frame_layer", "oc:3R": "architecture_layer", "oc:4R": "architecture_layer", "oc:5R": "grey",
      "oc:7R": "legend_sample",
    });
  });

  it("filters only among the groups it would send, before the per-page caps", () => {
    // 380 grey groups and 10 coloured ones: the coloured ones are all sent, the grey ones are counted, none left out.
    const strokes = [
      ...Array.from({ length: 380 }, (_, index) => line(GREY, 100, 1 + 2 * index, 1100 - index, 1 + 2 * index, { width: 0.01 * (index + 1) })),
      ...Array.from({ length: 10 }, (_, index) => line(MAGENTA, 100, 770 + 2 * index, 900, 770 + 2 * index, { width: 0.01 * (index + 1) })),
    ];
    const { model, reading } = prepared({ ...page(strokes), height: 900 });
    const selection = selectDecisionCandidates(model, reading);
    expect(selection).toMatchObject({ eligible: 10, left_out: 0 });
    expect(selection.candidates).toHaveLength(10);
    expect(selection.filtered).toHaveLength(380);
    expect(new Set(selection.filtered.map((entry) => entry.reason))).toEqual(new Set(["grey"]));
  });

  it("needs two air codes on the page, never reads a plumbing code as one, and keeps a network's outline or a pipe beside its label", () => {
    const shortPipe = (color: string, y: number) => [line(color, 300, y, 380, y), line(color, 300, y + 1, 380, y + 1), line(color, 300, y + 2, 380, y + 2)];
    // A plumbing row « EA » and one air row « AN »: one air code only, no air colour.
    const lone = [legendRow("EA", 0, ["#33aa77"]), legendRow("AN", 1, [AIR_BLUE])];
    const lonePage = page([...lone.flatMap((row) => row.strokes), ...long("#33aa77", 300, 800), ...long(AIR_BLUE, 340, 700, { width: 0.57 })],
      lone.flatMap((row) => row.texts));
    const first = prepared(lonePage);
    const loneSelection = selectDecisionCandidates(first.model, first.reading);
    const loneSent = new Set(loneSelection.candidates.map((candidate) => candidate.id));
    expect(loneSent.has(first.model.groups[groupIndex(first.model, "#33aa77")].id)).toBe(true);
    expect(loneSent.has(first.model.groups[groupIndex(first.model, AIR_BLUE, 0.57)].id)).toBe(true);
    expect(loneSelection.filtered.some((entry) => entry.reason === "air_duct")).toBe(false);

    // Two air codes (AN, AEX): a short run of pipe beside its label is no legend sample and is asked; an outline in the
    // exact air blue and the duct in the exact air red are classed by their rows (air ducts, lot 1), never asked.
    const rows = [legendRow("AN", 0, [AIR_BLUE]), legendRow("AEX", 1, [AIR_RED])];
    const fill = "#8080ff";
    const strokes: Stroke[] = [...rows.flatMap((row) => row.strokes), ...long(fill, 300, 700, { width: 2 }), ...long(AIR_BLUE, 305, 700, { width: 0.3 }),
      ...shortPipe(NETWORK_TEAL, 500), ...long(AIR_RED, 600, 800, { width: 0.57 })];
    const extraction = page(strokes, [...rows.flatMap((row) => row.texts), text("QRS DN 22", 300, 508, 6)]);
    const fillId = buildPageModel(extraction).groups.find((group) => group.key.color === fill)?.id as string;
    const { model, reading } = prepared(extraction, new Map<string, VectorClass>([[fillId, "EF"]]));
    const selection = selectDecisionCandidates(model, reading);
    const sent = new Set(selection.candidates.map((candidate) => candidate.id));
    expect(sent.has(model.groups[groupIndex(model, NETWORK_TEAL)].id)).toBe(true);
    expect(reading.groups[groupIndex(model, AIR_BLUE, 0.3)]).toMatchObject({ class: "AN", source: "legend" });
    expect(reading.groups[groupIndex(model, AIR_RED, 0.57)]).toMatchObject({ class: "AEX", source: "legend" });
    expect(sent.has(model.groups[groupIndex(model, AIR_BLUE, 0.3)].id)).toBe(false);
  });

  it("keeps a short pipe beside its label split into pieces or lines, as beside the label in one piece", () => {
    const shortPipe = (color: string, y: number) => [line(color, 300, y, 380, y), line(color, 300, y + 1, 380, y + 1), line(color, 300, y + 2, 380, y + 2)];
    // « QRS » then « DN 22 » on one baseline (a font change), and « Fictif » above « DN 25 » (two lines of one label).
    const split = [text("QRS", 300, 508, 6), text("DN 22", 315, 508, 6)];
    const twoLines = [text("Fictif", 300, 608, 6), text("DN 25", 300, 616, 6)];
    // « C.12 » then « EF » (no block: its head names no network), and « PVC » glued to « DN 40 » (read « PVCDN 40 »).
    const tagged = [text("C.12", 300, 708, 6), text("EF", 315, 708, 6)];
    const glued = [text("PVC", 300, 808, 6), text("DN 40", 309.9, 808, 6)];
    const tagPipe = [line(GREEN, 320, 700, 400, 700), line(GREEN, 320, 701, 400, 701), line(GREEN, 320, 702, 400, 702)];
    const { model, reading } = prepared(page([...shortPipe(NETWORK_TEAL, 500), ...shortPipe(NETWORK_PALE, 600), ...tagPipe, ...shortPipe(MAGENTA, 800)],
      [...split, ...twoLines, ...tagged, ...glued]));
    const selection = selectDecisionCandidates(model, reading);
    expect(selection.filtered).toEqual([]);
    expect(selection.candidates.map((candidate) => candidate.id).sort()).toEqual([NETWORK_TEAL, NETWORK_PALE, GREEN, MAGENTA]
      .map((color) => model.groups[groupIndex(model, color)].id).sort());
    // A plain text keeps the rule: the same short strip under « XYZ fictif » is a legend sample.
    const plain = prepared(page(shortPipe(NETWORK_TEAL, 500), [text("XYZ fictif", 300, 508, 6)]));
    expect(selectDecisionCandidates(plain.model, plain.reading).filtered.map((entry) => entry.reason)).toEqual(["legend_sample"]);
  });

  it("never takes for an air colour another colour of the layer an air sample is drawn on", () => {
    // AN (magenta) and AS (blue) samples on one layer that also holds teal strokes elsewhere; an unlayered teal pipe.
    const rows = [legendRow("AN", 0, [MAGENTA]), legendRow("AS", 1, [BLUE])];
    const layers = [{ id: "1R", name: "FICTIF_XYZ" }];
    const strokes: Stroke[] = [
      ...rows.flatMap((row) => row.strokes.map((stroke) => ({ ...stroke, layer: "1R" }))),
      ...long(NETWORK_TEAL, 700, 400, { layer: "1R" }), ...long(NETWORK_TEAL, 300, 800, { width: 0.57 }),
    ];
    const { model, reading } = prepared(page(strokes, rows.flatMap((row) => row.texts), { layers }));
    expect(readAirDuctLegend(model).colors).not.toContain(NETWORK_TEAL);
    const selection = selectDecisionCandidates(model, reading);
    expect(selection.candidates.map((candidate) => candidate.id)).toContain(model.groups[groupIndex(model, NETWORK_TEAL, 0.57)].id);
    expect(selection.filtered.some((entry) => entry.reason === "air_duct")).toBe(false);
    // Counterexample: samples on layers of one colour each are read, and an unlayered duct in one of them is filtered.
    const single = prepared(page([
      ...rows[0].strokes.map((stroke) => ({ ...stroke, layer: "1R" })), ...rows[1].strokes.map((stroke) => ({ ...stroke, layer: "2R" })),
      ...long(MAGENTA, 300, 800, { width: 0.57 }), ...long(NETWORK_TEAL, 400, 700, { width: 0.57 }),
    ], rows.flatMap((row) => row.texts), { layers: [{ id: "1R", name: "FICTIF_XYZ" }, { id: "2R", name: "FICTIF_LMN" }] }));
    expect(readAirDuctLegend(single.model).colors).toEqual([BLUE, MAGENTA]);
    const reasons = filteredReasons(single.model, selectDecisionCandidates(single.model, single.reading));
    expect(reasons.get(single.model.groups[groupIndex(single.model, MAGENTA, 0.57)].id)).toBe("air_duct");
    expect(reasons.has(single.model.groups[groupIndex(single.model, NETWORK_TEAL, 0.57)].id)).toBe(false);
  });

  it("selects the candidates of a page whose label texts have a corrupt text matrix, without filling a grid over them", () => {
    const shortPipe = [line(NETWORK_TEAL, 300, 500, 380, 500), line(NETWORK_TEAL, 300, 501, 380, 501), line(NETWORK_TEAL, 300, 502, 380, 502)];
    const plain = text("XYZ fictif", 300, 508, 6);
    // Far off the sheet (past 2^53 cells of 64 pt a loop step no longer moves), and 1e5 pt high over the sheet.
    const corrupt = [text("DN 20", 1e19, 1e19, 6), { ...text("EF DN 22", 0, 1e5, 1e5), width: 1e5 }];
    // The reading of the same strokes (the corrupt texts only reach the filter, through the page model).
    const { reading } = prepared(page(shortPipe, [plain]));
    const model = buildPageModel(page(shortPipe, [plain, ...corrupt]));
    const started = cpuNow();
    const selection = selectDecisionCandidates(model, reading);
    expect(cpuNow() - started).toBeLessThan(2_000);
    // The label box over the whole sheet covers « XYZ fictif » too: the strip is kept, the safe side.
    expect(selection.candidates.map((candidate) => candidate.id)).toEqual([model.groups[0].id]);
    expect(selection.filtered).toEqual([]);
  });
});
