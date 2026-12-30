import { beforeEach, describe, expect, it, vi } from "vitest";

import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { getAuthenticatedTakeoffContext, getTakeoffJobDetailByIdOrThrow } from "@/lib/takeoff/job-read-server";
import { createSupabaseFake, servedRows, type FakeQueryResult } from "@/lib/takeoff/metre-m3.test-utils";
import { prepareVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { readQuestions, type QuestionList, type QuestionSheet } from "@/lib/takeoff/vectors/question-sheet";
import type { ReviewAnswer } from "@/lib/takeoff/vectors/review-questions";
import { reviewQuestionsSchema, STROKE_UNITS } from "@/lib/takeoff/vectors/review-questions-contracts";
import { HEAVY, penId, PIPE, sheet, WALLS, written, type Drawn } from "@/lib/takeoff/vectors/review-questions.test-utils";

import { answerReviewQuestion, readQuestionStrokes, readReviewQuestions } from "./review-questions-server";

// The server of « Qu'est-ce que ces traits ? ». Ways it could be wrong, written with it:
// - one question covers two documents, or an answered sheet brings a title block back among the questions;
// - an answer disappears after a re-reading, with no way to change it;
// - an answer taken back by mistake cannot be given again, its sheet asking it no more;
// - a sheet whose plan file is gone asks what nobody can answer;
// - the largest sets of plans weigh more than a response may;
// - nothing says which answers this reading was not measured with;
// - an answer reaches a pen no sheet asks, a page of another job, or is written by a member who may not;
// - the company or the author comes from the request instead of the session;
// - a job read before, or a database without the column yet, breaks the review;
// - the screen learns which network is the likeliest, and offers it as chosen.
// Every sheet, layer and file is fictional.

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: vi.fn(), getTakeoffJobDetailByIdOrThrow: vi.fn() }));

