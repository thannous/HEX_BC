import { describe, expect, it } from "vitest";

import { jsonbTextBytes } from "@/lib/takeoff/rules/jsonb-size";
import { prepareVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { QUESTION_SHEET_MAX_BYTES, QUESTION_STROKES, questionSheetSchema, readQuestions } from "@/lib/takeoff/vectors/question-sheet";
import type { ReviewAnswer } from "@/lib/takeoff/vectors/review-questions";
import { STROKE_UNITS } from "@/lib/takeoff/vectors/review-questions-contracts";
import { across, penId, PIPE, sheet, WALLS, type Drawn, type Line } from "@/lib/takeoff/vectors/review-questions.test-utils";

const read = (drawings: readonly Drawn[], said: Readonly<Record<string, ReviewAnswer>> = {}) => {
  const answers = new Map(Object.entries(said)), prepared = prepareVectorPage(sheet(drawings), { correspondences: answers, correspondenceSource: "user" });
  return readQuestions(prepared.withoutMember(), prepared.reading.groups, answers);
};
const kept = (drawings: readonly Drawn[], said?: Readonly<Record<string, ReviewAnswer>>) => questionSheetSchema.parse(read(drawings, said));
const magenta = penId("#c000c0"), grey = penId("#808080");

describe("what a read page keeps of its questions", () => {
  it("keeps the questions, what is set aside and where each is drawn, as a share of the page", () => {
    const { list, strokes } = kept([WALLS, PIPE]);
    expect(list.questions.map(({ ids }) => ids)).toEqual([[magenta]]);
    expect(list.aside).toMatchObject([{ id: grey, answerable: true }]);
    expect(list.pens.map(({ id, convention, colors, layer }) => [id, convention, colors, layer])).toEqual([
      [magenta, "stylo:#c000c0|0.5|", ["#c000c0"], null], [grey, "stylo:#808080|0.5|", ["#808080"], null]]);
    expect(strokes[magenta].cut).toBe(false);
    // 100 to 700 pt across a sheet of 1190.55 × 841.89 pt, at 600 pt.
    const [x0, y0, x1, y1] = strokes[magenta].at.map((at) => at / STROKE_UNITS);
    expect([x0 * 1190.55, x1 * 1190.55, y0 * 841.89, y1 * 841.89].map(Math.round)).toEqual([100, 700, 600, 600].map((at) => expect.closeTo(at, -1)));
    expect(strokes[grey].at).toHaveLength(4 * 40);
  });

  it("says which answers this reading was measured with", () => {
    expect(read([WALLS, PIPE])?.list.counted).toEqual({});
    const network = read([WALLS, PIPE], { [magenta]: "EF" }), none = read([WALLS, PIPE], { [magenta]: "autre", "c:#123456|w:1|d:": "EF" });
    expect(network?.list.counted).toEqual({ [magenta]: "EF" });
    expect(none?.list.counted).toEqual({ [magenta]: "autre" });
    expect(none?.list.questions).toEqual(read([WALLS, PIPE])?.list.questions);
  });

  it("says which pipe networks the plan itself names, never what a member said nor air", () => {
    const layers: Drawn[] = [{ color: "#0000ff", layer: "LOT_EF", lines: [[100, 700, 700, 700]] }, { color: "#2020a0", layer: "LOT_EF_2", lines: [[100, 720, 200, 720]] },
      { color: "#00a000", layer: "LOT_VMC", lines: [[100, 650, 700, 650]] }, PIPE];
    expect(kept(layers, { [magenta]: "EU" }).list.read).toEqual({ EF: 700 });
  });

  it("does not count an answer the page did not take", () => {
    const layers: Drawn[] = [{ color: "#606060", layer: "LOT_MURS", lines: across(20, 60) }, { ...PIPE, layer: "LOT_DIVERS" }];
    // A wall stays a wall: « pas du tuyau » holds there. A pen the reading keeps out of networks takes none.
    expect(kept(layers, { "oc:L0": "autre", "oc:L1": "EP" }).list.counted).toEqual({ "oc:L0": "autre", "oc:L1": "EP" });
    expect(kept([{ ...PIPE, color: "#f4f4f4" }, WALLS], { [penId("#f4f4f4")]: "EP" }).list.counted).toEqual({});
  });

  it("lists a pen answered elsewhere though the sheet never asks it, with its strokes", () => {
    const { list, strokes } = kept([{ ...PIPE, layer: "LOT_EF" }, { ...WALLS, layer: "LOT_DIVERS" }], { "oc:L0": "ECS" });
    expect(list.questions.flatMap(({ ids }) => ids)).not.toContain("oc:L0");
    expect(list.pens.map(({ id }) => id)).toContain("oc:L0");
    expect(list.counted).toEqual({ "oc:L0": "ECS" });
    expect(strokes["oc:L0"].at.length).toBeGreaterThan(0);
  });

  it("draws the longest strokes of a busy sheet, a share of them kept for what is set aside, and says what is missing", () => {
    const short: Line[] = Array.from({ length: 1_200 }, (_, k) => [60 + 36 * (k % 30), 60 + 15 * Math.floor(k / 30), 76 + 36 * (k % 30), 60 + 15 * Math.floor(k / 30)]);
    const busy: Drawn[] = [...["#c000c0", "#00a0a0", "#a0a000", "#a02020", "#20a020", "#2020a0", "#a05000", "#0060ff"].map((color, k): Drawn => ({ color, lines: [[100, 700 + k, 900, 700 + k], ...short] })),
      { color: "#808080", lines: short }];
    const { list, strokes } = kept(busy);
    const drawn = (ids: readonly string[]) => ids.reduce((sum, id) => sum + strokes[id].at.length / 4, 0);
    expect(drawn(list.questions.flatMap(({ ids }) => ids))).toBe(QUESTION_STROKES.asked.sheet);
    expect(drawn([grey])).toBe(QUESTION_STROKES.aside.pen);
    expect(Object.values(strokes).every(({ cut }) => cut)).toBe(true);
    expect(strokes[magenta].at.slice(0, 4).map((at) => Math.round((at / STROKE_UNITS) * 1190.55))[2]).toBe(900);
  });

  it("draws a pen without a straight line by its longest strokes", () => {
    const dots: Drawn = { color: "#00a040", lines: Array.from({ length: 60 }, (_, k): Line => [60 + 15 * k, 400, 63 + 15 * k, 403]) };
    const { list, strokes } = kept([WALLS, PIPE, dots]);
    expect(list.aside.find(({ id }) => id === penId("#00a040"))?.reason).toBe("petits traits et symboles, aucun tracé droit");
    expect(strokes[penId("#00a040")].at).toHaveLength(4 * 60);
  });

  it("keeps the words of a sheet too heavy for its row before its drawing, then the most useful pens, and never a text the database refuses", () => {
    const pens = (count: number): Drawn[] => Array.from({ length: count }, (_, k) => ({ color: "#a05000", layer: `LOT_Eaux diverses ${"é".repeat(150)} ${String.fromCharCode(97 + (k % 26))}${k}\0`,
      lines: Array.from({ length: 10 }, (_, row): Line => [60 + 44 * (k % 25), 60 + 30 * Math.floor(k / 25) + 2 * row, 100 + 44 * (k % 25), 60 + 30 * Math.floor(k / 25) + 2 * row]) }));
    const heavy = read(pens(520))!, over = read(pens(590))!;
    for (const record of [heavy, over]) expect(jsonbTextBytes(record)).toBeLessThanOrEqual(QUESTION_SHEET_MAX_BYTES);
    expect([heavy.list.pens.length, heavy.list.left_out]).toEqual([520, 0]);
    expect(Object.values(heavy.strokes).every(({ cut, at }) => cut && at.length === 0)).toBe(true);
    expect([over.list.pens.length, over.list.left_out]).toEqual([300, 290]);
  });

  it("has nothing to ask of a page without an open pen", () => {
    expect(kept([{ ...PIPE, layer: "LOT_EF" }]).list).toEqual({ pens: [], questions: [], aside: [], counted: {}, read: { EF: 760 }, left_out: 0 });
  });
});
