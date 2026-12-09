import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: vi.fn(async () => ({})) }));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { PLAN_TRACE_EDIT_REFUSALS, planTracesViewSchema, type PlanTraceCommand } from "./api-contracts";
import { PLAN_TRACE_SCALE_REFUSALS } from "./scale";
import { EMPTY_SCALE_READINGS_SHA256, editPlanTraces, readPlanTraces, scaleReadingsSha256 } from "./server";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

// The tracés' server over a database double: what it derives (every value, from the points, the registered page's size
// and the scale the page allows; never a value the client or the database states), whose scale it trusts (a reading of
// these very bytes only), and how the command's refusals reach the member. Fictional identifiers and plans.

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TENANT = "77777777-7777-4777-8777-777777777777";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const PLAN = "a0000000-0000-4000-8000-000000000001";
const FILE = "b0000000-0000-4000-8000-000000000001";
const SET = "c0000000-0000-4000-8000-000000000001";
const JOB = "f0000000-0000-4000-8000-000000000001";
const ITEM = "d0000000-0000-4000-8000-000000000001";
const SURFACE_ITEM = "d0000000-0000-4000-8000-000000000002";
const TRACE = "e0000000-0000-4000-8000-000000000001";
const DIGEST = "a".repeat(64);
const TIME = "2026-12-07T10:00:00Z";

// A fictional A3 sheet in landscape, read at a fictional verified 1/50.
const geometry = { version: 1 as const, view_box: [0, 0, 1190, 842] as [number, number, number, number], rotation: 0 as const,
  user_unit: 1, width: 1190, height: 842 };
const at = (x: number, y: number) => ({ x: x / 1190, y: y / 842 });
const metrePoints = 1000 / MM_PER_POINT;
const verified: VectorPageRecord["scale"] = {
  status: "verified", reason: null, denominator: 50, cartouche: { denominator: 50, text: "Échelle 1/50", labelled: true },
  format: { cartouche: "A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null,
};

type Stored = { hand_scale: unknown; traces: unknown[] };
let stored: Stored | null;
let sentItemIds: string[];
let vectorRows: Array<Record<string, unknown>>;
let jobs: Array<Record<string, unknown>>;
let editAnswer: { data: unknown; error: { message: string; code: string; details: string; hint: string } | null };
const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
const selections = new Map<string, string>();

function reading() {
  return stored && { plan_logical_id: PLAN, plan_content_sha256: DIGEST, sent_item_ids: sentItemIds, pages: [{
    page: 2, revision: 4, geometry, plan_file_id: FILE, plan_generation: null, ...stored }] };
}

function client() {
  const from = (table: string) => {
    const rows = table === "takeoff_vector_pages" ? vectorRows : table === "takeoff_jobs" ? jobs
      : table === "profiles" ? [{ id: MEMBER, full_name: " Chiffreur Fictif " }] : [];
    const builder: Record<string, unknown> = {};
    for (const method of ["eq", "in", "order", "range"]) builder[method] = () => builder;
    builder.select = (columns: string) => {
      selections.set(table, columns);
      return builder;
    };
    builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve);
    return builder;
  };
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "read_takeoff_plan_traces") return Promise.resolve({ data: reading(), error: null });
    if (name === "edit_takeoff_plan_traces") return Promise.resolve(editAnswer);
    throw new Error(`Unexpected call of ${name}.`);
  };
  return { from, rpc };
}

function member(role: "admin" | "engineer" | "director", owner = MEMBER) {
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { supabase: client(), tenantId: TENANT, userId: MEMBER, tenantRole: role },
    project: { id: PROJECT, tenant_id: TENANT, user_id: owner, name: "Affaire fictive", reference: null, client_name: null,
      is_archived: false },
  } as never);
}

const run = { id: TRACE, item_id: ITEM, kind: "length", origin: "hand", created_by: MEMBER, created_at: TIME,
  // A quarter of a metre of paper then a quarter more: 500 mm, 25 m at 1/50.
  points: [at(100, 100), at(100 + metrePoints / 4, 100), at(100 + metrePoints / 4, 100 + metrePoints / 4)] };
const room = { id: "e0000000-0000-4000-8000-000000000002", item_id: SURFACE_ITEM, kind: "surface", origin: "drawing",
  created_by: MEMBER, created_at: TIME, points: [at(100, 100), at(200, 100), at(200, 200), at(100, 200)] };
