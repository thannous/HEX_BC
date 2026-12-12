import { describe, expect, it } from "vitest";

import { readLabelBlocks } from "../vectors/labels";
import { createDrawnSelectionIndex } from "./drawn-selection";
import { p, strokesOf } from "./drawn-selection.test-utils";

const label = (str: string, x: number, y = 103, width = 36) => ({ str, x: x - width / 2, y, angle: 0, width, height: 8 });

describe("résolution des interruptions sur toute la conduite", () => {
  it("ne prend pas deux fois un tronçon situé entre deux coupures", () => {
    const ink = strokesOf({ lines: [[[100, 100], [232, 100]], [[268, 100], [382, 100]], [[418, 100], [550, 100]]] });
    const index = createDrawnSelectionIndex(ink, readLabelBlocks([label("EF DN 22", 250), label("EF DN 22", 400)]));
    for (const x of [140, 320, 510]) {
      const picked = index.pick(p(x, 100), 0.1)!;
      expect(picked.bridges).toBe(0);
      const all = index.sameStyleNow(picked);
      expect(all.status).toBe("selected");
      if (all.status === "selected") expect(all.length).toBeCloseTo(378);
    }
  });

  it.each(["deux coudes", "pas irrégulier", "deux réseaux"])("vérifie toute la série des deux côtés · %s", name => {
    const d = [0, 15, 30, 45, 60];
    const turn = name === "deux coudes";
    const ink = strokesOf({ lines: [
      ...d.map(t => [[200 + t, 100], [210 + t, 100]] as const),
      ...d.map(t => [[272.5, 102.5 + t], [272.5, 112.5 + t]] as const),
      ...d.map(t => turn ? [[270 - t, 175], [260 - t, 175]] as const
        : [[272.5, 179 + t], [272.5, 189 + t]] as const),
    ] });
    const tail = turn ? label("EF DN 22", 230, 186)
      : { str: name === "deux réseaux" ? "ECS DN 32" : "EF DN 32", x: 276, y: 203, width: 36, height: 8, angle: Math.PI / 2 };
    const index = createDrawnSelectionIndex(ink, readLabelBlocks([label("EF DN 22", 220, 111), tail]));
    const seed = index.pick(p(205, 100), 0.1)!;
    expect(seed.length).toBeCloseTo(70);
    for (const point of [p(205, 100), p(272.5, 105), turn ? p(240, 175) : p(272.5, 186)]) {
      const all = index.sameStyleNow(index.pick(point, 0.1)!);
      expect(all.status).toBe("selected");
      if (all.status === "selected") expect(all.length).toBeCloseTo(210);
    }
  });

  it("ne transmet pas un diamètre au-delà des premiers tirets d’une longue branche", () => {
    const arms = Array.from({ length: 23 }, (_, i) => i * 15);
    const ink = strokesOf({ lines: [
      ...arms.map(d => [[100 + d, 100], [110 + d, 100]] as const),
      ...arms.map(d => [[442.5, 102.5 + d], [442.5, 112.5 + d]] as const),
    ] });
    const index = createDrawnSelectionIndex(ink, readLabelBlocks([label("EF DN 22", 408, 111),
      { str: "EF DN 32", x: 437, y: 394, width: 36, height: 8, angle: Math.PI / 2 }]));
    expect(index.pick(p(103, 100), 0.1)!.length).toBeCloseTo(340);
    expect(index.pick(p(442.5, 435), 0.1)!.length).toBeCloseTo(340);
  });

  it.each(["EF DN 32", "ECS DN 22", "EF DN 22"])("vérifie aussi le libellé derrière le sommet · %s", str => {
    const ink = strokesOf({ lines: [[[100, 100], [282, 100]], [[318, 100], [345, 100], [460, 100]]] });
    const index = createDrawnSelectionIndex(ink,
      readLabelBlocks([label("EF DN 22", 170, 111), label("DN 22", 300, 103, 24), label(str, 389, 111)]));
    const same = str === "EF DN 22";
    expect(index.pick(p(140, 100), 0.1)!.length).toBeCloseTo(same ? 360 : 182);
    expect(index.pick(p(415, 100), 0.1)!.length).toBeCloseTo(same ? 360 : 142);
  });
});
