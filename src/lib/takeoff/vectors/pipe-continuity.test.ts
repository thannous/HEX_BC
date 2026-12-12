import { describe, expect, it } from "vitest";

import { PT_PER_MM, renderSheetPdf, type Pt } from "../bench/fictional-plans/sheet";
import { createDrawnRunIndex } from "../plan-traces/drawn-run";
import { createDrawnSelectionIndex } from "../plan-traces/drawn-selection";
import type { DrawnStrokes } from "../plan-traces/drawn-strokes";
import { extractVectorPage } from "./extraction";
import { vectorItems } from "./items";
import { readLabelBlocks } from "./labels";
import { vectorItemRecords } from "./persistence";
import { readVectorPage } from "./pipeline";

const calibration = { page: 1, denominator: 100, source: "Plan fictif" };
const point = (x: number, y: number): Pt => [x / PT_PER_MM, y / PT_PER_MM];

/** The same sheet and the same ink for the take-off and for a click. No quantity goes to either. */
async function sheet(test: string) {
  const bytes = await renderSheetPdf({ title: "Essai de continuité", subject: test, draw(s) {
    const line = (x: number, y: number, x1: number, y1: number, cold = true) =>
      s.layer(cold ? "PLB-EF" : "PLB-ECS", () => s.line(point(x, y), point(x1, y1), { color: cold ? "#2176d2" : "#d93a2b", width: 1.2 }));
    const label = (value: string, x: number, y: number, angle: 0 | 90 = 0) =>
      s.layer("PLB-TEXTE", () => s.text(value, point(x, y), 8, { align: "center", angle }));
    if (test === "shortPair") {
      line(200, 400, 210, 400);
      line(214, 400, 224, 400);
      return;
    }
    if (test === "dashConflict") {
      for (let i = 0; i < 10; i++) line(200 + 15 * i, 400, 210 + 15 * i, 400);
      label("EF Cu DN 22", 220, 408);
      label("ECS Cu DN 16", 321, 408);
      return;
    }
    if (test === "dashes" || test === "angle") {
      for (let i = 0; i < 5; i++) {
        line(200 + 15 * i, 400, 210 + 15 * i, 400);
        if (test === "angle") line(272.5, 402.5 + 15 * i, 272.5, 412.5 + 15 * i);
      }
      label("EF Cu DN 22", 219, 407);
      return;
    }
    if (test === "textVertical") {
      line(320, 200, 320, 302);
      line(320, 338, 320, 440);
      label("EF Cu DN 22", 313, 222, 90);
      label("DN 22", 322, 320, 90);
      return;
    }
    const half = test === "wide" ? 24 : ["text", "textOnly", "longHole", "nearbyText", "textWrong", "textsOther"].includes(test) ? 18 : 2;
    const y = test === "crossOffset" ? 401.5 : 400;
    line(200, 400, 320 - half, 400);
    line(320 + half, y, 440, y, test !== "crossNetwork");
    if (test.startsWith("cross")) line(320, test === "crossTee" ? 400 : 340, 320, 460, false);
    if (test === "crossCaps") for (const x of [318, 322]) line(x, 395, x, 405);
    if (test === "wide") label("EF DN 22", 320, 398);
    if (test !== "textOnly" && test !== "wide") label("EF Cu DN 22", 244, 407);
    if (test === "textOnly") label("EF DN 22", 320, 398);
    if (test === "crossSameInk") label("ECS Cu DN 16", 404, 407);
    if (test === "crossSize") label("EF Cu DN 32", 404, 407);
    if (test === "crossNetwork") label("ECS Cu DN 16", 404, 407);
    if (test === "none") label("EF Cu DN 22", 404, 407);
    if (test === "text" || test === "nearbyText") label("DN 22", 320, test === "nearbyText" ? 412 : 398);
    if (test === "textWrong") label("ECS DN 16", 320, 398);
    if (test === "textsOther") label("Bureau", 320, 398);
    if (test.startsWith("cross")) label("ECS Cu DN 16", 313, 426, 90);
  } });
  const extracted = await extractVectorPage(bytes, 1);
  const reading = readVectorPage(extracted, { calibration });
  const { paths, height, width, points } = extracted;
  const strokes: DrawnStrokes = {
    pageSize: { height, width }, count: paths.length, segments: points, styleOf: Uint32Array.from(paths, p => p.group),
    subpathOf: Uint32Array.from(paths, (_, id) => id),
    styles: extracted.groups.map(group => ({ color: group.color, width: group.width, dashed: false, layer: group.layer })),
  };
  const labels = readLabelBlocks(extracted.texts);
  const selected = (at: number, ink = strokes) => createDrawnRunIndex(ink, labels)
    .pick(test === "textVertical" ? { x: 320, y: height - at } : { x: at, y: height - (test === "crossOffset" && at > 320 ? 401.5 : 400) }, 0.4)!;
  return { reading, strokes, selected, labels, extracted };
}

