import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("./feature-flags", () => ({ assertTakeoffEnabled: vi.fn(async () => undefined), isTakeoffHandAnalysisEnabled: vi.fn() }));
vi.mock("./plan-copy-digest-server", () => ({ readPlanCopyBytes: vi.fn() }));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { isTakeoffHandAnalysisEnabled } from "./feature-flags";
import { HAND_ANALYSIS_REFUSALS, handAnalysisRequestSchema } from "./hand-analysis-contracts";
import { openHandAnalysis, readHandAnalysisPlans } from "./hand-analysis-server";
import { readPlanCopyBytes } from "./plan-copy-digest-server";
import { buildDeducedTakeoffPreparation } from "./preparation-from-dossier";
import { toPreparationPlanSource } from "./preparation-sources";
import { parsePreparationSnapshot } from "./preparation-source-loader";
import { sha256Hex } from "./sha256";
import { rectangleOutline } from "./shared-bands/geometry";
import type { TakeoffPlanArea } from "./plan-areas";

// « Mesurer ce plan à la main » over a database double: what the server reads itself (the copy's bytes, their digest and
// page count), what it takes from the confirmed preparation (through the reader: its digest and retained pages), what it
// sends (the session's member and tenant, the sealed snapshot), and each refusal in French.
// Fictional identifiers.

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TENANT = "77777777-7777-4777-8777-777777777777";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const SET = "33333333-3333-4333-8333-333333333333";
const FILE = "44444444-4444-4444-8444-444444444444";
const OTHER = "44444444-4444-4444-8444-444444444445";
const PIECE = "55555555-5555-4555-8555-555555555555";
const JOB = "f0000000-0000-4000-8000-00000000000a";
const INTENT = "e0000000-0000-4000-8000-000000000001";

const row = (id: string, name: string) => ({ id, plan_set_id: SET, file_path: `${TENANT}/${SET}/${id}/${name}`, file_name: name,
  file_size_bytes: 1234, file_hash: null, page_count: null, updated_at: "2026-12-09T08:00:00+00:00", metadata: null });
let files = [row(FILE, "plan-fictif-r1.pdf"), row(OTHER, "plan-fictif-r2.pdf")];
let sets = [{ id: SET }];
let bytes: Uint8Array<ArrayBuffer>;
let answer: { data: unknown; error: { message: string; details?: string; code?: string } | null };
type PlanRow = { plan_file_id: string; plan_logical_id: string | null; refusal: string | null; job_id: string | null;
  content_sha256: string | null; pages: number[] | null; page_count: number | null };
/** What public.read_takeoff_hand_analysis_plans answers: by default, FILE confirmed whole with the bytes read. */
let plans: PlanRow[];
const plan = (values: Partial<PlanRow> = {}): PlanRow => ({ plan_file_id: FILE, plan_logical_id: PIECE, refusal: null, job_id: null,
  content_sha256: sha256Hex(bytes), pages: [], page_count: null, ...values });
const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
/** The request an intention key already opened (a retry), and the affaire's preparation revision, as the service reads them. */
let replay: { id: string; intent: string; manifest: unknown } | null;
let confirmedAreas: TakeoffPlanArea[];
const serviceRows: Record<string, () => unknown> = {
  affaire_briefs: () => null,
  takeoff_launch_requests: () => replay,
  takeoff_jobs: () => (replay ? { id: JOB } : null),
  takeoff_item_answer_publications: () => (replay ? { answer_count: 5 } : null),
  takeoff_preparations: () => ({ revision: 4, confirmed_snapshot: { preparation: { scope: { plan_areas: confirmedAreas } } } }),
};
const serviceTable = (name: string) => {
  const builder = { select: () => builder, eq: () => builder,
    maybeSingle: async () => ({ data: serviceRows[name]!(), error: null }) };
  return builder;
};

