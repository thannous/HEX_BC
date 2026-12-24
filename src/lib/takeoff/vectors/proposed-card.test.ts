import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

import { prepareTakeoffItemPatch } from "@/lib/takeoff/item-patch-preparation";
import { createSupabaseFake, servedRows } from "@/lib/takeoff/metre-m3.test-utils";
import { proposePagePairs } from "@/lib/takeoff/page-replacement";
import { posteVectorReadings } from "@/lib/takeoff/poste-reading";
import { recomputeTakeoffRulesForVersion } from "@/lib/takeoff/rules/recompute-server";
import type { ZoneSheet } from "@/lib/takeoff/sheet-zones";
import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import type { DecisionsAnswer } from "@/lib/takeoff/vectors/classify";
import { extractVectorPage, type VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { EXTENTS_TO_CHECK, vectorItemsWithDoubts } from "@/lib/takeoff/vectors/items";
import { budgetVectorItems, vectorItemRecords, vectorPageRecord, type VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { prepareVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { readQuestions } from "@/lib/takeoff/vectors/question-sheet";
import { across, penId, PIPE, sheet, WALLS, written, type Drawn } from "@/lib/takeoff/vectors/review-questions.test-utils";
import type { VectorClass } from "@/lib/takeoff/vectors/vocabulary";
import { buildTakeoffVectorPersistence } from "@/lib/takeoff/vectors/worker-persistence-server";
import type { VectorPageOutcome } from "@/lib/takeoff/vectors/worker-server";

vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));

// What a card proposes for the pens a page leaves open (pipeline.ts withProposed), on invented sheets. Ways it could go wrong,
// written before the change:
// - another line, a question, a room, a doubt, a key or a choice of the sheet changes because a card is there;
// - a card overrules a layer, a label (of any ink), the legend, a model or a member, names a duct, a grey, a pale colour or a pipe that is not
//   to lay, wherever its label stands, or a pipe drawn at its width that its label names;
// - what the reader would hold under any name, or what another pen draws as well, is proposed;
// - the line says neither its size, nor who names it, nor how much of it is insulated;
// - one stroke is held twice, by two pens, and nothing says so;
// - it reaches a poste or a choice, changes what the rules say of another line, or escapes them once a person includes it;
// - it costs a page its own lines where a job is full, or passes a limit of the job;
// - the views of a sheet of two scales move, and a length takes the other scale;
// - a card that fails takes the reading with it.

const OPEN = penId(PIPE.color), PLAN = "00000000-0000-4000-8000-000000000001", NOWHERE = { level: null, zone: null, source: null };
const COLD: Drawn = { color: "#0000ff", layer: "PLB_EF", lines: [[100, 520, 700, 520]] };
const ROOM: Drawn = { color: "#404040", width: 1, layer: "ARCHI_MURS", lines: [[800, 500, 1000, 500], [1000, 500, 1000, 640], [1000, 640, 800, 640], [800, 640, 800, 500]] };
const TEXTS = [written("EF Cuivre Ø22 calorifugé", 300, 517), written("PVC Ø100 calorifugé", 300, 597), written("Local fictif 8,70 m²", 850, 560)];

type Card = Readonly<Record<string, NetworkCode>>;
type Answers = Readonly<Record<string, VectorClass>>;
type Given = { members?: Answers; model?: Readonly<Record<string, DecisionsAnswer>>; views?: ZoneSheet };
function read(page: VectorPageExtraction, card?: Card | ReadonlyMap<string, NetworkCode>, { members, model, views }: Given = {}) {
  const prepared = prepareVectorPage(page, { ...(views ? { sheet: views } : { calibration: { page: page.page, denominator: 50, source: "test" } }), clock: () => 0,
    ...(card && { card: card instanceof Map ? card : new Map(Object.entries(card)) }),
    ...(members && { correspondences: new Map(Object.entries(members)), correspondenceSource: "user" as const }) });
  const decisions = model && new Map(Object.entries(model)), reading = decisions ? prepared.withDecisions(decisions) : prepared.reading;
  return { reading, questions: readQuestions(prepared.withoutMember(decisions), reading.groups, undefined) };
}
type Read = ReturnType<typeof read>;
const outcome = ({ reading }: Read, location: VectorPageRecord["location"] = NOWHERE): VectorPageOutcome => ({ document: { kind: "plan_file", plan_file_id: PLAN }, fileName: "plan-fictif.pdf", page: 1,
  record: vectorPageRecord(reading, location), items: vectorItemRecords(reading, location), error: null, anchors: null } as never);
/** The rows a worker writes, its random ids aside. */
const rows = (page: Read) => JSON.parse(JSON.stringify(buildTakeoffVectorPersistence([outcome(page)], [], { arrivalPolicy: true }))
  .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "id")) as ReturnType<typeof buildTakeoffVectorPersistence>;
