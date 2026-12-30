import { describe, expect, it } from "vitest";

import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { prepareVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { officeQuestions, reviewPlan, signSentences } from "@/lib/takeoff/vectors/review-questions";
import { across, HEAVY, penId as id, PIPE, sheet, WALLS, written, type Drawn, type Line } from "@/lib/takeoff/vectors/review-questions.test-utils";

// The pens a member is asked though they are grey, drawn little, printed as wide fills, or of the colour of what is already
// there, and what is set aside: every sheet, colour and text below is fictional.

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

describe("a layer whose words of air may be said of pipes", () => {
  const PIPES: Drawn = { color: "#0060c0", layer: "EF", lines: [[100, 200, 667, 200]] };
  const layered = (layer: string) => planOf([PIPES, { color: "#a05000", layer, lines: [[100, 400, 667, 400]] }]);
  it.each([["CVC_NEUF", null], ["CVC_CHAUFFAGE_REPRISE", "HW"], ["CVC_EAU GLACEE_REPRISE", "CHW"], ["CVC_TUYAUTERIE_NEUF", null], ["PLB_REPRISE", null], ["PLB_EAU FROIDE_REPRISE", "EF"], ["PLB_GAINE", null]])("asks about %s", (layer, network) => {
    expect(layered(layer).aside).toEqual([]);
    expect(layered(layer).questions).toMatchObject([{ proposal: { network } }]);
  });
  it.each(["GAINES", "CVC_GAINE_RETOUR", "PLB_SOUFFLAGE", "PLB_EXTRACTION"])("leaves the ducts of %s aside", (layer) => {
    expect(layered(layer)).toMatchObject({ questions: [], aside: [{ reason: `calque « ${layer} » : gaine d’air` }] });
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
      expect([id(BLUE), thick].map((pen) => reasonOf(plan, pen))).toEqual(Array(2).fill("dit par la légende"));
    }
  });

  it("is asked when it prints the size of a pipe to lay, and that pen only", () => {
    const plan = planOf(drawn, [...legend, written("EP Ø 315 PVC", 420, 511)]);
    expect(asked(plan)).toContain(id(BLUE));
    expect(reasonOf(plan, thick)).toBe("dit par la légende");
  });
});

