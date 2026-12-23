import { describe, expect, it } from "vitest";

import { readsNothing, readTileAnswer, type TileOutcome } from "./answer";

// When a zone's answer is a reading. Ways a wrong count could pass for a right one:
// - a cut, lost or empty answer read as « no object »;
// - an answer about another picture (its code) taken for this zone's;
// - an object announced and never placed, or placed outside the picture;
// - a kind nobody asked for; a page where nothing was looked at shown as a zero.

const kinds = ["wc", "vanne"];
const expected = { code: "J4XT", kinds, width: 3_000, height: 2_800 };
const object = (sorte = "wc", x = 500, y = 600, confiance = 0.9) => ({ sorte, x, y, confiance });
const answer = (value: Record<string, unknown> = {}) => JSON.stringify({ code: "J4XT", objets: [object(), object("vanne", 900, 700, 0.3)], nombres: { wc: 1, vanne: 0 }, ...value });
const read = (text: string | null, complete = true) => readTileAnswer({ text, complete }, expected);

describe("a zone's answer", () => {
  it("is read when its code, its points and its numbers agree, in the order given", () => {
    expect(read(answer())).toEqual({ state: "read", points: [
      { kind: "wc", x: 500, y: 600, confidence: 0.9, rank: 0 }, { kind: "vanne", x: 900, y: 700, confidence: 0.3, rank: 1, uncounted: true }] });
    expect(read(answer({ code: " j4xt " })).state).toBe("read");
    expect(read(answer({ objets: [], nombres: { wc: 0, vanne: 0 } }))).toEqual({ state: "read", points: [] });
  });

  it("keeps as doubts the less sure objects it places beyond the number it announces", () => {
    const outcome = read(answer({ objets: [object("wc", 1, 1, 0.8), object("wc", 2, 2, 0.95), object("wc", 3, 3, 0.9)], nombres: { wc: 2, vanne: 0 } }));
    expect(outcome.state === "read" && outcome.points.map(({ uncounted }) => uncounted ?? false)).toEqual([true, false, false]);
  });

  it.each([
    ["another picture's code", answer({ code: "7PCT" }), "code"],
    ["no code", answer({ code: "" }), "code"],
    ["more objects announced than placed", answer({ nombres: { wc: 2, vanne: 0 } }), "contradiction"],
    ["a kind announced and never placed", answer({ objets: [], nombres: { wc: 0, vanne: 1 } }), "contradiction"],
    ["a point outside the picture", answer({ objets: [object("wc", 3_001)] }), "invalid"],
    ["a negative point", answer({ objets: [object("wc", -1)] }), "invalid"],
    ["a kind nobody asked for", answer({ objets: [object("urinoir")] }), "invalid"],
    ["a confidence out of range", answer({ objets: [object("wc", 1, 1, 90)] }), "invalid"],
    ["a missing number", answer({ nombres: { wc: 1 } }), "invalid"],
    ["text around the JSON", `Voici : ${answer()}`, "invalid"],
    ["an empty text", "", "invalid"],
  ])("is not a reading with %s", (_, text, reason) => {
    expect(read(text)).toEqual({ state: "unread", reason });
  });

  it("is not a reading when it was cut or lost, even if what came parses", () => {
    expect(read(answer(), false)).toEqual({ state: "unread", reason: "truncated" });
    expect(read(null, false)).toEqual({ state: "unread", reason: "lost" });
  });
});

it("asks for the page again when none of the zones read saw anything, however many failed", () => {
  const empty: TileOutcome = { state: "read", points: [] }, unread: TileOutcome = { state: "unread", reason: "lost" };
  const full: TileOutcome = { state: "read", points: [{ kind: "wc", x: 1, y: 1, confidence: 0.1, rank: 0 }] };
  expect(readsNothing([empty, empty])).toBe(true);
  expect(readsNothing([empty, full])).toBe(false);
  // A failed zone does not make the zero of the others a real one.
  expect(readsNothing([empty, unread])).toBe(true);
  expect(readsNothing([full, unread])).toBe(false);
  // No zone read at all: each is said unread, and nothing said « nothing ».
  expect(readsNothing([unread])).toBe(false);
  expect(readsNothing([])).toBe(false);
});
