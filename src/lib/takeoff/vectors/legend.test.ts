import { describe, expect, it } from "vitest";

import { classifyByKeywords } from "@/lib/takeoff/vectors/classify";
import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { readLegend } from "@/lib/takeoff/vectors/legend";
import { selectDecisionCandidates } from "@/lib/takeoff/vectors/group-decisions";
import { buildPageModel, groupId } from "@/lib/takeoff/vectors/page-model";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { networkOfLegendText } from "@/lib/takeoff/vectors/vocabulary";

// The legend rows of version 4 (TI-755): a row whose sample comes before its
// text, and a text naming its network in full, with or without its code in
// brackets, are read; a description after a code-first row leaves the sample to
// its code; a name or a code after a short run of pipe on the plan is no legend
// row; a text naming two networks gives its colour none.
// The rows of a code alone followed by its sample stay measure.test.ts's. Every
// page, colour and text is fictional (generic French trade words only).

const BLUE = "#0000ff";
const ORANGE = "#ff8000";
const RED = "#ff0000";
const GREEN = "#00a000";
const CYAN = "#00ffff";

type Stroke = { color: string; width?: number; dash?: string; points: readonly [number, number, number, number] };
type Part = { texts: VectorText[]; strokes: Stroke[] };

/** A horizontal 8 pt text; (x, y) is its baseline start, its width 0.55 height per character. */
function text(str: string, x: number, y: number): VectorText {
  return { str, x, y, width: Math.round(0.55 * 8 * str.length * 100) / 100, height: 8, angle: 0 };
}

function stroke(color: string, x0: number, y0: number, x1: number, y1: number): Stroke {
  return { color, points: [x0, y0, x1, y1] };
}

