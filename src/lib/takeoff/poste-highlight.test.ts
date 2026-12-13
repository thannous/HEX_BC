// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { indexPlanSheet } from "./plan-search";
import {
  POSTE_HIGHLIGHT_DEFAULT, posteHighlightBringBox, posteHighlightChosen, posteHighlightCited, posteHighlightCitedEvidence,
  posteHighlightCitedStatus, posteHighlightGroup, posteHighlightGroups, posteHighlightKey, posteHighlightOtherPages, posteHighlightStatus,
  readPosteHighlight, writePosteHighlight,
} from "./poste-highlight";
import type { VectorText } from "./vectors/extraction";

const machine = (...methods: string[]) => ({ origin: "machine" as const, proposals: methods.map((method) => ({ method })) });
const facts = (page: number, proposed: number, retained = 0, removed = 0) =>
  ({ page, proposed, toAttribute: 0, retained, removed, pending: 0, changedRevision: 1, verifiedRevision: null });

describe("« Surbrillance du poste »: where an element was located", () => {
  it("puts a label read by the analysis in the schematic, and everything else in the rooms", () => {
    expect(posteHighlightGroup(machine("label_text"))).toBe("label");
    expect(posteHighlightGroup(machine("label_ocr"))).toBe("label");
    expect(posteHighlightGroup(machine("label_text", "label_ocr"))).toBe("label");
    // A label method still to come is a label; any other method, known or not, a fixture in the rooms.
    expect(posteHighlightGroup(machine("label_vision"))).toBe("label");
    expect(posteHighlightGroup(machine("tile_vision"))).toBe("room");
    expect(posteHighlightGroup(machine("vision_block"))).toBe("room");
    expect(posteHighlightGroup(machine("symbol_search"))).toBe("room");
    expect(posteHighlightGroup(machine("a_method_to_come"))).toBe("room");
    // A machine mark that holds a fixture's proposal too, one without a proposal, and a member's mark: in the rooms.
    expect(posteHighlightGroup(machine("label_text", "tile_vision"))).toBe("room");
    expect(posteHighlightGroup(machine())).toBe("room");
    expect(posteHighlightGroup({ origin: "manual", proposals: [{ method: "label_text" }] })).toBe("room");
  });

  it("keeps the group chosen, and all of them when the page holds none of it", () => {
    const marks = [{ id: 1, group: "label" as const }, { id: 2, group: "room" as const }, { id: 3, group: "room" as const }];
    expect(posteHighlightChosen(marks, "all")).toHaveLength(3);
    expect(posteHighlightChosen(marks, "label").map(({ id }) => id)).toEqual([1]);
    expect(posteHighlightChosen(marks, "room").map(({ id }) => id)).toEqual([2, 3]);
    expect(posteHighlightChosen(marks.slice(1), "label")).toHaveLength(2);
    expect(posteHighlightGroups(marks)).toEqual({ label: 1, room: 2, both: true });
    expect(posteHighlightGroups(marks.slice(1))).toEqual({ label: 0, room: 2, both: false });
  });

  it("says the elements by group, with the answer's count when it counted them", () => {
    expect(posteHighlightStatus({ label: 4, room: 4 }, null).text).toBe("4 dans le schéma · 4 dans les pièces");
    expect(posteHighlightStatus({ label: 4, room: 4 }, 9)).toEqual({ text: "4 dans le schéma · 4 dans les pièces · 9 comptés",
      announced: "8 éléments situés : 4 dans le schéma · 4 dans les pièces · 9 comptés" });
    expect(posteHighlightStatus({ label: 0, room: 7 }, 9).text).toBe("7 éléments situés dans les pièces sur 9 comptés");
    expect(posteHighlightStatus({ label: 1, room: 0 }, null).text).toBe("1 élément situé dans le schéma");
    // An answer over several pages: its count is the whole's, said so beside the page's share.
    expect(posteHighlightStatus({ label: 0, room: 3 }, 9, true).text).toBe("3 éléments situés dans les pièces sur 9 comptés au total");
    expect(posteHighlightStatus({ label: 2, room: 3 }, 9, true).text).toBe("2 dans le schéma · 3 dans les pièces · 9 comptés au total");
  });
});

describe("« Surbrillance du poste »: the plan and the pages", () => {
  it("brings a box centred on the elements that the shared rule shows them nearly whole in", () => {
    const box = posteHighlightBringBox([{ x0: 0.1, y0: 0.2, x1: 0.2, y1: 0.3 }, { x0: 0.5, y0: 0.6, x1: 0.6, y1: 0.7 }])!;
    expect((box.x0 + box.x1) / 2).toBeCloseTo(0.35);
    expect((box.y0 + box.y1) / 2).toBeCloseTo(0.45);
    expect(box.x1 - box.x0).toBeLessThan(0.5);
    expect(posteHighlightBringBox([])).toBeNull();
  });

  it("names the other pages that hold elements drawn, removed ones left out", () => {
    expect(posteHighlightOtherPages([facts(3, 2), facts(1, 5), facts(2, 0, 0, 4), facts(4, 0, 1)], 1))
      .toEqual([{ page: 3, count: 2 }, { page: 4, count: 1 }]);
  });
});

