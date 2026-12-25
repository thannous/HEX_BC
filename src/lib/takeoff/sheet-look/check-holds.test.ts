import { describe, expect, it } from "vitest";

import { AIR_DUCT_EXCLUSION_REASON, PROPOSED_EXTENT, VECTOR_ITEM_EXCLUSION_REASON } from "@/lib/takeoff/vectors/alternatives";
import { BACKGROUND_EXTENT, EXTENTS_TO_CHECK } from "@/lib/takeoff/vectors/items";
import { counted, m, page, type Stroke } from "./check.test-utils";
import { linePrint, readCheckAnswer, type CheckResult, type DrawingDoubt } from "./check-answer";
import { linesThatCount, rereadCheck, tenOfReading, type StoredLine } from "./check-holds";
import { planCheck } from "./check-request-server";
import type { CountedLine } from "./pieces";

// What a check says once the takeoff has been worked on. Ways to mislead: a doubt about a line that was corrected, set aside or
// accepted, a pipe still said counted twice when the other line is gone, a doubt that disappears although nobody answered it, ten
// doubts said of a sheet that has eleven, a question already answered that a second check asks again. Ways to lose what was paid for:
// a list hidden for good because it was long one day, a new question taken for an old one.

const row = (y: number, length = 100): Stroke => [100, y, 100 + length, y];
const UNDECIDED: StoredLine["state"] = { is_excluded: true, is_verified: false, verified_at: null, exclusion_reason: VECTOR_ITEM_EXCLUSION_REASON, metadata: { vector: { kind: "network" } } };
const INCLUDED = { is_excluded: false, exclusion_reason: null }, ASIDE = { exclusion_reason: "Hors de notre lot" };
const PENDING = { exclusion_reason: "Échelle à confirmer", metadata: { vector: { kind: "network" }, arrival_review: { category: "vector", reason: "Échelle à confirmer" } } };
const stored = (line: CountedLine, state: Partial<StoredLine["state"]> = {}): StoredLine => ({ ...line, state: { ...UNDECIDED, ...state } });
const named = (line: StoredLine, designation: string): StoredLine => ({ ...line, item: { ...line.item, designation } });
const without = (lines: readonly StoredLine[], id: string) => lines.filter((line) => line.id !== id);
const change = (lines: readonly StoredLine[], id: string, to: (line: StoredLine) => StoredLine) => lines.map((line) => (line.id === id ? to(line) : line));
const state = (of: Partial<StoredLine["state"]>) => (line: StoredLine): StoredLine => ({ ...line, state: { ...line.state, ...of } });

const FINISHED = "2026-12-25T10:00:00.250Z", BEFORE = "2026-12-25T10:00:00.249Z", AFTER = "2026-12-25T10:00:00.251Z";
/** A check of these lines, its answer said by line: the other numbers are pipes. */
function check(lines: readonly StoredLine[], said: Record<string, string>): CheckResult {
  const plan = planCheck({ page: 1, reading: page(), lines: linesThatCount(lines) });
  if (plan === "nothing") throw new Error("Expected a request.");
  return readCheckAnswer(JSON.stringify({ convention: "un trait bleu", avis: plan.pieces.map(({ n, strokes }) => ({ n: [n], reponse: said[strokes[0].line.id] ?? "tuyau", sur: 0.9, pourquoi: "vu en bas" })) }), plan)!;
}
const today = (result: CheckResult, lines: readonly StoredLine[]) => tenOfReading([rereadCheck({ result, finishedAt: FINISHED }, page(), lines)])[0];