/** One A3 page without layers, as the extraction gives it: a group per stroke style. */
function page(parts: readonly Part[]): VectorPageExtraction {
  const groups: VectorGroupKey[] = [];
  const paths: VectorPath[] = [];
  const coordinates: number[] = [];
  for (const { color, points, width = 0.5, dash = null } of parts.flatMap((part) => part.strokes)) {
    let group = groups.findIndex((key) => key.color === color && key.width === width && key.dash === dash);
    if (group < 0) group = groups.push({ layer: null, color, width, dash }) - 1;
    paths.push({ group, start: coordinates.length / 2, count: 2, closed: false });
    coordinates.push(...points);
  }
  return {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0, layers: [],
    groups, texts: parts.flatMap((part) => part.texts), paths, points: Float32Array.from(coordinates),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}


function subdivideTint(extraction: VectorPageExtraction, tint: string): VectorPageExtraction {
  const short = Array.from({ length: 201 }, (_, index) => [100 + 2 * index, 351]).flat();
  const points = new Float32Array([...extraction.points, ...short]);
  const paths = extraction.paths.map((path) => extraction.groups[path.group].color === tint
    ? { ...path, start: extraction.points.length / 2, count: short.length / 2 }
    : path);
  return { ...extraction, paths, points };
}

/** A row drawn sample first: a 40 pt sample, then its text 8 pt after it; rows 24 pt apart, columns 200 pt apart. */
function sampleFirst(label: string, row: number, color: string, column = 0): Part {
  const x0 = 40 + 200 * column, y = 60 + 24 * row;
  return { texts: [text(label, x0 + 48, y)], strokes: [stroke(color, x0, y - 4, x0 + 40, y - 4)] };
}

/** A row drawn code first: the code, its 40 pt sample, then what the code means. */
function codeFirst(code: string, description: string, row: number, color: string): Part {
  const y = 60 + 24 * row;
  return { texts: [text(code, 40, y), text(description, 110, y)], strokes: [stroke(color, 60, y - 4, 100, y - 4)] };
}

const legendOf = (parts: readonly Part[]) => readLegend(buildPageModel(page(parts)));

describe("legend rows whose sample comes before the text, or whose text names the network in full (TI-755)", () => {
  it("reads a sample before its text, the network named in full with or without its code in brackets", () => {
    const legend = legendOf([
      sampleFirst("Eau froide (EF)", 0, BLUE), sampleFirst("Eaux usées et eaux vannes", 1, ORANGE), sampleFirst("Retour eau glacée", 2, CYAN),
    ]);
    expect(legend.entries.map((entry) => [entry.text, entry.network, entry.colors])).toEqual([
      ["Eau froide (EF)", "EF", [BLUE]], ["Eaux usées et eaux vannes", "EUV", [ORANGE]], ["Retour eau glacée", "CHW-R", [CYAN]],
    ]);
    // The entry's box runs from the start of its sample to the end of its text: the sample is no pipe.
    const [first] = legend.entries;
    expect([first.box.x0, first.box.x1]).toEqual([40, 88 + text("Eau froide (EF)", 0, 0).width]);
  });

  it("names a network by its words in full, never by a name with a word left over, an ambiguous one or two networks", () => {
    const read = (texts: readonly string[]) => Object.fromEntries(texts.map((value) => [value, networkOfLegendText(value)]));
    expect(read([
      "EAU FROIDE", "Eaux usées grasses", "Bouclage d’eau chaude", "Eau glacée aller", "Départ chauffage", "Eau froide (EF)", "Alimentation (EF)",
      "Eau glacée (EG-R)", "Eaux usées (EU/EV)", "Eaux usées hydrocarbures", "Eaux hydrocarburées (EUH)", "EUH",
      "Eaux usées relevées", "EUR", "EURH", "Recyclage ECS",
    ])).toEqual({
      "EAU FROIDE": "EF", "Eaux usées grasses": "EUG", "Bouclage d’eau chaude": "RECS", "Eau glacée aller": "CHW-S", "Départ chauffage": "HW-S",
      "Eau froide (EF)": "EF", "Alimentation (EF)": "EF", "Eau glacée (EG-R)": "CHW-R", "Eaux usées (EU/EV)": "EUV",
      "Eaux usées hydrocarbures": "EUH", "Eaux hydrocarburées (EUH)": "EUH", EUH: "EUH",
      "Eaux usées relevées": "EUR", EUR: "EUR", EURH: "EUR", "Recyclage ECS": "RECS",
    });
    expect(read(["Réseau de gaz", "Canalisation eaux usées", "Réseau sanitaire ECS", "Réseau existant", "Réseau"])).toEqual({
      "Réseau de gaz": "GAZ", "Canalisation eaux usées": "EU", "Réseau sanitaire ECS": "ECS", "Réseau existant": null, Réseau: null,
    });
    expect(read(["Eau froide existante", "Eau chaude", "Retour eau froide", "Eau froide et eau chaude sanitaire", "Eau froide (PVC)", "EUX", "REC"])).toEqual({
      "Eau froide existante": null, "Eau chaude": null, "Retour eau froide": null, "Eau froide et eau chaude sanitaire": null, "Eau froide (PVC)": null, EUX: null, REC: null,
    });
  });

  it("reads no row from a code printed alone on the drawing when a legend in columns already names its network and colour (version 7)", () => {
    const rows = [codeFirst("EF", "Eau froide", 0, BLUE), codeFirst("EU", "Eaux usées", 1, ORANGE), codeFirst("ECS", "Eau chaude", 2, RED)];
    const tag = (code: string, color: string): Part => ({ texts: [text(code, 600, 500)], strokes: [stroke(color, 620, 496, 660, 496)] });
    const networks = (parts: readonly Part[]) => legendOf(parts).entries.map((entry) => entry.network);
    // « EU » beside a red stroke of the drawing, or a pale one: a pipe's own label. The legend names EU, its colours are known.
    expect(networks([...rows, tag("EU", RED)])).toEqual(["EF", "EU", "ECS"]);
    expect(networks([...rows, tag("EU", "#c8e6c8")])).toEqual(["EF", "EU", "ECS"]);
    // A colour of its own is a second block of the legend; a network of its own too.
    expect(networks([...rows, tag("EU", GREEN)])).toEqual(["EF", "EU", "ECS", "EU"]);
    expect(networks([...rows, tag("EP", RED)])).toEqual(["EF", "EU", "ECS", "EP"]);
    // Two rows are no legend found: the code still counts on its own.
    expect(networks([...rows.slice(0, 2), tag("EU", ORANGE)])).toHaveLength(3);
  });

  it("reads no row from codes printed on the drawing: beside a door, on the pipe they name or in a gap of it (version 8)", () => {
    const at = (code: string, x: number, y: number, ...strokes: Stroke[]): Part => ({ texts: [text(code, x, y)], strokes });
    const entries = (parts: readonly Part[]) => legendOf(parts).entries.map((entry) => entry.network);
    // A lone sample, apart from the drawing, is a legend's row.
    expect(entries([at("EU", 100, 300, stroke(BLUE, 120, 296, 160, 296))])).toEqual(["EU"]);
    // The leaf of a door, whose frame touches it; the elbow of a duct; the pipe written « — EU — »; a sample too short.
    expect(entries([at("EU", 100, 300, stroke(BLUE, 120, 296, 160, 296), stroke(BLUE, 160, 296, 160, 340))])).toEqual([]);
    expect(entries([at("EU", 100, 300, stroke(BLUE, 120, 296, 140, 296), stroke(BLUE, 140, 296, 140, 292))])).toEqual([]);
    expect(entries([at("EU", 100, 300, stroke(BLUE, 120, 296, 160, 296), stroke(BLUE, 60, 296, 97, 296))])).toEqual([]);
    expect(entries([at("EU", 100, 300, stroke(BLUE, 112, 296, 122, 296))])).toEqual([]);
  });

  it("reads no legend from codes stacked on the drawing beside one colour, nor from the names written on parallel pipes (version 8)", () => {
    const stack = (rows: ReadonlyArray<[code: string, ...colors: string[]]>, before = false) => legendOf(rows.map(([code, ...colors], row): Part => ({
      texts: [text(code, 300, 300 + 20 * row)],
      strokes: colors.flatMap((color, k) => [stroke(color, 325 + 12 * k, 296 + 20 * row, 337 + 12 * k, 296 + 20 * row),
        ...(before ? [stroke(color, 260, 296 + 20 * row, 298, 296 + 20 * row)] : [stroke(color, 337 + 12 * k, 296 + 20 * row, 337 + 12 * k, 280 + 20 * row)])]),
    }))).entries;
    // Three names of outlets, each beside the same red radiator and blue door: no colour belongs to one of them.
    expect(stack([["EU", RED, BLUE], ["EV", RED, BLUE], ["ECS", RED, BLUE]])).toEqual([]);
    // Three parallel pipes, each interrupted by its name.
    expect(stack([["EF", BLUE], ["ECS", RED], ["EU", GREEN]], true)).toEqual([]);
    // A legend of codes shares a colour between two of its rows at most.
    const legend = ["EF", "ECS", "EU", "EV"].map((code, row) => codeFirst(code, "", row, [BLUE, RED, ORANGE, ORANGE][row]));
    expect(legendOf(legend).colors.map(({ color, candidates }) => [color, candidates])).toEqual([[BLUE, ["EF"]], [RED, ["ECS"]], [ORANGE, ["EU", "EV"]]]);
  });

  it("reads a legend too short to be sure by its names only when each of its samples stands apart from the drawing (version 8)", () => {
    const rows = [sampleFirst("Eau froide en plinthe", 0, BLUE), sampleFirst("Eau froide en faux plafond", 1, CYAN)];
    const codes = [sampleFirst("EF", 0, BLUE), sampleFirst("EU", 1, ORANGE)];
    const colorsOf = (parts: readonly Part[]) => legendOf(parts).entries.map((entry) => entry.colors);
    // One network under two names, or two codes.
    expect([colorsOf(rows), colorsOf(codes)]).toEqual([[[BLUE], [CYAN]], [[BLUE], [ORANGE]]]);
    // The same texts at the end of pipes: one of their strokes goes on along another of its colour.
    const riser = (color: string): Part => ({ texts: [], strokes: [stroke(color, 40, 80, 40, 200)] });
    expect([colorsOf([...rows, riser(CYAN)]), colorsOf([...codes, riser(ORANGE)])]).toEqual([[], []]);
  });

  it("reads the trade printed before a network and where its pipe runs after it (version 8)", () => {
    const read = (texts: readonly string[]) => texts.map(networkOfLegendText);
    expect(read(["Plomberie - Eau froide sanitaire", "Évacuation eaux usées", "Alimentation ECS", "Cheminement eaux vannes en faux plafond", "Réseau eau froide en plinthe",
      "Réseau évacuation EU sous dallage", "Eau chaude sanitaire encastrée", "Réseau eau froide enterré", "Plomberie - Bouclage", "Réseau d’adduction d’eau potable", "Eau froide sanitaire adoucie"]))
      .toEqual(["EF", "EU", "ECS", "EV", "EF", "EU", "ECS", "EF", "RECS", "EF", "EFA"]);
    // What is left over still names nothing: another fluid, a pipe already there, a thing served, a place alone.
    expect(read(["Plomberie - Eau froide récupération", "Évacuation eaux usées existante", "Alimentation radiateur", "Réseau en faux plafond", "Plomberie", "Alimentation eau froide et eau chaude sanitaire",
      "Eau froide sous", "Vanne eau froide"])).toEqual(Array(8).fill(null));
  });

  it("reads a sample past the slanted name of the arrow drawn beside it (version 8)", () => {
    const arrow = { ...text("EF", 80, 58), angle: -Math.PI / 4 };
    const rows = [sampleFirst("Eau froide", 0, BLUE), sampleFirst("Eaux usées", 1, GREEN)];
    expect(legendOf([{ ...rows[0], texts: [arrow, ...rows[0].texts] }, rows[1]]).entries.map(({ network, colors }) => [network, colors])).toEqual([["EF", [BLUE]], ["EU", [GREEN]]]);
  });

  it("ends a sample at the first wide blank, before its text or after it: what lies beyond is a stroke of the plan", () => {
    const colorsOf = (parts: readonly Part[]) => legendOf(parts).entries.map(({ network, colors }) => [network, colors]);
    const expected = [["EF", [BLUE]], ["EU", [ORANGE]], ["ECS", [RED]]];
    // A green pipe of the drawing on the row of the cold water, 60 pt (7.5 heights) past the end of its sample.
    const before = [sampleFirst("Réseau EF en vide sanitaire", 0, BLUE, 1), sampleFirst("Réseau EU", 1, ORANGE, 1), sampleFirst("Réseau ECS", 2, RED, 1)];
    expect(colorsOf([...before, { texts: [], strokes: [stroke(GREEN, 120, 56, 180, 56)] }])).toEqual(expected);
    const after = [codeFirst("EF", "", 0, BLUE), codeFirst("EU", "", 1, ORANGE), codeFirst("ECS", "", 2, RED)];
    expect(colorsOf([...after, { texts: [], strokes: [stroke(GREEN, 160, 56, 220, 56)] }])).toEqual(expected);
    // Nor does a row whose own sample is black take the colour of the pipe beyond it.
    expect(colorsOf([sampleFirst("Réseau GAZ", 0, "#000000", 1), ...before.slice(1), { texts: [], strokes: [stroke(GREEN, 120, 56, 180, 56)] }])).toEqual(expected.slice(1));
  });

  it("keeps a sample drawn dash by dash, in dashes and dots, or as a pair of lines, whole", () => {
    const row = (label: string, line: number, ...pieces: Array<[color: string, x0: number, x1: number]>): Part =>
      ({ texts: [text(label, 300, 60 + 24 * line)], strokes: pieces.map(([color, x0, x1]) => stroke(color, x0, 56 + 24 * line, x1, 56 + 24 * line)) });
    const { entries } = legendOf([
      row("Eau froide", 0, [BLUE, 240, 252], [BLUE, 260, 272], [BLUE, 280, 292]),
      row("Eaux usées", 1, [ORANGE, 230, 250], [ORANGE, 257, 258], [ORANGE, 265, 285]),
      row("Eau chaude sanitaire", 2, [RED, 220, 250], [CYAN, 262, 292]),
    ]);
    expect(entries.map(({ network, colors, box }) => [network, colors, box.x0])).toEqual([["EF", [BLUE], 240], ["EU", [ORANGE], 230], ["ECS", [CYAN, RED], 220]]);
  });

  it("keeps the legend in columns when codes printed along the pipes outnumber its rows (version 7)", () => {
    const rows = [sampleFirst("Eau froide (EF)", 0, BLUE), sampleFirst("Eaux usées (EU)", 1, ORANGE), sampleFirst("Eaux pluviales (EP)", 2, GREEN)];
    const tags = Array.from({ length: 6 }, (_, index): Part =>
      ({ texts: [text("GAZ", 300 + 130 * index, 300 + 40 * index)], strokes: [stroke(RED, 330 + 130 * index, 296 + 40 * index, 380 + 130 * index, 296 + 40 * index)] }));
    expect(legendOf([...rows, ...tags]).colors.map(({ color, network }) => [color, network])).toEqual([[BLUE, "EF"], [GREEN, "EP"], [ORANGE, "EU"]]);
  });

  it("reads a legend written on one line before the codes stacked at the end of pipes, drawn before or after them (version 7)", () => {
    const sheet = ["EF", "ECS", "EU", "EP", "EV"].map((code, column): Part =>
      ({ texts: [text(code, 40 + 200 * column, 60)], strokes: [stroke([BLUE, RED, ORANGE, GREEN, CYAN][column], 80 + 200 * column, 56, 120 + 200 * column, 56)] }));
    const named = [[BLUE, "EF"], [CYAN, "EV"], [GREEN, "EP"], [RED, "ECS"], [ORANGE, "EU"]].sort();
    const stack = (codes: ReadonlyArray<[string, string]>, before: boolean) => codes.map(([code, color], row): Part =>
      ({ texts: [text(code, before ? 900 : 780, 500 + 30 * row)], strokes: [stroke(color, 800, 497 + 30 * row, 890, 497 + 30 * row)] }));
    // A manifold: three codes of one network and one of another, or three networks as a short legend would name them.
    for (const codes of [[["EF", BLUE], ["EF", BLUE], ["ECS", RED], ["EF", BLUE]], [["EF", BLUE], ["ECS", RED], ["EU", ORANGE]]] as Array<Array<[string, string]>>) {
      for (const before of [true, false]) {
        const legend = legendOf([...sheet, ...stack(codes, before)]);
        expect(legend.colors.map(({ color, network }) => [color, network])).toEqual(named);
        // Its five samples stay out of the measure.
        expect(legend.entries.filter((entry) => entry.box.y0 < 100)).toHaveLength(5);
      }
    }
  });

  it("keeps the legend in columns when the codes scattered along the pipes name more networks than it (version 7)", () => {
    const rows = [sampleFirst("Eau froide (EF)", 0, BLUE), sampleFirst("Eaux usées (EU)", 1, ORANGE), sampleFirst("Eaux pluviales (EP)", 2, GREEN)];
    // Four networks printed along pipes, one of them beside a pipe of another colour.
    const tags = ([["EF", BLUE], ["EU", GREEN], ["GAZ", RED], ["ECS", CYAN]] as const).map(([code, color], index): Part =>
      ({ texts: [text(code, 300 + 130 * index, 300 + 40 * index)], strokes: [stroke(color, 330 + 130 * index, 296 + 40 * index, 380 + 130 * index, 296 + 40 * index)] }));
    expect(legendOf([...rows, ...tags]).colors.map(({ color, network }) => [color, network])).toEqual([[BLUE, "EF"], [GREEN, "EP"], [ORANGE, "EU"]]);
  });

  it("leaves the colour of a row naming two networks « à revoir »", () => {
    const parts = [
      sampleFirst("Eau froide (EF)", 0, BLUE), sampleFirst("Eau chaude sanitaire (EF)", 1, RED), sampleFirst("Eaux usées (EU)", 2, ORANGE),
      { texts: [], strokes: [stroke(RED, 100, 400, 500, 400)] },
    ];
    const model = buildPageModel(page(parts));
    const legend = readLegend(model);
    expect(legend.entries.map((entry) => entry.network)).toEqual(["EF", "EU"]);
    expect(legend.colors.map((entry) => entry.color)).toEqual([BLUE, ORANGE]);
    expect(classifyByKeywords(model, legend)[model.groups.findIndex((group) => group.key.color === RED)].class).toBeNull();
  });

  it("reads network, material and bore printed together on the legend sample", () => {
    const legend = legendOf([
      sampleFirst("EF · cuivre · DN 22", 0, BLUE), sampleFirst("EU · PVC · DN 100", 1, ORANGE),
      sampleFirst("EF · EU · DN 22", 2, RED),
    ]);
    expect(legend.entries.map(row => [row.network, row.colors])).toEqual([["EF", [BLUE]], ["EU", [ORANGE]]]);
  });

  it("keeps a code-first legend read by its codes, never by the descriptions after their samples", () => {
    const legend = legendOf([codeFirst("EF", "Eau froide", 0, BLUE), codeFirst("EU", "Eaux usées", 1, ORANGE)]);
    expect(legend.entries.map((entry) => [entry.text, entry.network, entry.colors])).toEqual([["EF", "EF", [BLUE]], ["EU", "EU", [ORANGE]]]);
  });

  it("gives each column of a sample-first legend its own sample, never the previous column's", () => {
    const legend = legendOf([
      sampleFirst("Eau froide (EF)", 0, BLUE), sampleFirst("Eaux usées (EU)", 0, ORANGE, 1),
      sampleFirst("Eau chaude sanitaire (ECS)", 1, RED), sampleFirst("Eaux pluviales (EP)", 1, GREEN, 1),
    ]);
    expect(legend.colors.map((entry) => [entry.color, entry.candidates])).toEqual([
      [BLUE, ["EF"]], [GREEN, ["EP"]], [RED, ["ECS"]], [ORANGE, ["EU"]],
    ]);
  });

  it("reads no legend row from a name or a code after a short run of pipe on the plan, alone on its column", () => {
    // Plan labels after a 30 pt stub of their pipe, each alone on its row; the two « Eau froide » share a column 25 heights apart.
    const after = legendOf([
      { texts: [text("Eau froide", 336, 404), text("Eau froide", 336, 604), text("EU", 736, 504)],
        strokes: [stroke(BLUE, 300, 400, 330, 400), stroke(BLUE, 300, 600, 330, 600), stroke(ORANGE, 700, 500, 730, 500)] },
    ]);
    // A plan label before a 30 pt stub of its pipe.
    const before = legendOf([{ texts: [text("Eau chaude sanitaire", 300, 404)], strokes: [stroke(RED, 395, 400, 425, 400)] }]);
    expect([after.entries, after.boxes, before.entries, before.boxes]).toEqual([[], [], [], []]);
  });
});

describe("legend stroke patterns and project scope (TI-754, TI-756)", () => {
  it("recognises the PDF pattern across different widths and phases, leaving an unlisted pattern for labels", () => {
    const solid = codeFirst("ECS", "Eau chaude sanitaire", 0, RED);
    const dashed = codeFirst("RECS", "Retour ECS", 1, RED);
    dashed.strokes[0].dash = "6,3@0";
    const model = buildPageModel(page([solid, dashed, { texts: [], strokes: [
      { ...stroke(RED, 100, 300, 500, 300), width: 2 },
      { ...stroke(RED, 100, 335, 500, 335), width: 1, dash: "6,3@2" },
      { ...stroke(RED, 100, 357, 500, 357), width: 1, dash: "2,2@0" },
    ] }]));
    const classes = classifyByKeywords(model, readLegend(model));
    const onPlan = model.groups.filter((group) => group.bbox.y0 >= 300).map((group) => classes[group.index]);
    expect(onPlan).toEqual([
      { class: "ECS", source: "legend", confidence: null, candidates: [] },
      { class: "RECS", source: "legend", confidence: null, candidates: [] },
      { class: null, source: null, confidence: null, candidates: ["ECS", "RECS"] },
    ]);
  });

  it("keeps a nearby tint for review when the description identifies it as existing despite supporting labels or a previous decision", () => {
    const tint = "#8080ff";
    const existing = { layer: null, color: tint, width: 0.5, dash: null };
    const id = groupId(existing);
    const extraction = page([
      codeFirst("EF", "Eau froide", 0, BLUE),
      codeFirst("EF", "Eau froide à déposer", 1, tint),
      { texts: [text("EF - cuivre DN 22", 100, 285), text("EF - cuivre DN 22", 300, 285)], strokes: [
        stroke(BLUE, 100, 304, 500, 304), stroke(tint, 100, 302, 500, 302),
        stroke("#000000", 135, 285, 135, 302), stroke("#000000", 335, 285, 335, 302),
      ] },
    ]);
    const result = readVectorPage(extraction, { decisions: new Map([[id, { class: "EF", confidence: 0.9 }]]) });
    expect(result.groups.find((group) => group.id === id)).toMatchObject({ class: null, source: "legend", legendReview: "non_project" });
    expect(result.groups.find((group) => group.colors.includes(BLUE))).toMatchObject({ class: "EF", source: "legend" });
    expect(result.networks?.totals).toMatchObject([{ network: "EF", dn: null, material: null }]);
    const candidates = selectDecisionCandidates(buildPageModel(extraction), result);
    expect(candidates.candidates.some((candidate) => candidate.id === id)).toBe(false);
  });
});

describe("legend evidence from text fragments and parallel ink", () => {
  it.each(["À déposer", "Eau froide à conserver", "Eau froide existante", "À démolir", "Eau froide abandonnée", "Eau froide hors projet", "Hors lot"])("holds a code-first style declared %s", (status) => {
    const tint = "#8080ff";
    const row = codeFirst("EF", status, 1, tint);
    if (status.endsWith("existante")) {
      const phrase = text("Eau froide", 110, 84);
      row.texts.splice(1, 1, phrase, text("existante", 111 + phrase.width, 84));
    }
    const extraction = page([codeFirst("EF", "Eau froide", 0, BLUE), row, { texts: [], strokes: [stroke(tint, 100, 350, 500, 350)] }]);
    expect(readVectorPage(extraction).groups.find((group) => group.colors.includes(tint))).toMatchObject({ class: null, legendReview: "non_project" });
  });

  it.each(["whole", "name and status", "first word and remainder", "three fragments", "leading status"])("keeps statuses in their own code-first legend column (%s)", (layout) => {
    const existing = (name: string, status: string, y: number) => {
      if (layout === "whole") return [text(`${name} ${status}`, 250, y)];
      if (layout === "leading status") return [text(status, 250, y), text(name, 297, y)];
      if (layout === "name and status") return [text(name, 250, y), text(status, 297, y)];
      const [first, second] = name.split(" ");
      if (layout === "first word and remainder") return [text(first, 250, y), text(`${second} ${status}`, 269, y)];
      return [text(first, 250, y), text(second, 269, y), text(status, 297, y)];
    };
    const extraction = page([
      { texts: [text("EF", 40, 60), ...existing("Eau froide", "existante", 60),
        text("EU", 40, 84), ...existing("Eaux usées", "existantes", 84)], strokes: [
        stroke(BLUE, 60, 56, 100, 56), stroke(ORANGE, 350, 56, 390, 56),
        stroke(GREEN, 60, 80, 100, 80), stroke(RED, 350, 80, 390, 80),
      ] },
      { texts: [], strokes: [stroke(BLUE, 100, 350, 500, 350), stroke(GREEN, 100, 380, 500, 380),
        stroke(ORANGE, 100, 400, 500, 400), stroke(RED, 100, 430, 500, 430)] },
    ]);
    const result = readVectorPage(extraction);
    expect(result.groups.filter((group) => group.legendReview === "non_project").flatMap((group) => group.colors).sort()).toEqual([RED, ORANGE].sort());
    expect(result.networks?.totals).toMatchObject([{ network: "EF", length_pt: 400 }, { network: "EU", length_pt: 400 }]);
  });

  it.each(["whole", "name first", "status first"])("holds existing pipes in a sample-first legend (%s)", (layout) => {
    const ef = sampleFirst("Eau froide existante", 0, BLUE);
    const eu = sampleFirst("Eaux usées conservées", 1, ORANGE);
    for (const [part, name, status] of [[ef, "Eau froide", "existante"], [eu, "Eaux usées", "conservées"]] as const) {
      if (layout === "whole") continue;
      const { x, y } = part.texts[0];
      const [leading, trailing] = layout === "name first" ? [name, status] : [status, name];
      const first = text(leading, x, y);
      part.texts = [first, text(trailing, x + first.width + 2, y)];
    }
    const extraction = page([ef, eu, { texts: [], strokes: [stroke(BLUE, 100, 350, 500, 350), stroke(ORANGE, 100, 390, 500, 390)] }]);
    const result = readVectorPage(extraction);
    expect(result.groups.filter((group) => group.legendReview === "non_project").flatMap((group) => group.colors).sort()).toEqual([BLUE, ORANGE]);
    expect(result.networks?.totals).toEqual([]);
  });

  it("keeps the overlay tint of an explicitly existing pipe out of the measured networks", () => {
    const tint = "#ffbf80";
    const extraction = page([codeFirst("EF", "Eau froide", 0, BLUE), codeFirst("EU", "Eaux usées existantes", 1, ORANGE), {
      texts: [text("EU - PVC DN 40", 100, 330), text("EU - PVC DN 40", 300, 330)], strokes: [
        stroke(ORANGE, 100, 350, 500, 350), stroke(tint, 100, 351, 500, 351),
        stroke("#000000", 135, 330, 135, 351), stroke("#000000", 335, 330, 335, 351),
      ],
    }]);
    const result = readVectorPage(extraction);
    expect(result.groups.find((group) => group.colors.includes(tint))).toMatchObject({ class: null, legendReview: "non_project" });
    expect(result.networks?.totals).toEqual([]);
  });

  it("keeps a nearby tint for review when only three isolated marks of the named ink lie beside it", () => {
    const tint = "#8080ff";
    const drawing = { texts: [], strokes: [
      stroke(tint, 100, 351, 500, 351),
      ...[200, 300, 400].map((x) => stroke(BLUE, x - 2, 350, x + 2, 350)),
    ] };
    const extraction = page([codeFirst("EF", "Eau froide", 0, BLUE), drawing]);
    const result = readVectorPage(extraction);
    expect(result.groups.find((group) => group.colors.includes(tint))).toMatchObject({ class: null, legendReview: "detached_tint" });
    expect(result.networks?.totals.reduce((length, run) => length + run.length_pt, 0)).toBeLessThan(400);
  });

  it("keeps a tint ambiguous when the base pattern has no legend match", () => {
    const tint = "#8080ff";
    const parent = codeFirst("EUV", "Eaux usées et vannes", 1, BLUE);
    parent.strokes[0].dash = "6,3@0";
    const extraction = page([codeFirst("EU", "Eaux usées", 0, BLUE), parent, {
      texts: [], strokes: [{ ...stroke(BLUE, 100, 350, 500, 350), dash: "2,2@1" }, stroke(tint, 100, 351, 500, 351)],
    }]);
    const result = readVectorPage(extraction);
    expect(result.groups.find((group) => group.colors.includes(tint))).toMatchObject({ class: null, candidates: ["EU", "EUV"] });
    expect(result.networks?.totals).toEqual([]);
  });

  it.each([
    { explicit: true, labelY: 354, dn: null }, { explicit: true, labelY: 360.5, dn: null },
    { explicit: true, labelY: 367, dn: 22 }, { explicit: false, labelY: 354, dn: null },
  ])("attaches an inline label to its nearest parallel pipe (explicit=$explicit, y=$labelY)", ({ explicit, labelY, dn }) => {
    const tint = "#8080ff";
    const extraction = page([
      codeFirst("EF", "Eau froide", 0, BLUE), ...(explicit ? [codeFirst("EF", "À déposer", 1, tint)] : []),
      { texts: [text("EF - cuivre DN 22", 200, labelY)], strokes: [stroke(BLUE, 100, 363, 500, 363), stroke(tint, 100, 350, 500, 350)] },
    ]);
    const result = readVectorPage(extraction);
    expect(result.networks?.totals).toMatchObject([{ network: "EF", dn, material: dn === null ? null : "cuivre" }]);
  });
  it("uses the cold-water label when a closer excluded pipe belongs to another network", () => {
    const extraction = page([codeFirst("EF", "Eau froide", 0, BLUE), codeFirst("EU", "Eaux usées existantes", 1, ORANGE),
      { texts: [text("EF - cuivre DN 22", 200, 354)], strokes: [stroke(BLUE, 100, 363, 500, 363), stroke(ORANGE, 100, 350, 500, 350)] },
    ]);
    const result = readVectorPage(extraction);
    expect(result.networks?.totals).toMatchObject([{ network: "EF", dn: 22, material: "cuivre", length_pt: 400 }]);
  });

  it("recognises the full tinted band when its path is subdivided into short connected segments", () => {
    const tint = "#8080ff";
    const extraction = page([codeFirst("EF", "Eau froide", 0, BLUE), {
      texts: [text("EF - cuivre DN 22", 100, 335)], strokes: [
        stroke(BLUE, 100, 350, 500, 350), stroke("#000000", 135, 335, 135, 351), stroke(tint, 100, 351, 500, 351),
      ],
    }]);
    const result = readVectorPage(subdivideTint(extraction, tint));
    expect(result.groups.find((group) => group.colors.includes(tint))).toMatchObject({ class: "EF", source: "legend" });
    expect(result.networks?.totals).toMatchObject([{ network: "EF", dn: 22, material: "cuivre", length_pt: 400 }]);
  });

  it("keeps a label in review when the same pattern represents both its network and an excluded network", () => {
    const extraction = page([
      codeFirst("EF", "Eau froide", 0, BLUE), codeFirst("EF", "Eau froide", 1, ORANGE),
      codeFirst("EU", "Eaux usées existantes", 2, ORANGE),
      { texts: [text("EF - cuivre DN 22", 200, 354)], strokes: [stroke(BLUE, 100, 363, 500, 363), stroke(ORANGE, 100, 350, 500, 350)] },
    ]);
    const result = readVectorPage(extraction);
    expect(result.networks?.totals).toMatchObject([{ network: "EF", dn: null, material: null, length_pt: 400 }]);
  });

  it.each([{ labelY: 355, dn: null }, { labelY: 353, dn: 22 }])(
    "uses the cold-water DN only when the label at y=$labelY points to project ink beside a shared tint", ({ labelY, dn }) => {
      const tint = "#8080ff";
      const existing = codeFirst("EU", "Eaux usées existantes", 1, BLUE);
      existing.strokes[0].dash = "6,3@0";
      const extraction = page([codeFirst("EF", "Eau froide", 0, BLUE), existing, {
        texts: [text("EF - cuivre DN 22", 200, labelY)], strokes: [
          stroke(BLUE, 100, 349, 500, 349), { ...stroke(BLUE, 100, 353, 500, 353), dash: "6,3@0" },
          stroke(tint, 100, 351, 500, 351),
        ],
      }]);
      const result = readVectorPage(extraction);
      expect(result.groups.find((group) => group.colors.includes(tint))).toMatchObject({ class: null, legendReview: "non_project" });
      expect(result.networks?.totals).toMatchObject([{ network: "EF", dn, material: dn === null ? null : "cuivre", length_pt: 400 }]);
    },
  );

  it("keeps incomplete support in review when a straight tint path is subdivided", () => {
    const tint = "#8080ff";
    const partial = Array.from({ length: 100 }, (_, index) => stroke(BLUE, 100 + 4 * index, 350, 102 + 4 * index, 350));
    const extraction = page([codeFirst("EF", "Eau froide", 0, BLUE), {
      texts: [], strokes: [...partial, stroke(tint, 100, 351, 500, 351)],
    }]);
    for (const candidate of [extraction, subdivideTint(extraction, tint)]) {
      const result = readVectorPage(candidate);
      expect(result.groups.find((group) => group.colors.includes(tint))).toMatchObject({ class: null, legendReview: "detached_tint" });
    }
  });

});

// A label whose leader touches a detached tint (TI-788, written before the change). The legend review holds such a
// label from the votes, so that a tint whose network the legend does not settle never takes one, nor hands its label to
// a pipe beside it. On the bench, the pale tint drawn inside a supply pipe's band was held so: the label's leader landed
// on the pipe and its DN was lost, the pipe then taking another label's DN.
describe("a label whose leader touches a detached tint (TI-788)", () => {
  const TINT = "#8080ff"; // 50 % tint of the EF sample, no EF ink alongside it: held as a detached tint
  const BLACK = "#000000";
  const PIPE = GREEN;
  const BESIDE = CYAN;
  const pipeId = groupId({ layer: null, color: PIPE, width: 0.5, dash: null });
  const besideId = groupId({ layer: null, color: BESIDE, width: 0.5, dash: null });
  /** EF - cuivre DN 22 above the pipes, underlined, its leader ending on the tint at (300, 351). */
  const label: Part = { texts: [text("EF - cuivre DN 22", 200, 320)],
    strokes: [stroke(BLACK, 198, 321, 280, 321), stroke(BLACK, 198, 321, 300, 351)] };
  /** A band whose outlines are 2 pt apart around the tint (the tint drawn inside the pipe). */
  const band: Part = { texts: [], strokes: [stroke(PIPE, 100, 350, 500, 350), stroke(PIPE, 100, 352, 500, 352)] };
  const tint: Part = { texts: [], strokes: [stroke(TINT, 100, 351, 500, 351)] };
  const read = (parts: Part[], pipe: "EF" | "EU" | "EUV" | null, beside: "EF" | null = null) => readVectorPage(page([codeFirst("EF", "Eau froide", 0, BLUE), ...parts]), {
    correspondences: new Map([...(pipe ? [[pipeId, pipe] as const] : []), ...(beside ? [[besideId, beside] as const] : [])]) });
  const tintGroup = (result: ReturnType<typeof read>) => result.groups.find((group) => group.colors.includes(TINT));
  const totals = (result: ReturnType<typeof read>) => (result.networks?.totals ?? []).map(({ network, dn, material }) => ({ network, dn, material }));

  it("gives its size to the pipe of its network whose band holds the tint, the tint still held for review", () => {
    const result = read([band, tint, label], "EF");
    expect(totals(result)).toEqual([{ network: "EF", dn: 22, material: "cuivre" }]);
    expect(result.networks?.labels).toMatchObject({ blocks: 1, attached: 1 });
    // The tint keeps its review and takes no class or vote; the classes are those of the page without the label.
    expect(tintGroup(result)).toMatchObject({ class: null, candidates: [], legendReview: "detached_tint" });
    const unlabelled = read([band, tint, { texts: [], strokes: label.strokes }], "EF");
    expect(result.groups.map(({ id, class: kind, source, candidates, legendReview }) => ({ id, kind, source, candidates, legendReview })))
      .toEqual(unlabelled.groups.map(({ id, class: kind, source, candidates, legendReview }) => ({ id, kind, source, candidates, legendReview })));
  });

  it("gives nothing to a pipe of another network around the tint, nor to its own network's pipe beside it", () => {
    // The band is EU; an EF pipe runs 6 pt below the tip, within a leader's reach.
    const result = read([band, tint, label, { texts: [], strokes: [stroke(BESIDE, 100, 357, 500, 357)] }], "EU", "EF");
    expect(totals(result)).toEqual(expect.arrayContaining([{ network: "EU", dn: null, material: null }, { network: "EF", dn: null, material: null }]));
    expect(result.networks?.labels).toMatchObject({ attached: 0 });
    expect(tintGroup(result)).toMatchObject({ class: null, legendReview: "detached_tint" });
  });

  it("never decides a shared colour around the tint", () => {
    // The band in red, drawn in the legend for both ECS and CS: its network is the labels' to decide, never a held one's.
    const result = readVectorPage(page([codeFirst("EF", "Eau froide", 0, BLUE), codeFirst("ECS", "Eau chaude", 1, RED),
      codeFirst("CS", "Chauffage", 2, RED), { texts: [], strokes: [stroke(RED, 100, 350, 500, 350), stroke(RED, 100, 352, 500, 352)] },
      tint, { ...label, texts: [text("ECS - cuivre DN 22", 200, 320)] }]));
    expect(result.networks?.runs.map(({ network, candidates, dn }) => ({ network, candidates, dn }))).toEqual([{ network: null, candidates: ["CS", "ECS"], dn: null }]);
    expect(tintGroup(result)).toMatchObject({ class: null, legendReview: "detached_tint" });
  });

  /** A label above the pipes, underlined, its leader ending at (tipX, tipY): on the tint at y 351, on the outline at y 350. */
  const callout = (str: string, x: number, tipX: number, tipY: number): Part => ({ texts: [text(str, x, 300)],
    strokes: [stroke(BLACK, x - 2, 301, x + 80, 301), stroke(BLACK, x - 2, 301, tipX, tipY)] });
  const sizes = (result: ReturnType<typeof read>) => (result.networks?.totals ?? []).map(({ network, dn, material, insulated_pt, length_pt }) =>
    ({ network, dn, material, insulated: insulated_pt > 0, length_pt }));
  const fullPipe = { network: "EF", dn: 22, material: "cuivre", length_pt: 400 };

  it("gives a pipe no other label sizes the material and insulation the held label prints with its DN", () => {
    expect(sizes(read([band, tint, callout("EF - cuivre DN 22 + calo", 200, 300, 351)], "EF"))).toEqual([{ ...fullPipe, insulated: true }]);
  });

  it("drops a held label where a label attached directly to the pipe stands, at one place or apart, never a conflict", () => {
    // The held label prints « + calo » or another DN; the pipe's own label, on its outline, prints DN 22 plain.
    const own = callout("EF - cuivre DN 22", 320, 304, 350);
    for (const held of [callout("EF - cuivre DN 22 + calo", 150, 300, 351), callout("EF - cuivre DN 22 + calo", 150, 184, 351),
      callout("EF - cuivre DN 28", 150, 300, 351)]) {
      const result = read([band, tint, held, own], "EF");
      expect(sizes(result)).toEqual([{ ...fullPipe, insulated: false }]);
      expect(result.networks?.runs.map((run) => run.attached)).toEqual(["label"]);
    }
  });

  it("keeps the material of held labels of one DN that differ only by « + calo », not the insulation", () => {
    const result = read([band, tint, callout("EF - cuivre DN 22 + calo", 150, 250, 351), callout("EF - cuivre DN 22", 330, 420, 351)], "EF");
    expect(sizes(result)).toEqual([{ ...fullPipe, insulated: false }]);
  });

  it("leaves a conflict where two held labels alone print two DN", () => {
    const result = read([band, tint, callout("EF - cuivre DN 22", 150, 200, 351), callout("EF - cuivre DN 28", 330, 204, 351)], "EF");
    expect(sizes(result)).toEqual([{ network: "EF", dn: null, material: null, insulated: false, length_pt: 400 }]);
    expect(result.networks?.runs.map((run) => run.attached)).toEqual(["conflict"]);
  });

  it("gives its DN to its parent network's pipe around the tint", () => {
    // « EU » printed on the tint inside an EU/EV band.
    expect(sizes(read([band, tint, callout("EU - PVC DN 40", 200, 300, 351)], "EUV"))).toEqual([{ network: "EUV", dn: 40, material: "pvc", insulated: false, length_pt: 400 }]);
  });

  it("gives nothing at a crossing of two pipes of its network", () => {
    // A second EF band crosses the first at x 300, unjoined; the tip lands on the tint at the crossing.
    const across: Part = { texts: [], strokes: [stroke(PIPE, 299, 250, 299, 450), stroke(PIPE, 301, 250, 301, 450)] };
    const result = read([band, tint, across, callout("EF - cuivre DN 22", 200, 300, 351)], "EF");
    expect(result.networks?.runs.every((run) => run.dn === null)).toBe(true);
  });

  it("stays held when no measured pipe holds the tint under its tip", () => {
    // The tint alone; the EF pipe 6 pt below it, as in the review the hold protects.
    const result = read([tint, label, { texts: [], strokes: [stroke(BESIDE, 100, 357, 500, 357)] }], null, "EF");
    expect(totals(result)).toEqual([{ network: "EF", dn: null, material: null }]);
    expect(tintGroup(result)).toMatchObject({ class: null, legendReview: "detached_tint" });
  });
});

describe("the legends of a real sheet, by codes (relecture 1699)", () => {
  const METRE = 56.693, GREY = "#808080", PURPLE = "#8000ff", TEAL = "#00c0c0", CODES = ["EF", "ECS", "EU"], INKS = [BLUE, RED, GREEN];
  const walls = [...Array.from({ length: 14 }, (_, k) => stroke(GREY, 380 + 55 * k, 440, 380 + 55 * k, 480)), stroke(GREY, 380, 440, 1100, 440), stroke(GREY, 380, 700, 1100, 700)];
  const pipes = (metres: readonly [string, number][]) => metres.map(([color, long], k) => stroke(color, 400, 500 + 40 * k, 400 + long * METRE, 500 + 40 * k));
  const PLAN = pipes([[BLUE, 10], [RED, 8], [GREEN, 5]]);
  const metresOf = (strokes: Stroke[], texts: VectorText[], drawn = PLAN) => {
    const { networks } = readVectorPage(page([{ strokes: [...drawn, ...walls, ...strokes], texts }]), { calibration: { page: 1, denominator: 50, source: "test" }, clock: () => 0 });
    const sums: Record<string, number> = {};
    for (const { network, length_m } of networks?.totals ?? []) if (network) sums[network] = Math.round(((sums[network] ?? 0) + (length_m ?? 0)) * 10) / 10;
    return sums;
  };
  const codes = (x = 40) => CODES.map((code, k) => text(code, x, 60 + 20 * k));
  const samples = (x0: number, x1: number, inks = INKS) => inks.map((ink, k) => stroke(ink, x0, 56 + 20 * k, x1, 56 + 20 * k));
  const swatches = (inks: string[]) => inks.flatMap((ink, k) => { const y = 52 + 20 * k; return [stroke(ink, 80, y, 100, y), stroke(ink, 100, y, 100, y + 7), stroke(ink, 100, y + 7, 80, y + 7), stroke(ink, 80, y + 7, 80, y)]; });
  const ALL = { EF: 10, ECS: 8, EU: 5 };
  it("reads a sample that holds its code", () => {
    expect(metresOf([...samples(40, 70), ...samples(95, 125)], codes(74))).toEqual(ALL);
  });
  it("reads the coloured sample after the grey one of what is there", () => {
    expect(metresOf([...samples(80, 120, [GREY, GREY, GREY]), ...samples(160, 200)], codes())).toEqual(ALL);
  });
  it("reads two columns of samples, flow and return", () => {
    const strokes = [stroke(RED, 130, 56, 170, 56), stroke(BLUE, 210, 56, 250, 56), stroke(TEAL, 130, 76, 170, 76), stroke(PURPLE, 210, 76, 250, 76)];
    const texts = [text("Aller", 130, 40), text("Retour", 210, 40), text("Chauffage", 40, 60), text("Eau glacée", 40, 80)];
    const sums = Object.values(metresOf(strokes, texts, pipes([[RED, 10], [BLUE, 10], [TEAL, 5], [PURPLE, 5]])));
    expect(sums.reduce((sum, metres) => sum + metres, 0)).toBe(30);
  });
  it("reads a legend of two codes with swatches", () => {
    expect(metresOf(swatches([BLUE, RED]), codes().slice(0, 2))).toMatchObject({ EF: 10, ECS: 8 });
  });
  it("reads a legend of codes with a short pipe of the plan on its line, its code at its start", () => {
    const pipe = [stroke(BLUE, 420, 56, 420 + 3 * METRE, 56), stroke(BLUE, 420 + 3 * METRE, 56, 420 + 3 * METRE, 200)];
    expect(metresOf([...samples(80, 140), ...pipe], [...codes(), text("EF", 405, 60)])).toEqual({ ...ALL, EF: 15.5 });
  });
});

describe("a legend with its samples on both sides of its texts", () => {
  const thin = 0.5, thick = 2.8;
  /** Existing pipes drawn sample first and thick; the pipes to lay, in the next column, drawn after their text and thin. */
  const twoSided = (created: readonly string[] = ["Réseau EU à créer", "Réseau EP à créer"]): Part[] => [
    ...["Réseau EU existant", "Réseau EP existant", "Réseau gaz existant"].map((label, row) => {
      const part = sampleFirst(label, row, [GREEN, BLUE, ORANGE][row]);
      return { ...part, strokes: part.strokes.map((line) => ({ ...line, width: thick })) };
    }),
    ...created.map((label, row): Part => ({ texts: [text(label, 260, 60 + 24 * row)], strokes: [-2, 2].map((side) =>
      ({ ...stroke([RED, BLUE][row], 400, 56 + 24 * row + side, 460, 56 + 24 * row + side), width: thin })) })),
  ];
  const plan: Part = { texts: [], strokes: [
    { ...stroke(RED, 100, 400, 500, 400), width: thin }, { ...stroke(BLUE, 100, 450, 500, 450), width: thin },
    { ...stroke(BLUE, 100, 500, 500, 500), width: thick }, { ...stroke(GREEN, 100, 550, 500, 550), width: thick },
  ] };
  const classesOf = (parts: Part[]) => {
    const model = buildPageModel(page(parts)), classes = classifyByKeywords(model, readLegend(model));
    return (color: string, width: number) => classes[model.groups.findIndex(({ key }) => key.color === color && key.width === width)];
  };

  it("names the pipes to lay and tells one colour's existing pipe by its width", () => {
    const of = classesOf([...twoSided(), plan]);
    expect(of(RED, thin)).toMatchObject({ class: "EU", source: "legend" });
    expect(of(BLUE, thin)).toMatchObject({ class: "EP", source: "legend" });
    expect(of(BLUE, thick)).toMatchObject({ class: null, legendReview: "non_project" });
    expect(of(GREEN, thick)).toMatchObject({ class: null, legendReview: "non_project" });
  });

  it("reads the same inside a printed frame", () => {
    const frame: Part = { texts: [], strokes: [stroke("#000000", 30, 30, 480, 30), stroke("#000000", 480, 30, 480, 130), stroke("#000000", 480, 130, 30, 130),
      stroke("#000000", 30, 130, 30, 30), stroke("#000000", 250, 30, 250, 130)] };
    const of = classesOf([...twoSided(), frame, plan]);
    expect(of(RED, thin)).toMatchObject({ class: "EU", source: "legend" });
    expect(of(BLUE, thin)).toMatchObject({ class: "EP", source: "legend" });
  });

  it("holds a pipe of the shared colour whose width is neither sample's", () => {
    const of = classesOf([...twoSided(), plan, { texts: [], strokes: [{ ...stroke(BLUE, 100, 600, 500, 600), width: 1.4 }] }]);
    expect(of(BLUE, 1.4)).toMatchObject({ class: null, legendReview: "non_project" });
  });

  it("asks for a colour two networks to lay share, whatever the widths of their samples: only an existing pipe is told by its width", () => {
    const rows = ["Eau froide", "Eaux pluviales", "Eaux usées"].map((label, row) => sampleFirst(label, row, [BLUE, BLUE, RED][row]));
    rows[0].strokes = rows[0].strokes.map((line) => ({ ...line, width: thin }));
    rows[1].strokes = rows[1].strokes.map((line) => ({ ...line, width: thick }));
    const of = classesOf([...rows, plan]);
    expect(of(BLUE, thin).class).toBeNull();
    expect(of(BLUE, thick).class).toBeNull();
    expect(of(RED, thin)).toMatchObject({ class: "EU", source: "legend" });
  });

  it("leaves alone rows of the other side that stand on no line of the legend", () => {
    const away = twoSided().slice(3).map((part) => ({ texts: part.texts.map((label) => ({ ...label, y: label.y + 500 })),
      strokes: part.strokes.map(({ points: [x0, y0, x1, y1], ...line }): Stroke => ({ ...line, points: [x0, y0 + 500, x1, y1 + 500] })) }));
    expect(classesOf([...twoSided([]), ...away, plan])(RED, thin)).toMatchObject({ class: null });
  });

  it.each(["Réseau EU à créer", "Réseau EU à poser", "Réseau EU projeté", "Eaux usées neuves", "Réseau EU neuf"])("reads « %s » as a pipe to lay", (label) => {
    expect(readLegend(buildPageModel(page([sampleFirst(label, 0, RED), sampleFirst("Réseau EP à créer", 1, BLUE)]))).colors)
      .toMatchObject([{ color: BLUE, network: "EP" }, { color: RED, network: "EU" }]);
  });

  it("does not read a pipe both existing and to lay", () => {
    expect(readLegend(buildPageModel(page([sampleFirst("Réseau EU existant à créer", 0, RED), sampleFirst("Réseau EP à créer", 1, BLUE)]))).colors).toEqual([]);
  });
});