function member(tenantRole = "engineer") {
  const table = (rows: () => unknown[]) => {
    let ids: string[] | null = null;
    const builder = { select: () => builder, eq: () => builder, is: () => builder,
      in: (_column: string, values: string[]) => { ids = values; return builder; },
      then: (resolve: (value: unknown) => unknown) =>
        resolve({ data: (rows() as Array<{ id: string }>).filter(({ id }) => !ids || ids.includes(id)), error: null }) };
    return builder;
  };
  return {
    context: { supabase: { from: (name: string) => table(() => name === "plan_files" ? files : sets) }, tenantId: TENANT,
      userId: MEMBER, tenantRole },
    project: { id: PROJECT, tenant_id: TENANT, user_id: MEMBER, is_archived: false },
  };
}

const request = (values: Record<string, unknown> = {}) =>
  handAnalysisRequestSchema.parse({ intent_key: INTENT, plan_file_id: FILE, pages: null, ...values });

beforeEach(async () => {
  vi.clearAllMocks();
  calls.length = 0;
  files = [row(FILE, "plan-fictif-r1.pdf"), row(OTHER, "plan-fictif-r2.pdf")];
  sets = [{ id: SET }];
  const pdf = await PDFDocument.create();
  for (let page = 0; page < 3; page += 1) pdf.addPage([200, 200]);
  bytes = new Uint8Array(await pdf.save());
  answer = { data: [{ job_id: JOB, request_id: INTENT, plan_logical_id: PIECE, answer_count: 5, replayed: false }], error: null };
  plans = [plan()];
  replay = null;
  confirmedAreas = [];
  vi.mocked(requireAffaireAccess).mockResolvedValue(member() as never);
  vi.mocked(isTakeoffHandAnalysisEnabled).mockResolvedValue(true);
  vi.mocked(readPlanCopyBytes).mockImplementation(async () => bytes);
  vi.mocked(createServiceRoleClient).mockReturnValue({
    from: serviceTable,
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return name === "read_takeoff_hand_analysis_plans" ? { data: plans, error: null } : answer;
    }),
  } as never);
});

/** The commands sent, the reader's calls aside. */
const commands = () => calls.filter(({ name }) => name === "open_takeoff_hand_analysis");