describe("the lines a check is about", () => {
  const line = stored(counted("a", "EU", [row(100)]));
  it.each<[string, StoredLine, boolean]>([
    ["included", stored(line, INCLUDED), true],
    ["included, whatever its name still says", named(stored(line, INCLUDED), `Eaux usées · ${BACKGROUND_EXTENT}`), true],
    ["not decided yet", line, true],
    ["waiting for a decision on its arrival", stored(line, PENDING), true],
    ["proposed by the card", named({ ...line, geometry: { ...line.geometry, proposed: true } }, `Eaux usées · ${PROPOSED_EXTENT}`), true],
    ["set aside by a member", stored(line, ASIDE), false],
    ["set aside by a member after the card had proposed it", { ...stored(line, ASIDE), geometry: { ...line.geometry, proposed: true } }, false],
    ["accepted as set aside", stored(line, { is_verified: true, verified_at: BEFORE }), false],
    ["an air duct", stored(line, { exclusion_reason: AIR_DUCT_EXCLUSION_REASON }), false],
    ["a room", { ...stored(line, INCLUDED), geometry: { ...line.geometry, kind: "surface" } }, false],
    ...EXTENTS_TO_CHECK.filter((words) => words !== PROPOSED_EXTENT).map((words): [string, StoredLine, boolean] => [`held by the reading: ${words}`, named(line, `Eaux usées · ${words}`), false]),
  ])("%s", (_, one, counts) => expect(linesThatCount([one])).toEqual(counts ? [one] : []));
});

/** A real pipe, long enough for a doubt or two not to be too many. */
const PIPE = stored(counted("tuyau", "EF", [row(20, 900), row(40, 900), row(60, 900)]));
const FRAME = stored(counted("cadre", "EU", [row(300, 160), row(340, 150)]));

describe("a doubt", () => {
  const lines = [PIPE, FRAME], result = check(lines, { cadre: "cadre" });

  it("is told with its strokes and their length, while nothing changed", () => {
    expect(today(result, lines)).toEqual({ doubts: [{ kind: "not_pipe", seen: ["cadre"], lines: [{ id: "cadre", metres: m(310), strokes: [0, 1] }] }], tooMany: false, changed: 0, waiting: 0,
      others: { count: 0, metres: 0 }, lengths: { shown: m(3010), asked: m(3010), unsure: 0 } });
    // No print of a line leaves the server.
    expect(JSON.stringify(today(result, lines))).not.toContain(linePrint(FRAME));
  });

  it.each<[string, (line: StoredLine) => StoredLine, boolean]>([
    ["stays once the line is included", state(INCLUDED), true],
    ["goes once the line is renamed", (line) => named(line, "Tuyau PVC"), false],
    ["goes once its quantity is corrected", (line) => ({ ...line, item: { ...line.item, quantity: 1 } }), false],
    ["goes once the line is set aside", state(ASIDE), false],
    ["goes once the line is accepted", state({ ...INCLUDED, is_verified: true, verified_at: AFTER }), false],
    ["stays when the line had been accepted before the answer", state({ ...INCLUDED, is_verified: true, verified_at: BEFORE }), true],
    ["stays when the line was accepted, then no longer is", state({ ...INCLUDED, is_verified: false, verified_at: AFTER }), true],
  ])("%s", (_, to, stays) => {
    const { doubts, changed } = today(result, change(lines, "cadre", to));
    expect([doubts.length, changed]).toEqual(stays ? [1, 0] : [0, 1]);
  });

  it("stays answered when a later check says it again, and that one only", () => {
    // Renamed as the check said, then accepted: its strokes are the same, and the next answer may well be.
    const accepted = change(change(lines, "cadre", (line) => named(line, "Eau chaude cuivre")), "cadre", state({ ...INCLUDED, is_verified: true, verified_at: AFTER }));
    const said = (answer: string, at: string, on = accepted) => ({ result: check(on, { cadre: answer }), finishedAt: at }), first = said("ECS", FINISHED, lines), LATER = "2026-12-25T11:00:00Z";
    const again = (answer: string, ...earlier: Array<{ result?: CheckResult; finishedAt: string }>) => {
      const { held, changed } = rereadCheck(said(answer, LATER), page(), accepted, earlier);
      return [held.map(({ doubt }) => doubt.network ?? doubt.kind), changed];
    };
    expect(again("ECS", first)).toEqual([[], 1]);
    expect(again("ECS", said("ECS", "2026-12-25T10:40:00Z"), said("tuyau", "2026-12-25T10:20:00Z"), first)).toEqual([[], 1]);
    // Another question about a line accepted in between has never been answered, nor the same one about another line or fewer strokes.
    const once = (over: Partial<DrawingDoubt>, line: Partial<DrawingDoubt["lines"][number]> = {}) => ({ ...first, result: { ...first.result,
      doubts: first.result.doubts.map((doubt) => ({ ...doubt, ...over, lines: doubt.lines.map((one) => ({ ...one, ...line })) })) } });
    expect([again("EP", first), again("cadre", first), again("cadre", once({ kind: "repeated", network: undefined }))]).toEqual([[["EP"], 0], [["not_pipe"], 0], [["not_pipe"], 0]]);
    expect([again("ECS", once({}, { id: "tuyau" })), again("ECS", once({}, { strokes: [1] }))]).toEqual([[["ECS"], 0], [["ECS"], 0]]);
    // Accepted before anybody asked, or asked by a version that cannot be read any more: it stays.
    expect([again("ECS", { ...first, finishedAt: AFTER }), again("ECS", { finishedAt: FINISHED })]).toEqual([[["ECS"], 0], [["ECS"], 0]]);
  });

  it("goes with its line, and is not moved by another one", () => {
    expect(today(result, without(lines, "cadre"))).toMatchObject({ doubts: [], changed: 1 });
    expect(today(result, without(lines, "tuyau"))).toMatchObject({ doubts: [{ kind: "not_pipe" }], changed: 0 });
  });

  it("stays on a length the card proposed when a member includes it", () => {
    const proposed = named(stored(counted("fiche", "EU", [row(300, 160)], { proposed: true })), `Eaux usées · ${PROPOSED_EXTENT}`), found = check([PIPE, proposed], { fiche: "cadre" });
    expect(today(found, [PIPE, named(state(INCLUDED)(proposed), "Eaux usées")])).toMatchObject({ doubts: [{ lines: [{ id: "fiche" }] }], changed: 0 });
  });

  it("about a legend keeps its other lines", () => {
    const legend = ["EF", "ECS", "EU"].map((network, at) => stored(counted(network, network as "EF", [row(700 + 20 * at, 100 - at)]))), all = [PIPE, ...legend];
    const found = check(all, { EF: "légende", ECS: "légende", EU: "légende" });
    expect(today(found, all).doubts).toMatchObject([{ seen: ["légende"], lines: [{ id: "EF" }, { id: "ECS" }, { id: "EU" }] }]);
    expect(today(found, change(all, "ECS", state(ASIDE)))).toMatchObject({ doubts: [{ lines: [{ id: "EF" }, { id: "EU" }] }], changed: 0 });
  });
});