const id = (n: number) => `c5000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const [TENANT, USER, JOB, PLAN, OTHER_PLAN, PROJECT, OTHER_USER] = [1, 2, 3, 4, 5, 6, 7].map(id);
const MAGENTA = penId("#c000c0"), GREY = penId("#808080"), BLUE = "c:#0000ff|w:0.5|d:4,2@0";
const pageId = (n: number) => id(100 + n);

/** A sheet as the worker keeps it (question-sheet.ts), read with what members had said of its pens. */
function sorted(drawings: readonly Drawn[], answers: ReadonlyMap<string, ReviewAnswer> = new Map()): QuestionSheet {
  const prepared = prepareVectorPage(sheet(drawings), { correspondences: answers, correspondenceSource: "user" });
  return readQuestions(prepared.withoutMember(), prepared.reading.groups, answers)!;
}
/** The walls, and a magenta pipe a little further on each sheet. */
const pipeSheet = (step: number) => sorted([WALLS, { ...PIPE, lines: [[100, 700, 700 + 10 * step, 700]] }]);
type Page = Record<string, unknown> & { list: QuestionList | null };
const page = (n: number, questions: QuestionSheet | null, over: Record<string, unknown> = {}): Page => ({ id: pageId(n), tenant_id: TENANT, job_id: JOB,
  plan_file_id: PLAN, source_file_name: "Plan RDC.pdf", source_page: n, version: questions?.version ?? null, list: questions?.list ?? null, strokes: questions?.strokes ?? null, ...over });
type Row = { id: string; group_id: string; source_page: number; network?: string; plan_file_id?: string; created_at?: string; removed_at?: string | null };
const said = (row: Row) => ({ tenant_id: TENANT, plan_file_id: PLAN, removed_at: null, created_at: "2026-12-23T08:00:00Z", ...row });

let files: string[], pages: Page[], networks: Row[], dismissals: Row[], failures: Record<string, FakeQueryResult["error"]>;
let job: Record<string, unknown>, project: Record<string, unknown> | null, fake: ReturnType<typeof createSupabaseFake>;

function context(role = "engineer") {
  const rows = (table: string, read: () => Array<Record<string, unknown>>) => (query: Parameters<typeof servedRows>[1]) => {
    if (failures[table]) return { data: null, error: failures[table], count: null };
    const served = servedRows(read(), query);
    return query.cardinality === "many" ? served : { ...served, data: (served.data as unknown[])[0] ?? null };
  };
  fake = createSupabaseFake({ tables: {
    takeoff_vector_pages: rows("takeoff_vector_pages", () => pages),
    takeoff_vector_correspondences: rows("takeoff_vector_correspondences", () => networks.map(said)),
    takeoff_vector_dismissals: rows("takeoff_vector_dismissals", () => dismissals.map(said)),
    plan_files: rows("plan_files", () => files.map((file) => ({ id: file, tenant_id: TENANT }))),
    estimate_projects: () => ({ data: project, error: null }),
  } });
  vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue({ tenantId: TENANT, userId: USER, tenantRole: role, supabase: fake.client } as never);
}
/** The database's command: what it answers, and what it was asked. */
function command(answer: () => FakeQueryResult = () => ({ data: { changed: 1 }, error: null })) {
  const rpc = vi.fn(async () => answer());
  vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never);
  return rpc;
}

beforeEach(() => {
  vi.clearAllMocks();
  files = [PLAN, OTHER_PLAN];
  pages = [1, 2, 3].map((n) => page(n, pipeSheet(n)));
  [networks, dismissals, failures] = [[], [], {}];
  job = { id: JOB, status: "completed", level: "C", plan_set_id: id(9), project_id: PROJECT, estimate_version_id: null };
  project = { user_id: USER };
  vi.mocked(getTakeoffJobDetailByIdOrThrow).mockImplementation(async () => job as never);
  context();
});
const on = (sheets: number[], ...groups: string[]) => sheets.map((n) => ({ page: pageId(n), groups }));

describe("readReviewQuestions", () => {
  it("asks once for what a document draws the same on its sheets, and says which sheets", async () => {
    const view = await readReviewQuestions(JOB);
    expect(reviewQuestionsSchema.parse(view)).toEqual(view);
    expect(view.questions).toEqual([{ id: `${pageId(1)}|${MAGENTA}`, pen: { colors: ["#c000c0"], width: 0.5, dash: null, layer: null }, evidence: [], choices: ["EF", "ECS", "EU"],
      shared: false, targets: on([1, 2, 3], MAGENTA) }]);
    expect(view.aside).toMatchObject([{ pen: { colors: ["#808080"] }, reason: "gris ou noir, sans étiquette sûre", answerable: true, choices: ["EF", "ECS", "EU"], targets: on([1, 2, 3], GREY) }]);
    expect(view).toMatchObject({ can_answer: true, answered: [], left_out: 0,
      sheets: [1, 2, 3].map((n) => ({ id: pageId(n), file: "Plan RDC.pdf", page: n, sorted: true })) });
    // The session's company, on every table read.
    expect(fake.queries.every(({ filters }) => filters.some(({ column, value }) => column === "tenant_id" && value === TENANT))).toBe(true);
  });

  it("never joins two documents, and puts the most useful question first", async () => {
    pages = [page(1, sorted([WALLS, { ...PIPE, lines: [[100, 700, 400, 700]] }])), page(2, pipeSheet(9), { plan_file_id: OTHER_PLAN, source_page: 1, source_file_name: "Plan R+1.pdf" })];
    expect((await readReviewQuestions(JOB)).questions.map(({ targets }) => targets)).toEqual([on([2], MAGENTA), on([1], MAGENTA)]);
  });

  it("takes the answered sheets out, says what the reading counted, and keeps the others asked", async () => {
    pages[0].list!.counted = { [MAGENTA]: "EU" };
    networks = [{ id: id(20), group_id: MAGENTA, source_page: 1, network: "EU" }, { id: id(21), group_id: MAGENTA, source_page: 3, network: "EU", removed_at: "2026-12-23T09:00:00Z" }];
    dismissals = [{ id: id(22), group_id: GREY, source_page: 2, created_at: "2026-12-23T10:00:00Z" }];
    const view = await readReviewQuestions(JOB);
    expect(view.questions.map(({ targets }) => targets)).toEqual([on([2, 3], MAGENTA)]);
    expect(view.aside.map(({ targets }) => targets)).toEqual([on([1, 3], GREY)]);
    expect(view.answered).toMatchObject([{ answer: "autre", counted: false, targets: on([2], GREY) }, { answer: "EU", counted: true, targets: on([1], MAGENTA) }]);
    // Said on one more sheet since: the reading has not counted all of it.
    networks.push({ id: id(23), group_id: MAGENTA, source_page: 2, network: "EU" });
    expect((await readReviewQuestions(JOB)).answered).toContainEqual(expect.objectContaining({ answer: "EU", counted: false, targets: on([1, 2], MAGENTA) }));
  });

  it("asks nothing again after a new reading of the answered sheets, and asks it as before once the answer is taken back", async () => {
    const drawings: Drawn[] = [WALLS, { ...PIPE, lines: [[100, 700, 700, 700]] }, { color: "#00a0a0", lines: [[100, 650, 560, 650]] }], before = (pages = [page(1, sorted(drawings))], await readReviewQuestions(JOB));
    expect(before.questions).toHaveLength(2);
    // The new reading: another page of another job for the same plan page, read with both answers.
    dismissals = [{ id: id(20), group_id: MAGENTA, source_page: 1 }];
    networks = [{ id: id(21), group_id: penId("#00a0a0"), source_page: 1, network: "EF", created_at: "2026-12-23T07:00:00Z" }];
    pages = [page(1, sorted(drawings, new Map<string, ReviewAnswer>([[MAGENTA, "autre"], [penId("#00a0a0"), "EF"]])))];
    const after = await readReviewQuestions(JOB);
    expect([after.questions, after.aside]).toEqual([[], before.aside]);
    expect(after.answered.map(({ answer, counted }) => [answer, counted])).toEqual([["autre", true], ["EF", true]]);
    [dismissals, networks] = [[], []];
    expect(await readReviewQuestions(JOB)).toEqual({ ...before, waiting: 2 });
  });

  it("asks once about a fire wall printed in two widths, and keeps its answer as one", async () => {
    const [thick, thin] = [penId("#ff0000", 4), penId("#ff0000", 3)], wall: Drawn[] = [HEAVY, { ...PIPE, lines: [[60, 600, 1120, 600]] },
      { color: "#ff0000", width: 4, body: true, lines: [[300, 640, 700, 640], [700, 640, 700, 800]] }, { color: "#ff0000", width: 3, body: true, lines: [[700, 800, 1000, 800]] }];
    pages = [1, 2].map((n) => page(n, sorted(wall)));
    expect((await readReviewQuestions(JOB)).questions.map(({ targets }) => targets)).toEqual([on([1, 2], MAGENTA), on([1, 2], thick, thin)]);
    dismissals = [1, 2].flatMap((n) => [thick, thin].map((group_id, at) => ({ id: id(20 + 2 * n + at), group_id, source_page: n })));
    const view = await readReviewQuestions(JOB);
    expect(view.questions.map(({ targets }) => targets)).toEqual([on([1, 2], MAGENTA)]);
    expect(view.answered.map(({ answer, targets }) => [answer, targets])).toEqual([["autre", on([1, 2], thick, thin)]]);
    expect(view.waiting).toBe(1);
  });

  it("says of a small wide pipe that its colour is that of what the plan says is there, on another sheet or its own", async () => {
    const BROWN = "#a05000", pipe: Drawn["lines"] = [[100, 700, 190, 700], [190, 700, 190, 760], [190, 760, 280, 760]], fill: Drawn = { color: BROWN, width: 3, body: true, lines: pipe }, main: Drawn = { ...PIPE, lines: [[60, 600, 1120, 600]] };
    const asked = async () => (await readReviewQuestions(JOB)).questions.filter(({ pen }) => pen.colors[0] === BROWN).map(({ targets, evidence }) => ({ targets, evidence }));
    const legend = [written("Réseau EU existant", 88, 60), written("Eau froide", 88, 84)], samples: Drawn[] = [{ color: BROWN, width: 3, lines: [[40, 56, 80, 56]] }, { color: "#00a040", lines: [[40, 80, 80, 80]] }];
    const first = prepareVectorPage(sheet([HEAVY, main, fill, ...samples], legend)), brown = penId(BROWN, 3);
    pages = [page(1, readQuestions(first.withoutMember(), first.reading.groups)), page(2, sorted([HEAVY, main, fill]))];
    expect(await asked()).toEqual([{ targets: on([2], brown), evidence: [{ text: "Même couleur qu’un réseau EU existant ou hors lot", pages: [pageId(1)] }] }]);
    // Once a member counts it there, the plan's word is no hint any more.
    networks = [{ id: id(20), group_id: brown, source_page: 1, network: "EU" }];
    expect(await asked()).toEqual([{ targets: on([2], brown), evidence: [] }]);
    networks = [];
    // One who says it is not to count agrees with the plan.
    dismissals = [{ id: id(20), group_id: brown, source_page: 1 }];
    expect(await asked()).toEqual([{ targets: on([2], brown), evidence: [{ text: "Même couleur qu’un réseau EU existant ou hors lot", pages: [pageId(1)] }] }]);
    dismissals = [];
    pages = [page(1, sorted([HEAVY, main, { color: BROWN, layer: "RESEAU EXISTANT", lines: pipe }, fill]))];
    expect(await asked()).toEqual([{ targets: on([1], brown), evidence: [{ text: "Même couleur qu’un réseau existant ou hors lot", pages: [pageId(1)] }] }]);
    // Two sheets say it: they are told in their order, whichever draws the most.
    const layered = (layer: string, length: number): Drawn => ({ color: BROWN, layer, lines: [[60, 700, 60 + length, 700]] });
    pages = [page(1, sorted([HEAVY, main, layered("EP EXISTANT", 300)])), page(2, sorted([HEAVY, main, layered("EU EXISTANT", 900)])), page(3, sorted([HEAVY, main, fill]))];
    expect(await asked()).toEqual([{ targets: on([3], brown), evidence: [{ text: "Même couleur qu’un réseau EU ou EP existant ou hors lot", pages: [pageId(1), pageId(2)] }] }]);
    // The sheet reads the same colour as pipe to lay too, by its solid line: the colour says nothing.
    const old: Drawn = { color: BROWN, width: 1, dash: "6,3@0", lines: [[40, 56, 80, 56], [300, 500, 900, 500]] }, solid: Drawn = { color: BROWN, width: 1, lines: [[40, 80, 80, 80], [300, 560, 900, 560]] };
    const both = prepareVectorPage(sheet([WALLS, old, solid], [legend[0], written("Réseau EU projeté", 88, 84)]));
    pages = [page(1, readQuestions(both.withoutMember(), both.reading.groups)), page(2, sorted([WALLS, { ...solid, lines: [[300, 560, 900, 560]] }]))];
    expect(await asked()).toEqual([{ targets: on([2], penId(BROWN, 1)), evidence: [] }]);
    // Black and grey draw anything.
    pages = [page(1, sorted([{ ...WALLS, color: "#000000", layer: "RESEAU EXISTANT" }, { ...PIPE, color: "#000000" }]))];
    expect((await readReviewQuestions(JOB)).questions.map(({ evidence }) => evidence)).toEqual([[]]);
  });

  it("ranks a question by what is left of it", async () => {
    const cyan: Drawn = { color: "#00a0a0", lines: [[100, 650, 560, 650]] }, both = sorted([WALLS, { ...PIPE, lines: [[100, 700, 400, 700]] }, cyan]);
    pages = [page(1, both), page(2, both)];
    networks = [{ id: id(20), group_id: penId("#00a0a0"), source_page: 1, network: "EF" }];
    const order = (await readReviewQuestions(JOB)).questions.map(({ pen, targets }) => [pen.colors[0], targets.length]);
    expect(order).toEqual([["#c000c0", 2], ["#00a0a0", 1]]);
  });

  it("keeps a title block set aside once one of its sheets is answered", async () => {
    const frame: Drawn = { ...PIPE, lines: [[28, 28, 1162, 28], [1162, 28, 1162, 814], [1162, 814, 28, 814], [28, 814, 28, 28]] };
    pages = [1, 2, 3].map((n) => page(n, sorted([WALLS, frame])));
    dismissals = [{ id: id(20), group_id: MAGENTA, source_page: 1 }];
    const view = await readReviewQuestions(JOB);
    expect(view.questions).toEqual([]);
    expect(view.aside).toContainEqual(expect.objectContaining({ reason: "même dessin sur plusieurs feuilles : cadre ou cartouche", targets: on([2, 3], MAGENTA) }));
    // The sheet where the same pen draws in the plan is asked, and says what the others keep it for.
    pages.push(page(4, sorted([WALLS, { ...frame, lines: [...frame.lines, [300, 500, 720, 500]] }])));
    expect((await readReviewQuestions(JOB)).questions).toMatchObject([{ targets: on([4], MAGENTA),
      evidence: [{ text: "Même trait écarté sur 3 autres feuilles : cadre ou cartouche", pages: [pageId(4)] }] }]);
  });

  it("shows an answer given elsewhere, or on a sheet read before: its pen as its name says it", async () => {
    pages = [page(1, null)];
    networks = [{ id: id(20), group_id: BLUE, source_page: 1, network: "EF" }, { id: id(21), group_id: "oc:L4", source_page: 1, network: "EU", created_at: "2026-12-22T08:00:00Z" },
      { id: id(22), group_id: BLUE, source_page: 9, network: "EF" }];
    const view = await readReviewQuestions(JOB);
    expect(view.answered).toMatchObject([{ answer: "EF", counted: false, pen: { colors: ["#0000ff"], width: 0.5, dash: "4,2@0", layer: null }, targets: on([1], BLUE) },
      { answer: "EU", pen: { colors: [], layer: null }, targets: on([1], "oc:L4") }]);
    expect(view.sheets).toEqual([{ id: pageId(1), file: "Plan RDC.pdf", page: 1, sorted: false }]);
  });

  it("offers the networks to try first without saying which is the likeliest", async () => {
    const [question] = pages[0].list!.questions;
    question.proposal = { network: "EU", evidence: [{ kind: "labels", network: "EU", count: 3 }], choices: ["EU", "EV", "EP"] };
    question.shared = true;
    const { questions } = await readReviewQuestions(JOB);
    expect(questions[0]).toMatchObject({ evidence: [{ text: "3 étiquettes EU le long de ces traits", pages: [pageId(1)] }], choices: ["EU", "EV", "EP"], shared: true });
    expect(JSON.stringify(questions[0])).not.toMatch(/proposal|"network"/);
  });

  it("says which network the plan names for what it says is there already, set aside or asked, and takes the answer", async () => {
    const layer = (name: string, y: number): Drawn => ({ color: "#a05000", layer: name, lines: [[100, y, 700, y]] });
    pages = [page(1, sorted([{ ...layer("EF", 100), color: "#0060c0" }, layer("EU HORS PROJET", 200), layer("EU BATIMENT EXISTANT", 300), layer("EXISTANT", 400)]))];
    const view = await readReviewQuestions(JOB), pen = (name: string) => expect.objectContaining({ layer: name });
    expect(view.questions).toMatchObject([{ pen: pen("EU BATIMENT EXISTANT"), named: "EU", evidence: [{ text: "Le nom du calque ne dit pas clairement si ce réseau est à poser" }] }]);
    expect(view.aside).toHaveLength(2);
    expect(view.aside).toEqual(expect.arrayContaining([expect.objectContaining({ pen: pen("EU HORS PROJET"), reason: "dit par le calque", existing: true, named: "EU", answerable: true }),
      expect.objectContaining({ pen: pen("EXISTANT"), reason: "dit par le calque", existing: true })]));
    expect(view.aside.find((one) => one.pen.layer === "EXISTANT")).not.toHaveProperty("named");
    const rpc = command();
    await answerReviewQuestion(JOB, { answer: "EU", seen: null, targets: on([1], "oc:L1") });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("completes to three with what the same document reads, on any of its sheets, then with the most common networks", async () => {
    const named = (code: string, y: number): Drawn => ({ color: "#2060a0", layer: `LOT_${code}`, lines: [[100, y, 700, y]] });
    pages = [page(1, pipeSheet(1)), page(2, sorted([named("EP", 500), named("GAZ", 480), PIPE])),
      page(3, sorted([named("RIA", 500), PIPE]), { plan_file_id: OTHER_PLAN, source_page: 1, source_file_name: "Plan R+1.pdf" })];
    const { questions } = await readReviewQuestions(JOB);
    expect(questions.map(({ choices, targets }) => [choices, targets.map(({ page: at }) => at)])).toEqual(expect.arrayContaining([
      [["EF", "EP", "GAZ"], [pageId(1), pageId(2)]], [["EF", "ECS", "RIA"], [pageId(3)]]]));
  });

  it("adds up over the sheets what the plan says of one convention", async () => {
    for (const [at, count] of [[0, 5], [1, 1], [2, 3]]) pages[at].list!.questions[0].proposal = { network: "EU", evidence: [{ kind: "labels", network: "EU", count }], choices: ["EU"] };
    expect((await readReviewQuestions(JOB)).questions[0].evidence).toEqual([{ text: "9 étiquettes EU le long de ces traits", pages: [1, 2, 3].map(pageId) }]);
  });

  it("says which sheets carry a sign, an answered one included", async () => {
    pages[1].list!.questions[0].proposal = { network: "EU", evidence: [{ kind: "labels", network: "EU", count: 3 }], choices: ["EU"] };
    pages[2].list!.questions[0].proposal = { network: null, evidence: [{ kind: "few", network: "EP", count: 1 }], choices: ["EP"] };
    networks = [{ id: id(20), group_id: MAGENTA, source_page: 2, network: "EU" }];
    const [question] = (await readReviewQuestions(JOB)).questions;
    expect(question.targets).toEqual(on([1, 3], MAGENTA));
    expect(question.evidence).toEqual([{ text: "3 étiquettes EU le long de ces traits", pages: [pageId(2)] }, { text: "1 étiquette EP, à vérifier", pages: [pageId(3)] }]);
  });

  it("asks nothing on a sheet whose plan file is gone, where nobody could answer", async () => {
    pages.push(page(4, pipeSheet(4), { plan_file_id: OTHER_PLAN, source_page: 1 }));
    files = [PLAN];
    const view = await readReviewQuestions(JOB);
    expect(view.sheets.map(({ id: sheetId }) => sheetId)).toEqual([1, 2, 3].map(pageId));
    expect(view.questions.map(({ targets }) => targets)).toEqual([on([1, 2, 3], MAGENTA)]);
  });

  it("counts what this reading was not measured with: said, changed or taken back since", async () => {
    pages[0].list!.counted = { [MAGENTA]: "EU", [GREY]: "autre" };
    networks = [{ id: id(20), group_id: MAGENTA, source_page: 1, network: "EU" }];
    dismissals = [{ id: id(21), group_id: GREY, source_page: 1 }];
    expect((await readReviewQuestions(JOB)).waiting).toBe(0);
    networks[0].network = "EP";
    expect((await readReviewQuestions(JOB)).waiting).toBe(1);
    dismissals = [];
    expect((await readReviewQuestions(JOB)).waiting).toBe(2);
    // A sheet read before says nothing of the answers it was measured with: no reading is asked for it.
    pages = [page(1, null)];
    expect(await readReviewQuestions(JOB)).toMatchObject({ waiting: 0, answered: [{ counted: false }] });
  });

  it("keeps the list of what is set aside within what a response may weigh, the longest first", async () => {
    const [plan] = [pages[0].list!], pens = 600;
    pages = Array.from({ length: 20 }, (_, sheetAt) => page(sheetAt + 1, { version: 1, strokes: {}, list: { ...plan, questions: [], pens: [],
      aside: Array.from({ length: pens }, (_, n) => ({ id: `c:#00${(sheetAt * pens + n).toString(16).padStart(4, "0")}|w:1|d:`, convention: `stylo:${sheetAt}-${n}`, reason: "hachures", length_pt: sheetAt * pens + n, answerable: true })) } }));
    const view = await readReviewQuestions(JOB);
    expect([view.aside.length, view.left_out]).toEqual([10_000, 2_000]);
    expect(view.aside[0].targets).toEqual(on([20], "c:#002edf|w:1|d:"));
    expect(JSON.stringify(view).length).toBeLessThan(3_500_000);
  });

  it("reads as sheets without questions those of before, of a version it does not know, and of an upload", async () => {
    pages = [page(1, null), page(2, pipeSheet(1), { version: 2 }), page(3, pipeSheet(1), { list: { pens: "?" } }), page(4, null, { plan_file_id: null })];
    await expect(readReviewQuestions(JOB)).resolves.toMatchObject({ questions: [], aside: [], sheets: [1, 2, 3].map((n) => ({ id: pageId(n), sorted: false })) });
  });

  it("opens empty on a database without the column, and keeps the networks on one without « pas du tuyau »", async () => {
    networks = [{ id: id(20), group_id: MAGENTA, source_page: 1, network: "EU" }];
    failures = { takeoff_vector_dismissals: { code: "PGRST205", message: "Could not find the table" } };
    expect((await readReviewQuestions(JOB)).answered).toHaveLength(1);
    failures = { takeoff_vector_pages: { code: "42703", message: "column does not exist" } };
    await expect(readReviewQuestions(JOB)).resolves.toEqual({ can_answer: false, sheets: [], questions: [], answered: [], aside: [], left_out: 0, waiting: 0 });
    failures = { takeoff_vector_correspondences: { code: "57014", message: "canceling statement" } };
    await expect(readReviewQuestions(JOB)).rejects.toMatchObject({ message: expect.stringMatching(/questions du métré/) });
  });

  it("says who may answer: an administrator, or the affaire's engineer, on a finished job of a plan set", async () => {
    const may = async (role: string, owner: string | null, over: Record<string, unknown> = {}) => {
      context(role);
      project = owner === null ? null : { user_id: owner };
      job = { ...job, status: "completed", plan_set_id: id(9), ...over };
      return (await readReviewQuestions(JOB)).can_answer;
    };
    expect([await may("engineer", USER), await may("admin", OTHER_USER), await may("engineer", USER, { status: "applied" })]).toEqual([true, true, true]);
    expect([await may("engineer", OTHER_USER), await may("director", USER), await may("engineer", null), await may("admin", USER, { status: "processing" }),
      await may("engineer", USER, { plan_set_id: null }), await may("engineer", OTHER_USER, { estimate_version_id: id(30) })]).toEqual([false, false, false, false, false, false]);
  });
});