describe("a colour printed as wide filled lines", () => {
  const BLUE = "#0000ff", RED = "#ff0000", GREEN = "#00a040", MAIN: Drawn = { ...PIPE, lines: [[60, 600, 1120, 600]] }, main = id("#c000c0"), small = "moins d’un millième des traits de la feuille";
  const wide = (color: string, width: number, lines: readonly Line[]): Drawn => ({ color, width, lines, body: true });
  /** A pipe with two elbows: three runs, under a thousandth of a heavy sheet. */
  const elbows = (x: number, y: number): Line[] => [[x, y, x + 90, y], [x + 90, y, x + 90, y + 60], [x + 90, y + 60, x + 180, y + 60]];
  const office = (...sheets: Array<readonly Drawn[]>) => officeQuestions(sheets.map((drawings, at) => ({ page: at + 1, ...planOf(drawings) })));
  /** The pens of each question of the file, sheet by sheet. */
  const pensOf = ({ questions }: ReturnType<typeof officeQuestions>) => questions.map(({ sheets }) => sheets.map(({ page, ids }) => [page, ...ids]));

  it("asks the small pipe drawn at its width on a heavy background, and nothing more", () => {
    const plan = planOf([HEAVY, MAIN, wide(BLUE, 3, elbows(100, 700))]);
    expect(asked(plan)).toEqual([main, id(BLUE, 3)]);
    expect(plan.aside.map((pen) => pen.id)).toEqual([id("#808080")]);
    expect(plan.strokes.get(id(BLUE, 3))).toHaveLength(3);
    // Drawn with a stroke, so little of a pen stays aside.
    expect(asked(planOf([HEAVY, MAIN, { color: BLUE, width: 3, lines: elbows(100, 700) }]))).toEqual([main]);
  });

  it("asks one question for the small widths of one colour, whose runs add up", () => {
    const [first, second, third] = elbows(100, 700);
    expect(pensOf(office([HEAVY, MAIN, wide(BLUE, 3, [first]), wide(BLUE, 4, [second]), wide(BLUE, 5, [third])], [HEAVY, MAIN, wide(BLUE, 6, elbows(100, 700))])))
      .toEqual([[[1, main], [2, main]], [[1, id(BLUE, 3), id(BLUE, 5), id(BLUE, 4)], [2, id(BLUE, 6)]]]);
  });

  it("leaves aside two marks, and lines too short to be runs", () => {
    for (const lines of [elbows(100, 700).slice(0, 2), Array.from({ length: 9 }, (_, k): Line => [100 + 30 * k, 700, 112 + 30 * k, 700])]) {
      const plan = planOf([HEAVY, MAIN, wide(BLUE, 3, lines)]);
      expect(asked(plan)).toEqual([main]);
      expect(reasonOf(plan, id(BLUE, 3))).toBe(small);
    }
  });

  it("leaves aside wide grey lines", () => {
    const plan = planOf([HEAVY, MAIN, wide("#606060", 3, elbows(100, 700))]);
    expect(asked(plan)).toEqual([main]);
    expect(reasonOf(plan, id("#606060", 3))).toBe(small);
  });

  it("asks once about a fire wall and once about arrows: only the member knows that they are no pipe", () => {
    const wall: Line[] = [[300, 640, 700, 640], [700, 640, 700, 800], [700, 800, 1000, 800]], arrows = Array.from({ length: 8 }, (_, k): Line => [120 + 60 * k, 720, 144 + 60 * k, 720]);
    const read = office([HEAVY, wide(BLUE, 3, across(3, 600, 500)), wide(RED, 4, wall.slice(0, 2)), wide(RED, 3, wall.slice(2)), wide(GREEN, 2, arrows)]);
    expect(pensOf(read)).toEqual([[[1, id(BLUE, 3)]], [[1, id(RED, 4), id(RED, 3)]], [[1, id(GREEN, 2)]]]);
    // Being wide is no sign shown to the member, and proves no network.
    expect(read.questions.flatMap(({ proposal }) => [proposal?.network ?? null, ...(proposal?.evidence ?? [])])).toEqual([null, null, null]);
  });

  describe("beside a pipe of the same colour", () => {
    const pipe: Line[] = [[100, 600, 700, 600], [700, 600, 700, 760], [100, 640, 500, 640]], wall: Line[] = [[300, 100, 700, 100], [700, 100, 700, 300], [700, 300, 1000, 300]];
    const labels = [150, 300, 450, 600].map((x) => written("ECS Ø26", x, 598)).concat([150, 300, 420].map((x) => written("ECS Ø26", x, 638)));
    const signs = ({ questions }: ReturnType<typeof officeQuestions>) => questions.map(({ sheets, proposal }) => [sheets[0].ids, proposal?.network ?? null, proposal?.evidence.length ?? 0]);
    const read = (drawings: readonly Drawn[], texts: readonly VectorText[] = []) => officeQuestions([{ page: 1, ...planOf(drawings, texts) }]);

    it("asks apart the hot water its labels name and the fire wall: one answer for both would count the wall", () => {
      expect(signs(read([WALLS, wide(RED, 2, pipe), wide(RED, 8, wall)], labels))).toEqual([[[id(RED, 2)], "ECS", 1], [[id(RED, 8)], null, 0]]);
      // Too small to be asked alone, the one its labels name still stands apart.
      const tight = (lines: readonly Line[]) => lines.map(([x0, y0, x1, y1]): Line => [x0 / 2, y0, x1 / 2, y1]);
      const close = [80, 130, 180, 230, 280].map((x) => written("ECS Ø26", x, 598));
      expect(signs(read([HEAVY, { ...PIPE, lines: [[60, 780, 1120, 780]] }, wide(RED, 2, tight(pipe)), wide(RED, 8, tight(wall))], close))).toEqual([[[id(RED, 2)], "ECS", 1], [[main], null, 0], [[id(RED, 8)], null, 0]]);
    });

    it("asks apart a small width one label names, from another network's and from those no label names", () => {
      const labelled = (...texts: readonly VectorText[]) => pensOf(read([HEAVY, MAIN, wide(RED, 2, elbows(100, 700)), wide(RED, 8, elbows(600, 700))], texts)).slice(1).map(([[, ...pens]]) => pens);
      const [thin, thick] = [id(RED, 2), id(RED, 8)], [first, second] = [(text: string) => written(text, 120, 698), (text: string) => written(text, 620, 698)];
      for (const texts of [[first("ECS Ø26"), second("EF Ø40")], [first("ECS Ø26")], [first("ECS Ø26"), written("EF Ø26", 220, 758)]]) expect(labelled(...texts)).toEqual([[thin], [thick]]);
      // A pipe changes size along its way: its labels name one network, or give sizes only.
      for (const texts of [[first("ECS Ø26"), second("ECS Ø40")], [first("Ø26")], []]) expect(labelled(...texts)).toEqual([[thin, thick]]);
    });

    it("keeps two widths apart whose labels change places from a sheet to another", () => {
      const plan = (page: number, first: string, second: string) => ({ page, ...planOf([HEAVY, MAIN, wide(RED, 2, elbows(100, 700)), wide(RED, 8, elbows(600, 700))], [written(first, 120, 698), written(second, 620, 698)]) });
      expect(pensOf(officeQuestions([plan(1, "ECS Ø26", "EF Ø40"), plan(2, "EF Ø26", "ECS Ø40")])).filter(([[, pen]]) => pen !== main)).toEqual([2, 8].map((width) => [[1, id(RED, width)], [2, id(RED, width)]]));
    });

    it("asks each width that draws enough to be asked alone, labelled or not", () => {
      expect(signs(read([WALLS, wide(RED, 2, pipe), wide(RED, 8, wall)]))).toEqual([[[id(RED, 2)], null, 0], [[id(RED, 8)], null, 0]]);
      expect(signs(read([HEAVY, wide(RED, 8, across(3, 100)), wide(RED, 2, elbows(100, 700))])).map(([ids]) => ids)).toEqual([[id(RED, 8)], [id(RED, 2)]]);
    });
  });

  // What the plan says is there already is never asked over again because it is printed wide.
  describe("that the plan says is there already", () => {
    const EXISTING = "EU EXISTANT", FLOOR = "EU BATIMENT EXISTANT", layered = (layer: string, y: number, lines = elbows(100, y)): Drawn => ({ ...wide(RED, 6, lines), layer });

    it("is set aside by the name of its layer, however much it draws, and asked once where that name is unclear", () => {
      for (const lines of [elbows(100, 700), across(4, 640)]) {
        const plan = planOf([HEAVY, MAIN, layered(EXISTING, 0, lines)]);
        expect(asked(plan)).toEqual([main]);
        expect(plan.aside.filter((pen) => pen.id === "oc:L0")).toMatchObject([{ reason: "dit par le calque", existing: ["EU"], answerable: true }]);
      }
      const { questions, aside } = office([HEAVY, MAIN, layered(FLOOR, 0, across(4, 640)), wide(RED, 6, elbows(100, 760))]);
      expect(questions.map(({ sheets, proposal }) => [sheets[0].ids, proposal?.evidence.map(({ kind }) => kind) ?? []])).toEqual([[["oc:L0"], ["status"]], [[main], []], [[id(RED, 6)], []]]);
      expect(aside.map(({ sheets }) => sheets[0].ids)).toEqual([[id("#808080")]]);
    });

    it("is set aside by the legend, on the sheet that has it, whatever its widths and the runs they add up to", () => {
      const legend = [written("Réseau EU existant", 88, 60), written("Eau froide", 88, 84)], samples: Drawn[] = [{ color: RED, width: 3, lines: [[40, 56, 80, 56]] }, { color: GREEN, lines: [[40, 80, 80, 80]] }];
      const drawn = [HEAVY, MAIN, wide(RED, 3, elbows(100, 700))], first = reviewPlan(prepareVectorPage(sheet([...drawn, ...samples], legend)).withoutMember());
      expect(asked(first)).toEqual([main]);
      expect(first.aside.filter((pen) => pen.id === id(RED, 3))).toMatchObject([{ reason: "dit par la légende", existing: ["EU"] }]);
      // Another sheet without that legend asks it: its answer leaves the first one as it is.
      const read = officeQuestions([{ page: 1, ...first }, { page: 2, ...planOf(drawn) }]);
      expect(pensOf(read)).toEqual([[[1, main], [2, main]], [[2, id(RED, 3)]]]);
      expect(read.aside.filter(({ existing }) => existing).map(({ sheets }) => sheets)).toEqual([[{ page: 1, ids: [id(RED, 3)] }]]);
    });

    it("keeps that reason over a model's word, and is told once", () => {
      const said = (layer: string) => reviewPlan(prepareVectorPage(sheet([WALLS, PIPE, layered(layer, 0, across(4, 640))]), { decisions: new Map([["oc:L0", { class: "fond", confidence: 0.9 }]]) }).withoutMember());
      expect(said(EXISTING).aside.filter((pen) => pen.id === "oc:L0").map(({ reason }) => reason)).toEqual(["dit par le calque"]);
      expect([asked(said(FLOOR)).includes("oc:L0"), reasonOf(said(FLOOR), "oc:L0")]).toEqual([true, undefined]);
    });
  });

  it("changes nothing of what is asked of the rest of the sheet", () => {
    const black: Drawn[] = [HEAVY, { ...MAIN, color: "#000000" }];
    const before = planOf(black);
    expect(asked(before)).toContain(id("#000000"));
    for (const lines of [elbows(100, 700), elbows(100, 700).slice(0, 2)]) expect(asked(planOf([...black, wide(BLUE, 3, lines)])).filter((pen) => pen !== id(BLUE, 3))).toEqual(asked(before));
  });

  it.each([110, 190])("still asks a thin pipe of %i pt beside long fire walls", (length) => {
    const walls = Array.from({ length: 10 }, (_, k): Line => [60, 60 + 30 * k, 1060, 60 + 30 * k]);
    expect(asked(planOf([WALLS, wide(RED, 6, walls), { color: GREEN, lines: [[100, 700, 100 + length, 700]] }]))).toEqual([id(RED, 6), id(GREEN)]);
  });

  it("asks it however much pipe the rest of the sheet may draw", () => {
    const pipes: Drawn = { color: "#c000c0", lines: HEAVY.lines };
    expect(asked(planOf([pipes, wide(BLUE, 3, elbows(100, 700).map(([x0, y0, x1, y1]): Line => [x0 / 2, y0, x1 / 2, y1]))]))).toEqual([main, id(BLUE, 3)]);
    // Enough to be open, too little beside so much to be asked: only its three runs keep it.
    const open = (body?: true): Drawn => ({ color: BLUE, width: 3, lines: across(3, 700, 300), ...(body && { body }) });
    expect(asked(planOf([pipes, open()]))).toEqual([main]);
    expect(asked(planOf([pipes, open(true)]))).toEqual([main, id(BLUE, 3)]);
  });

  it("is one question with the same pen on the other sheets, asked alone there, drawn with a stroke, or too short to be asked", () => {
    const filled = wide(BLUE, 3, across(3, 700)), short = wide(BLUE, 3, elbows(100, 700)), stub = { ...short, lines: short.lines.slice(0, 1) };
    const everywhere = (count: number, pen: string) => Array.from({ length: count }, (_, at) => [at + 1, pen]);
    expect(pensOf(office([WALLS, MAIN, filled], [WALLS, MAIN, { ...filled, body: undefined }], [HEAVY, MAIN, short], [HEAVY, MAIN, stub]))).toEqual([everywhere(4, main), everywhere(4, id(BLUE, 3))]);
    expect(pensOf(office([HEAVY, MAIN, short], [HEAVY, MAIN, { ...stub, body: undefined }]))).toEqual([everywhere(2, main), everywhere(2, id(BLUE, 3))]);
  });

  it("follows on its sheet the width another sheet asks alone, and keeps the other widths together", () => {
    expect(pensOf(office([HEAVY, MAIN, wide(BLUE, 3, elbows(100, 700)), wide(BLUE, 4, elbows(400, 700)), wide(BLUE, 5, elbows(700, 700))], [WALLS, wide(BLUE, 3, across(3, 700))])))
      .toEqual([[[1, id(BLUE, 3)], [2, id(BLUE, 3)]], [[1, main]], [[1, id(BLUE, 4), id(BLUE, 5)]]]);
  });

  it("sets aside the frame three sheets print so", () => {
    const frame = wide(BLUE, 3, [[30, 30, 1160, 30], [1160, 30, 1160, 810], [30, 810, 1160, 810], [30, 30, 30, 810]]), plan = (step: number): Drawn[] => [WALLS, frame, { ...PIPE, lines: [[100, 700, 700 + 10 * step, 700]] }];
    const { questions, aside } = office(plan(1), plan(2), plan(3));
    expect(questions.map(({ sheets }) => sheets[0].ids)).toEqual([[main]]);
    expect(aside.map(({ reason }) => reason)).toContain("même dessin sur plusieurs feuilles : cadre ou cartouche");
  });

  it("sets aside the logo three title blocks print, and asks the same strokes in the plan or on two sheets", () => {
    const bars = (x: number, y: number) => wide(BLUE, 5, [[x, y, x + 40, y], [x, y + 10, x + 30, y + 10], [x, y + 20, x + 20, y + 20]]);
    const file = (count: number, x: number, y: number) => office(...Array.from({ length: count }, (_, at): Drawn[] => [HEAVY, { ...PIPE, lines: [[60, 600, 1000 + 10 * at, 600]] }, bars(x, y)]));
    const title = ({ aside }: ReturnType<typeof office>) => aside.filter(({ reason }) => reason === "même dessin sur plusieurs feuilles : cadre ou cartouche").map(({ sheets }) => sheets.map(({ page, ids }) => [page, ...ids]));
    expect([pensOf(file(3, 1050, 780)).length, title(file(3, 1050, 780))]).toEqual([1, [[1, 2, 3].map((page) => [page, id(BLUE, 5)])]]);
    for (const read of [file(2, 1050, 780), file(3, 300, 780), file(3, 1050, 200)]) expect([pensOf(read).length, title(read)]).toEqual([2, []]);
    // Drawn in the plan of another sheet, or in the very colour of the pipes the sheet reads, it is more than a logo.
    const three = (more: readonly Drawn[] = []) => [1, 2, 3].map((page): Drawn[] => [HEAVY, { ...PIPE, lines: [[60, 600, 1000 + 10 * page, 600]] }, bars(1050, 780), ...more]);
    const longer = office(...three(), [WALLS, { ...PIPE, lines: [[60, 600, 1040, 600]] }, wide(BLUE, 5, across(4, 650))]), read = office(...three([{ color: BLUE, layer: "EF", lines: [[60, 560, 1000, 560]] }]));
    expect([pensOf(longer).find(([[, pen]]) => pen === id(BLUE, 5)), title(longer)]).toEqual([[1, 2, 3, 4].map((page) => [page, id(BLUE, 5)]), []]);
    expect([pensOf(read).find(([[, pen]]) => pen === id(BLUE, 5)), title(read)]).toEqual([[1, 2, 3].map((page) => [page, id(BLUE, 5)]), []]);
    // Enough to be open, asked only because it is wide.
    const beside = (x: number) => office(...[1, 2, 3].map((): Drawn[] => [{ color: "#c000c0", lines: HEAVY.lines }, wide(BLUE, 1, [780, 790, 800].map((y): Line => [x, y, x + 300, y]))]));
    expect([pensOf(beside(840)).length, title(beside(840)).length]).toEqual([1, 1]);
    expect([pensOf(beside(300)).length, title(beside(300)).length]).toEqual([2, 0]);
  });

  it("sets aside that logo in a shade of a legend colour too, unless a label lies along it", () => {
    const legend = [written("Eau froide", 88, 60), written("Eau chaude sanitaire", 88, 84)], label = written("EF Ø26", 1052, 778);
    const file = (count: number, x: number, texts: readonly VectorText[] = []) => officeQuestions(Array.from({ length: count }, (_, at) => ({ page: at + 1, ...planOf([HEAVY, { ...PIPE, lines: [[60, 600, 1000 + 10 * at, 600]] },
      { color: BLUE, lines: [[40, 56, 80, 56], [60, 640, 1120, 640]] }, { color: RED, lines: [[40, 80, 80, 80]] }, wide("#3a3aff", 5, [780, 790, 800].map((y, k): Line => [x, y, x + 40 - 10 * k, y]))], [...legend, ...texts]) })));
    const logo = (read: ReturnType<typeof officeQuestions>) => pensOf(read).flatMap((sheets) => (sheets[0][1] === id("#3a3aff", 5) ? [sheets.length] : []));
    expect(logo(file(3, 1050))).toEqual([]);
    expect(file(3, 1050).aside.filter(({ reason }) => reason === "même dessin sur plusieurs feuilles : cadre ou cartouche").map(({ sheets }) => sheets.length)).toEqual([3]);
    expect([file(2, 1050), file(3, 300), file(3, 1050, [label])].map(logo)).toEqual([[2], [3], [3]]);
  });
});

describe("what is set aside", () => {
  it("tells the pens a model said to be no pipe, which hold the sheet, and leaves the unsure ones asked", () => {
    const blue: Drawn = { color: "#0060ff", lines: [[60, 780, 1120, 780]] };
    const read = (confidence: number, answer: "fond" | "EU" = "fond", walls = WALLS) => reviewPlan(prepareVectorPage(sheet([walls, PIPE, blue]),
      { decisions: new Map([[id("#c000c0"), { class: answer, confidence }]]) }).withoutMember());
    expect(asked(read(0.9))).toEqual([id("#0060ff")]);
    expect(read(0.9).aside).toContainEqual({ id: id("#c000c0"), convention: "stylo:#c000c0|0.5|", reason: "l’IA a répondu : pas du tuyau", length_pt: 760, answerable: true });
    expect(asked(read(0.3))).toEqual([id("#0060ff"), id("#c000c0")]);
    expect(read(0.9, "EU").aside.map((pen) => pen.id)).toEqual([id("#808080")]);
    // Drawn too little to hold the sheet, it is not told.
    expect(read(0.9, "fond", HEAVY).aside.map((pen) => pen.id)).toEqual([id("#808080")]);
  });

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
