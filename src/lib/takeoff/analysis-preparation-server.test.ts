import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { createEmptyTakeoffPreparation, type TakeoffPreparation, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { loadPreparation } from "@/lib/takeoff/preparation-server";
import { readTakeoffAnalysisSettings } from "./analysis-settings-server";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/preparation-server", () => ({ loadPreparation: vi.fn() }));
vi.mock("@/lib/takeoff/launch-dossier-server", () => ({ readDossierPlanSet: vi.fn().mockResolvedValue({ id: "dossier-set", files: [] }) }));
vi.mock("./feature-flags", () => ({ assertTakeoffEnabled: vi.fn() }));
vi.mock("./analysis-review-preview-server", () => ({ readTakeoffAnalysisReview: vi.fn().mockResolvedValue(null), readAnalysisPlanReviews: vi.fn() }));
vi.mock("./item-list-server", () => ({ readSealedItemListItems: vi.fn() }));

// A fictional affaire, a request launched on two of its three plans and not started.
const tenantId = "tenant", projectId = "affaire", requestId = "request";
const A = "50000000-0000-4000-8000-00000000000a", B = "50000000-0000-4000-8000-00000000000b", C = "50000000-0000-4000-8000-00000000000c";
const digest = "a".repeat(64);
const plan = (id: string): TakeoffPreparationSource => ({
  document_id: id, document_name: `Plan fictif ${id}.pdf`, kind: "plan", revision: null, source_version: "v1", pages: [],
  active: true, confirmed: true, plan_set_id: "dossier-set", file_path: null, page_count: null, logical_document_id: null,
  content_hash: null, source_updated_at: null, mime_type: "application/pdf", page_triage: null,
});
function preparation(): TakeoffPreparation {
  return { ...createEmptyTakeoffPreparation(), objective: "count", objective_confirmed: true, sources: [plan(A), plan(B), plan(C)],
    conventions: { unit: "u", measurement_basis: "documented", calibration: null, purchase: null, confirmed: true } };
}

type Rows = Record<string, { filters: Record<string, string>; data: unknown }>;
/** A client whose every read must carry the filters given, and answers its row. */
function client(rows: Rows) {
  return { from(table: string) {
    const source = rows[table];
    if (!source) throw new Error(`Lecture inattendue de ${table}`);
    const filters: Record<string, string> = {};
    const result = () => {
      expect(filters).toEqual(source.filters);
      return Promise.resolve({ data: source.data, error: null });
    };
    const query = { select: () => query, eq: (key: string, value: string) => { filters[key] = value; return query; },
      order: () => query, limit: () => query, maybeSingle: result, then: (resolve: (value: unknown) => unknown) => result().then(resolve) };
    return query;
  } };
}

function member(request: Record<string, unknown>, jobs: unknown[] = []) {
  return client({
    takeoff_launch_requests: { filters: { tenant_id: tenantId, project_id: projectId, id: requestId },
      data: { id: requestId, item_list_revision_id: null, ...request } },
    takeoff_jobs: { filters: { tenant_id: tenantId, project_id: projectId, launch_request_id: requestId }, data: jobs },
    takeoff_list_revisions: { filters: { tenant_id: tenantId, project_id: projectId },
      data: { item_count: 7, sources: { kind: "dpgf", filename: "dpgf-fictive.xlsx" } } },
  });
}

/** The request's sealed columns, and whether the measuring order applies (the three activations of a list's reading). */
function sealed(data: Record<string, unknown>, { listOrder = true } = {}) {
  const service = { ...client({ takeoff_launch_requests: { filters: { tenant_id: tenantId, project_id: projectId, id: requestId },
    data: { preparation_snapshot: null, brief_framing: null, selected_plans: null, ...data } } }),
  rpc: vi.fn(async (name: string) => ({ data: name === "takeoff_item_list_order_is_active" ? listOrder : true, error: null })) };
  vi.mocked(createServiceRoleClient).mockReturnValue(service as never);
  return service;
}

beforeEach(() => vi.clearAllMocks());

describe("the settings of a reading launched but not started", () => {
  it("say what the preparation confirmed with the request will read, and why it waits", async () => {
    vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { tenantId,
      supabase: member({ state: "blocked", reason_code: "ITEM_LIST_TO_PREPARE" }) } } as never);
    sealed({ brief_framing: { choice: { objective: "count", useSavedPreparation: true }, preparation: preparation(), preparationRevision: 4 },
      selected_plans: { [A]: { version: digest, sha256: digest }, [B]: { version: digest, sha256: digest } } });

    const settings = await readTakeoffAnalysisSettings(projectId, { kind: "request", id: requestId });

    expect(settings.preparation).toEqual({
      plans: "2 plans", measures: "Comptages", method: "Quantités documentaires", scope: "Tous les ouvrages des plans retenus",
      items: null, points: "Aucun point ouvert", waiting: "Démarre dès que les postes sont choisis.",
    });
    expect(loadPreparation).not.toHaveBeenCalled();
  });

  it("read the affaire's saved preparation, with the member's own session, when the request sealed none", async () => {
    const supabase = member({ state: "evaluating", reason_code: null });
    vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { tenantId, supabase } } as never);
    sealed({});
    vi.mocked(loadPreparation).mockResolvedValue({ draft: preparation() } as never);

    const settings = await readTakeoffAnalysisSettings(projectId, { kind: "request", id: requestId });

    expect(loadPreparation).toHaveBeenCalledWith({ supabase, tenantId }, projectId, "dossier-set");
    expect(settings.preparation).toMatchObject({ plans: "3 plans", items: "DPGF du dossier · 7 postes", waiting: null });
  });

  it("are not said once the request has an analysis, nor for a request closed before it started", async () => {
    const job = { id: "job", status: "running", level: "C", model: null, execution_provider: "chatgpt_local",
      preparation_snapshot: null, launch_request_id: requestId, launch_unit_key: "plan:x" };
    for (const supabase of [member({ state: "admitted", reason_code: null }, [job]), member({ state: "closed", reason_code: null })]) {
      vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { tenantId, supabase } } as never);
      const settings = await readTakeoffAnalysisSettings(projectId, { kind: "request", id: requestId });
      expect(settings).not.toHaveProperty("preparation");
    }
    expect(createServiceRoleClient).not.toHaveBeenCalled();
  });
  it("say no list when the request seals a free extraction, and read none", async () => {
    const supabase = member({ state: "evaluating", reason_code: null });
    const from = vi.spyOn(supabase, "from");
    vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { tenantId, supabase } } as never);
    const service = sealed({ brief_framing: { choice: { objective: "count", useSavedPreparation: true }, preparation: preparation(),
      preparationRevision: 4 } }, { listOrder: false });

    const settings = await readTakeoffAnalysisSettings(projectId, { kind: "request", id: requestId });

    expect(service.rpc).toHaveBeenCalledWith("takeoff_item_list_order_is_active");
    expect(settings.preparation).toMatchObject({ plans: "3 plans" });
    expect(settings.preparation).not.toHaveProperty("items");
    expect(from).not.toHaveBeenCalledWith("takeoff_list_revisions");
  });

  it("are left out when the preparation cannot be read, the rest of the settings still answered", async () => {
    vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { tenantId,
      supabase: member({ state: "blocked", reason_code: "ADMISSION_LIMIT" }) } } as never);
    sealed({});
    vi.mocked(loadPreparation).mockRejectedValue(new Error("préparation illisible"));

    const settings = await readTakeoffAnalysisSettings(projectId, { kind: "request", id: requestId });

    expect(settings).not.toHaveProperty("preparation");
    expect(settings).toMatchObject({ methods: [], review: null, reviewUnavailable: false });
  });
});
