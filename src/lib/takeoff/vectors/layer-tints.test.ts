import { describe, expect, it } from "vitest";

import type { ZoneSheet } from "@/lib/takeoff/sheet-zones";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { prepareVectorPage, readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { readQuestions } from "@/lib/takeoff/vectors/question-sheet";
import { officeQuestions, reviewPlan, type ReviewAnswer } from "@/lib/takeoff/vectors/review-questions";
import { HEAVY, sheet, WALLS, written, type Drawn } from "@/lib/takeoff/vectors/review-questions.test-utils";
import { previewUserCorrespondence } from "@/lib/takeoff/vectors/user-correspondence";

// The layers that draw two networks in two colours (layer-tints.ts), on invented sheets. Ways it could fail:
// - one answer names both colours, and one of the two networks is counted as the other;
// - a layer named by its network, a pen in two shades or a layer of many colours becomes several questions;
// - the answer given to a colour goes to the other one on a sheet that draws more of it, or that leaves a view out;
// - a layer that was asked, or already answered, is lost in part once it is two;
// - a colour is asked twice in a file because another sheet draws the layer in that colour alone.

const BLUE = "#0000ff", RED = "#ff0000";
/** Sheet points that are 5 m on site at 1/50. */
const FIVE_M = 283.46;
const walls: Drawn = { ...WALLS, layer: "MURS" };
/** A pipe of 5, 10 or 15 m in a layer. */
const pipe = (color: string, y: number, count = 1, layer = "PLOMBERIE"): Drawn => ({ color, width: 1, layer, lines: [[100, y, 100 + count * FIVE_M, y]] });
const options = (said: Readonly<Record<string, ReviewAnswer>> = {}, zones?: ZoneSheet) =>
  ({ sheet: zones, calibration: { page: 1, denominator: 50, source: "test" }, correspondences: new Map(Object.entries(said)), correspondenceSource: "user" }) as const;
const planOf = (drawings: readonly Drawn[], said?: Readonly<Record<string, ReviewAnswer>>, zones?: ZoneSheet) => reviewPlan(prepareVectorPage(sheet([walls, ...drawings]), options(said, zones)).withoutMember());
const asked = (...drawings: readonly Drawn[]) => planOf(drawings).questions.map(({ ids }) => ids);
const metres = (drawings: readonly Drawn[], said: Readonly<Record<string, ReviewAnswer>> = {}, texts: readonly VectorText[] = []) =>
  (readVectorPage(sheet([walls, ...drawings], texts), options(said)).networks?.totals ?? []).map(({ network, length_m }) => [network, Math.round(length_m ?? 0)]);

describe("the two colours of a layer whose name tells no network", () => {
  it("are two questions, each with its own answer", () => {
    const drawn = [pipe(BLUE, 600, 2), pipe(RED, 640)];
    expect(asked(...drawn)).toEqual([[`oc:L1|${BLUE}`], [`oc:L1|${RED}`]]);
    expect(metres(drawn, { [`oc:L1|${BLUE}`]: "EF" })).toEqual([["EF", 10]]);
    expect(metres(drawn, { [`oc:L1|${BLUE}`]: "EF", [`oc:L1|${RED}`]: "ECS" })).toEqual([["EF", 10], ["ECS", 5]]);
  });

  it("are the same two on every sheet of an office, whichever draws more", () => {
    const office = officeQuestions([[pipe(BLUE, 600, 2), pipe(RED, 640)], [pipe(BLUE, 600), pipe(RED, 640, 2)]].map((drawn, page) => ({ page: page + 1, ...planOf(drawn) })));
    expect(office.questions.map(({ convention, sheets }) => [convention, sheets.map(({ ids }) => ids)]).sort()).toEqual([
      [`calque:PLOMBERIE ${BLUE}`, [[`oc:L1|${BLUE}`], [`oc:L1|${BLUE}`]]], [`calque:PLOMBERIE ${RED}`, [[`oc:L1|${RED}`], [`oc:L1|${RED}`]]]]);
  });

  it("are asked once for a file whose other sheets draw one of them alone, or a shade of it", () => {
    const plans = [[pipe(BLUE, 600, 2), pipe(RED, 640)], [pipe(BLUE, 600)], [pipe("#990000", 600)]].map((drawn, page) => {
      const prepared = prepareVectorPage(sheet([walls, ...drawn]), options());
      return { page: page + 1, ...reviewPlan(prepared.withoutMember()), pens: prepared.model.groups };
    });
    expect(officeQuestions(plans).questions.map(({ convention, sheets }) => [convention, sheets.map(({ page, ids }) => [page, ids])]).sort()).toEqual([
      [`calque:PLOMBERIE ${BLUE}`, [[1, [`oc:L1|${BLUE}`]], [2, ["oc:L1"]]]], [`calque:PLOMBERIE ${RED}`, [[1, [`oc:L1|${RED}`]], [3, ["oc:L1"]]]]]);
  });

  it("stay one group where the layer has an answer, from a member or from the card of the sheet", () => {
    const drawn = [pipe(BLUE, 600, 2), pipe(RED, 640)];
    expect(metres(drawn, { "oc:L1": "EU" })).toEqual([["EU", 15]]);
    expect(planOf(drawn, { "oc:L1": "EU" }).questions.map(({ ids }) => ids)).toEqual([["oc:L1"]]);
    expect(prepareVectorPage(sheet([walls, ...drawn]), { ...options(), card: new Map([["oc:L1", "EU"]]) }).model.groups.map(({ id }) => id)).toContain("oc:L1");
    // What a member says of a colour goes before what a card said of the layer.
    expect(prepareVectorPage(sheet([walls, ...drawn]), { ...options({ [`oc:L1|${RED}`]: "ECS" }), card: new Map([["oc:L1", "EU"]]) }).model.groups.map(({ id }) => id)).toContain(`oc:L1|${RED}`);
    const preview = previewUserCorrespondence(sheet([walls, ...drawn]), { kept: new Map([["oc:L1", "EU"]]), network: "EU", target: { groupId: "oc:L1" }, calibration: options().calibration });
    expect(preview).toMatchObject({ kind: "preview", pen: { group_id: "oc:L1", colors: [BLUE, RED] } });
  });

  it("keep the answer of the layer for the colour that has none of its own", () => {
    const drawn = [pipe(BLUE, 600, 2), pipe(RED, 640)], said = { "oc:L1": "EU", [`oc:L1|${RED}`]: "ECS" } as const;
    expect(metres(drawn, said)).toEqual([["EU", 10], ["ECS", 5]]);
    const prepared = prepareVectorPage(sheet([walls, ...drawn]), options(said));
    expect(readQuestions(prepared.withoutMember(), prepared.reading.groups, new Map(Object.entries(said)))!.list.counted).toEqual(said);
  });

  it("take each the shades of their own colour", () => {
    const shade: Drawn = { ...pipe("#990000", 680), lines: [[100, 680, 180, 680]] };
    expect(metres([pipe(BLUE, 600, 3), pipe(RED, 640), shade], { [`oc:L1|${BLUE}`]: "EF", [`oc:L1|${RED}`]: "ECS" })).toEqual([["EF", 15], ["ECS", 6]]);
  });

  it("leave its own question to a sheet that draws the layer in more colours, whatever greys come first", () => {
    const greys = ["#808080", "#606060", "#a0a0a0"].map((color, row): Drawn => ({ ...pipe(color, 500 + 10 * row), lines: [[100, 500 + 10 * row, 160, 500 + 10 * row]] }));
    const plans = [[pipe(BLUE, 600, 2), pipe(RED, 640)], [...greys, pipe(BLUE, 600, 2), pipe(RED, 640), pipe("#00a000", 680)]].map((drawn, page) => {
      const prepared = prepareVectorPage(sheet([walls, ...drawn]), options()), { list } = readQuestions(prepared.withoutMember(), prepared.reading.groups)!;
      return { page: page + 1, questions: list.questions, aside: list.aside, pens: list.pens };
    });
    expect(officeQuestions(plans).questions.map(({ convention, sheets }) => [convention, sheets.map(({ page }) => page)]).sort()).toEqual([
      [`calque:PLOMBERIE ${BLUE}`, [1]], [`calque:PLOMBERIE ${RED}`, [1]], ["calque:PLOMBERIE", [2]]]);
  });

  it("are both asked, however little each draws, where the layer alone would be", () => {
    // A thousandth of this sheet is some 900 pt, half a hundredth of its pipe some 1 100 pt of a pen without a sign.
    const main: Drawn = { color: "#00a000", width: 1, layer: "TUYAUTERIE", lines: Array.from({ length: 50 }, (_, k) => [20, 570 + 0.8 * k, 1160, 570 + 0.8 * k]) };
    const small = (color: string, y: number, length: number): Drawn => ({ color, width: 1, layer: "PLOMBERIE", lines: [[100, y, 100 + length, y]] });
    const both = (length: number) => asked({ ...HEAVY, layer: "ARCHI" }, main, small(BLUE, 700, length), small(RED, 740, length)).slice(1);
    expect(both(700)).toEqual([["oc:L3"]]);
    expect(both(1_000)).toEqual([[`oc:L3|${BLUE}`], [`oc:L3|${RED}`]]);
  });

  it("stay two where a view of the sheet is left out", () => {
    // Red draws most on the whole sheet, blue in the view that is kept: each keeps its name.
    const reference = { from: { x: 60, y: 90 }, to: { x: 260, y: 90 }, metres: (200 * 50 * 0.0254) / 72 };
    const zones: ZoneSheet = { page: 1, width: 1190.55, height: 841.89, zones: [{ bounds: { x0: 40, y0: 40, x1: 1100, y1: 550 }, ratio: 50, include: true, reference },
      { bounds: { x0: 40, y0: 600, x1: 1100, y1: 800 }, ratio: 20, include: false }] };
    expect(planOf([pipe(BLUE, 440, 2), pipe(RED, 480), pipe(RED, 700, 3)], {}, zones).questions.map(({ ids }) => ids)).toEqual([[`oc:L1|${BLUE}`], [`oc:L1|${RED}`]]);
    // Told apart by what the whole sheet draws, they weigh together what the layer does in this view.
    const background: Drawn = { ...walls, lines: Array.from({ length: 700 }, (_, row) => [60, 50 + 0.7 * row, 1090, 50 + 0.7 * row]) };
    const small = (color: string, y: number, length: number): Drawn => ({ ...pipe(color, y), lines: [[100, y, 100 + length, y]] });
    expect(planOf([background, small(BLUE, 300, 600), small(RED, 340, 500), pipe(BLUE, 640, 3), pipe(RED, 700, 3)], {}, zones).questions.map(({ ids }) => ids)).toEqual([[`oc:L1|${BLUE}`], [`oc:L1|${RED}`]]);
  });

  it.each<[string, readonly Drawn[]]>([
    ["three colours", [pipe(BLUE, 600), pipe(RED, 640), pipe("#00a000", 680)]],
    ["a colour and its shade", [pipe(BLUE, 600), pipe("#000099", 640)]],
    ["a colour and one of the same name", [pipe("#a04000", 600), pipe("#ff8000", 640)]],
    ["a colour and a grey", [pipe(BLUE, 600), pipe("#606060", 640)]],
    ["a colour and a pale tint", [pipe(BLUE, 600), pipe("#fff2b8", 640)]],
    ["a colour and a small mark in another", [pipe(BLUE, 600), { ...pipe(RED, 640), lines: [[100, 640, 140, 640]] }]],
  ])("are one question for %s", (_, drawn) => {
    expect(asked(...drawn)).toEqual([["oc:L1"]]);
  });

  it("are not asked where the name of the layer tells their network", () => {
    const drawn = [pipe("#803000", 600, 1, "EU"), pipe("#ff40a0", 640, 1, "EU")];
    expect(asked(...drawn)).toEqual([]);
    expect(metres(drawn)).toEqual([["EU", 10]]);
  });

  it("does not take from a colour what its labels say", () => {
    const labels = [150, 250, 350].map((x) => written("EF Ø32", x, 596));
    expect(metres([pipe(BLUE, 600, 2), pipe("#00a080", 640)], {}, labels)).toEqual(metres([pipe(BLUE, 600, 2)], {}, labels));
  });
});