describe("readQuestionStrokes", () => {
  it("gives the strokes of one sheet of the job, as shares of its page", async () => {
    const { strokes } = await readQuestionStrokes(JOB, pageId(1));
    expect(Object.keys(strokes).sort()).toEqual([GREY, MAGENTA].sort());
    expect(strokes[MAGENTA]).toEqual({ cut: false, at: [100 / 1190.55, 700 / 841.89, 710 / 1190.55, 700 / 841.89].map((at) => expect.closeTo(at * STROKE_UNITS, -2)) });
    expect(fake.queries[0].filters.map(({ column, value }) => [column, value])).toEqual([["tenant_id", TENANT], ["job_id", JOB], ["id", pageId(1)]]);
    pages.push(page(4, null));
    await expect(readQuestionStrokes(JOB, pageId(4))).resolves.toEqual({ strokes: {} });
    await expect(readQuestionStrokes(JOB, pageId(8))).rejects.toMatchObject({ status: 404 });
    await expect(readQuestionStrokes(JOB, "x")).rejects.toMatchObject({ status: 422 });
  });
});

describe("answerReviewQuestion", () => {
  const all = { answer: "EU", seen: null, targets: on([1, 2, 3], MAGENTA) };

  it("answers on every sheet at once, as the session's member, and gives the questions left", async () => {
    const rpc = command(() => {
      networks = [1, 2, 3].map((n) => ({ id: id(20 + n), group_id: MAGENTA, source_page: n, network: "EU" }));
      return { data: { changed: 3 }, error: null };
    });
    const view = await answerReviewQuestion(JOB, all);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("answer_takeoff_vector_question",
      { p_tenant: TENANT, p_job: JOB, p_actor: USER, p_answer: "EU", p_seen: null, p_targets: all.targets });
    expect(view.questions).toEqual([]);
    expect(view.answered).toMatchObject([{ answer: "EU", counted: false, targets: all.targets }]);
  });

  it("takes an answer for what is set aside, and for a pen already answered that its sheet no longer asks", async () => {
    networks = [{ id: id(20), group_id: BLUE, source_page: 1, network: "EF" }];
    const rpc = command();
    await answerReviewQuestion(JOB, { answer: "EP", seen: null, targets: on([1, 2], GREY) });
    await answerReviewQuestion(JOB, { answer: null, seen: "EF", targets: on([1], BLUE) });
    await answerReviewQuestion(JOB, { answer: "autre", seen: "EF", targets: on([1], BLUE) });
    expect(rpc).toHaveBeenCalledTimes(3);
  });

  it("puts back an answer taken back by mistake that its sheet asks no more", async () => {
    const rpc = command(), again = { answer: "EF", seen: null, targets: on([1], BLUE) };
    networks = [{ id: id(20), group_id: BLUE, source_page: 1, network: "EF", removed_at: "2026-12-23T09:00:00Z" }];
    await answerReviewQuestion(JOB, again);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("answer_takeoff_vector_question", expect.objectContaining({ p_answer: "EF", p_seen: null, p_targets: again.targets }));
    // Said of that pen on another page of the plan, or never: not this one's to put back.
    await expect(answerReviewQuestion(JOB, { ...again, targets: on([1, 2], BLUE) })).rejects.toMatchObject({ status: 409 });
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("writes nothing for a pen the sheet does not ask, one labels already say, or a page of another reading", async () => {
    const rpc = command();
    pages[1].list!.aside[0].answerable = false;
    for (const targets of [on([1], BLUE), on([1, 2], GREY), on([1, 8], MAGENTA), [{ page: pageId(1), groups: [MAGENTA, BLUE] }]]) {
      await expect(answerReviewQuestion(JOB, { answer: "EU", seen: null, targets })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/ont changé depuis/) });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses who may not answer before anything is written", async () => {
    const rpc = command();
    context("viewer");
    await expect(answerReviewQuestion(JOB, all)).rejects.toMatchObject({ status: 403 });
    expect(fake.queries).toEqual([]);
    context();
    project = { user_id: OTHER_USER };
    await expect(answerReviewQuestion(JOB, all)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Seul un ingénieur de l’affaire/) });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a command it does not know: no network of air, no empty or oversized answer", async () => {
    const rpc = command();
    for (const body of [null, {}, { ...all, answer: "SOUF" }, { ...all, answer: "" }, { answer: "EU", targets: all.targets }, { ...all, targets: [] },
      { ...all, targets: [{ page: pageId(1), groups: [] }] }, { ...all, tenant: OTHER_USER }, { ...all, targets: Array.from({ length: 201 }, (_, n) => on([n], MAGENTA)[0]) },
      { ...all, targets: on([1], ...Array.from({ length: 2_001 }, (_, n) => `c:${n}`)) }]) {
      await expect(answerReviewQuestion(JOB, body)).rejects.toMatchObject({ status: 422 });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("says the database's refusals in words, and names the sheet that is full", async () => {
    for (const [error, words] of [
      [{ code: "40001", message: "TAKEOFF_VECTOR_QUESTION_RELOAD" }, /ont changé depuis/],
      [{ code: "40001", message: "TAKEOFF_VECTOR_QUESTION_CHANGED", details: pageId(2) }, /Un autre membre a répondu/],
      [{ code: "54000", message: "TAKEOFF_VECTOR_CORRESPONDENCE_LIMIT", details: pageId(2) }, /page 2 de « Plan RDC\.pdf » : 1\s000 traits associés/],
    ] as const) {
      command(() => ({ data: null, error }));
      await expect(answerReviewQuestion(JOB, all)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(words) });
    }
    command(() => ({ data: null, error: null }));
    await expect(answerReviewQuestion(JOB, all)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Seul un ingénieur de l’affaire/) });
  });
});
