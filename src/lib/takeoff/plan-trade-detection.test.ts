import { describe, expect, it } from "vitest";

import { indexPlanSheet, searchPlanSheet } from "./plan-search";
import { conflictingDefinitions, detectTradeLabels, tradeSearchLabel } from "./plan-trade-detection";
import type { VectorText } from "./vectors/extraction";

const label = (str: string, x: number, y: number, angle = 0): VectorText =>
  ({ str, x, y, width: str.length * 5, height: 10, angle });
const sheet = (...texts: VectorText[]) => indexPlanSheet("feuille", texts, { width: 1000, height: 800 });

describe("printed labels of an estimate item", () => {
  it.each([
    ["Vanne SPK DN 20", ["VANNE SPK DN20", "Vannes SPK DN 20", "Vanne d’arrêt SPK DN20"],
      ["Vanne PK DN20", "Vanne EF DN20", "Vannes SPK DN25"]],
    ["Vanne EF DN 25", ["VANNE EF DN25", "Robinet d’arrêt eau froide DN 25", "Vanne d'isolement DN25 EFS"],
      ["Vanne EF", "Vanne EF Ø 25", "Vanne ECS DN 25", "Vanne EF DN 250", "Vanne EF DN25/32", "Vanne EF ECS DN25"]],
    ["Vanne ECS Ø 40", ["ROBINET D'ARRET ECS ∅40", "VANNE ⌀40 ECS"],
      ["Vanne DN40 ECS", "Vanne EF Ø40", "Vanne ECS Ø4,0", "Vanne ECS Ø40 à déposer"]],
    ["Bouche de soufflage", ["BOUCHES SOUFFLAGE", "Bouche de soufflage 125", "Bouche de soufflage Ø 200"],
      ["BS", "Bouche de reprise", "Bouche de soufflage et d’extraction", "Grille de soufflage", "Bouche de soufflage existante"]],
    ["Bouche d’extraction Ø 160", ["Bouche extraction ø160", "Bouche d'extraction Ø 160"],
      ["Bouche de reprise Ø160", "Bouche extraction Ø16", "Bouche extraction", "Bouche extraction Ø 1600"]],
    ["Cloison BA13", ["Cloison BA13", "CLOISONS EN BA 13"], ["BA13", "Cloison BA18", "Cloison BA130", "Cloison BA13 + BA18"]],
    ["Mur béton", ["MUR EN BETON", "Murs béton"], ["Mur béton armé", "Voile béton", "Démolir mur béton", "Mur béton à démolir"]],
    ["Bloc-porte", ["Bloc porte", "Blocs-portes 93 × 204"], ["Porte", "Bloc-porteur", "Porte-fenêtre", "Fenêtre"]],
    ["Fenêtre PVC 120 × 140", ["FENÊTRE PVC 120x140"], ["Porte-fenêtre PVC 120x140", "Fenêtre 120x140", "Fenêtre PVC 140x120"]],
  ] as const)("locates complete matching labels alone for %s", (item, expected, distractors) => {
    const index = sheet(...[...expected, ...distractors].map((text, i) => label(text, 60, 30 + 40 * i)));
    expect(tradeSearchLabel(item)).toBe(item);
    expect(detectTradeLabels(index, item).map((hit) => hit.text)).toEqual(expected);
  });

  it.each(["", "BS", "BA13", "Porte", "Bouche", "EF DN 20", "Robinet", "Menuiseries", "Mur et cloison",
    "Vannes EF/ECS DN20", "Bouche extraction et soufflage", "Vanne DN20 DN50", "Bloc porte + fenêtre"])(
    "declines a vague or mixed request (%s)", (item) => {
      expect(tradeSearchLabel(item)).toBeNull();
      expect(detectTradeLabels(sheet(label("Vanne EF DN20", 20, 20)), item)).toEqual([]);
    });

  it("uses the PDF baselines, including quarter-turns, retaining each printed constraint and hit's coordinates", () => {
    const index = sheet(
      label("Vanne", 100, 100), label("EF", 129, 100), label("DN 20", 143, 100),
      label("VANNE EF DN20", 200, 200), label("0", 265, 200),
      label("Vanne EF", 300, 240, Math.PI / 2), label("DN20", 300, 284, Math.PI / 2),
    );
    const hits = detectTradeLabels(index, "Fourniture et pose d’une vanne EF DN20");
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({ sheetId: "feuille", text: "Vanne EF DN 20", zone: null,
      box: { x0: 100, y0: 90, x1: 168, y1: 100 }, planBox: { x0: 0.1, y0: 90 / 800, x1: 0.168, y1: 0.125 } });
    expect(hits[1].text).toBe("Vanne EF DN20");
    expect(hits[1].box.y1).toBeCloseTo(304);
  });

  it("excludes contiguous legend rows, table cells and title blocks, but leaves the free search intact", () => {
    const name = "Cloison BA13";
    const index = sheet(
      label("LÉGENDE DES OUVRAGES", 550, 40),
      ...Array.from({ length: 7 }, (_, i) => label(name, 565, 70 + 30 * i)),
      label(name, 565, 460),
      label("Nomenclature", 40, 260), label("Désignation", 110, 285), label(name, 110, 315),
      label("ÉCHELLE", 700, 670), label("Date", 850, 670), label("Indice", 700, 725), label(name, 775, 705),
      label(name, 175, 70),
    );
    expect(searchPlanSheet(index, name)).toHaveLength(11);
    expect(detectTradeLabels(index, name).map((m) => m.box.x0)).toEqual([175, 565]);
    expect(searchPlanSheet(index, name)).toHaveLength(11);
  });

  it("ignores the labels under a rotated heading and preserves the same printed key on the drawing", () => {
    const index = sheet(label("Légende", 870, 90, Math.PI / 2), label("Vanne EF", 840, 90, Math.PI / 2),
      label("Vanne EF", 820, 90, Math.PI / 2), label("Vanne EF", 740, 90, Math.PI / 2));
    expect(detectTradeLabels(index, "Vanne EF").map((m) => m.box.x0)).toEqual([740]);
  });

  it("keeps overprinted labels once, discards conflicting copies and preserves distinct neighbours", () => {
    const index = sheet(label("Vanne EF DN32", 10, 30), label("VANNE EF DN 32", 10.1, 30.1),
      label("Vanne EF DN32", 10, 65), label("Vanne ECS DN32", 10, 65), label("Vanne EF DN32", 140, 65));
    expect(detectTradeLabels(index, "Vanne EF DN32").map((m) => m.box.x0)).toEqual([10, 140]);
    expect(detectTradeLabels(index, "Vanne ECS DN32")).toEqual([]);
  });

  it("only follows explicit local abbreviations, without promoting network codes or conflicting definitions", () => {
    const samples = [label("BS", 50, 80), label("BP", 150, 100), label("EF", 300, 100), label("AS", 400, 100), label("bs", 450, 180)];
    const key = [label("Légende", 600, 40), label("BS : Bouche soufflage", 600, 70), label("BP – Bloc-porte", 600, 95),
      label("EF : Bouche de soufflage", 600, 120), label("AS : Bouche de soufflage", 600, 145)];
    const index = sheet(...samples, ...key);
    expect(detectTradeLabels(index, "Bouche de soufflage").map((m) => m.text)).toEqual(["BS"]);
    expect(detectTradeLabels(index, "Bloc-porte").map((m) => m.text)).toEqual(["BP"]);
    expect(detectTradeLabels(sheet(...samples), "Bouche de soufflage")).toEqual([]);
    expect(detectTradeLabels(sheet(...samples, ...key, label("BS : Bloc-porte", 600, 150)), "Bouche de soufflage")).toEqual([]);
    expect(detectTradeLabels(sheet(), "Bloc-porte")).toEqual([]);
  });
});

