import { expect, it } from "vitest";
import { chainPassages, type LocatedPassage } from "./chain-passages";
import { pointsToMetres } from "../vectors/geometry";
function p(rank: number, metres: number, number: string | null = "1"): LocatedPassage {
  return {
    nature: "EU",
    number,
    framePoint: { x: metres / pointsToMetres(1, 50), y: 0 },
    level: { rank, building: "A" },
  } as LocatedPassage;
}
it.each([0, 0.49, 0.5, 0.8, 3])("chaîne deux niveaux séparés de %s m", (gap) => {
  const result = chainPassages([p(2, gap), p(1, 0)], 50);
  expect(result).toHaveLength(1);
  expect(result[0].gaps[0]).toBeCloseTo(gap);
});
it("exige un nom pour le dévoiement, une échelle et deux niveaux consécutifs", () => {
  for (const [points, scale] of [
    [[p(0, 0), p(1, 0.8, null)], 50],
    [[p(0, 0), p(1, 0)], null],
    [[p(0, 0), p(2, 0)], 50],
    [[p(0, 0), p(1, 3.01)], 50],
  ] as const) {
    expect(chainPassages([...points], scale)).toHaveLength(2);
  }
});
it("laisse chaque voisin ambigu indépendant dans les deux sens", () => {
  for (const points of [
    [p(0, 0), p(0, 0.4), p(1, 0.1)],
    [p(0, 0), p(1, 0.1), p(1, 0.4)],
  ]) {
    expect(chainPassages(points, 50).map((c) => c.ambiguous)).toEqual([true, true, true]);
  }
});