describe("openHandAnalysis", () => {
  it("refuses a concurrent change of scope on identical pages before issuing the manual command", async () => {
    await expect(openHandAnalysis(PROJECT, request({ preparation_revision: 3 }))).rejects.toMatchObject({
      status: 409, code: "TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED",
    });
    expect(commands()).toHaveLength(0);
    await openHandAnalysis(PROJECT, request({ preparation_revision: 4 }));
    expect(commands()).toHaveLength(1);
  });

  it("keeps a confirmed page correction when projecting a contour into hand analysis", async () => {
    files[0] = row(FILE, "Synoptique.pdf");
    const source = { ...toPreparationPlanSource(files[0]!), content_hash: sha256Hex(bytes), confirmed: true,
      reviewed_views: [{ page: 1, kind: "implantation" as const }], reviewed_page_count: 3, sealed_page_count: 3 };
    const preparation = buildDeducedTakeoffPreparation({ planSetId: SET, sources: [source] });
    preparation.scope.plan_areas = [{ id: "c85115f5-4024-4920-ad2d-241b14a30001", document_id: FILE, source_sha256: sha256Hex(bytes),
      mode: "include", page: 1, label: "Atelier", outline: rectangleOutline({ x: 0.2, y: 0.1 }, { x: 0.3, y: 0.9 }) }];
    const saved = serviceRows.takeoff_preparations;
    try {
      serviceRows.takeoff_preparations = () => ({ revision: 4, confirmed_snapshot: { preparation } });
      await openHandAnalysis(PROJECT, request());
      const read = parsePreparationSnapshot(commands()[0]?.args.p_snapshot)?.preparation;
      expect(read?.sources[0]?.reviewed_views).toEqual(source.reviewed_views);
      expect(read?.sources[0]?.reviewed_page_count).toBe(3);
      expect(read?.scope.plan_areas).toEqual(preparation.scope.plan_areas);
    } finally {
      serviceRows.takeoff_preparations = saved;
    }
  });

  it("keeps an explicit reference out of manual measurement, even when opened directly", async () => {
    const source = { ...toPreparationPlanSource(files[0]!), content_hash: sha256Hex(bytes), confirmed: true, plan_scope: "reference" as const };
    const layout = { ...toPreparationPlanSource(files[1]!), content_hash: "b".repeat(64), confirmed: true };
    const preparation = buildDeducedTakeoffPreparation({ planSetId: SET, sources: [layout, source] });
    const saved = serviceRows.takeoff_preparations;
    try {
      serviceRows.takeoff_preparations = () => ({ revision: 4, confirmed_snapshot: { preparation } });
      expect((await readHandAnalysisPlans(PROJECT)).plans[0]).toMatchObject({
        plan_file_id: FILE, state: "unavailable", reason: expect.stringContaining("Référence uniquement"),
      });
      await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ code: "TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED" });
      expect(commands()).toHaveLength(0);
    } finally {
      serviceRows.takeoff_preparations = saved;
    }
  });

  it("retains the mixed PDF's confirmed supporting pages alongside a scoped page", async () => {
    const text = "Atelier uniquement";
    const source = { ...toPreparationPlanSource(files[0]!), content_hash: sha256Hex(bytes), confirmed: true, sealed_page_count: 3,
      drawing_view: { kind: "mixte" as const, pages: [{ page: 2, kind: "coupe" as const }, { page: 3, kind: "synoptique" as const }] } };
    const preparation = buildDeducedTakeoffPreparation({ planSetId: SET, sources: [source] });
    preparation.scope.instruction = { text, mode: "areas" };
    preparation.scope.confirmed = true;
    preparation.scope.plan_areas = [{ id: "c85115f5-4024-4920-ad2d-241b14a30001", document_id: FILE, source_sha256: sha256Hex(bytes),
      mode: "include", page: 1, label: "Atelier", outline: rectangleOutline({ x: 0.2, y: 0.1 }, { x: 0.3, y: 0.9 }) }];
    const saved = { ...serviceRows };
    try {
      serviceRows.affaire_briefs = () => ({ generation_metadata: { scope_instruction: preparation.scope.instruction } });
      serviceRows.takeoff_preparations = () => ({ revision: 4, confirmed_snapshot: { preparation } });
      await openHandAnalysis(PROJECT, request());
      const read = parsePreparationSnapshot(commands()[0]?.args.p_snapshot)?.preparation;
      expect(read?.scope.instruction?.text).toBe(text);
      expect(read?.sources[0]?.drawing_view).toEqual(source.drawing_view);
    } finally {
      Object.assign(serviceRows, saved);
    }
  });

  it.each(["synoptique", "coupe", "detail"] as const)("reopens a separate %s only with its confirmed dossier", async (kind) => {
    const source = { ...toPreparationPlanSource(files[0]!), content_hash: sha256Hex(bytes), confirmed: true, sealed_page_count: 3,
      drawing_view: { kind } };
    const layout = { ...toPreparationPlanSource(files[1]!), content_hash: "b".repeat(64), confirmed: true, sealed_page_count: 1,
      drawing_view: { kind: "implantation" as const } };
    const preparation = buildDeducedTakeoffPreparation({ planSetId: SET, sources: [layout, source] });
    preparation.scope.instruction = { text: "Atelier uniquement", mode: "areas" };
    preparation.scope.confirmed = true;
    const saved = { ...serviceRows };
    try {
      serviceRows.affaire_briefs = () => ({ generation_metadata: { scope_instruction: preparation.scope.instruction } });
      serviceRows.takeoff_preparations = () => ({ revision: 4, confirmed_snapshot: { preparation } });
      preparation.scope.confirmed = false;
      await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ code: "TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED" });
      expect(commands()).toHaveLength(0);
      preparation.scope.confirmed = true;
      preparation.scope.plan_areas = [{ id: "c85115f5-4024-4920-ad2d-241b14a30001", document_id: OTHER, source_sha256: layout.content_hash,
        mode: "include", page: 1, label: "Atelier", outline: rectangleOutline({ x: 0.2, y: 0.1 }, { x: 0.3, y: 0.9 }) }];
      await openHandAnalysis(PROJECT, request());
      const stored = JSON.parse(JSON.stringify(commands()[0]?.args.p_snapshot));
      const snapshot = parsePreparationSnapshot(stored);
      expect(snapshot?.preparation.scope.instruction).toEqual(preparation.scope.instruction);
      expect(snapshot?.preparation.scope.plan_areas).toEqual([]);
      expect(snapshot?.preparation.sources).toMatchObject([{ document_id: FILE, drawing_view: { kind } }]);
      expect(parsePreparationSnapshot(snapshot)?.readiness.can_launch).toBe(true);
      expect(() => parsePreparationSnapshot({ ...stored, hand_plan_id: undefined })).toThrow();
      expect(() => parsePreparationSnapshot({ ...stored, hand_plan_id: OTHER })).toThrow();
    } finally {
      Object.assign(serviceRows, saved);
    }
  });

  it("carries only the confirmed contours of the opened copy into the manual analysis", async () => {
    const area: TakeoffPlanArea = { id: "c85115f5-4024-4920-ad2d-241b14a30001", document_id: FILE, source_sha256: sha256Hex(bytes),
      mode: "exclude", page: 2, label: "Local AEP fictif", outline: rectangleOutline({ x: 0.2, y: 0.1 }, { x: 0.3, y: 0.9 }) };
    confirmedAreas = [area, { ...area, id: "c85115f5-4024-4920-ad2d-241b14a30002", document_id: OTHER }];
    await openHandAnalysis(PROJECT, request());
    expect(parsePreparationSnapshot(commands()[0]?.args.p_snapshot)?.preparation.scope.plan_areas).toEqual([area]);
  });

  it("seals the confirmed copy by the digest and page count of the bytes it read itself, for the session's member", async () => {
    const opened = await openHandAnalysis(PROJECT, request());
    expect(opened).toEqual({ job_id: JOB, plan_key: PIECE, answer_count: 5, replayed: false });
    expect(commands()).toHaveLength(1);
    const { args } = commands()[0]!;
    expect(args).toMatchObject({ p_tenant_id: TENANT, p_project_id: PROJECT, p_actor: MEMBER, p_intent_key: INTENT,
      p_plan_file_id: FILE, p_content_sha256: sha256Hex(bytes), p_page_count: 3, p_pages: [] });
    const snapshot = parsePreparationSnapshot(args.p_snapshot);
    expect(snapshot).toMatchObject({ confirmed_by: MEMBER, preparation_revision: 4 });
    expect(args.p_snapshot).not.toHaveProperty("execution_selection");
    expect(snapshot?.preparation.processing).toEqual({ level: null, provider: "auto" });
    expect(snapshot?.preparation.sources).toEqual([expect.objectContaining({ document_id: FILE, content_hash: sha256Hex(bytes),
      pages: [], plan_set_id: SET, active: true })]);
  });

  it("opens the pages the confirmed preparation retains, when the confirmation named the same", async () => {
    plans = [plan({ pages: [1, 3], page_count: 3 })];
    await openHandAnalysis(PROJECT, request({ pages: [1, 3] }));
    expect(commands()[0]!.args.p_pages).toEqual([1, 3]);
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 409,
      code: "TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED" });
    expect(commands()).toHaveLength(1);
  });

  it("refuses pages the confirmation named that the preparation does not retain, before reading the file", async () => {
    await expect(openHandAnalysis(PROJECT, request({ pages: [2] }))).rejects.toMatchObject({ status: 409,
      message: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED });
    expect(readPlanCopyBytes).not.toHaveBeenCalled();
    expect(commands()).toHaveLength(0);
  });

  it("refuses a plan the preparation does not confirm, or bytes other than the ones it confirmed", async () => {
    plans = [plan({ refusal: "TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED", content_sha256: null, pages: null })];
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 409,
      message: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED });
    expect(readPlanCopyBytes).not.toHaveBeenCalled();
    plans = [plan({ content_sha256: "b".repeat(64) })];
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 409,
      code: "TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED" });
    expect(commands()).toHaveLength(0);
  });

  it("says the copy changed when its page count is not the one the preparation knows, or misses a retained page", async () => {
    plans = [plan({ page_count: 4 })];
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 409,
      code: "TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED" });
    plans = [plan({ pages: [2, 5] })];
    await expect(openHandAnalysis(PROJECT, request({ pages: [2, 5] }))).rejects.toMatchObject({ status: 409,
      code: "TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED" });
    expect(commands()).toHaveLength(0);
  });

  it("only replays a revision-bound gesture for the same sealed preparation", async () => {
    replay = { id: INTENT, intent: "hand_measure", manifest: { preparation: { revision: 4 },
      plans: [{ plan_file_id: FILE, logical_id: PIECE, pages: [] }] } };
    await expect(openHandAnalysis(PROJECT, request({ preparation_revision: 4 }))).resolves.toMatchObject({ job_id: JOB, replayed: true });
    await expect(openHandAnalysis(PROJECT, request({ preparation_revision: 5 }))).rejects.toMatchObject({
      status: 409, code: "TAKEOFF_HAND_ANALYSIS_INTENT_REUSED",
    });
    expect(commands()).toHaveLength(0);
  });

  it("checks a concurrent winner for a revision-bound gesture", async () => {
    answer = { data: [{ job_id: JOB, request_id: INTENT, plan_logical_id: PIECE, answer_count: 5, replayed: true }], error: null };
    vi.mocked(readPlanCopyBytes).mockImplementationOnce(async () => {
      replay = { id: INTENT, intent: "hand_measure", manifest: { preparation: { revision: 3 },
        plans: [{ plan_file_id: FILE, logical_id: PIECE, pages: [] }] } };
      return bytes;
    });
    await expect(openHandAnalysis(PROJECT, request({ preparation_revision: 4 }))).rejects.toMatchObject({
      status: 409, code: "TAKEOFF_HAND_ANALYSIS_INTENT_REUSED",
    });
    expect(commands()).toHaveLength(1);
  });

  it("answers a retry of the same gesture with the analysis it opened, whatever the screen's rule says now", async () => {
    replay = { id: INTENT, intent: "hand_measure", manifest: { plans: [{ plan_file_id: FILE, logical_id: PIECE, pages: [] }] } };
    plans = [plan({ refusal: "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED", job_id: JOB })];
    await expect(openHandAnalysis(PROJECT, request())).resolves.toEqual({ job_id: JOB, plan_key: PIECE, answer_count: 5,
      replayed: true });
    await expect(openHandAnalysis(PROJECT, request({ plan_file_id: OTHER }))).rejects.toMatchObject({ status: 409,
      code: "TAKEOFF_HAND_ANALYSIS_INTENT_REUSED" });
    replay = { ...replay, intent: "initial" };
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ code: "TAKEOFF_HAND_ANALYSIS_INTENT_REUSED" });
    expect(commands()).toHaveLength(0);
    expect(readPlanCopyBytes).not.toHaveBeenCalled();
  });

  it("sends the member to the analysis the plan already has, as the reader says it", async () => {
    plans = [plan({ refusal: "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED", job_id: JOB })];
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 409,
      code: "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED", details: { jobId: JOB } });
    expect(commands()).toHaveLength(0);
  });

  it("says the company's flag is off before reading anything", async () => {
    vi.mocked(isTakeoffHandAnalysisEnabled).mockResolvedValue(false);
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 403, code: "TAKEOFF_HAND_ANALYSIS_DISABLED" });
    expect(readPlanCopyBytes).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it("refuses a member who may not operate the affaire's marks before any command", async () => {
    vi.mocked(requireAffaireAccess).mockResolvedValue(member("director") as never);
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 403,
      message: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_FORBIDDEN });
    expect(calls).toHaveLength(0);
  });

  it("does not open a plan of another affaire, or one the member's session cannot read", async () => {
    sets = [];
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 404, code: "TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND" });
    sets = [{ id: SET }];
    files = [];
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 404 });
    files = [row(FILE, "plan-fictif-r1.pdf")];
    plans = [];
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 404 });
    expect(commands()).toHaveLength(0);
  });

  it("says a file that is absent or does not open as a PDF, without any command", async () => {
    vi.mocked(readPlanCopyBytes).mockResolvedValueOnce(null);
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 422, code: "TAKEOFF_HAND_ANALYSIS_UNREADABLE" });
    bytes = new TextEncoder().encode("pas un PDF");
    plans = [plan()];
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 422,
      message: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_UNREADABLE });
    expect(commands()).toHaveLength(0);
  });

  it("sends the member to the analysis opened meanwhile, as the database names it", async () => {
    answer = { data: null, error: { message: "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED", details: JOB, code: "55000" } };
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 409,
      code: "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED", details: { jobId: JOB },
      message: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED });
  });

  it.each([
    ["TAKEOFF_HAND_ANALYSIS_NO_LIST", 409, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NO_LIST],
    ["TAKEOFF_HAND_ANALYSIS_PLAN_REPLACED", 409, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_PLAN_REPLACED],
    ["TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED", 409, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED],
    ["TAKEOFF_HAND_ANALYSIS_READING_RUNNING", 409, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_READING_RUNNING],
    ["TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED", 409, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED],
    ["TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED", 409, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED],
    ["TAKEOFF_LAUNCH_DOSSIER_CHANGED", 409, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_LIST_CHANGED],
    ["TAKEOFF_HAND_ANALYSIS_INTENT_REUSED", 409, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_INTENT_REUSED],
    ["TAKEOFF_HAND_ANALYSIS_FORBIDDEN", 403, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_FORBIDDEN],
    ["TAKEOFF_HAND_ANALYSIS_DISABLED", 403, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_DISABLED],
    ["TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND", 404, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND],
    ["TAKEOFF_HAND_ANALYSIS_INVALID", 422, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_INVALID],
  ])("words the database's refusal %s by its own cause", async (code, status, message) => {
    answer = { data: null, error: { message: code, details: "" } };
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status, message });
  });

  it("answers a replayed intention as the database does", async () => {
    answer = { data: [{ job_id: JOB, request_id: INTENT, plan_logical_id: PIECE, answer_count: 5, replayed: true }], error: null };
    expect(await openHandAnalysis(PROJECT, request())).toMatchObject({ job_id: JOB, replayed: true });
  });
});