// A takeoff as the server reads it: the sources of its confirmed preparation only (preparation_snapshot->preparation->sources).
const source = (digest: string, fields: Record<string, unknown> = {}) => ({ document_id: FILE, document_name: "plan-fictif.pdf",
  kind: "plan", active: true, confirmed: true, plan_set_id: SET, content_hash: digest, ...fields });
const sealedBy = (digest: string, fields: Record<string, unknown> = {}) => ({ id: JOB, plan_set_id: SET, status: "completed",
  created_at: TIME, sources: [source(digest, fields)] });

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  stored = { hand_scale: null, traces: [run, room] };
  sentItemIds = [];
  vectorRows = [{ id: "f1000000-0000-4000-8000-000000000001", job_id: JOB, plan_file_id: FILE, source_page: 2, rotate: 0, size: [1190, 842], scale: verified }];
  jobs = [sealedBy(DIGEST)];
  editAnswer = { data: { outcome: "applied", revision: 5 }, error: null };
  member("engineer");
});

const read = (itemId: string | null = ITEM) => readPlanTraces(PROJECT, { planLogicalId: PLAN, planContentSha256: DIGEST, itemId });

describe("the tracés of a copy of a plan", () => {
  it("are each valued from their points, the page's size and the page's scale when a reading of these bytes gives it", async () => {
    const view = await read();
    // What the screen parses is what the server answers.
    expect(planTracesViewSchema.parse(view)).toEqual(view);
    const [page] = view.pages;
    expect(page.scale).toEqual(verified);
    expect(page.size).toEqual({ width: 1190, height: 842 });
    expect(page.traces[0].value).toMatchObject({ measure: "length", scale: { denominator: 50, provenance: { kind: "page", status: "verified" } } });
    expect((page.traces[0].value as { metres: number }).metres).toBeCloseTo(25, 9);
    expect((page.traces[1].value as { squareMetres: number }).squareMetres).toBeCloseTo((100 * MM_PER_POINT * 50 / 1000) ** 2, 9);
    expect(view.totals).toEqual([
      { itemId: ITEM, length: expect.objectContaining({ measure: "length", counted: 1, leftOut: 0, mixed: false }), surface: null },
      { itemId: SURFACE_ITEM, length: null, surface: expect.objectContaining({ measure: "surface", counted: 1 }) },
    ]);
    expect((view.totals[0].length as { total: number }).total).toBeCloseTo(25, 9);
    expect(view.names).toEqual({ [MEMBER]: "Chiffreur Fictif" });
    expect(view.edit).toEqual({ allowed: true, reason: null });
    expect(calls[0]).toEqual({ name: "read_takeoff_plan_traces", args: { p_project_id: PROJECT, p_plan_logical_id: PLAN,
      p_plan_content_sha256: DIGEST, p_item_id: ITEM } });
  });

  it("trust no scale read on other bytes: the hand scale is what remains, else the value is refused with its sentence", async () => {
    jobs = [sealedBy("b".repeat(64))];
    const unproven = await read();
    expect(unproven.pages[0].scale).toBeNull();
    expect(unproven.pages[0].traces[0].value).toEqual({ measure: "length", refused: PLAN_TRACE_SCALE_REFUSALS.no_reading });
    expect(unproven.totals[0].length).toEqual({ refused: "Aucun des tracés sélectionnés n’a de valeur : posez l’échelle avant d’en faire la somme." });
    stored = { traces: [run], hand_scale: { from: at(100, 700), to: at(300, 700), length: (200 * MM_PER_POINT * 50) / 1000, unit: "m",
      set_by: MEMBER, set_at: TIME } };
    const posed = await read();
    expect(posed.pages[0].handScale).toMatchObject({ unit: "m", setBy: MEMBER, setAt: TIME });
    expect(posed.pages[0].traces[0].value).toMatchObject({ measure: "length", scale: { provenance: { kind: "hand" } } });
    expect((posed.pages[0].traces[0].value as { metres: number }).metres).toBeCloseTo(25, 6);
  });

  it("give a page with no tracé yet, asked as the screen shows it, its size and own scale, the same rules applied", async () => {
    stored = { hand_scale: null, traces: [] };
    vectorRows = [...vectorRows, { id: "f1000000-0000-4000-8000-000000000003", job_id: JOB, plan_file_id: FILE, source_page: 3, rotate: 0, size: [1190, 842], scale: verified }];
    const probed = (page: number, sheet: Omit<typeof geometry, "rotation"> & { rotation: 0 | 90 | 180 | 270 } = geometry) => readPlanTraces(PROJECT, { planLogicalId: PLAN, planContentSha256: DIGEST, itemId: ITEM,
      probe: { page, planFileId: FILE, geometry: sheet } });
    const view = await probed(3);
    expect(planTracesViewSchema.parse(view)).toEqual(view);
    expect(view.probe).toEqual({ page: 3, size: { width: 1190, height: 842 }, scale: verified });
    expect(view.pages.map((page) => page.page)).toEqual([2]);
    // Another sheet than the reading's: no scale; a page that has tracés is read as one (no probe).
    expect((await probed(3, { ...geometry, rotation: 90 })).probe).toEqual({ page: 3, size: { width: 1190, height: 842 }, scale: null });
    expect((await probed(2)).probe).toBeNull();
    expect((await read()).probe).toBeUndefined();
  });

  it("trust no scale of a reading of another sheet, another page size or another takeoff's row", async () => {
    const candidate = scaleReadingsSha256([{ id: "f1000000-0000-4000-8000-000000000001", head: null }]);
    expect((await read()).pages[0].readingsSha256).toBe(candidate);
    vectorRows = [{ ...vectorRows[0], size: [842, 1190] }];
    // Not kept, still a candidate of the page's copy: the identity an entry computed under it sends (its fingerprint).
    expect(await read()).toMatchObject({ pages: [{ scale: null, readingsSha256: candidate }] });
    vectorRows = [{ ...vectorRows[0], size: [1190, 842], rotate: 90, calibration_check_head: "d".repeat(64) }];
    expect(await read()).toMatchObject({ pages: [{ scale: null,
      readingsSha256: scaleReadingsSha256([{ id: "f1000000-0000-4000-8000-000000000001", head: "d".repeat(64) }]) }] });
    vectorRows = [{ ...vectorRows[0], rotate: 0 }];
    jobs = [];
    // A reading of no finished analysis of the affaire is none.
    expect(await read()).toMatchObject({ pages: [{ scale: null, readingsSha256: EMPTY_SCALE_READINGS_SHA256 }] });
  });

  it("fingerprint a page's candidate readings whatever their number, as the database does", async () => {
    // The literals pgTAP checks its own computation against (takeoff-manual-poste.test.sql, section 8): none, and one
    // reading with its calibration head; ids in lower case, order of no account.
    expect(EMPTY_SCALE_READINGS_SHA256).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(scaleReadingsSha256([{ id: "D5F00000-0000-4000-8000-000000000830", head: "c".repeat(64) }]))
      .toBe("ba68180ae4668db7262efe7affc0428d84f5c603dbf718d56b28676e68e816e4");
    // A reading of an analysis of the affaire without an estimate version, no calibration check: the vector pages' read rule
    // admits it, the database counts it (section 8).
    expect(scaleReadingsSha256([{ id: "d5f00000-0000-4000-8000-000000000832", head: null }]))
      .toBe("90de90a13f0d58cf56a537e1c6863294d7e825c44c7e4e082b098e8c753031a3");
    const two = [{ id: "f1000000-0000-4000-8000-000000000002", head: null }, { id: "f1000000-0000-4000-8000-000000000001", head: "e".repeat(64) }];
    expect(scaleReadingsSha256(two)).toBe(scaleReadingsSha256([...two].reverse()));
    // 60 readings of the page: the view stays valid, one fingerprint of 64 characters; one more reading changes it.
    const many = Array.from({ length: 60 }, (_, index) => ({ ...vectorRows[0],
      id: `f2000000-0000-4000-8000-${String(index).padStart(12, "0")}`, calibration_check_head: index % 2 ? "a".repeat(64) : null }));
    vectorRows = many;
    const view = await read();
    expect(planTracesViewSchema.parse(view)).toEqual(view);
    expect(view.pages[0].readingsSha256).toBe(scaleReadingsSha256(many.map(({ id, calibration_check_head }) => ({ id,
      head: calibration_check_head ?? null }))));
    vectorRows = [...many, { ...many[0], id: "f2000000-0000-4000-8000-000000000999" }];
    expect((await read()).pages[0].readingsSha256).not.toBe(view.pages[0].readingsSha256);
  });

  it("trust only a source the takeoff sealed: active, confirmed, a plan of its own set", async () => {
    for (const fields of [{ active: false }, { confirmed: false }, { kind: "dpgf" }, { plan_set_id: "c0000000-0000-4000-8000-000000000002" }]) {
      jobs = [sealedBy(DIGEST, fields)];
      expect((await read()).pages[0].scale).toBeNull();
    }
    jobs = [{ ...sealedBy(DIGEST), sources: null } as never];
    expect((await read()).pages[0].scale).toBeNull();
  });

  it("read only the sources of a takeoff's preparation, never its whole snapshot", async () => {
    await read();
    expect(selections.get("takeoff_jobs")).toBe("id, plan_set_id, status, created_at, sources:preparation_snapshot->preparation->sources");
  });

  it("say why the member may only read them", async () => {
    sentItemIds = [ITEM];
    expect((await read()).edit).toEqual({ allowed: false, reason: "sent" });
    expect((await read(SURFACE_ITEM)).edit).toEqual({ allowed: true, reason: null });
    member("engineer", OTHER);
    expect((await read()).edit).toEqual({ allowed: false, reason: "forbidden" });
    member("director");
    expect((await read()).edit).toEqual({ allowed: false, reason: "forbidden" });
  });

  it("are not found for a member the database does not let read them", async () => {
    stored = null;
    await expect(read()).rejects.toMatchObject({ status: 404, code: "TAKEOFF_TRACES_NOT_FOUND" });
  });
});

