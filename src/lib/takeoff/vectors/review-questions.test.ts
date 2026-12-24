import { describe, expect, it } from "vitest";

import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import type { ZoneSheet } from "@/lib/takeoff/sheet-zones";
import { prepareVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { offeredNetworks, officeQuestions, reviewPlan, signSentences, type PipeSign, type ReviewAnswer } from "@/lib/takeoff/vectors/review-questions";
import { across, penId as id, PIPE, sheet, WALLS, written, type Drawn, type Line } from "@/lib/takeoff/vectors/review-questions.test-utils";

// What a member is asked of a sheet: every sheet, layer, colour and text below is fictional.

/** What the sheet asks, read again with what a member said of its groups. */
const planOf = (drawings: readonly Drawn[], texts: readonly VectorText[] = [], said: Readonly<Record<string, ReviewAnswer>> = {}, zones?: ZoneSheet) =>
  reviewPlan(prepareVectorPage(sheet(drawings, texts), { sheet: zones, correspondences: new Map(Object.entries(said)), correspondenceSource: "user" }).withoutMember());
const asked = ({ questions, aside }: ReturnType<typeof planOf>) => ({ questions, aside });
describe("the questions of a sheet", () => {
  it("asks the pipe and tells the walls set aside, with why", () => {
    const { questions, aside } = planOf([WALLS, PIPE]);
    expect(questions.map(({ ids }) => ids)).toEqual([[id("#c000c0")]]);
    expect(aside).toEqual([{ id: id("#808080"), convention: "stylo:#808080|0.5|", reason: "gris ou noir, sans étiquette sûre", length_pt: 36_000, answerable: true }]);
  });

  it("asks a long straight pen before more ink drawn in small strokes", () => {
    const symbols: Drawn = { color: "#00a040", lines: [...across(1, 500, 120), ...Array.from({ length: 300 }, (_, k): Line => [60 + 3 * k, 400 + 13 * (k % 7), 65 + 3 * k, 405 + 13 * (k % 7)])] };
    const { questions } = planOf([symbols, PIPE]);
    expect(questions.map(({ ids }) => ids[0])).toEqual([id("#c000c0"), id("#00a040")]);
    expect(questions[0].length_pt).toBeLessThan(questions[1].length_pt);
  });

  it("asks a grey pen carrying the pipes' labels, and offers the network they name", () => {
    const labels = [0, 1, 2].map((k) => written("EU Ø100", 150 + 200 * k, 597));
    const { questions } = planOf([WALLS, { color: "#404040", width: 1, lines: [[100, 600, 800, 600]] }, PIPE], labels);
    expect(questions.find(({ ids }) => ids[0] === id("#404040", 1))?.proposal)
      .toEqual({ network: "EU", evidence: [{ kind: "labels", network: "EU", count: 3 }], choices: ["EU"] });
  });

  it("counts once a label that both lies along the pipe and points at it", () => {
    const pointed = [0, 1, 2].map((k) => written("EU Ø50", 150 + 200 * k, 597)), arrows: Drawn = { color: "#000000", width: 0.25, lines: [0, 1, 2].map((k): Line => [148 + 200 * k, 593, 148 + 200 * k, 600]) };
    expect(planOf([WALLS, PIPE, arrows], pointed).questions.find(({ ids }) => ids[0] === id("#c000c0"))?.proposal?.evidence).toEqual([{ kind: "labels", network: "EU", count: 3 }]);
  });

  it("asks the black pens of a sheet drawn in black only", () => {
    const { questions, aside } = planOf([{ color: "#000000", lines: across(6, 100) }, { color: "#000000", width: 1, lines: [[100, 600, 900, 600]] }]);
    expect(questions).toHaveLength(2);
    expect(aside).toEqual([]);
  });

  it("proves no network by a usual colour, and only offers it first", () => {
    expect(planOf([WALLS, { ...PIPE, color: "#0060ff" }]).questions[0].proposal).toEqual({ network: null, evidence: [], choices: ["EF"] });
  });

  it("proves no network when the labels and the layer disagree", () => {
    const labels = [0, 1, 2].map((k) => written("EF Ø20", 150 + 200 * k, 597));
    const { questions } = planOf([{ ...WALLS, layer: "LOT_MURS" }, { ...PIPE, color: "#a05000", layer: "LOT_EAUX USEES condensats" }], labels);
    expect(questions).toHaveLength(1);
    expect(questions[0].proposal).toMatchObject({ network: null });
    expect(questions[0].proposal?.choices).toContain("EF");
  });

  it("reads what a layer says beyond the network it names", () => {
    const layer = (name: string, y: number): Drawn => ({ color: "#a05000", layer: name, lines: [[100, y, 700, y]] });
    const { questions, aside } = planOf([layer("LOT_Regards eaux diverses", 500), layer("LOT_Eaux diverses en dalle", 600), layer("LOT_Dalle", 700)]);
    expect(questions.map(({ ids }) => ids)).toEqual([["oc:L1"]]);
    expect(aside.map((pen) => pen.id)).toEqual(["oc:L0", "oc:L2"]);
  });

  it("asks one question for a layer copied by floor, and none for the architect's", () => {
    const pipe = (floor: string, y: number): Drawn => ({ color: "#a05000", layer: `RESEAUX ${floor}|LOT-Tuyaux gravitaires`, lines: [[100, y, 700, y]] });
    const { questions, aside } = planOf([{ ...WALLS, layer: "PLAN R+1|ARCHI calepinage" }, pipe("R+1", 600), pipe("R+2", 700)]);
    expect(questions.map(({ ids }) => ids)).toEqual([["oc:L1", "oc:L2"]]);
    expect(aside.map(({ reason }) => reason)).toEqual(["calque « PLAN R+1|ARCHI calepinage » : pas du tuyau"]);
  });

  it("does not mix two widths of one colour", () => {
    expect(planOf([WALLS, PIPE, { ...PIPE, width: 2, lines: [[100, 780, 700, 780]] }]).questions.map(({ ids }) => ids)).toEqual([[id("#c000c0")], [id("#c000c0", 2)]]);
  });
});

describe("the questions of a sheet once a member has answered", () => {
  const black: Drawn[] = [{ color: "#000000", lines: across(30, 60) }, { color: "#000000", width: 0.2, lines: across(20, 400) }, WALLS];
  const frame: Drawn = { color: "#0060ff", width: 1, lines: [[30, 30, 1160, 30], [1160, 30, 1160, 810], [1160, 810, 30, 810], [30, 810, 30, 30]] };

  it.each(["autre", "EF"] as const)("does not turn the background into questions once its only colour is « %s »", (answer) => {
    const before = planOf([...black, frame]), after = planOf([...black, frame], [], { [id("#0060ff", 1)]: answer });
    expect(before.questions.map(({ ids }) => ids)).toEqual([[id("#0060ff", 1)]]);
    expect(asked(after)).toEqual(asked(before));
  });

  it("does not bring back the pens too small to ask once the long ones are answered", () => {
    const long = ["#c000c0", "#00a0a0", "#a0a000"], small = ["#a02020", "#20a020", "#2020a0"];
    const drawn: Drawn[] = [...long.map((color, k) => ({ color, lines: across(8, 100 * (k + 1)) })), ...small.map((color, k) => ({ color, width: 0.3, lines: [[100, 500 + 30 * k, 190, 500 + 30 * k]] as Line[] }))];
    const before = planOf(drawn);
    expect(before.questions).toHaveLength(3);
    expect(before.aside.map(({ id: pen, reason }) => [pen, reason])).toEqual(small.map((color) => [id(color, 0.3), "très peu de tuyau possible"]));
    expect(asked(planOf(drawn, [], Object.fromEntries(long.map((color, k) => [id(color), (["EF", "ECS", "autre"] as const)[k]]))))).toEqual(asked(before));
  });

  it("keeps every open pen, asked or set aside, with its strokes", () => {
    const drawn = [WALLS, PIPE, { color: "#00a040", lines: Array.from({ length: 80 }, (_, k): Line => [60 + 9 * k, 400, 63 + 9 * k, 403]) }, { color: "#a02020", width: 0.3, lines: [[100, 500, 140, 500]] as Line[] }];
    const { model } = prepareVectorPage(sheet(drawn)), { questions, aside, strokes } = planOf(drawn);
    const kept = [...questions.flatMap(({ ids }) => ids), ...aside.map((pen) => pen.id)];
    expect([...kept].sort()).toEqual(model.groups.map((group) => group.id).sort());
    expect([...strokes.keys()].sort()).toEqual([...kept].sort());
    expect(strokes.get(id("#c000c0"))).toHaveLength(2);
  });

  it("does not ask a pen whose labels name several networks, and says so", () => {
    const orange = "#ff8000", leader = (str: string, x: number, y: number, tip: readonly [number, number]) => ({ text: { ...written(str, x, y), height: 6 }, lines: [[x - 2, y + 1, x + 4.4 * str.length, y + 1], [x - 2, y + 1, ...tip]] as Line[] });
    const unlisted = leader("E-M. – multicouche DN 16 + calo", 190, 260, [280, 299]), waste = leader("EU - PVC DN 40", 190, 440, [280, 480]);
    const { questions, aside } = planOf([{ color: orange, lines: [[120, 299, 620, 299], [120, 301, 620, 301], [120, 480, 420, 480], [120, 700, 520, 700]] },
      { color: "#000000", width: 0.25, lines: [...unlisted.lines, ...waste.lines] }], [unlisted.text, waste.text]);
    expect(questions.flatMap(({ ids }) => ids)).not.toContain(id(orange));
    expect(aside.find((pen) => pen.id === id(orange))).toMatchObject({ reason: "ses étiquettes nomment plusieurs réseaux", answerable: false });
  });

  it("asks nothing of the views the preparation leaves out", () => {
    const detail: Drawn = { color: "#00a0a0", lines: across(20, 500, 300) }, reference = { from: { x: 60, y: 90 }, to: { x: 260, y: 90 }, metres: 200 * 100 * 0.0254 / 72 };
    const zones: ZoneSheet = { page: 1, width: 1190.55, height: 841.89, zones: [{ bounds: { x0: 40, y0: 40, x1: 1100, y1: 450 }, ratio: 100, include: true, reference },
      { bounds: { x0: 40, y0: 480, x1: 500, y1: 720 }, ratio: 20, include: false }] };
    const drawn = [{ ...WALLS, lines: across(30, 60) }, { ...PIPE, lines: [[100, 400, 700, 400]] as Line[] }, detail];
    expect(planOf(drawn).questions.flatMap(({ ids }) => ids)).toContain(id("#00a0a0"));
    const { questions, aside } = planOf(drawn, [], {}, zones);
    expect([...questions.flatMap(({ ids }) => ids), ...aside.map((pen) => pen.id)].sort()).toEqual([id("#808080"), id("#c000c0")]);
  });
});

describe("the questions of a file", () => {
  /** One sheet per label, its magenta pipe a little further on each. */
  const sheets = (labels: readonly string[], step = 10) => labels.map((label, index) => ({
    page: index + 1, ...planOf([WALLS, { color: "#404040", width: 1, lines: [[100, 600, 800, 600]] },
      { ...PIPE, lines: [[100, 700, 700 + step * index, 700]] }], label ? [0, 1, 2].map((k) => written(label, 150 + 200 * k, 597)) : []),
  }));
  const GREY_ASIDE = "gris ou noir, sans étiquette sûre";

  it("asks once for a pen drawn on every sheet, and keeps the answer sheet by sheet", () => {
    const { questions, aside } = officeQuestions(sheets(["", "", ""]));
    expect(questions).toHaveLength(1);
    expect(aside.map(({ reason, sheets: on }) => [reason, on.map(({ page }) => page)])).toEqual([[GREY_ASIDE, [1, 2, 3]], [GREY_ASIDE, [1, 2, 3]]]);
    expect(questions[0].sheets).toEqual([1, 2, 3].map((page) => ({ page, ids: [id("#c000c0")] })));
  });

  it("asks twice when the labels of two sheets prove two networks", () => {
    const pens = officeQuestions(sheets(["EU Ø100", "EP Ø100"])).questions.filter(({ convention }) => convention.includes("#404040"));
    expect(pens.map(({ proposal, sheets: on }) => [proposal?.network, on.map(({ page }) => page)])).toEqual([["EU", [1]], ["EP", [2]]]);
  });

  it("gives the answer of a pen to the sheets that draw too little of it to ask", () => {
    const wide: Drawn = { color: "#00a0a0", lines: across(40, 60) }, stub: Drawn = { ...PIPE, lines: [[100, 700, 180, 700]] };
    const files = [[WALLS, PIPE], [wide, stub]].map((drawn, index) => ({ page: index + 1, ...planOf(drawn) }));
    expect(files[1].aside).toMatchObject([{ id: id("#c000c0"), reason: "très peu de tuyau possible" }]);
    const { questions, aside } = officeQuestions(files);
    expect(questions.find(({ convention }) => convention.includes("#c000c0"))?.sheets.map(({ page }) => page)).toEqual([1, 2]);
    expect(aside.map(({ convention }) => convention)).toEqual(["stylo:#808080|0.5|"]);
  });

  it("gives it to the sheets that draw less than a thousandth of their strokes with it too", () => {
    const dense: Drawn = { ...WALLS, lines: across(90, 80) }, crumb: Drawn = { ...PIPE, lines: [[100, 700, 120, 700]] };
    const files = [[WALLS, PIPE], [dense, crumb]].map((drawn, index) => ({ page: index + 1, ...planOf(drawn) }));
    expect(files[1].aside.find(({ id: pen }) => pen === id("#c000c0"))?.reason).toBe("moins d’un millième des traits de la feuille");
    const { questions, aside } = officeQuestions(files);
    expect(questions.find(({ convention }) => convention.includes("#c000c0"))?.sheets.map(({ page }) => page)).toEqual([1, 2]);
    expect(aside.map(({ convention }) => convention)).toEqual(["stylo:#808080|0.5|"]);
  });
});

describe("what several sheets draw the same", () => {
  /** This many floors drawn alike, their walls and these pens. */
  const floors = (pens: readonly Drawn[], texts: readonly VectorText[] = [], count = 3, walls = WALLS) => officeQuestions(Array.from({ length: count }, (_, floor) => ({ page: floor + 1, ...planOf([walls, ...pens], texts) })));
  const asked = ({ questions }: ReturnType<typeof floors>) => questions.map(({ convention, sheets: on }) => [convention.split("|")[0], on.map(({ page }) => page)]);
  const titles = ({ aside }: ReturnType<typeof floors>) => aside.filter(({ reason }) => reason === "même dessin sur plusieurs feuilles : cadre ou cartouche").map(({ convention, sheets: on }) => [convention.split("|")[0], on.length]);
  const box = (x0: number, y0: number, x1: number, y1: number): Line[] => [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]];
  const FRAME = box(28, 28, 1162, 814), BLUE = "#0060ff";
  /** The walls of a building drawn up to the edges of its sheet. */
  const FULL: Drawn = { color: "#808080", lines: [...box(12, 12, 1178, 830), ...across(20, 200)] };

  it.each<[string, readonly Drawn[], readonly VectorText[]]>([
    ["without a label", [PIPE], []],
    ["with one label on each", [PIPE], [written("EF Ø26", 300, 597)]],
    ["with the colour of two networks in the legend", [{ ...PIPE, lines: [...PIPE.lines, [950, 700, 990, 700], [950, 720, 990, 720]] }],
      [written("LEGENDE", 950, 680), written("Eau froide", 1000, 703), written("Eau chaude sanitaire", 1000, 723)]],
    // A riser on the right of the building, a pipe along the façade: near an edge, but following none.
    ["on the right of the building", [{ ...PIPE, lines: [[840, 200, 1080, 200], [1080, 200, 1080, 560]] }], []],
    ["low on the sheet", [{ ...PIPE, lines: [[200, 700, 900, 700], [900, 600, 900, 700]] }], []],
  ])("is asked once for the pipes of identical floors, %s", (_name, pens, texts) => {
    const read = floors(pens, texts);
    expect(asked(read)).toEqual([["stylo:#c000c0", [1, 2, 3]]]);
    expect(titles(read)).toEqual([]);
  });

  it.each<[string, readonly Line[]]>([
    ["a loop along the walls", box(58, 48, 1132, 792)],
    ["a collector along the lower wall", [[60, 800, 1100, 800]]],
    ["the same with its branches", [[60, 800, 1100, 800], ...[100, 300, 500, 700].map((x): Line => [x, 800, x, 500])]],
    ["a riser along the right wall, its branches in the right third", [[1140, 60, 1140, 780], [1140, 200, 900, 200], [1140, 500, 860, 500]]],
    ["the drains around the building", [[40, 40, 40, 800], [40, 800, 1150, 800]]],
    ["two pipes along the upper wall", [[30, 30, 1160, 30], [30, 58, 1160, 58]]],
    ["the pipes of a plant room in the bottom right corner", [[850, 640, 1110, 640], [1110, 640, 1110, 780], [900, 640, 900, 700]]],
    ["a second building's in that corner", [[840, 600, 1130, 600], [1130, 600, 1130, 800], [840, 600, 840, 700]]],
    ["the frame's own pen, down the right of the plan", [...FRAME, [820, 200, 1000, 200], [1000, 200, 1000, 600]]],
    ["the frame's own pen, low on the plan", [...FRAME, [250, 620, 900, 620], [900, 580, 900, 700]]],
  ])("is asked where the plan fills its sheet: %s", (_name, lines) => {
    const read = floors([{ ...PIPE, lines }], [], 3, FULL);
    expect(asked(read)).toEqual([["stylo:#c000c0", [1, 2, 3]]]);
    expect(titles(read)).toEqual([]);
  });

  it.each<[string, readonly Line[]]>([
    ["a coloured frame", FRAME],
    ["a frame and its title block", [...FRAME, ...box(850, 640, 1162, 814), [850, 700, 1162, 700], [1000, 700, 1000, 814]]],
    ["a title block down the right side", [...box(880, 28, 1162, 814), [880, 300, 1162, 300], [880, 560, 1162, 560]]],
    ["a title block along the bottom", [...box(28, 700, 1162, 814), [400, 700, 400, 814], [780, 700, 780, 814]]],
    ["a small title block in the bottom right corner", [...box(900, 690, 1162, 814), [900, 740, 1162, 740]]],
  ])("is set aside when it is %s, on three sheets", (_name, lines) => {
    const read = floors([PIPE, { color: BLUE, width: 1, lines }]);
    expect(asked(read)).toEqual([["stylo:#c000c0", [1, 2, 3]]]);
    expect(titles(read)).toEqual([["stylo:#0060ff", 3]]);
    // Two sheets prove no title block.
    expect(asked(floors([PIPE, { color: BLUE, width: 1, lines }], [], 2)).map(([pen]) => pen)).toContain("stylo:#0060ff");
  });

  it("says that the other sheets keep the same pen for their frame, where one draws with it in the plan", () => {
    const frame: Drawn = { color: BLUE, width: 1, lines: FRAME }, plans = [frame, frame, frame, { ...frame, lines: [...FRAME, [300, 500, 720, 500] as Line] }];
    const read = officeQuestions(plans.map((pen, at) => ({ page: at + 1, ...planOf([WALLS, pen]) })));
    expect([asked(read), titles(read)]).toEqual([[["stylo:#0060ff", [4]]], [["stylo:#0060ff", 3]]]);
    expect(read.questions[0].framed).toBe(3);
    expect(floors([PIPE]).questions[0].framed).toBe(0);
  });

  it("is asked when the pen of the frame draws in the plan too, or when one thing says it is a pipe", () => {
    const frame: Drawn = { color: BLUE, width: 1, lines: FRAME }, blue = (read: ReturnType<typeof floors>) => asked(read).filter(([pen]) => pen === "stylo:#0060ff").map(([, on]) => on);
    expect(blue(floors([{ ...frame, lines: [...FRAME, [300, 500, 420, 500]] }]))).toEqual([[1, 2, 3]]);
    // A label along it.
    expect(blue(floors([frame], [written("EF Ø26", 500, 811)]))).toEqual([[1, 2, 3]]);
    // The legend gives its colour to two networks.
    const legend = [written("LEGENDE", 950, 680), written("Eau froide", 1000, 703), written("Eau chaude sanitaire", 1000, 723)];
    expect(blue(floors([{ ...frame, lines: [...FRAME, [950, 700, 990, 700], [950, 720, 990, 720]] }], legend))).toEqual([[1, 2, 3]]);
  });
});

