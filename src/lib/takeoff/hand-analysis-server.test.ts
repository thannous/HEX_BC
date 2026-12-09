import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("./feature-flags", () => ({ assertTakeoffEnabled: vi.fn(async () => undefined), isTakeoffHandAnalysisEnabled: vi.fn() }));
vi.mock("./plan-copy-digest-server", () => ({ readPlanCopyBytes: vi.fn() }));
vi.mock("./preparation-repository", () => ({ readPreparationRecord: vi.fn() }));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { isTakeoffHandAnalysisEnabled } from "./feature-flags";
import { HAND_ANALYSIS_REFUSALS, handAnalysisRequestSchema } from "./hand-analysis-contracts";
import { openHandAnalysis, readHandAnalysisPlans } from "./hand-analysis-server";
import { readPlanCopyBytes } from "./plan-copy-digest-server";
import { createEmptyTakeoffPreparation } from "./preparation";
import { readPreparationRecord } from "./preparation-repository";
import { parsePreparationSnapshot } from "./preparation-source-loader";
import { getPreparationPlanSourceVersion, toPreparationPlanSource } from "./preparation-sources";
import { sha256Hex } from "./sha256";

// « Mesurer ce plan à la main » over a database double: what the server reads itself (the copy's bytes, their digest and
// page count), what it sends (the session's member and tenant, the sealed snapshot), and each refusal in French.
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
let bytes: Uint8Array;
let answer: { data: unknown; error: { message: string; details?: string; code?: string } | null };
const calls: Array<{ name: string; args: Record<string, unknown> }> = [];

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
  bytes = await pdf.save();
  answer = { data: [{ job_id: JOB, request_id: INTENT, plan_logical_id: PIECE, answer_count: 5, replayed: false }], error: null };
  vi.mocked(requireAffaireAccess).mockResolvedValue(member() as never);
  vi.mocked(isTakeoffHandAnalysisEnabled).mockResolvedValue(true);
  vi.mocked(readPlanCopyBytes).mockImplementation(async () => bytes);
  vi.mocked(readPreparationRecord).mockResolvedValue(null);
  vi.mocked(createServiceRoleClient).mockReturnValue({
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => { calls.push({ name, args }); return answer; }),
  } as never);
});

describe("openHandAnalysis", () => {
  it("seals the copy by the digest and page count of the bytes it read itself, for the session's member", async () => {
    const opened = await openHandAnalysis(PROJECT, request());
    expect(opened).toEqual({ job_id: JOB, plan_key: PIECE, answer_count: 5, replayed: false });
    expect(calls).toHaveLength(1);
    const { name, args } = calls[0]!;
    expect(name).toBe("open_takeoff_hand_analysis");
    expect(args).toMatchObject({ p_tenant_id: TENANT, p_project_id: PROJECT, p_actor: MEMBER, p_intent_key: INTENT,
      p_plan_file_id: FILE, p_content_sha256: sha256Hex(bytes), p_page_count: 3, p_pages: [] });
    const snapshot = parsePreparationSnapshot(args.p_snapshot);
    expect(snapshot).toMatchObject({ confirmed_by: MEMBER });
    expect(args.p_snapshot).not.toHaveProperty("execution_selection");
    expect(snapshot?.preparation.processing).toEqual({ level: null, provider: "auto" });
    expect(snapshot?.preparation.sources).toEqual([expect.objectContaining({ document_id: FILE, content_hash: sha256Hex(bytes),
      pages: [], plan_set_id: SET, active: true })]);
  });

  it("opens the pages retained in « Préparer le métré », when the confirmation named the same", async () => {
    const source = { ...toPreparationPlanSource(files[0]!), source_version: getPreparationPlanSourceVersion(files[0]!), pages: [3, 1] };
    vi.mocked(readPreparationRecord).mockResolvedValue({ revision: 2, confirmed_snapshot: null, confirmed_at: null,
      draft: { ...createEmptyTakeoffPreparation(), sources: [source] } } as never);
    await openHandAnalysis(PROJECT, request({ pages: [1, 3] }));
    expect(calls[0]!.args.p_pages).toEqual([1, 3]);
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 409,
      code: "TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED" });
    expect(calls).toHaveLength(1);
  });

  it("refuses pages the confirmation named that the member did not retain", async () => {
    await expect(openHandAnalysis(PROJECT, request({ pages: [2] }))).rejects.toMatchObject({ status: 409,
      message: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED });
    expect(calls).toHaveLength(0);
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
    expect(calls).toHaveLength(0);
  });

  it("says a file that is absent or does not open as a PDF, without any command", async () => {
    vi.mocked(readPlanCopyBytes).mockResolvedValueOnce(null);
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 422, code: "TAKEOFF_HAND_ANALYSIS_UNREADABLE" });
    bytes = new TextEncoder().encode("pas un PDF");
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 422,
      message: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_UNREADABLE });
    expect(calls).toHaveLength(0);
  });

  it("sends the member to the analysis the plan already has", async () => {
    answer = { data: null, error: { message: "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED", details: JOB, code: "55000" } };
    await expect(openHandAnalysis(PROJECT, request())).rejects.toMatchObject({ status: 409,
      code: "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED", details: { jobId: JOB },
      message: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED });
  });

  it.each([
    ["TAKEOFF_HAND_ANALYSIS_NO_LIST", 409, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NO_LIST],
    ["TAKEOFF_HAND_ANALYSIS_PLAN_REPLACED", 409, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_PLAN_REPLACED],
    ["TAKEOFF_HAND_ANALYSIS_READING_RUNNING", 409, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_READING_RUNNING],
    ["TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED", 409, HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED],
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

  it("lists each current copy with what the command would answer the member", async () => {
    const replaced = "44444444-4444-4444-8444-444444444446";
    files.push(row(replaced, "plan-fictif-r0.pdf"));
    answer = { data: [
      { plan_file_id: OTHER, plan_logical_id: OTHER, refusal: "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED", job_id: JOB },
      { plan_file_id: FILE, plan_logical_id: PIECE, refusal: null, job_id: null },
      { plan_file_id: replaced, plan_logical_id: PIECE, refusal: "TAKEOFF_HAND_ANALYSIS_PLAN_REPLACED", job_id: null },
    ], error: null };
    const read = await readHandAnalysisPlans(PROJECT);
    expect(calls[0]).toEqual({ name: "read_takeoff_hand_analysis_plans",
      args: { p_tenant_id: TENANT, p_project_id: PROJECT, p_actor: MEMBER } });
    expect(read).toEqual({ offered: true, plans: [
      { plan_file_id: FILE, plan_key: PIECE, name: "plan-fictif-r1.pdf", page_count: null, pages: null, state: "open", job_id: null, reason: null },
      { plan_file_id: OTHER, plan_key: OTHER, name: "plan-fictif-r2.pdf", page_count: null, pages: null, state: "analysed", job_id: JOB, reason: null },
    ] });
  });

  it("says why a plan cannot be opened now", async () => {
    answer = { data: [{ plan_file_id: FILE, plan_logical_id: PIECE, refusal: "TAKEOFF_HAND_ANALYSIS_NO_LIST", job_id: null }], error: null };
    expect((await readHandAnalysisPlans(PROJECT)).plans).toEqual([expect.objectContaining({ state: "unavailable",
      reason: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NO_LIST })]);
  });
});