const command = (gestures: PlanTraceCommand["gestures"]): PlanTraceCommand => ({
  command_version: 1, intent_key: "90000000-0000-4000-8000-000000000001", seen_revision: 4,
  page: { plan_logical_id: PLAN, plan_file_id: FILE, plan_generation: null, plan_content_sha256: DIGEST, page: 2, geometry },
  gestures,
});
const add = { type: "add" as const, id: TRACE, item_id: ITEM, kind: "length" as const, origin: "hand" as const, points: run.points };

describe("a command on a page", () => {
  it("goes to the database as validated, with the member's session, and its answer comes back", async () => {
    await expect(editPlanTraces(PROJECT, command([add]))).resolves.toEqual({ outcome: "applied", revision: 5 });
    // The page's tracés are read first, with the same session, for the overlap check (the add is the tracé already
    // there: a command sent again never overlaps itself).
    expect(calls).toEqual([
      { name: "read_takeoff_plan_traces", args: { p_project_id: PROJECT, p_plan_logical_id: PLAN, p_plan_content_sha256: DIGEST } },
      { name: "edit_takeoff_plan_traces", args: { p_project_id: PROJECT, p_command: command([add]) } },
    ]);
  });

  it("answers a stale revision, which is not an error", async () => {
    editAnswer = { data: { outcome: "stale", revision: 6 }, error: null };
    await expect(editPlanTraces(PROJECT, command([add]))).resolves.toEqual({ outcome: "stale", revision: 6 });
  });

  it("never carries a value", async () => {
    await expect(editPlanTraces(PROJECT, { ...command([add]), value_m: 50 })).rejects.toMatchObject({ status: 422,
      code: "TAKEOFF_TRACES_INVALID" });
    await expect(editPlanTraces(PROJECT, command([{ ...add, metres: 50 } as never]))).rejects.toMatchObject({ status: 422 });
    expect(calls).toEqual([]);
  });

  it("refuses a shape or a hand scale with its own sentence, before the database", async () => {
    const crossing = { ...add, kind: "surface" as const, points: [at(100, 100), at(200, 200), at(200, 100), at(100, 200)] };
    await expect(editPlanTraces(PROJECT, command([crossing]))).rejects.toMatchObject({ status: 422, code: "TAKEOFF_TRACES_INVALID",
      message: "Le contour de cette surface se croise : redessinez-le sans le recouper." });
    const tooShort = { type: "set_scale" as const, from: at(100, 700), to: at(101, 700), length: 5, unit: "m" as const };
    await expect(editPlanTraces(PROJECT, command([tooShort]))).rejects.toMatchObject({ status: 422,
      code: "TAKEOFF_TRACES_SCALE_REFUSED", message: PLAN_TRACE_SCALE_REFUSALS.hand_too_short });
    const implausible = { type: "set_scale" as const, from: at(100, 700), to: at(300, 700), length: 5, unit: "km" as never };
    await expect(editPlanTraces(PROJECT, command([implausible]))).rejects.toMatchObject({ status: 422, code: "TAKEOFF_TRACES_INVALID" });
    const absurd = { type: "set_scale" as const, from: at(100, 700), to: at(300, 700), length: 99_000, unit: "m" as const };
    await expect(editPlanTraces(PROJECT, command([absurd]))).rejects.toMatchObject({ status: 422,
      code: "TAKEOFF_TRACES_SCALE_REFUSED", message: PLAN_TRACE_SCALE_REFUSALS.hand_implausible });
    expect(calls).toEqual([]);
  });

  it("asks who calls before it reads the command: without a session, an invalid body says nothing of what is wrong", async () => {
    const signedOut = Object.assign(new Error("Authentification requise."), { status: 401 });
    vi.mocked(getAuthenticatedTakeoffContext).mockRejectedValueOnce(signedOut);
    await expect(editPlanTraces(PROJECT, { ...command([add]), value_m: 50 })).rejects.toBe(signedOut);
    expect(calls).toEqual([]);
  });

  it("is refused to a member who may not operate the affaire, before the database", async () => {
    member("director");
    await expect(editPlanTraces(PROJECT, command([add]))).rejects.toMatchObject({ status: 403, code: "TAKEOFF_TRACES_FORBIDDEN",
      message: PLAN_TRACE_EDIT_REFUSALS.TAKEOFF_TRACES_FORBIDDEN });
    expect(calls).toEqual([]);
  });

  it.each([
    ["TAKEOFF_TRACES_PLAN_SENT", 409],
    ["TAKEOFF_TRACES_PAGE_GEOMETRY_CONFLICT", 409],
    ["TAKEOFF_TRACES_INTENT_CONFLICT", 409],
    ["TAKEOFF_TRACES_TRACE_CONFLICT", 409],
    ["TAKEOFF_TRACES_PLAN_NOT_FOUND", 404],
    ["TAKEOFF_TRACES_ITEM_NOT_FOUND", 404],
    ["TAKEOFF_TRACES_TRACE_NOT_FOUND", 404],
    ["TAKEOFF_TRACES_FORBIDDEN", 403],
    ["TAKEOFF_TRACES_LIMIT_EXCEEDED", 400],
  ] as const)("maps the database's %s to its status and its French sentence", async (code, status) => {
    editAnswer = { data: null, error: { message: code, code: "P0001", details: "", hint: "" } };
    await expect(editPlanTraces(PROJECT, command([add]))).rejects.toMatchObject({ status, code, message: PLAN_TRACE_EDIT_REFUSALS[code] });
  });
});

