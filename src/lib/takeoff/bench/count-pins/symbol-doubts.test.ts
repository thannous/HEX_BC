import { describe, expect, it } from "vitest";
import {
  copyLikelihood, normalizedLettering, PEN_DIFFERENCE, penDifference, presentQuestions, QUESTIONS_PRESENTED, referenceScale,
  sameSize, SYMBOL_DOUBTS, symbolDoubtsOf, symbolDoubtVersion, withSizeDoubt,
} from "./symbol-doubts";

// A page's list (200 at most, SYMBOL_SEARCH_LIMITS.pageHits) keeps the copies first: every question it leaves out, by the
// questions' limit or by the list's, is announced, in the search across sheets as in « Symboles identiques ».
describe("the questions a list presents", () => {
  const copies = (count: number) => Array.from({ length: count }, (_, index) => `copie-${index}`);
  const questions = (count: number) => Array.from({ length: count }, (_, index) => `question-${index}`);

  it("announces the questions the list's limit leaves out, after the copies", () => {
    const listed = presentQuestions(copies(190), questions(30), 200);
    expect(listed.shown).toHaveLength(200);
    expect(listed.shown.filter((entry) => entry.startsWith("question-"))).toEqual(questions(10));
    expect(listed.unpresented).toBe(20);
    expect(presentQuestions(copies(200), questions(30), 200)).toMatchObject({ unpresented: 30 });
    expect(presentQuestions(copies(230), questions(3), 200)).toEqual({ shown: copies(200), unpresented: 3 });
  });

  it("presents at most QUESTIONS_PRESENTED questions, the most probable first", () => {
    const listed = presentQuestions(copies(5), questions(QUESTIONS_PRESENTED + 7), 200);
    expect(listed.shown).toEqual([...copies(5), ...questions(QUESTIONS_PRESENTED)]);
    expect(listed.unpresented).toBe(7);
    expect(presentQuestions(copies(5), questions(3), 200)).toEqual({ shown: [...copies(5), ...questions(3)], unpresented: 0 });
  });
});

describe("the pen", () => {
  it("keeps a CAD export's near black and tells a grey or a blue apart", () => {
    expect(penDifference("#000000", "#1a1a1a")).toBeLessThan(PEN_DIFFERENCE);
    expect(penDifference("#000000", "#808080")).toBeGreaterThan(PEN_DIFFERENCE);
    expect(penDifference("#000000", "#555555")).toBeGreaterThan(PEN_DIFFERENCE);
    expect(penDifference("#000000", "#0059e6")).toBeGreaterThan(PEN_DIFFERENCE);
  });

  it("says nothing of a pen that is not a plain colour", () => {
    expect(penDifference("pattern", "#808080")).toBe(0);
  });
});

it("compares lettering without case or spaces", () => {
  expect(normalizedLettering(["V M C"])).toBe("vmc");
  expect(normalizedLettering(["vmc"])).toBe(normalizedLettering(["VMC"]));
  expect(normalizedLettering(["1", "2"])).toBe("12");
  expect(normalizedLettering([])).toBe("");
});

describe("the size", () => {
  it("keeps a copy within 15 % of the reference, inclusive, either way", () => {
    expect(sameSize(1.15, 1)).toBe(true);
    expect(sameSize(1 / 1.15, 1)).toBe(true);
    expect(sameSize(0.9, 1)).toBe(true);
    expect(sameSize(1.17, 1)).toBe(false);
    expect(sameSize(0.75, 1)).toBe(false);
  });

  it("measures the copies against the model's size when another copy shares it", () => {
    expect(referenceScale([])).toBe(1);
    expect(referenceScale([{ scale: 1, model: true }])).toBe(1);
    expect(referenceScale([{ scale: 1, model: true }, { scale: 1.02 }, { scale: 0.5 }, { scale: 0.5 }, { scale: 0.5 }])).toBe(1);
    // One copy of another size beside the model: the model's size, the nearest to it on a tie.
    expect(referenceScale([{ scale: 1, model: true }, { scale: 1.5 }])).toBe(1);
  });

  it("measures them against the size most copies share when the model is drawn larger, as a legend's sample", () => {
    expect(referenceScale([{ scale: 1, model: true }, { scale: 0.5 }, { scale: 0.51 }, { scale: 0.49 }, { scale: 0.25 }])).toBe(0.5);
    expect(referenceScale([{ scale: 0.5 }, { scale: 0.5 }, { scale: 2 }])).toBe(0.5);
  });

  it("doubts the copies that stray from the reference, never the model", () => {
    const pins = [{ scale: 1, doubts: [], model: true }, { scale: 0.5, doubts: [] }, { scale: 0.5, doubts: ["pen"] as const }];
    expect(withSizeDoubt(pins, 0.5).map(({ doubts }) => doubts)).toEqual([[], [], ["pen"]]);
    expect(withSizeDoubt(pins, 1).map(({ doubts }) => doubts)).toEqual([[], ["size"], ["pen", "size"]]);
  });
});

it("orders the questions from the most probable, a size the less the more it strays", () => {
  expect(copyLikelihood([])).toBe(1);
  expect(copyLikelihood(["pen"])).toBeLessThan(1);
  expect(copyLikelihood(["pen", "fill"])).toBeLessThan(copyLikelihood(["pen"]));
  expect(copyLikelihood(["size"], 2)).toBeLessThan(copyLikelihood(["size"], 1.3));
  expect(copyLikelihood(["pen", "size", "fill", "notext", "text"], 4)).toBeGreaterThan(0);
});

it("writes the doubts in a proposal's method version and reads them back", () => {
  expect(symbolDoubtVersion([])).toBe("symbol-v2");
  expect(symbolDoubtVersion(["size", "pen"])).toBe("symbol-v2.q.pen.size");
  // The proposals' method version: 32 characters at most, letters, digits, dots, hyphens and underscores.
  const longest = symbolDoubtVersion(["pen", "size", "fill", "notext"]);
  expect(longest).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/);
  expect(symbolDoubtsOf(longest)).toEqual(["pen", "size", "fill", "notext"]);
  // Lettering in another form on each side: `text` stands for both.
  expect(symbolDoubtVersion([...SYMBOL_DOUBTS])).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/);
  expect(symbolDoubtsOf(symbolDoubtVersion([...SYMBOL_DOUBTS]))).toEqual(["pen", "size", "fill", "text", "stroke", "hidden"]);
  expect(symbolDoubtsOf(symbolDoubtVersion(["stroke", "notext"]))).toEqual(["notext", "stroke"]);
  expect(symbolDoubtVersion(["pen", "hidden"])).toBe("symbol-v2.q.hidden.p");
  expect(symbolDoubtsOf("symbol-v2.q.hidden.p")).toEqual(["pen", "hidden"]);
  // Every combination reads back as written, `text` standing for `notext` beside it.
  for (let set = 0; set < 2 ** SYMBOL_DOUBTS.length; set++) {
    const doubts = SYMBOL_DOUBTS.filter((_, i) => set & (1 << i));
    const version = symbolDoubtVersion(doubts);
    expect(version.length, version).toBeLessThanOrEqual(32);
    expect(symbolDoubtsOf(version), version).toEqual(doubts.filter((doubt) => doubt !== "notext" || !doubts.includes("text")));
  }
  expect(symbolDoubtsOf("symbol-v2")).toEqual([]);
  expect(symbolDoubtsOf("symbol-v1")).toEqual([]);
  expect(symbolDoubtsOf(null)).toEqual([]);
});