describe("readHandAnalysisPlans", () => {
  it("offers nothing when the company's flag is off, or to a member who is not the affaire's operator", async () => {
    vi.mocked(isTakeoffHandAnalysisEnabled).mockResolvedValue(false);
    expect(await readHandAnalysisPlans(PROJECT)).toEqual({ offered: false, plans: [] });
    vi.mocked(isTakeoffHandAnalysisEnabled).mockResolvedValue(true);
    vi.mocked(requireAffaireAccess).mockResolvedValue(member("director") as never);
    expect(await readHandAnalysisPlans(PROJECT)).toEqual({ offered: false, plans: [] });
    expect(calls).toHaveLength(0);
  });

  it("lists each current copy with what the command would answer the member and the pages its confirmation retains", async () => {
    const replaced = "44444444-4444-4444-8444-444444444446";
    files.push(row(replaced, "plan-fictif-r0.pdf"));
    plans = [
      plan({ plan_file_id: OTHER, plan_logical_id: OTHER, refusal: "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED", job_id: JOB }),
      plan({ pages: [2, 7], page_count: 9 }),
      plan({ plan_file_id: replaced, refusal: "TAKEOFF_HAND_ANALYSIS_PLAN_REPLACED" }),
    ];
    const read = await readHandAnalysisPlans(PROJECT);
    expect(calls[0]).toEqual({ name: "read_takeoff_hand_analysis_plans",
      args: { p_tenant_id: TENANT, p_project_id: PROJECT, p_actor: MEMBER } });
    expect(read).toEqual({ offered: true, plans: [
      { plan_file_id: FILE, plan_key: PIECE, name: "plan-fictif-r1.pdf", page_count: 9, pages: [2, 7], state: "open", job_id: null, reason: null },
      { plan_file_id: OTHER, plan_key: OTHER, name: "plan-fictif-r2.pdf", page_count: null, pages: null, state: "analysed", job_id: JOB, reason: null },
    ] });
  });

  it("says why a plan cannot be opened now", async () => {
    plans = [plan({ refusal: "TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED", content_sha256: null, pages: null })];
    expect((await readHandAnalysisPlans(PROJECT)).plans).toEqual([expect.objectContaining({ state: "unavailable",
      reason: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED })]);
  });
});