describe("définitions imprimées", () => {
  const sources = (index: ReturnType<typeof sheet>, uncertain: number[] = [], code = "BS-1") => {
    const scan = { ...index, uncertain: new Set(uncertain) };
    const hits = searchPlanSheet(scan, code);
    const groups = [{ sheet: { id: index.sheetId, name: "RDC", level: null }, hits, scan: true }];
    return conflictingDefinitions(groups, hits.find(hit => hit.text === code)!, new Map(), new Map([[index.sheetId, scan]]));
  };
  const key = label("BS-1", 50, 80);
  const title = label("Légende", 590, 40);
  const row = label("BS-1 : Bouche soufflage", 590, 65);
  const other = label("BS-1 : Bloc porte", 590, 90);

  it("does not turn matching definitions, nearby numbers or unlabelled text into a conflict", () => {
    expect(sources(sheet(key, title, row, label("BS-1 = BOUCHE SOUFFLAGE", 590, 90)))).toEqual([]);
    expect(sources(sheet(key, title, row, label("BS-10 : Bloc porte", 590, 90)))).toEqual([]);
    expect(sources(sheet(key, row, other))).toEqual([]);
    expect(sources(sheet(key, title, row, label("BS-1 : Bloc porte", 590, 220)))).toEqual([]);
    expect(sources(sheet(label("DN20", 50, 80), title, label("DN20 : Tube", 590, 65),
      label("DN20 : Axe", 590, 90)), [], "DN20")).toEqual([]);
  });

  it.each(["BS-1A : Bouche", "BS-EX : Extraction", "BS-EX – Extraction", "BS-EX — Extraction",
    "BS-EX - Extraction", "BS - 1 : Bouche", "BS - 10B : Porte"])(
    "does not shorten %s to BS", wrong => {
      const index = sheet(label("BS", 50, 80), title, label("BS - Bouche de soufflage", 590, 65), label(wrong, 590, 90));
      expect(sources(index, [], "BS")).toEqual([]);
      expect(detectTradeLabels(index, "Bouche de soufflage").map(hit => hit.text)).toEqual(["BS"]);
    });

  it.each(["DN-20", "BA-13"])("keeps a hyphenated dimension %s out of key suggestions", code => {
    expect(sources(sheet(label(code, 50, 80), title, label(code + " : Tube", 590, 65),
      label(code + " : Axe", 590, 90)), [], code)).toEqual([]);
  });

  it.each(["BS-BOUCHE EXTRACTION EXISTANTE", "BS- BOUCHE EXTRACTION EXISTANTE", "BS -BOUCHE EXTRACTION EXISTANTE",
    "BS-BOUCHE EXTRACTION Ø 200 À DÉPOSER", "BS : 2 BOUCHES EXTRACTION"])(
    "keeps the conservative veto and source for an unsupported constraint %s", variant => {
      const index = sheet(label("BS", 50, 80), title, label("BS : Bouche soufflage", 590, 65), label(variant, 590, 90));
      expect(detectTradeLabels(index, "Bouche de soufflage")).toEqual([]);
      expect(detectTradeLabels(index, "Bouche d’extraction")).toEqual([]);
      expect(sources(index, [], "BS")[0].hits.map(hit => hit.text)).toEqual(["BS : Bouche soufflage", variant]);
    });

  it("finds the unique aligned description inside the padding of an OCR word box", () => {
    const padded = { ...label("BS-1 ", 590, 65), width: 37 };
    const description = label("BOUCHE SOUFFLAGE", 621, 65);
    const index = sheet(key, title, padded, description, other);
    const [group] = sources(index);
    expect(group.hits.map(hit => hit.text)).toEqual(["BS-1 BOUCHE SOUFFLAGE", other.str]);
    expect(sources(index, [3])).toEqual([]);
    expect(sources(sheet(key, title, label("Nomenclature", 621, 47), padded, description, other))).toEqual([]);
    expect(sources(sheet(key, title, padded, { ...description, y: 69 }, other))).toEqual([]);
    expect(sources(sheet(key, title, padded, description, label("EXTRACTION", 620, 65), other))).toEqual([]);
    expect(sources(sheet(key, title, padded, { ...description, x: 610 }, other))).toEqual([]);
  });

  it("uses the OCR token boundary when confident boxes overlap without splitting a longer code", () => {
    const index = sheet(key, title, label("BS-1", 590, 65), label("BOUCHE SOUFFLAGE", 609, 65), other);
    const [group] = sources(index);
    expect(group.hits.map(hit => hit.text)).toEqual(["BS-1 BOUCHE SOUFFLAGE", other.str]);
    expect(sources(index, [3])).toEqual([]);
    expect(sources(sheet(key, title, label("BS-1", 590, 65), label("A : Porte", 609, 65), other))).toEqual([]);
    expect(sources(sheet(key, title, label("BS-1BOUCHE SOUFFLAGE", 590, 65), other))).toEqual([]);
  });

  it.each(["BS-BLOC PORTE", "BS- BLOC PORTE", "BS -BLOC PORTE", "BS - BLOC PORTE"])(
    "preserves the veto on a contradictory capitalized definition %s", variant => {
      const index = sheet(label("BS", 50, 80), title, label("BS : Bouche soufflage", 590, 65), label(variant, 590, 90));
      expect(detectTradeLabels(index, "Bouche de soufflage")).toEqual([]);
      expect(sources(index, [], "BS")[0].hits.map(hit => hit.text)).toEqual(["BS : Bouche soufflage", variant]);
    });

  it("keeps a printed hyphen before a written-out description", () => {
    const index = sheet(label("BS", 50, 80), title, label("BS-Bouche de soufflage", 590, 65));
    expect(detectTradeLabels(index, "Bouche de soufflage").map(hit => hit.text)).toEqual(["BS"]);
  });

  it("requires a confident heading and row and keeps the source separate from the quantity", () => {
    const index = sheet(key, title, row, other);
    expect(sources(index, [1])).toEqual([]);
    expect(sources(index, [3])).toEqual([]);
    const [group] = sources(index);
    expect(group.scan).toBe(true);
    expect(group.hits.map(hit => hit.text)).toEqual([row.str, other.str]);
    expect(detectTradeLabels(index, "Bouche de soufflage")).toEqual([]);
  });
});