describe("« Surbrillance du poste »: the member's choice on this device", () => {
  const key = posteHighlightKey({ tenantId: "tenant-fictif", userId: "membre-fictif" });
  afterEach(() => window.localStorage.clear());

  it("is on and shows everything until the member changes it, and keeps each change", () => {
    expect(readPosteHighlight(key)).toEqual(POSTE_HIGHLIGHT_DEFAULT);
    writePosteHighlight(key, { group: "label" });
    expect(readPosteHighlight(key)).toEqual({ on: true, group: "label" });
    writePosteHighlight(key, { on: false });
    expect(readPosteHighlight(key)).toEqual({ on: false, group: "label" });
    expect(readPosteHighlight(posteHighlightKey({}))).toEqual(POSTE_HIGHLIGHT_DEFAULT);
  });

  it("reads an entry written by hand as the default where it is unknown", () => {
    window.localStorage.setItem(key, JSON.stringify({ group: "ailleurs" }));
    expect(readPosteHighlight(key)).toEqual(POSTE_HIGHLIGHT_DEFAULT);
    window.localStorage.setItem(key, "pas du json");
    expect(readPosteHighlight(key)).toEqual(POSTE_HIGHLIGHT_DEFAULT);
  });
});

// A fictional sheet of 1 000 × 700 points: texts upright, y the baseline from the top.
const SIZE = { width: 1000, height: 700 };
const text = (str: string, x: number, y: number, height = 8): VectorText => ({ str, x, y, width: str.length * height * 0.6, height, angle: 0 });
const observation = (evidence: string | null, page = 1, role = "contribution") => ({ page, evidence, role });

describe("« Surbrillance du poste »: the text a reading cites, when nothing is located", () => {
  it("reads the evidences of the page's contributions that cite terms of their own", () => {
    const observations = [observation("En haut à gauche, « SEPARATEUR EU GRAISSE »"), observation("Un LAVABO", 2),
      observation("Une autre lecture : « BAC »", 1, "alternative"), observation("Quatre appareils comptés"), observation(null)];
    expect(posteHighlightCitedEvidence(observations, 1)).toEqual(["En haut à gauche, « SEPARATEUR EU GRAISSE »"]);
    expect(posteHighlightCitedEvidence(observations, 3)).toEqual([]);
  });

  it("finds the cited text on the page, whole words only, outside the title block, one place each", () => {
    const index = indexPlanSheet("fictif#1", [
      text("SEPARATEUR EU", 100, 100), text("GRAISSE", 100, 110),
      text("FILM", 400, 200), text("LM", 500, 200), text("LAVABOS", 600, 300),
      // A title block (its headings) holding the poste's name: never proposed there.
      text("ECHELLE", 820, 620), text("DATE", 820, 640), text("PHASE", 950, 660), text("SEPARATEUR EU GRAISSE", 860, 640),
    ], SIZE);
    const cited = posteHighlightCited(index, ["En haut à gauche, « SEPARATEUR EU GRAISSE »"]);
    expect(cited.terms).toEqual(["SEPARATEUR EU GRAISSE"]);
    expect(cited.hits).toHaveLength(1);
    const [{ box }] = cited.hits;
    // Normalised on the page, as the plan's elements are.
    expect(box.x0).toBeCloseTo(0.1, 2);
    expect(box.y1).toBeLessThan(0.2);
    expect(posteHighlightCited(index, ["Un LAVABO et un LM"])).toEqual({ terms: ["LAVABO", "LM"], hits: [
      expect.objectContaining({ box: expect.objectContaining({ x0: 0.6 }) }), expect.objectContaining({ box: expect.objectContaining({ x0: 0.5 }) }),
    ] });
  });

  it("excludes earlier terms on touching edges and preserves separate places and term order", () => {
    const index = indexPlanSheet("fictif#1", [
      text("WC", 120, 400), text("WC", 120, 200),
      text("LM", 120, 208), text("LM", 120, 409), text("LM", 200, 409),
      text("Vasque", 200, 417), text("Vasque", 600, 150),
    ], SIZE);
    const cited = posteHighlightCited(index, ["« WC » et « LM »", "« Vasque »", "« wc »"]);
    expect(cited.terms).toEqual(["WC", "LM", "Vasque"]);
    expect(cited.hits.map(({ box }) => [box.x0, box.y1])).toEqual([
      [0.12, 200 / 700], [0.12, 400 / 700], [0.12, 409 / 700], [0.2, 409 / 700], [0.6, 150 / 700],
    ]);
  });

  it("finds nothing when the page does not hold what is cited", () => {
    const index = indexPlanSheet("fictif#1", [text("REGARD", 100, 100)], SIZE);
    expect(posteHighlightCited(index, ["« SEPARATEUR EU GRAISSE »"])).toEqual({ terms: [], hits: [] });
  });

  it("names at most two terms in the bar", () => {
    expect(posteHighlightCitedStatus(["SEPARATEUR EU GRAISSE"]))
      .toBe("Aucun élément situé · texte cité par la lecture : « SEPARATEUR EU GRAISSE »");
    expect(posteHighlightCitedStatus(["LAVABO", "LM", "WC", "EVIER"]))
      .toBe("Aucun élément situé · texte cité par la lecture : « LAVABO », « LM » et 2 autres");
  });
});
