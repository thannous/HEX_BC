import { describe, expect, it } from "vitest";

import { PROPOSED_EXTENT } from "@/lib/takeoff/vectors/alternatives";
import { counted, m, page, type Stroke } from "./check.test-utils";
import { checkResultSchema, linePrint, readCheckAnswer } from "./check-answer";
import { planCheck } from "./check-request-server";
import type { CountedLine } from "./pieces";
import { DRAWING_CHECK } from "./reader";

// What is kept of a checked drawing. Ways to lose the member's time: more questions than can be read, a doubt about a real pipe
// nobody is sure of, a pipe said counted twice where nothing runs beside it, a network that is the same said more closely. Ways to
// mislead: the wrong strokes lit, a length that is not theirs, silence on what is not listed, on how little was asked or on what
// the drawing alone shows, an answer to half of the numbers, a question about a line corrected since.

/** Rows of 100 points, 20 apart: rows[n] is the number n when they get shorter. */
const row = (y: number, length = 100): Stroke => [100, y, 100 + length, y];
const LINES = [counted("eau", "EF", [row(100, 190), row(140, 180), row(180, 170)]), counted("eaux usées", "EU", [row(300, 160), row(340, 150)]),
  counted("chauffage", "HW", [row(400, 140), row(403, 130), row(500, 120)])];
const [EAU, USEES, CHAUFFAGE] = LINES;
type Said = { n: number[]; reponse: string; sur?: number };
const answer = (said: Said[]) => JSON.stringify({ convention: "un trait bleu", avis: said.map((one) => ({ sur: 0.9, pourquoi: "vu en bas", ...one })) });
/** What is asked of these lines. */
const asked = (lines: CountedLine[]) => {
  const plan = planCheck({ page: 1, reading: page(), lines });
  if (plan === "nothing") throw new Error("Expected a request.");
  return plan;
};
/** A line of a doubt. */
const on = (line: CountedLine, points: number, ...strokes: number[]) => ({ id: line.id, print: linePrint(line), metres: m(points), strokes });
const read = (said: Said[], lines: CountedLine[] = LINES) => {
  const plan = asked(lines), { pieces } = plan, told = new Set(said.flatMap(({ n }) => n));
  // The numbers a case says nothing of are pipes.
  return readCheckAnswer(answer([...said, { n: pieces.map(({ n }) => n).filter((n) => !told.has(n)), reponse: "tuyau" }]), plan);
};

it("numbers the case as the answers below take it", () => {
  expect(asked(LINES).pieces.map(({ n, strokes }) => [n, strokes[0].line.id, strokes.length])).toEqual([[1, "chauffage", 2], [2, "eau", 1], [3, "eau", 1], [4, "eau", 1], [5, "eaux usées", 1], [6, "eaux usées", 1], [7, "chauffage", 1]]);
  expect(asked(LINES).pieces[0].repeated_m).toEqual(m(130));
});

it("asks one question for each line and each reason, the longest first, with the strokes to light", () => {
  const result = read([{ n: [2], reponse: "cadre" }, { n: [4], reponse: "flèche" }, { n: [5], reponse: "EP" }, { n: [1], reponse: "compté plusieurs fois" }]);
  expect(result).toEqual({ schema_version: 1, doubts: [
    { kind: "not_pipe", seen: ["cadre", "flèche"], lines: [on(EAU, 190 + 170, 0, 2)] },
    { kind: "other_network", network: "EP", lines: [on(USEES, 160, 0)] },
    { kind: "repeated", lines: [on(CHAUFFAGE, 130, 1)] },
  ], others: { count: 0, metres: 0 }, lengths: { counted: m(1240), asked: m(1240), unsure: 0 } });
  expect(checkResultSchema.parse(result)).toEqual(result);
  // What holds the most length first, whatever the numbers, and the strokes in the order of the line.
  expect(read([{ n: [2], reponse: "cadre" }, { n: [3, 4], reponse: "flèche" }])?.doubts).toMatchObject([{ seen: ["flèche", "cadre"] }]);
  const last = counted("eau", "EF", [row(100, 150), row(200, 190)]);
  expect(read([{ n: [1, 2], reponse: "cadre" }], [last])?.doubts).toEqual([{ kind: "not_pipe", seen: ["cadre"], lines: [on(last, 340, 0, 1)] }]);
  // Two networks for one line are two questions.
  expect(read([{ n: [2], reponse: "EP" }, { n: [3], reponse: "GAZ" }])?.doubts).toEqual([
    { kind: "other_network", network: "EP", lines: [on(EAU, 190, 0)] }, { kind: "other_network", network: "GAZ", lines: [on(EAU, 180, 1)] }]);
});

