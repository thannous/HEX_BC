import { describe, expect, it } from "vitest";

import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { prepareVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { reviewPlan, signSentences } from "@/lib/takeoff/vectors/review-questions";
import { across, penId as id, PIPE, sheet, WALLS, written, type Drawn, type Line } from "@/lib/takeoff/vectors/review-questions.test-utils";

// The pens a member is asked though they are grey, drawn little, or of the colour of what is already there, and what is set
// aside: every sheet, colour and text below is fictional.

const planOf = (drawings: readonly Drawn[], texts: readonly VectorText[] = []) => reviewPlan(prepareVectorPage(sheet(drawings, texts)).withoutMember());

/** A line of dashes shorter than a straight run, that leaves a blank for each name: the axis of the names is `y`. */
function dashedAround(names: readonly VectorText[], y: number, from: number, to: number): Line[] {
  const free = (x: number) => names.every((name) => x + 8 < name.x - 2 || x > name.x + name.width + 2);
  return Array.from({ length: Math.floor((to - from) / 12) }, (_, k) => from + 12 * k).filter(free).map((x): Line => [x, y, x + 8, y]);
}
const reasonOf = (plan: ReturnType<typeof planOf>, pen: string) => plan.aside.find((one) => one.id === pen)?.reason;
const asked = (plan: ReturnType<typeof planOf>) => plan.questions.map(({ ids }) => ids[0]);

describe("a pen that carries one label", () => {
  const name = written("EU Ø200", 420, 603);

  it("asks the grey line that writes its network in its own gap, though a thin line runs nearer than its dashes", () => {
    const plan = planOf([WALLS, { color: "#c0c0c0", width: 0.1, lines: [[60, 604, 960, 604]] }, { color: "#606060", width: 1.5, lines: dashedAround([name], 600, 100, 800) }, PIPE], [name]);
    expect(asked(plan)).toContain(id("#606060", 1.5));
    expect(asked(plan)).not.toContain(id("#808080"));
  });

  it("says the network a line writes in its own gap, to check: one label proves nothing", () => {
    const { questions } = planOf([WALLS, { color: "#c0c0c0", width: 0.1, lines: [[60, 604, 960, 604]] }, { color: "#606060", width: 1.5, lines: dashedAround([name], 600, 100, 800) }, PIPE], [name]);
    const proposal = questions.find(({ ids }) => ids[0] === id("#606060", 1.5))?.proposal;
    expect([proposal?.network, proposal?.choices[0]]).toEqual([null, "EU"]);
    expect(signSentences((proposal?.evidence ?? []).map((sign) => ({ ...sign, pages: [1] })))).toEqual([{ text: "1 étiquette EU, à vérifier", pages: [1] }]);
  });

  it("asks a grey line that one label lies along", () => {
    expect(asked(planOf([WALLS, { color: "#606060", width: 1, lines: [[100, 600, 500, 600]] }, PIPE], [written("EU Ø200", 220, 603)]))).toContain(id("#606060", 1));
  });

  it("leaves aside the backdrop that some names lie along, and says so", () => {
    // The walls everywhere, and a pen drawn less, but longer than one name can speak for.
    const plan = planOf([WALLS, { color: "#505050", lines: across(3, 500) }, PIPE], [written("EU Ø200", 220, 62), written("EP", 520, 503)]);
    expect(asked(plan)).toEqual([id("#c000c0")]);
    expect([id("#808080"), id("#505050")].map((pen) => reasonOf(plan, pen))).toEqual(Array(2).fill("gris ou noir, sans plus d’étiquettes que le reste du plan"));
  });

  it("takes no hatch for the writer of a name printed over it", () => {
    // Its strokes stop on each side of the name, as the dashes of a pipe do, but others go on under it.
    const hatch = (...from: number[]): Drawn => ({ color: "#707070", width: 0.2, lines: [598, 600, 602].flatMap((y) => from.map((x): Line => [x, y, x + 8, y])) });
    const askedOf = (drawn: Drawn) => asked(planOf([WALLS, { color: "#c0c0c0", width: 0.1, lines: [[60, 604, 960, 604]] }, drawn, PIPE], [name]));
    expect(askedOf(hatch(388, 405, 456, 473))).toEqual([id("#c000c0"), id("#707070", 0.2)]);
    expect(askedOf(hatch(388, 405, 422, 439, 456, 473))).toEqual([id("#c000c0")]);
  });

  it("asks it however little it draws beside the rest", () => {
    const wide: Drawn = { color: "#c000c0", lines: [...across(30, 500), ...across(30, 502)] };
    expect(asked(planOf([wide, { color: "#606060", width: 1, lines: [[100, 800, 160, 800]] }], [written("EU Ø200", 110, 803)]))).toEqual([id("#c000c0"), id("#606060", 1)]);
  });
});

describe("a pen of the colour the legend gives to the pipes already there", () => {
  // The legend: « Réseau EP existant » in thick blue dashes, and another network. On the plan, the same blue draws those
  // dashes, and thin pairs of edges.
  const BLUE = "#4060ff", thick = `${id(BLUE, 3)}6,3@0`, legend = [written("Réseau EP existant", 88, 60), written("Eaux usées", 88, 84)];
  const drawn: Drawn[] = [{ color: BLUE, width: 3, dash: "6,3@0", lines: [[40, 56, 80, 56], [300, 700, 900, 700]] }, { color: "#ff8000", lines: [[40, 80, 80, 80]] },
    { color: BLUE, lines: [[300, 500, 900, 500], [300, 508, 900, 508]] }, PIPE];

  it("stays aside without a label, or with the labels of what is there", () => {
    for (const texts of [[], [written("EP", 420, 703)], [written("EP Ø 200 existant", 420, 511), written("EP Ø 200 à déposer", 620, 703)]]) {
      const plan = planOf(drawn, [...legend, ...texts]);
      expect(asked(plan)).toEqual([id("#c000c0")]);
      expect([id(BLUE), thick].map((pen) => reasonOf(plan, pen))).toEqual(Array(2).fill("la légende le dit existant ou à déposer"));
    }
  });

  it("is asked when it prints the size of a pipe to lay, and that pen only", () => {
    const plan = planOf(drawn, [...legend, written("EP Ø 315 PVC", 420, 511)]);
    expect(asked(plan)).toContain(id(BLUE));
    expect(reasonOf(plan, thick)).toBe("la légende le dit existant ou à déposer");
  });
});

describe("what is set aside", () => {
  it("tells the pens too small to be asked", () => {
    const plan = planOf([{ ...WALLS, lines: across(70, 60) }, PIPE, { color: "#00a040", lines: [[900, 780, 930, 780]] }]);
    expect(asked(plan)).toEqual([id("#c000c0")]);
    expect(plan.aside).toContainEqual({ id: id("#00a040"), convention: "stylo:#00a040|0.5|", answerable: true, reason: "moins d’un millième des traits de la feuille", length_pt: 30 });
  });

  it("leaves no pen without a network out of both lists", () => {
    const { model, reading } = prepareVectorPage(sheet([WALLS, PIPE, { color: "#00a040", lines: [[900, 780, 930, 780]] }, { color: "#606060", width: 1, lines: [[100, 800, 500, 800]] },
      { color: "#a05000", layer: "LOT_Dalle", lines: across(3, 700, 300) }, { color: "#0060c0", layer: "LOT_EF", lines: [[100, 560, 700, 560]] }], [written("EU Ø200", 220, 803)]));
    const { questions, aside } = reviewPlan({ model, reading }), told = [...questions.flatMap(({ ids }) => ids), ...aside.map((pen) => pen.id)];
    const open = model.groups.filter((group) => !group.hidden && !group.nearWhite && reading.groups[group.index].class === null);
    expect(open.length).toBeGreaterThan(3);
    expect(told.sort()).toEqual(open.map((group) => group.id).sort());
  });
});