describe("the overlap check of a command's adds", () => {
  const OTHER_POSTE = "d0000000-0000-4000-8000-000000000003";
  const NEW = "e0000000-0000-4000-8000-000000000009";
  // Along the first leg of `run` (ITEM's), for another poste: 350 points of paper in common.
  const over = { type: "add" as const, id: NEW, item_id: OTHER_POSTE, kind: "length" as const, origin: "hand" as const,
    points: [at(150, 100), at(500, 100)] };
  const edited = () => calls.filter((call) => call.name === "edit_takeoff_plan_traces");

  it("answers « overlap » for a run over another poste's, nothing written, until it is kept with a reason", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    await expect(editPlanTraces(PROJECT, command([over]))).resolves.toEqual({ outcome: "overlap", revision: 4,
      overlaps: [{ id: NEW, with: [{ traceId: TRACE, itemId: ITEM }] }] });
    // Kept without a reason: another poste is concerned, it is asked again.
    await expect(editPlanTraces(PROJECT, { ...command([over]), overlaps_accepted: [{ id: NEW, reason: null }] }))
      .resolves.toMatchObject({ outcome: "overlap" });
    expect(edited()).toEqual([]);
    await expect(editPlanTraces(PROJECT, { ...command([over]), overlaps_accepted: [{ id: NEW, reason: "autre_lot" }] }))
      .resolves.toEqual({ outcome: "applied", revision: 5 });
    // The database's command never sees what the member accepted; the server's log keeps it.
    expect(edited()).toEqual([{ name: "edit_takeoff_plan_traces", args: { p_project_id: PROJECT, p_command: command([over]) } }]);
    expect(log).toHaveBeenCalledWith("takeoff.plan_traces.overlap_kept", expect.objectContaining({ trace_id: NEW, reason: "autre_lot",
      with: [expect.objectContaining({ trace_id: TRACE, item_id: ITEM, same_poste: false })] }));
    expect((log.mock.calls[0]![1] as { with: Array<{ shared_paper: number }> }).with[0]!.shared_paper).toBeCloseTo(350 * MM_PER_POINT, 6);
    log.mockRestore();
  });

  it("lets a run traced twice for the same poste be kept without a reason", async () => {
    const twice = { ...over, item_id: ITEM };
    await expect(editPlanTraces(PROJECT, command([twice]))).resolves.toMatchObject({ outcome: "overlap" });
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    await expect(editPlanTraces(PROJECT, { ...command([twice]), overlaps_accepted: [{ id: NEW, reason: null }] }))
      .resolves.toEqual({ outcome: "applied", revision: 5 });
    log.mockRestore();
  });

  it("does not stop a parallel pipe 5 cm away at 1/50, nor a crossing", async () => {
    // 5 cm at 1/50 is 1 mm of paper.
    const parallel = { ...over, points: [at(150, 100 + 1 / MM_PER_POINT), at(500, 100 + 1 / MM_PER_POINT)] };
    await expect(editPlanTraces(PROJECT, command([parallel]))).resolves.toEqual({ outcome: "applied", revision: 5 });
    const crossing = { ...over, points: [at(300, 50), at(300, 150)] };
    await expect(editPlanTraces(PROJECT, command([crossing]))).resolves.toEqual({ outcome: "applied", revision: 5 });
    expect(edited()).toHaveLength(2);
  });

  it("refuses a surface over its own poste's surface (D88), filled or traced by hand, even kept « quand même »", async () => {
    const zone = { type: "add" as const, id: NEW, item_id: SURFACE_ITEM, kind: "surface" as const, origin: "drawing" as const,
      points: [at(110, 110), at(190, 110), at(190, 190), at(110, 190)] };
    const traced = { ...zone, origin: "hand" as const };
    for (const body of [command([zone]), { ...command([zone]), overlaps_accepted: [{ id: NEW, reason: null }] }, command([traced]),
      { ...command([traced]), overlaps_accepted: [{ id: NEW, reason: null }] }]) {
      await expect(editPlanTraces(PROJECT, body)).rejects.toMatchObject({ status: 409, code: "TAKEOFF_TRACES_FILL_OVERLAP",
        message: "Cette zone recouvre une surface déjà mesurée pour ce poste." });
    }
    // Over another poste's surface, it is a warning the member decides.
    await expect(editPlanTraces(PROJECT, command([{ ...traced, item_id: ITEM }]))).resolves.toMatchObject({ outcome: "overlap" });
    expect(edited()).toEqual([]);
  });

  it("leaves a command under another revision to the database, which writes nothing (« stale »)", async () => {
    editAnswer = { data: { outcome: "stale", revision: 4 }, error: null };
    await expect(editPlanTraces(PROJECT, { ...command([over]), seen_revision: 3 })).resolves.toEqual({ outcome: "stale", revision: 4 });
    expect(edited()).toHaveLength(1);
  });

  it("does not compare an add with a tracé the same command removes", async () => {
    await expect(editPlanTraces(PROJECT, command([{ type: "remove", id: TRACE }, over]))).resolves.toEqual({ outcome: "applied", revision: 5 });
    expect(edited()).toHaveLength(1);
  });

  it("refuses, before any comparison, a page holding more points than it keeps", async () => {
    stored = { hand_scale: null, traces: Array.from({ length: 20 }, (_, index) => ({ ...run,
      id: `e1000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      points: Array.from({ length: 1000 }, (__, point) => at(100 + point, 300 + index)) })) };
    await expect(editPlanTraces(PROJECT, command([over]))).rejects.toMatchObject({ status: 400, code: "TAKEOFF_TRACES_LIMIT_EXCEEDED",
      message: PLAN_TRACE_EDIT_REFUSALS.TAKEOFF_TRACES_LIMIT_EXCEEDED });
    expect(edited()).toEqual([]);
  });

  it("refuses an accepted overlap that names no add", async () => {
    await expect(editPlanTraces(PROJECT, { ...command([over]), overlaps_accepted: [{ id: TRACE, reason: null }] }))
      .rejects.toMatchObject({ status: 422, code: "TAKEOFF_TRACES_INVALID" });
    expect(calls).toEqual([]);
  });
});