describe("continuité des conduites", () => {
  it.each([
    ["cross", "crossing", "croisement", 240], ["text", "text", "texte", 240], ["textVertical", "text", "texte", 240],
    ["textOnly", "text", "texte", 240], ["angle", "dash", "tiret", 145], ["dashes", "dash", "tiret", 70],
  ] as const)("raccord justifié et visible en revue · %s", async (name, kind, word, length) => {
    const { reading, selected } = await sheet(name);
    const cold = reading.networks!.runs.filter(run => run.network === "EF");
    expect(cold.every(run => run.dn === 22)).toBe(true);
    expect(cold.reduce((sum, run) => sum + run.length_pt, 0)).toBeCloseTo(length, 2);
    expect(cold.flatMap(run => run.bridges ?? []).every(b => b.kind === kind)).toBe(true);
    expect(cold.flatMap(run => run.bridges ?? [])).toHaveLength(name === "angle" ? 9 : name === "dashes" ? 4 : 1);
    expect(vectorItems(reading, "Plan.pdf").some(item => item.evidence?.includes(word))).toBe(true);
    expect(vectorItemRecords(reading, { level: null, zone: null, source: null }).some(row => row.item.evidence?.includes(word))).toBe(true);
    const follow = selected(205);
    expect(follow.length).toBeCloseTo(length, 2);
    expect(follow.joins?.[0]?.kind).toBe(kind);
    if (length === 240) expect(selected(417).length).toBeCloseTo(length, 2);
  });

  it.each(["none", "longHole", "nearbyText", "crossSameInk", "crossCaps", "crossNetwork", "crossOffset", "crossSize", "crossTee", "textWrong", "textsOther", "shortBare"])(
    "ne suppose aucune jonction · %s", async name => {
      const { reading, selected } = await sheet(name);
      expect(reading.networks!.runs.some(run => run.bridges?.length)).toBe(false);
      expect(selected(205).length).toBeLessThan(120);
      expect(selected(417).length).toBeLessThan(120);
    });

  it("rattache l’étiquette dans le vide même quand elle est trop loin des deux extrémités", async () => {
    const { reading, selected } = await sheet("wide");
    expect(reading.networks!.runs).toMatchObject([{ dn: 22, attached: "label", label: "EF DN 22", length_pt: 240 }]);
    expect(reading.networks!.labels).toMatchObject({ attached: 1, unattached: 0 });
    expect(selected(205).length).toBeCloseTo(240);
  });

  it("ne lie pas deux réseaux imprimés avec les mêmes tirets", async () => {
    const { selected, reading } = await sheet("dashConflict");
    expect(reading.networks!.runs.every(run => run.length_pt < 100)).toBe(true);
    expect(selected(205).length).toBeLessThan(100);
    expect(selected(340).length).toBeLessThan(100);
  });

  it("ne transforme pas deux petits tuyaux alignés en tirets", async () => {
    const { selected, reading } = await sheet("shortPair");
    expect(reading.networks!.runs.some(run => run.bridges?.length)).toBe(false);
    expect(selected(205).length).toBeCloseTo(10);
    expect(selected(220).length).toBeCloseTo(10);
  });

  it("ne montre que les raccords du chemin effectivement retenu", async () => {
    const { strokes, labels } = await sheet("text");
    const index = createDrawnSelectionIndex(strokes, labels);
    const path = (x: number) => index.path({ x: 208, y: strokes.pageSize.height - 400 }, { x, y: strokes.pageSize.height - 400 }, 1);
    const along = path(410), before = path(272);
    expect(along.status).toBe("found");
    expect(before.status).toBe("found");
    if (along.status === "found" && before.status === "found") {
      expect(along.path.joins).toMatchObject([{ kind: "text" }]);
      expect(before.path.joins).toBeUndefined();
    }
  });

  it("ne compte qu’une fois le raccord d’angle et coupe le surlignage au point retenu", async () => {
    const { strokes, labels } = await sheet("angle");
    const index = createDrawnSelectionIndex(strokes, labels);
    const y = strokes.pageSize.height - 400;
    const corner = { x: 272.5, y }, first = { x: 201, y }, last = { x: 272.5, y: y - 71 };
    const through = index.path(first, last, 3, { via: [corner] });
    const half = index.path(first, corner, 3);
    expect(through.status).toBe("found");
    expect(half.status).toBe("found");
    if (through.status === "found" && half.status === "found") {
      expect(through.path.joins).toHaveLength(9);
      expect(half.path.joins).toHaveLength(5);
      for (const join of half.path.joins!) {
        expect(join.from.y).toBeCloseTo(y);
        expect(join.to.y).toBeCloseTo(y);
      }
    }
  });

  it.each([0.7, 2.25])("ne propage pas une taille entre deux pièces découpées de %s pt", async gap => {
    const { extracted } = await sheet("shortBare");
    const { height } = extracted;
    const points = new Float32Array([200, height - 400, 318, height - 400, 318 + gap, height - 400, 745, height - 400]);
    const measured = readVectorPage({ ...extracted, points, paths: extracted.paths.map((p, i) => ({ ...p, clipped: i ? 1 : 2 })) }, { calibration });
    const runs = measured.networks!.runs;
    expect(runs).toHaveLength(2);
    expect(runs.find(r => r.length_pt < 120)).toMatchObject({ dn: 22 });
    expect(runs.find(r => r.length_pt > 420)).toMatchObject({ dn: null });
  });

  it("n’annule pas une découpe du PDF en franchissant un croisement", async () => {
    const { strokes, selected, extracted } = await sheet("cross");
    const cut = readVectorPage({ ...extracted, paths: extracted.paths.map((path, i) => i ? path : { ...path, clipped: 2 }) }, { calibration });
    expect(cut.networks!.runs.some(run => run.bridges?.length)).toBe(false);
    const ink = { ...strokes, clippedEnds: new Uint8Array([2, 0, 0]) };
    expect(selected(205, ink).length).toBeCloseTo(118);
    expect(selected(417, ink).length).toBeCloseTo(118);
  });
});