describe("what is counted several times", () => {
  // Two unsized strokes, each beside a pipe that has a size: the first counts them, the lines without a size are the ones asked about.
  const twin = (id: string, y: number) => stored(counted(id, "HW", [row(y, 140)], { dn: 32 }));
  const lines = [PIPE, twin("aller", 400), twin("retour", 500), stored(counted("traits", "HW", [row(403, 130), row(503, 120)]))];
  const result = check(lines, { traits: "compté plusieurs fois" });
  const said = (strokes: number[]) => [{ kind: "repeated", lines: [{ id: "traits", metres: null, strokes }] }];

  it("is said without a figure, with the strokes to look at", () => {
    expect(result.doubts).toMatchObject([{ kind: "repeated", lines: [{ metres: m(250) }] }]);
    expect(today(result, lines)).toMatchObject({ doubts: said([0, 1]), changed: 0 });
  });

  it("goes with the line that repeated it, stroke by stroke, and no other line", () => {
    const one = change(lines, "aller", state(ASIDE));
    expect(today(result, one)).toMatchObject({ doubts: said([1]), changed: 0 });
    expect(today(result, change(one, "retour", state(ASIDE)))).toMatchObject({ doubts: [], changed: 1 });
    expect(today(result, change(lines, "tuyau", state(ASIDE)))).toMatchObject({ doubts: said([0, 1]), changed: 0 });
  });

  it("weighs what is still repeated, against the doubts of the other sheets", () => {
    const [before, after] = [lines, change(lines, "aller", state(ASIDE))].map((now) => rereadCheck({ result, finishedAt: FINISHED }, page(), now).held.map(({ metres }) => metres));
    expect([before, after]).toEqual([[m(250)], [m(120)]]);
  });
});

