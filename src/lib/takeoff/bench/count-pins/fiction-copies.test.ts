import { expect, it } from "vitest";
import { measureCopies } from "./fiction-copies";

it("counts every true copy and no lookalike: other lettering set aside, another pen, size or fill asked", async () => {
  const { total, families } = await measureCopies();
  for (const family of families) {
    for (const drawing of family.drawings) {
      expect(drawing.verdict, family.id + " · " + drawing.scenario).toBe(drawing.expected);
    }
  }
  expect(total).toMatchObject({ trueCounts: total.truth, falseCounts: 0, questionsOnTruth: 0, missed: 0 });
  const byId = Object.fromEntries(families.map((family) => [family.id, family]));
  const doubts = (id: string) => [...new Set(byId[id].drawings.flatMap((drawing) => drawing.doubts))].sort();
  expect(doubts("plume")).toEqual(["pen"]);
  expect(doubts("taille")).toEqual(["size"]);
  expect(doubts("plein")).toEqual(["fill"]);
  expect(doubts("creux")).toEqual(["fill"]);
  expect(doubts("bulle-texte")).toEqual(["notext"]);
  expect(doubts("boite-texte")).toEqual(["notext"]);
  // « 2 » and « 12 » in the bubble, « VMR » and « EXT » in the box, the two « 4 » sharing the stem of the « 1 ».
  expect([byId["bulle-texte"].setAside, byId["boite-texte"].setAside, byId["bulle-traits"].setAside]).toEqual([3, 2, 2]);
}, 30_000);