it("asks about each line of a pipe that has several", () => {
  const lines = [counted("nord", "HW", [row(100, 100)]), counted("sud", "HW", [[200, 100, 280, 100]], { sub_network: "Sud" })];
  expect(read([{ n: [1], reponse: "bâtiment" }], lines)?.doubts).toEqual([{ kind: "not_pipe", seen: ["bâtiment"], lines: [on(lines[0], 100, 0)] },
    { kind: "not_pipe", seen: ["bâtiment"], lines: [on(lines[1], 80, 0)] }]);
});

it("asks once about what stands beside the plan, a legend or a diagram, whatever the lines it was counted in", () => {
  expect(read([{ n: [4, 5], reponse: "légende" }, { n: [2, 7], reponse: "schéma" }, { n: [3], reponse: "cadre" }])).toMatchObject({ doubts: [
    { kind: "not_pipe", seen: ["légende", "schéma"], lines: [on(EAU, 190 + 170, 0, 2), on(USEES, 160, 0), on(CHAUFFAGE, 120, 2)] },
    { kind: "not_pipe", seen: ["cadre"], lines: [on(EAU, 180, 1)] },
  ], others: { count: 0 } });
});

it("forgets a line once it is corrected or measured again, not when its level is, nor when another line goes", () => {
  const line = counted("a", "EF", [row(100), row(200, 50)], { scale_zone: 0 }), print = linePrint(line);
  const [doubt] = read([{ n: [2], reponse: "cadre" }])!.doubts;
  expect(read([{ n: [1], reponse: "cadre" }], [EAU])!.doubts[0].lines[0].print).toBe(doubt.lines[0].print);
  expect(linePrint({ ...line, geometry: { ...line.geometry, transform: [1, 0, 0, 1, 2.5, 0] } })).toBe(print);
  // Included by a member, a line a card proposed loses the end of its name, and nothing else: the question is still to be answered.
  expect(linePrint({ ...line, item: { ...line.item, designation: `${line.item.designation} · ${PROPOSED_EXTENT}` } })).toBe(print);
  for (const item of [{ designation: "Tuyau ECS" }, { quantity: 3 }, { unit: "m" }]) expect(linePrint({ ...line, item: { ...line.item, ...item } })).not.toBe(print);
  for (const other of [counted("a", "EF", [row(100), row(201, 50)], { scale_zone: 0 }), counted("a", "EV", [row(100), row(200, 50)], { scale_zone: 0 }), counted("a", "EF", [row(100), row(200, 50)], { scale_zone: 1 }),
    counted("a", "EF", [row(100), row(200, 50)], { scale_zone: 0, dn: 20 }), counted("a", "EF", [row(100), row(200, 50)], { scale_zone: 0, proposed: true })]) expect(linePrint(other)).not.toBe(print);
});

it("has nothing to say of a drawing whose strokes are all pipes", () => {
  expect(read([])).toEqual({ schema_version: 1, doubts: [], others: { count: 0, metres: 0 }, lengths: { counted: m(1240), asked: m(1240), unsure: 0 } });
});

