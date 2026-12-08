// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import {
  POSTE_HIGHLIGHT_DEFAULT, posteHighlightBringBox, posteHighlightChosen, posteHighlightGroup, posteHighlightGroups, posteHighlightKey,
  posteHighlightOtherPages, posteHighlightStatus, readPosteHighlight, writePosteHighlight,
} from "./poste-highlight";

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