/** A stored result of invented lengths, one line for each doubt. */
const lineOf = (id: string) => stored(counted(id, "EU", [row(100)]));
const kept = (lengths: Record<string, number>, over: { counted: number; others?: CheckResult["others"] }): CheckResult => ({ schema_version: 1,
  doubts: Object.entries(lengths).map(([id, metres]) => ({ kind: "not_pipe", seen: ["cadre"], lines: [{ id, print: linePrint(lineOf(id)), metres, strokes: [0] }] })),
  others: over.others ?? { count: 0, metres: 0 }, lengths: { counted: over.counted, asked: over.counted, unsure: 1 } });

describe("too many doubts", () => {
  const lines = [lineOf("a"), lineOf("b")];
  it("lists none past half of the length, those that are not listed included, and says how many", () => {
    expect(today(kept({ a: 3, b: 2 }, { counted: 10 }), lines)).toMatchObject({ tooMany: false, doubts: [{}, {}], others: { count: 0 }, lengths: { shown: 10, asked: 10, unsure: 1 } });
    expect(today(kept({ a: 3, b: 2 }, { counted: 9.99 }), lines)).toMatchObject({ tooMany: true, doubts: [], changed: 0, waiting: 0, others: { count: 2, metres: 5 } });
    expect(today(kept({ a: 3, b: 2 }, { counted: 10, others: { count: 4, metres: 0.5 } }), lines)).toMatchObject({ tooMany: true, others: { count: 6, metres: 5.5 } });
  });
  it("lists the rest once the takeoff is corrected", () => {
    expect(today(kept({ a: 3, b: 2.5 }, { counted: 10 }), change(lines, "a", state(ASIDE)))).toMatchObject({ tooMany: false, doubts: [{ lines: [{ id: "b" }] }], changed: 1 });
  });
  it("no longer says it once nothing listed is left, although the others weigh as much: they name no line to correct", () => {
    const result = kept({ a: 3, b: 3 }, { counted: 20, others: { count: 5, metres: 11 } }), one = change(lines, "a", state(ASIDE));
    // The one that has gone is not told: nothing is listed to compare it with.
    expect(today(result, one)).toMatchObject({ tooMany: true, doubts: [], changed: 0, others: { count: 6, metres: 14 } });
    expect(today(result, change(one, "b", state(ASIDE)))).toMatchObject({ tooMany: false, doubts: [], changed: 2, others: { count: 5, metres: 11 } });
  });
});

describe("a whole reading", () => {
  const sheets = [["a", "b", "c"], ["d", "e", "f"], ["g", "h", "i"], ["j", "k"]], ids = sheets.flat();
  /** The later its letter, the longer: a waits. */
  const results = sheets.map((sheet) => kept(Object.fromEntries(sheet.map((id) => [id, 10 + ids.indexOf(id)])), { counted: 1000 }));
  const read = (aside?: string, of = results) => tenOfReading(of.map((result, at) => rereadCheck({ result, finishedAt: FINISHED }, page(), sheets[at].map((id) => (id === aside ? state(ASIDE)(lineOf(id)) : lineOf(id))))));
  const shown = (of: ReturnType<typeof read>) => of.map(({ doubts, waiting, changed }) => [doubts.map(({ lines }) => lines[0].id).join(""), waiting, changed]);

  it("shows its ten longest doubts, then the next one when one is settled", () => {
    expect(shown(read())).toEqual([["cb", 1, 0], ["fed", 0, 0], ["ihg", 0, 0], ["kj", 0, 0]]);
    expect(shown(read("e"))).toEqual([["cba", 0, 0], ["fd", 0, 1], ["ihg", 0, 0], ["kj", 0, 0]]);
  });
  it("leaves the place of a sheet that has too many to the others", () => {
    expect(shown(read(undefined, [...results.slice(0, 3), { ...results[3], lengths: { counted: 70, asked: 70, unsure: 0 } }]))).toEqual([["cba", 0, 0], ["fed", 0, 0], ["ihg", 0, 0], ["", 0, 0]]);
  });
});