it("says how much was not asked about, and how much of the rest nobody knows", () => {
  const sized = counted("s", "EF", [row(600, 900), row(620, 900)], { dn: 20 }), crumb = counted("c", "EV", [row(700, 20)]), duct = counted("d", "AN", [row(720, 500)]);
  expect(read([{ n: [2], reponse: "je ne sais pas" }, { n: [5], reponse: "cadre", sur: 0.5 }], [...LINES, sized, crumb, duct])?.lengths).toEqual({ counted: m(1240 + 1800 + 20), asked: m(1240), unsure: m(190 + 160) });
});

it("lists the longest three, and says how many others there are and how long", () => {
  const result = read([{ n: [2, 3, 4], reponse: "bâtiment" }, { n: [5], reponse: "EP" }, { n: [6], reponse: "légende" }, { n: [1], reponse: "compté plusieurs fois" }, { n: [7], reponse: "GAZ" }]);
  expect(result?.doubts.map(({ kind, lines: [{ id }] }) => [id, kind])).toEqual([["eau", "not_pipe"], ["eaux usées", "other_network"], ["eaux usées", "not_pipe"]]);
  expect(result?.others).toEqual({ count: 2, metres: m(130 + 120) });
});

it("does not list what is too short to be worth a question", () => {
  const short = (DRAWING_CHECK.minDoubt_m * 72) / 0.0254 / 50 - 2;
  expect(read([{ n: [2], reponse: "cadre" }], [counted("eau", "EF", [row(100, 300), row(200, short)])])).toMatchObject({ doubts: [], others: { count: 1 } });
  expect(read([{ n: [2], reponse: "cadre" }], [counted("eau", "EF", [row(100, 300), row(200, short + 4)])])).toMatchObject({ doubts: [{ lines: [{ metres: m(short + 4) }] }], others: { count: 0 } });
});

describe("counted several times", () => {
  /** One stroke, and under the same number another one beside a part of it. */
  const beside = (points: number): CountedLine[] => [counted("sized", "EF", [[100, 103, 100 + points, 103]], { dn: 20 }), counted("a", "EF", [row(100, 300)])];

  it("asks about the strokes that others mostly count, with the length that runs beside them", () => {
    const [, line] = beside(180);
    expect(read([{ n: [1], reponse: "compté plusieurs fois" }], beside(180))?.doubts).toEqual([{ kind: "repeated", lines: [on(line, 180, 0)] }]);
    expect(read([{ n: [1], reponse: "compté plusieurs fois" }], beside(120))).toMatchObject({ doubts: [], others: { count: 0 }, lengths: { asked: m(300), unsure: m(300) } });
  });

  const three = counted("a", "HW", [row(100, 300), row(102, 290), row(103.5, 280)]), two = counted("a", "HW", [row(100, 300), row(103, 300)]);
  it.each<[string, Omit<Said, "n">]>([["who does not know", { reponse: "je ne sais pas" }], ["not sure enough", { reponse: "compté plusieurs fois", sur: 0.4 }], ["who doubts a pipe", { reponse: "tuyau", sur: 0.6 }]])(
    "asks by itself when more strokes run together than a flow and its return, to an answer %s", (_, said) => {
      expect(read([{ n: [1], ...said }], [three])).toMatchObject({ doubts: [{ kind: "repeated", lines: [on(three, 290 + 280, 1, 2)] }], lengths: { unsure: 0 } });
      expect(read([{ n: [1], ...said }], [two])).toMatchObject({ doubts: [], lengths: { unsure: m(600) } });
    });

  it("does not ask by itself about a return whose flow has another number: two strokes, two pipes", () => {
    const flow = (geometry = {}) => counted("aller", "HW", [row(100, 300)], geometry), back = (geometry = {}) => counted("retour", "HW", [row(103.5, 300)], geometry);
    expect(read([{ n: [1], reponse: "je ne sais pas" }], [flow({ dn: 20 }), back()])).toMatchObject({ doubts: [], lengths: { unsure: m(300) } });
    expect(read([{ n: [2], reponse: "je ne sais pas" }], [flow(), back({ proposed: true })])).toMatchObject({ doubts: [], lengths: { unsure: m(300) } });
    // An answer that is sure still does.
    expect(read([{ n: [2], reponse: "compté plusieurs fois" }], [flow(), back({ proposed: true })])).toMatchObject({ doubts: [{ kind: "repeated", lines: [{ id: "retour", metres: m(300) }] }] });
  });

  it("takes a sure answer: as many pipes as strokes, no pipe at all, or something it has no word for", () => {
    expect(read([{ n: [1], reponse: "autre" }], [three])).toMatchObject({ doubts: [], lengths: { unsure: m(870) } });
    expect(read([{ n: [1], reponse: "autre", sur: 0.6 }], [three])).toMatchObject({ doubts: [{ kind: "repeated" }] });
    expect(read([{ n: [1], reponse: "tuyau" }], [three])).toMatchObject({ doubts: [], lengths: { unsure: 0 } });
    expect(read([{ n: [1], reponse: "légende" }], [three])?.doubts).toMatchObject([{ kind: "not_pipe" }]);
  });
});