const isProposed = ({ reviewExtent }: { reviewExtent?: unknown }) => reviewExtent === "proposed";
const proposals = ({ reading }: Read) => (reading.networks?.totals ?? []).filter(isProposed).map(({ network, dn, length_pt }) => [network, dn, Math.round(length_pt)]);

/** Everything of a sheet but what its card proposes, from the reading to the rows, against the same sheet without a card. */
function expectTheRestUnchanged(withCard: Read, without: Read) {
  const { networks, ...reading } = withCard.reading;
  expect({ ...reading, networks: networks && { ...networks, runs: networks.runs.filter((run) => !isProposed(run)), totals: networks.totals.filter((total) => !isProposed(total)) } })
    .toEqual(without.reading);
  expect(withCard.questions).toEqual(without.questions);
  const known = vectorItemsWithDoubts(without.reading, "plan-fictif.pdf"), shown = vectorItemsWithDoubts(withCard.reading, "plan-fictif.pdf");
  expect({ items: shown.items.slice(0, known.items.length), doubts: shown.doubts.slice(0, known.doubts.length) }).toEqual(known);
  const before = outcome(without), after = outcome(withCard), own = before.items.length;
  expect(after.record).toEqual(before.record);
  expect(after.items.slice(0, own)).toEqual(before.items);
  expect(after.items.map(({ geometry }) => geometry.proposed ?? false)).toEqual(after.items.map((_, index) => index >= own));
  expect(posteVectorReadings([after], PLAN)).toEqual(posteVectorReadings([before], PLAN));
  const written = rows(withCard), base = rows(without);
  expect({ ...written, items: written.items.slice(0, own), geometries: written.geometries.slice(0, own) }).toEqual(base);
  for (const item of written.items.slice(own)) expect(item).toMatchObject({ is_excluded: true, metadata: { arrival_evidence: false, quantity_source: { exploitable: false } } });
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("what a card proposes for a pen left open", () => {
  it("adds one line for each size, last, and changes nothing else of the sheet", () => {
    vi.stubEnv("MERGEONE_TAKEOFF_RULES", "1");
    const page = sheet([WALLS, COLD, PIPE, ROOM], TEXTS), without = read(page), withCard = read(page, { [OPEN]: "EU" });
    // A line, its insulation and a room to compare with.
    expect(outcome(without).items.map(({ item }) => item.designation)).toEqual(["EF cuivre Ø 22", "EF calorifuge Ø 22", "Surface « Local fictif »"]);
    expectTheRestUnchanged(withCard, without);
    const { items } = outcome(withCard), line = items[3];
    expect(items.slice(3).map(({ item }) => item.designation)).toEqual(["EU PVC Ø 100 · Proposé par l’IA, à vérifier", "EU calorifuge Ø 100 · Proposé par l’IA, à vérifier"]);
    expect(line).toMatchObject({ doubts: ["CLASS_FROM_MODEL"], geometry: { network: "EU", dn: 100, groups: [OPEN], proposed: true },
      item: { quantity: 13.41, confidence: 0.5 } });
    expect(items[4]).toMatchObject({ geometry: { kind: "insulation", proposed: true }, item: { quantity: 13.41, confidence: 0.5 } });
    for (const { item } of items.slice(3)) expect(item.evidence).toContain("Réseau proposé par l’IA : vérifiez le réseau et que cette conduite est à poser.");
    expect(vectorItemsWithDoubts(withCard.reading, "plan-fictif.pdf").items.slice(3)).toMatchObject(items.slice(3).map(({ item: { designation, quantity, evidence } }) => ({ designation, quantity, evidence })));
    // No hand measure starts from it.
    expect(EXTENTS_TO_CHECK.some((extent) => line.item.designation.endsWith(extent))).toBe(true);
  });

  it("stays apart from the lines of the same network and size, whatever a member answered elsewhere", () => {
    const cold = { ...PIPE, lines: [[100, 700, 700, 700]] } satisfies Drawn, green: Drawn = { color: "#00a000", lines: across(1, 760, 500) };
    const page = sheet([WALLS, COLD, cold, green], [TEXTS[0], written("Cuivre Ø22", 300, 697)]), members = { [penId("#00a000")]: "ECS" } as const;
    const withCard = read(page, { [OPEN]: "EF" }, { members });
    expectTheRestUnchanged(withCard, read(page, undefined, { members }));
    expect(proposals(withCard)).toEqual([["EF", 22, 600]]);
  });

  it("proposes a pipe drawn by its two edges once, on its axis, and none that no size confirms", () => {
    const site = 72 / 25.4 / 50, y = (row: number) => 200 + 60 * row;
    const edges = (color: string, outer: number, row: number, length: number, layer?: string): Drawn => ({ color, width: 0.25, layer,
      lines: [-0.5, 0.5].map((side) => [100, y(row) + side * outer * site, 100 + length, y(row) + side * outer * site] as const) });
    // What the sheet needs to prove that it draws its pipes at their width.
    const pipes = [["EF", "#0000ff", 22, "Cuivre DN 22"], ["EF", "#0000ff", 28, "Cuivre DN 28"], ["EF", "#0000ff", 54, "Cuivre DN 54"], ["ECS", "#ff0000", 22, "Cuivre DN 22"],
      ["ECS", "#ff0000", 28, "Cuivre DN 28"], ["EU", "#ff8000", 110, "Fonte DN 100"]] as const;
    const drawn = [...pipes.map(([network, color, outer], row) => edges(color, outer, row, 500, `PLB_${network}`)), edges(PIPE.color, 28, 7, 600)];
    const texts = pipes.map(([network, , outer, size], row) => written(`${network} - ${size}`, 300, y(row) - 0.5 * outer * site - 3)), pen = penId(PIPE.color, 0.25);
    for (const [size, expected] of [[[written("Cuivre DN 28", 300, y(7) - 4)], [["EF", 28, 600]]], [[], []]] as const) {
      const page = sheet(drawn, [...texts, ...size]), withCard = read(page, { [pen]: "EF" });
      expectTheRestUnchanged(withCard, read(page));
      expect(proposals(withCard)).toEqual(expected);
    }
  });

  it("leaves alone the pipes drawn at their width that their labels name, whatever the card says", () => {
    const site = 72 / 25.4 / 50, y = (row: number) => 200 + 60 * row;
    const pipes = [["EF", "#0000ff", 22, "Cuivre DN 22"], ["EF", "#0000ff", 28, "Cuivre DN 28"], ["ECS", "#ff0000", 22, "Cuivre DN 22"], ["ECS", "#ff0000", 28, "Cuivre DN 28"], ["EU", "#ff8000", 110, "Fonte DN 100"]] as const;
    const page = sheet(pipes.map(([, color, outer], row) => ({ color, width: 0.25, lines: [-0.5, 0.5].map((side) => [100, y(row) + side * outer * site, 600, y(row) + side * outer * site] as const) })),
      pipes.map(([network, , outer, size], row) => written(`${network} - ${size}`, 300, y(row) - 0.5 * outer * site - 3))), without = read(page);
    // The sheet counts them, and still asks about their pens.
    expect(outcome(without).items).toHaveLength(5);
    expect(without.reading.groups.every((group) => group.class === null)).toBe(true);
    for (const card of [{ [penId("#0000ff", 0.25)]: "EF" }, { [penId("#0000ff", 0.25)]: "EU", [penId("#ff8000", 0.25)]: "EP" }] as Card[]) expect(read(page, card)).toEqual(without);
  });

  it("chooses nothing for a pen the legend names, gives to two networks or says is there already", () => {
    for (const codes of [["EF"], ["EF", "ECS"], ["EU existant"]]) {
      const samples = codes.map((_, row) => [80, 36 + 16 * row, 120, 36 + 16 * row] as const), names = codes.map((code, row) => written(code, 40, 40 + 16 * row));
      const page = sheet([{ ...PIPE, lines: [...PIPE.lines, ...samples] }, { color: "#ff0000", lines: [[80, 84, 120, 84]] }], [...names, written("EU", 40, 88)]);
      for (const network of ["EF", "EP"] as const) expect(read(page, { [OPEN]: network })).toEqual(read(page));
    }
  });

  it("never overrules the plan nor a member, and names no duct, no grey", () => {
    const without = read(sheet([WALLS, COLD, PIPE], TEXTS));
    const layer = without.reading.groups.find(({ class: network }) => network === "EF")!.id;
    for (const [card, members] of [[{ [penId("#ffc0ff")]: "EU" }], [{ [layer]: "EU" }], [{ [penId("#808080")]: "EU" }], [{ [OPEN]: "AS" }], [{ inconnu: "EU" }], [{ [OPEN]: "EU" }, { [OPEN]: "EP" }], [{ [OPEN]: "EU" }, { [OPEN]: "fond" }]] as [Card, Answers?][]) {
      const page = sheet([WALLS, COLD, PIPE], TEXTS);
      expect(read(page, card, { members })).toEqual(read(page, undefined, { members }));
    }
    // A layer of what is there already, and two leaders that name two networks.
    const existing = sheet([WALLS, COLD, { ...PIPE, layer: "EU EXISTANT" }], TEXTS), leaders: Drawn = { color: "#000000", width: 0.18, lines: [[395, 640, 420, 600], [595, 640, 620, 600]] };
    expect(read(existing, { "oc:L1": "EU" })).toEqual(read(existing));
    const led = sheet([WALLS, PIPE, leaders], [written("EF Cuivre Ø16", 330, 643), written("ECS Cuivre Ø16", 528, 643)]);
    for (const network of ["EU", "EF"] as const) expect(read(led, { [OPEN]: network })).toEqual(read(led));
  });

  it("names neither a pale colour, nor a pen a model or a label has spoken of", () => {
    const pale = sheet([WALLS, { ...PIPE, color: "#ffc0ff" }]), bare = sheet([WALLS, PIPE]);
    expect(read(pale, { [penId("#ffc0ff")]: "EU" })).toEqual(read(pale));
    // A layer tells its strokes from the background, whatever their colour.
    expect(proposals(read(sheet([WALLS, { ...PIPE, color: "#ffc0ff", layer: "Calque 7" }]), { "oc:L0": "EU" }))).toEqual([["EU", null, 760]]);
    for (const answer of [{ class: "EP", confidence: 0.99, source: "decisions" }, { class: "EP", confidence: 0.3, source: "decisions" }, { class: null, confidence: null, proposal: "Air comprimé" }] as DecisionsAnswer[]) {
      const model = { [OPEN]: answer };
      expect(read(bare, { [OPEN]: "EU" }, { model })).toEqual(read(bare, undefined, { model }));
    }
    // A fluid outside the list, which its label gives to the pen.
    const mixed = sheet([WALLS, PIPE, { color: "#000000", width: 0.18, lines: [[395, 640, 420, 600]] }], [written("Eau mitigée Cuivre Ø16", 295, 643)]);
    expect(read(mixed).reading.groups.find(({ id }) => id === OPEN)?.proposal).toContain("eau mitigée");
    expect(read(mixed, { [OPEN]: "EU" })).toEqual(read(mixed));
  });

  // A complete label in the ink of its line, or one of any ink that says the pipe is not to lay.
  it.each([["EU PVC Ø100", PIPE.color], ["EP PVC Ø100", PIPE.color], ["EU Ø100 existant"], ["EU à déposer"]])("leaves alone a pen the plan speaks of: « %s »", (label, color?: string) => {
    const page = sheet([WALLS, COLD, PIPE], [TEXTS[0], { ...written(label, 300, 597), ...(color && { color }) }]);
    expect(read(page, { [OPEN]: "EU" })).toEqual(read(page));
  });

  it("leaves alone a pen of which a label says that its pipe is not to lay, wherever it stands and whatever it names", () => {
    const leader: Drawn = { color: "#000000", width: 0.18, lines: [[395, 640, 420, 600]] }, gap: Drawn = { ...PIPE, lines: [[100, 600, 298, 600], [400, 600, 700, 600]] };
    const said = (drawn: Drawn[], str: string, x: number, y: number, color?: string) => { const page = sheet([WALLS, COLD, ...drawn], [TEXTS[0], { ...written(str, x, y), ...(color && { color }) }]); return [page, read(page), read(page, { [OPEN]: "EU" })] as const; };
    for (const [, without, withCard] of [said([PIPE, leader], "EU Ø100 existant", 322, 643), said([PIPE, leader], "Existant", 355, 643), said([gap], "EU Ø100 existant", 312, 604), said([gap], "Existant", 312, 604, PIPE.color),
      ...["PVC Ø100 existant", "Conduite existante", "À déposer"].map((str) => said([PIPE], str, 300, 597))]) expect(withCard).toEqual(without);
    // The words of a place, or of another work, beside it say nothing of the pipe.
    for (const str of ["Regard existant", "Mur existant"]) expect(proposals(said([PIPE], str, 300, 597)[2])).toEqual([["EU", null, 760]]);
  });

  it("leaves alone a pen on which a label of any ink writes another network, unless that label is another pipe's", () => {
    const leader: Drawn = { color: "#000000", width: 0.18, lines: [[395, 640, 420, 600]] }, gap: Drawn = { ...PIPE, lines: [[100, 600, 298, 600], [374, 600, 700, 600]] };
    // Beside it though a line of the building is nearer, at the end of its leader, in its gap: « EV » and « EU » are two pipes, and « EUV » is both.
    for (const [drawn, x, y] of [[[PIPE, { color: "#808080", lines: [[250, 594, 400, 594]] }], 300, 597], [[PIPE, leader], 346, 643], [[gap], 312, 604]] as const) {
      const page = sheet([WALLS, COLD, ...drawn], [TEXTS[0], written("EV PVC Ø100", x, y)]);
      for (const network of ["EU", "EF"] as const) expect(read(page, { [OPEN]: network })).toEqual(read(page));
      expect(proposals(read(page, { [OPEN]: "EUV" })).map(([network]) => network)).toEqual(["EUV"]);
    }
    // A name alone is as often a riser's.
    expect(proposals(read(sheet([WALLS, COLD, PIPE], [TEXTS[0], written("EV", 300, 597)]), { [OPEN]: "EU" }))).toEqual([["EU", null, 760]]);
    // Two pipes side by side, the open one nearer: the label is the pipe's of its network, or of its ink, that the page has read.
    const [near, far] = [[100, 519, 700, 519], [100, 526, 700, 526]] as const, GREEN = "#00a000", cold = { ...COLD, lines: [far] }, open = { ...PIPE, lines: [near] };
    for (const page of [sheet([WALLS, cold, open], [TEXTS[0]]), sheet([WALLS, { color: GREEN, lines: [far] }, open], [{ ...TEXTS[0], color: GREEN }])])
      expect(proposals(read(page, { [OPEN]: "EU" })).map(([network, , length]) => [network, length])).toEqual([["EU", 600]]);
    // The card names both: the label is the pipe's to which it gives that network, else it speaks of the nearest alone.
    const teal: Drawn = { color: "#008080", lines: [far] };
    for (const drawn of [[open, teal], [teal, open]]) {
      const page = sheet([WALLS, ...drawn], [written("EF PVC Ø100", 300, 517)]), named = (network: NetworkCode) => proposals(read(page, { [OPEN]: "EU", [penId(teal.color)]: network })).map(([code]) => code);
      expect([named("EF"), named("EP")]).toEqual([["EF", "EU"], ["EP"]]);
    }
  });

  it("proposes neither what another pen draws as well, nor what is held under any name", () => {
    // The pipe a member has named goes on in the open pen, which draws a pipe of its own; then four marks far from any pipe.
    const named: Drawn = { color: "#0000ff", lines: [[100, 520, 400, 520]] }, onwards: Drawn = { ...PIPE, lines: [...PIPE.lines, [400, 520, 700, 520]] };
    const marks: Drawn = { ...PIPE, lines: [...PIPE.lines, ...[0, 1, 2, 3].map((k) => [900, 560 + 50 * k, 908, 560 + 50 * k] as const)] };
    for (const drawn of [onwards, marks]) {
      const page = sheet([WALLS, named, drawn], [TEXTS[0]]), members = { [penId("#0000ff")]: "EF" } as const, withCard = read(page, { [OPEN]: "EF" }, { members });
      expectTheRestUnchanged(withCard, read(page, undefined, { members }));
      expect(proposals(withCard)).toEqual([["EF", null, 760]]);
    }
  });

  it("doubts a line for its own pens, not for those of its network", () => {
    // A member has given the network of the card to another pen: to one drawn in dashes, then to what is left of a pen of two networks.
    const RED = "#ff0000", dash = "4,2", dashed = (color: string) => `${penId(color)}${dash}`, red: Drawn = { color: RED, lines: [[100, 700, 650, 700]] };
    const doubts = (drawn: Drawn[], card: Card, members: Answers, texts: ReturnType<typeof written>[] = []) => outcome(read(sheet([WALLS, ...drawn], texts), card, { members })).items.flatMap((record) => (record.geometry.proposed ? record.doubts : []));
    const plain = ["DN_NOT_READ", "MATERIAL_NOT_READ", "CLASS_FROM_MODEL"];
    expect(doubts([PIPE, { ...red, dash }], { [OPEN]: "EU" }, { [dashed(RED)]: "EU" })).toEqual(plain);
    expect(doubts([{ ...PIPE, dash }, red], { [dashed(PIPE.color)]: "EU" }, { [penId(RED)]: "EU" })).toEqual([...plain.slice(0, 2), "DASHED_STROKE", plain[2]]);
    const samples = [36, 52].map((y) => [80, y, 120, y] as const);
    expect(doubts([PIPE, { ...red, lines: [...red.lines, ...samples] }], { [OPEN]: "EU" }, { [penId(RED)]: "EU" }, [written("EF", 40, 40), written("ECS", 40, 56)])).toEqual(plain);
  });

  it("names for each line its own pens alone, and says that its pipe is held twice", () => {
    const TEAL = "#008080", row = (color: string, y: number, x1 = 700): Drawn => ({ color, lines: [[100, y, x1, y]] });
    const lines = (y: number, network: NetworkCode) => outcome(read(sheet([WALLS, COLD, row(PIPE.color, 600), row(TEAL, y, 800)], [TEXTS[0]]), { [OPEN]: "EU", [penId(TEAL)]: network })).items
      .flatMap(({ geometry, doubts }) => (geometry.proposed ? [[geometry.network, geometry.groups, doubts.includes("PARALLEL_TWIN_RUNS")]] : []));
    expect(lines(700, "EP")).toEqual(expect.arrayContaining([["EU", [OPEN], false], ["EP", [penId(TEAL)], false]]));
    expect(lines(600, "EP")).toEqual(expect.arrayContaining([["EU", [OPEN], true], ["EP", [penId(TEAL)], true]]));
    // On the measured cold water, whatever the card says of it, then two pipes side by side.
    for (const network of ["EP", "EF"] as const) expect(lines(520, network)).toEqual(expect.arrayContaining([["EU", [OPEN], false], [network, [penId(TEAL)], true]]));
    expect(lines(603, "EP").map(([, , twin]) => twin)).toEqual([false, false]);
  });

  it("takes the room a full job leaves, and costs no page its lines", () => {
    const page = sheet([WALLS, COLD, PIPE], [TEXTS[0], written("PVC Ø100", 300, 597), TEXTS[2]]), own = outcome(read(page)).items, full = outcome(read(page, { [OPEN]: "EU" }));
    const kept = (geometries: number, segments = 1_000) => budgetVectorItems([full, full], { geometries, segments }).map(({ items, error }) => [items.length, error]);
    expect(own).toHaveLength(2);
    expect(kept(6)).toEqual([[3, null], [3, null]]);
    expect(kept(5)).toEqual([[3, null], [2, null]]);
    expect(kept(4)).toEqual([[2, null], [2, null]]);
    // One stroke for each line of the page, two for the proposed one: room for one proposed line, not for both.
    expect(full.items.map(({ geometry }) => geometry.segments_m.length)).toEqual([1, 1, 2]);
    expect(kept(6, 7)).toEqual([[3, null], [2, null]]);
    // A page dropped for its own lines keeps nothing of its card either, though there is room.
    const long = { ...full, items: full.items.map((record, index) => (index ? record : { ...record, geometry: { ...record.geometry, segments_m: Array(9).fill(record.geometry.segments_m[0]) } })) };
    expect(budgetVectorItems([long, full], { geometries: 6, segments: 9 }).map(({ items }) => items.length)).toEqual([0, 3]);
  });

  it("keeps each view of a sheet of two scales, though its card names the pen of their frame", async () => {
    const plan = await extractVectorPage(await readFile("docs/test-fixtures/takeoff-fictional-plans/raw/d-plan-75.pdf"), 1);
    const frame = plan.paths.findIndex(({ start, count }) => count === 5 && Math.abs((plan.points[2 * start] * 25.4) / 72 - 314) < 0.1);
    const [x, y] = plan.points.subarray(2 * plan.paths[frame].start), groups = [...plan.groups], navy = "#000080", start = plan.points.length / 2;
    const pen = (color: string) => groups.push({ layer: null, color, width: 0.5, dash: null }) - 1, framed = pen(navy), open = pen(PIPE.color);
    const page = { ...plan, groups, points: Float32Array.from([...plan.points, x + 20, y - 20, x + 120, y - 20]),
      paths: [...plan.paths.map((path, id) => (id === frame ? { ...path, group: framed } : path)), { group: open, start, count: 2, closed: false }] };
    const without = read(page), withCard = read(page, { [penId(navy)]: "EF", [OPEN]: "EU" });
    expect(without.reading.scale.zones?.map(({ denominator }) => denominator)).toEqual([100, 50]);
    expectTheRestUnchanged(withCard, without);
    expect(outcome(withCard).items.filter(({ geometry }) => geometry.proposed && geometry.network === "EU").map(({ geometry }) => [geometry.scale_zone, geometry.length_m])).toEqual([[1, 1.764]]);
  });

  it("leaves the views of a prepared sheet as the first measure read them, and the pens a label names in one", () => {
    // The second view is drawn at another scale than it says: it lists the networks it does not measure.
    const view = (x0: number, x1: number, metres: number) => ({ bounds: { x0, y0: 40, x1, y1: 800 }, ratio: 50, include: true, reference: { from: { x: x0 + 20, y: 100 }, to: { x: x0 + 220, y: 100 }, metres } });
    const views = { page: 1, width: 1190.55, height: 841.89, zones: [view(40, 590, 3.528), view(600, 1180, 5)] }, TEAL = "#008080";
    const page = sheet([WALLS, { ...COLD, lines: [[100, 520, 500, 520], [700, 520, 1100, 520]] }, { ...PIPE, lines: [[100, 600, 500, 600], [700, 600, 1100, 600]] }, { color: TEAL, lines: [[100, 680, 500, 680]] }],
      [{ ...written("EP PVC Ø100", 300, 677), color: TEAL }]);
    const without = read(page, undefined, { views }), withCard = read(page, { [OPEN]: "EU", [penId(TEAL)]: "EUV" }, { views });
    expect(without.reading.scale.zones?.map(({ status, unmeasured_networks }) => [status, unmeasured_networks])).toEqual([["no_dimension", []], ["verified", undefined], ["dimension_mismatch", ["EF"]]]);
    expect(proposals(without)).toEqual([]);
    expectTheRestUnchanged(withCard, without);
    expect(proposals(withCard)).toEqual([["EU", null, 400], ["EU", null, 400]]);
  });

  it("changes what no rule says of another line, and is compared like any pipe once a person includes it", async () => {
    vi.stubEnv("MERGEONE_TAKEOFF_RULES", "1");
    const places = ["Bureau 101", "Salle fictive", "Local technique", "Circulation C2", "Archives", "Hall B", "Sanitaires", "Vestiaire", "Réserve", "Bureau 102"].map((text, index) => [text, 1.2 + index * 1.3, 4 + index * 0.9]);
    const texts = [written("EF Cuivre Ø22", 300, 517), written("PVC Ø100", 300, 597)], card = { [OPEN]: "EU" } as const, members = { [OPEN]: "EU" } as const;
    const drawn = (number: number, given: { card?: Card; members?: Answers }, lines = [WALLS, COLD, PIPE], printed = places) => ({ ...outcome(read({ ...sheet(lines, texts), page: number }, given.card, given), { level: "R+1", zone: `Z${number}`, source: "file_name" }), page: number,
      anchors: { version: 1, texts: printed, lines: Array.from({ length: 30 }, (_, index) => [1, 2 + index * 0.3, 13 + (index % 5), 2 + index * 0.3]) } }) as never;
    /** What the rules say of the takeoffs of a version, by page and line. */
    const ruled = async (takeoffs: VectorPageOutcome[][], included: boolean) => {
      const jobs = takeoffs.map((outcomes, index) => ({ id: `44444444-4444-4444-8444-44444444444${index}`, ...buildTakeoffVectorPersistence(outcomes, [], { arrivalPolicy: true }) })), said = new Map<string, string[]>();
      const items = jobs.flatMap(({ id: job_id, items }) => items.map((item) => { const held = !included && item.designation.includes("Proposé");
        // Included, then set aside again: its last results still ask for its page.
        return { ...item, job_id, tenant_id: "t", updated_at: "2026-11-09T10:00:00.000Z", rule_results: held ? [{ rule: "area_printed" }] : [], is_excluded: held, quantity_reductions: [] }; }));
      const rowsOf = (key: "pages" | "geometries") => jobs.flatMap(({ id: job_id, [key]: rows }) => rows.map((row) => ({ ...row, job_id, tenant_id: "t" })));
      const fake = createSupabaseFake({ tables: {
        takeoff_jobs: () => ({ data: jobs.map(({ id }) => ({ id, status: "completed", created_at: "2026-11-09T09:00:00.000Z", project_id: null })), error: null, count: jobs.length }), takeoff_version_links: () => ({ data: [], error: null, count: 0 }),
        takeoff_items: (query) => servedRows(items, query), takeoff_vector_pages: (query) => servedRows(rowsOf("pages"), query), takeoff_item_geometries: (query) => servedRows(rowsOf("geometries"), query) },
      rpc: { takeoff_rule_version_has_inputs: () => ({ data: true, error: null }), takeoff_rule_version_stamp: () => ({ data: "lu", error: null }),
        write_takeoff_rule_results: (args) => { const { p_items } = args as { p_items: { id: string; results: { code: string }[] }[] };
          for (const { id, results } of p_items) said.set(id, results.map(({ code }) => code));
          return { data: p_items.map(({ id }) => ({ item_id: id, version_stamp: "écrit", reopened: false })), error: null }; } } });
      await recomputeTakeoffRulesForVersion({ tenantId: "t", estimateVersionId: "v", supabase: fake.client as never });
      return items.map(({ id, source_page, designation }) => [source_page, designation, said.get(id)] as const);
    };
    /** Two sheets of one storey, whose zones draw the same band. */
    const overlaps = (first: Given & { card?: Card }, second: Given & { card?: Card }, included: boolean) => ruled([[drawn(1, first), drawn(2, second)]], included);
    const waits = ([, designation]: readonly [unknown, string, unknown]) => designation.includes("Proposé"), alone = await overlaps({}, {}, false), held = await overlaps({ card }, { card }, false);
    expect(held.filter((line) => !waits(line))).toEqual(alone);
    expect(held.filter(waits).map(([, , codes]) => codes)).toEqual([[], []]);
    // Two sheets of a takeoff that share no text, and another takeoff whose one sheet prints them all, with nothing but the open pen: read, it would join them.
    const apart = [drawn(1, {}, [WALLS, COLD], places.slice(0, 5)), drawn(2, {}, [WALLS, COLD], places.slice(5))];
    const [unread, waiting, joined] = await Promise.all([{}, { card }, { members }].map((given) => ruled([apart, [drawn(3, given, [WALLS, PIPE])]], false)));
    expect(unread.map(([, , codes]) => codes?.includes("ZONE_OVERLAP_UNREGISTERED"))).toEqual([true, true]);
    expect(waiting.filter((line) => !waits(line))).toEqual(unread);
    expect(waiting.filter(waits).map(([, , codes]) => codes)).toEqual([[]]);
    expect(joined.slice(0, 2).map(([, , codes]) => codes?.includes("ZONE_OVERLAP_DUPLICATE"))).toEqual([true, true]);
    // Both proposals, then one beside the line of a pen a member has named: the same band is counted twice.
    for (const first of [{ card }, { members }]) {
      const drains = (await overlaps(first, { card }, true)).filter(([, designation]) => designation.startsWith("EU PVC Ø 100"));
      expect(drains.map(([page, , codes]) => [page, codes?.includes("ZONE_OVERLAP_DUPLICATE")])).toEqual([[1, true], [2, true]]);
    }
    // Included, then sent: it has the name of the line a member would have named, which the DPGF, the estimate and the page read again look for.
    const identity = { document: { plan_file_id: PLAN, content_hash: null, logical_document_id: null, file_name: "plan-fictif.pdf" }, page: 1 };
    const [sent, again] = [{ card }, { members }].map((given) => { const currentItem = { ...buildTakeoffVectorPersistence([drawn(1, given)], []).items.find(({ designation }) => designation.startsWith("EU"))!, updated_at: "lu" };
      const plan = prepareTakeoffItemPatch({ currentItem: currentItem as never, entry: { item_id: currentItem.id, updated_at: "lu", fields: { is_excluded: false } }, level: "C", userId: "u", updatedAt: "écrit" });
      const { id, designation, unit, quantity, metadata } = { ...currentItem, ...(plan.success && plan.updatePayload) };
      return { id, job_id: "métré", designation, unit, quantity, rule_inputs: metadata.rule_inputs, identity } as Parameters<typeof proposePagePairs>[0]["newLines"][number]; });
    expect([sent, again].map(({ designation }) => designation)).toEqual(["EU PVC Ø 100", "EU PVC Ø 100"]);
    expect(proposePagePairs({ newLines: [again], candidates: [{ id: "ligne", title: sent.designation, unit_code: "ml", description: null, pricing_status: "priced", source_provider: null, sources: [sent] }] } as unknown as Parameters<typeof proposePagePairs>[0])
      .map(({ reason }) => reason)).toEqual(["same_designation"]);
  });

  it("leaves the reading of a page whose card fails", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {}), page = sheet([WALLS, COLD, PIPE], TEXTS);
    const broken = Object.assign(new Map<string, NetworkCode>([[OPEN, "EU"]]), { get: () => { throw new Error("fiche illisible"); } });
    expect(read(page, broken)).toEqual(read(page));
    expect(said).toHaveBeenCalledWith("takeoff.vector.card_failed", { page: 1, message: "fiche illisible" });
  });
});