describe("what the plan says of a question", () => {
  const sign = (kind: PipeSign["kind"], network: PipeSign["network"] = null, count = 0, pages = [1]) => ({ kind, network, count, pages });
  const words = (signs: Parameters<typeof signSentences>[0]) => signSentences(signs).map(({ text }) => text);

  it("adds up the labels of the sheets, in one sentence", () => {
    const labelled = (count: number, step: number) => planOf([WALLS, { color: "#404040", width: 1, lines: [[100, 600, 900, 600]] }, { ...PIPE, lines: [[100, 700, 700 + step, 700]] }],
      Array.from({ length: count }, (_, k) => written("EU Ø100", 150 + 110 * k, 597)));
    const { questions } = officeQuestions([labelled(3, 0), labelled(5, 10), labelled(2, 20)].map((plan, at) => ({ page: at + 1, ...plan })));
    expect(signSentences(questions.find(({ convention }) => convention.includes("#404040"))!.proposal!.evidence)).toEqual([{ text: "10 étiquettes EU le long de ces traits", pages: [1, 2, 3] }]);
  });

  it("knows which sheets say it", () => {
    const labels = [0, 1, 2].map((k) => written("EU Ø100", 150 + 110 * k, 597)), plan = (texts: readonly VectorText[], step: number) => planOf([WALLS, { ...PIPE, lines: [...PIPE.lines, [100, 700, 200 + step, 700]] }], texts);
    const { questions } = officeQuestions([plan([], 0), plan(labels, 10), plan([], 20)].map((read, at) => ({ page: at + 1, ...read })));
    expect(questions.map(({ sheets: on, proposal }) => [on.length, signSentences(proposal!.evidence)])).toEqual([[3, [{ text: "3 étiquettes EU le long de ces traits", pages: [2] }]]]);
  });

  it("says a label alone, to check, without ranking the question higher nor proving its network", () => {
    const bare = planOf([WALLS, PIPE]).questions[0], one = planOf([WALLS, PIPE], [written("EV Ø100", 300, 597)]).questions[0];
    expect([one.probable_pt, one.proposal?.network]).toEqual([bare.probable_pt, null]);
    expect(one.proposal?.evidence).toEqual([{ kind: "few", network: "EV", count: 1 }]);
    const sheets = (texts: readonly VectorText[]) => officeQuestions([0, 1, 2].map((at) => ({ page: at + 1, ...planOf([WALLS, { ...PIPE, lines: [...PIPE.lines, [100, 700, 200 + 10 * at, 700]] }], at === 1 ? texts : []) }))).questions[0];
    expect(signSentences(sheets([written("EV Ø100", 300, 597)]).proposal!.evidence)).toEqual([{ text: "1 étiquette EV, à vérifier", pages: [2] }]);
    expect(signSentences(sheets([written("Ø100", 300, 597)]).proposal!.evidence)).toEqual([{ text: "1 étiquette de tuyau, à vérifier", pages: [2] }]);
  });

  it("says both networks of a colour the legend gives to two, and proves neither", () => {
    const [question] = planOf([WALLS, { ...PIPE, lines: [...PIPE.lines, [950, 700, 990, 700], [950, 720, 990, 720]] }],
      [written("LEGENDE", 950, 680), written("Eau froide", 1000, 703), written("Eau chaude sanitaire", 1000, 723)]).questions;
    expect(question).toMatchObject({ shared: true, proposal: { network: null, choices: ["ECS", "EF"] } });
    expect(words(question.proposal!.evidence.map((one) => ({ ...one, pages: [1] })))).toEqual(["Même couleur que EF et ECS dans la légende"]);
  });

  it("says two things at most, what names a network first, in the singular when there is one", () => {
    expect(words([sign("same", "EV"), sign("layer"), sign("legend", "EU"), sign("labels", "EU", 1)])).toEqual(["1 étiquette EU le long de ces traits", "Même couleur que EU dans la légende"]);
    expect(words([sign("same", "EV"), sign("labels", null, 4)])).toEqual(["4 étiquettes de tuyau le long de ces traits", "Même couleur que des traits EV déjà reconnus"]);
    expect(words([sign("tint", "EP"), sign("layer", "EF")])).toEqual(["Le nom du calque dit EF", "Couleur proche de celle de EP dans la légende"]);
    // The legend gives this colour to two networks: both are said, and there is room for what else the plan says.
    expect(words([sign("same", "EP"), sign("legend", "EV"), sign("legend", "EP")])).toEqual(["Même couleur que EV et EP dans la légende", "Même couleur que des traits EP déjà reconnus"]);
    // Few labels say less than anything else, and nothing where the others already name their network.
    expect(words([sign("few", "EV", 1), sign("few", "EU", 2), sign("same", "EV")])).toEqual(["Même couleur que des traits EV déjà reconnus", "2 étiquettes EU, à vérifier"]);
    expect(words([sign("few", "EU", 1), sign("labels", "EU", 5)])).toEqual(["5 étiquettes EU le long de ces traits"]);
    expect(words([])).toEqual([]);
  });
});

describe("the networks a question offers", () => {
  it.each([
    ["what the plan names, then what the document reads, the longest first", ["EV"], ["ECS", "EF", "EP"], ["EF", "ECS", "EV"]],
    ["the most common ones when the document reads none", ["GAZ"], [], ["EF", "ECS", "GAZ"]],
    ["the most common ones when nothing names the strokes", [], [], ["EF", "ECS", "EU"]],
    ["no network of air, and none twice", ["AN", "EU"], ["VMC", "EU", "EF"], ["EF", "ECS", "EU"]],
    ["the plan's own three before any other", ["HW", "CHW", "EFA", "EU"], ["EF"], ["EFA", "CHW", "HW"]],
  ] as const)("are three: %s", (_name, hinted, read, offered) => {
    expect(offeredNetworks(hinted, read)).toEqual(offered);
  });

  it("stand in the same order whichever one the plan proves", () => {
    const orders = (["EF", "ECS", "EU"] as const).map((proven) => offeredNetworks([proven], ["EU", "ECS", "EF"]));
    expect(new Set(orders.map(String))).toEqual(new Set(["EF,ECS,EU"]));
  });
});