describe("no question", () => {
  it.each<[string, Omit<Said, "n">, "pipe" | "unsure" | "doubted"]>([
    ["sure just enough", { reponse: "cadre", sur: 0.7 }, "doubted"], ["not sure enough", { reponse: "cadre", sur: 0.69 }, "unsure"], ["sureness out of a hundred", { reponse: "cadre", sur: 95 }, "unsure"],
    ["something nobody can name", { reponse: "autre", sur: 1 }, "unsure"], ["unknown", { reponse: "je ne sais pas", sur: 1 }, "unsure"], ["a pipe nobody is sure of", { reponse: "tuyau", sur: 0.5 }, "unsure"],
    ["nothing runs beside it", { reponse: "compté plusieurs fois", sur: 1 }, "unsure"], ["its own network", { reponse: "EU" }, "pipe"], ["its network said more widely", { reponse: "EUV" }, "pipe"], ["another network", { reponse: "EP" }, "doubted"], ["the other of two networks often in one pipe", { reponse: "EV" }, "doubted"],
  ])("%s", (_, said, kept) => {
    expect(read([{ n: [5], ...said }])).toMatchObject({ doubts: kept === "doubted" ? [{ lines: [{ id: "eaux usées" }] }] : [], others: { count: 0 }, lengths: { unsure: kept === "unsure" ? m(160) : 0 } });
  });

  it("two answers that differ, a number that was not asked", () => {
    expect(read([{ n: [5], reponse: "cadre" }, { n: [5], reponse: "flèche" }])).toMatchObject({ doubts: [], lengths: { unsure: m(160) } });
    expect(read([{ n: [5, 5], reponse: "cadre" }, { n: [5], reponse: "cadre", sur: 0.8 }])).toMatchObject({ doubts: [{ lines: [on(USEES, 160, 0)] }] });
    expect(read([{ n: [0, 8, 5.5], reponse: "cadre" }])).toMatchObject({ doubts: [], lengths: { asked: m(1240), unsure: 0 } });
  });
});

it("keeps nothing of an answer that leaves out more than a fifth of the numbers, nor of one it cannot read", () => {
  const plan = asked([counted("eau", "EF", Array.from({ length: 10 }, (_, at) => row(100 + 20 * at, 200 - at)))]);
  const told = (n: number[]) => readCheckAnswer(answer([{ n, reponse: "cadre" }]), plan);
  expect(told([1, 2, 3, 4, 5, 6, 7, 8])).toMatchObject({ doubts: [{ lines: [{ strokes: [0, 1, 2, 3, 4, 5, 6, 7] }] }], lengths: { unsure: m(192 + 191) } });
  expect(told([1, 2, 3, 4, 5, 6, 7])).toBeNull();
  for (const text of ["Voici : {}", answer([]).slice(0, -3), "{\"avis\":[]}", answer([{ n: [1], reponse: "radiateur" }]), JSON.stringify({ ...JSON.parse(answer([])), note: "x" })]) {
    expect(readCheckAnswer(text, plan)).toBeNull();
  }
});
