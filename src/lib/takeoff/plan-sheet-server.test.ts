import { expect, it, vi } from "vitest";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { createSupabaseFake, servedRows, M3_JOB_ID, M3_PLAN_SET_ID, M3_PROJECT_ID, M3_TENANT_ID } from "./metre-m3.test-utils";
import { readPlanSheet } from "./plan-sheet-server";

vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("./activity-marker-server", () => ({ readTakeoffActivityMarker: () => ({ marker: null }) }));
vi.mock("./feature-flags", () => ({
  isTakeoffEnabled: () => true,
  getTakeoffLevelCProcessingConfigForTenant: () => ({ maxTotalTokens: 10000 }),
}));
vi.mock("./hand-analysis-server", () => ({ readHandAnalysisPlans: () => ({ offered: false, plans: [] }) }));
vi.mock("./level-stack-server", () => ({ loadTakeoffLevelStack: () => ({ levels: [], can_write: false }) }));
vi.mock("./request-activity-server", () => ({ readItemListWriter: () => false }));
vi.mock("./relaunch-plan-copies-server", () => ({
  currentPlanCopies: (_service: unknown, _context: unknown, _project: string, _set: string, ids: string[]) => ({ scope: ids }),
  recordedCopySources: () => new Map(),
}));

it("charge le manifeste privé avec le service, pour les seules demandes visibles du membre dans son affaire", async () => {
  const request = "11111111-2222-4333-8444-555555555555";
  const file = "aaaaaaaa-2222-4333-8444-555555555555";
  const scope = { tenant_id: M3_TENANT_ID, project_id: M3_PROJECT_ID };
  const member = createSupabaseFake({ tables: {
    takeoff_preparations: () => ({ data: null, error: null }),
    takeoff_jobs: (query) => {
      expect(query.columns).not.toContain("takeoff_launch_requests");
      return servedRows([{ ...scope, id: M3_JOB_ID, plan_set_id: M3_PLAN_SET_ID, launch_unit_key: "grouped",
        launch_request_id: request, status: "failed", error_code: "AI_PROVIDER", created_at: "2026-04-02" }], query);
    },
    plan_files: (query) => servedRows([{ id: file, tenant_id: M3_TENANT_ID, "plan_sets.project_id": M3_PROJECT_ID,
      plan_set_id: M3_PLAN_SET_ID, file_name: "Feuille.pdf", created_at: "2026-04-01" }], query),
  } });
  const service = createSupabaseFake({ tables: {
    takeoff_launch_requests: (query) => servedRows([{ ...scope, id: request, item_list_revision_id: "revision",
      plans: [{ plan_file_id: file, name: "Feuille.pdf", pages: [2] }] }], query),
  } });
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { tenantId: M3_TENANT_ID, supabase: member.client },
  } as never);
  vi.mocked(createServiceRoleClient).mockReturnValue(service.client as never);

  const sheet = await readPlanSheet(M3_PROJECT_ID, M3_PLAN_SET_ID, false);
  expect(sheet?.rows[0].attempts).toMatchObject([{ id: M3_JOB_ID, requestId: request, listRevisionId: "revision", pages: [2] }]);
  expect(member.tablesTouched).not.toContain("takeoff_launch_requests");
  expect(service.queries).toMatchObject([{ table: "takeoff_launch_requests", filters: [
    { kind: "eq", column: "tenant_id", value: M3_TENANT_ID },
    { kind: "eq", column: "project_id", value: M3_PROJECT_ID },
    { kind: "in", column: "id", value: [request] },
  ] }]);
});

it("reconnaît le plan non démarré du brief sans confirmer le PDF ajouté depuis", async () => {
  const confirmed = "aaaaaaaa-2222-4333-8444-555555555555";
  const added = "bbbbbbbb-2222-4333-8444-555555555555";
  const member = createSupabaseFake({ tables: {
    takeoff_preparations: () => ({ data: { revision: 3, confirmed_at: null, confirmed_snapshot: null }, error: null }),
    takeoff_jobs: () => ({ data: [{ id: M3_JOB_ID, plan_set_id: M3_PLAN_SET_ID, created_at: "2026-03-03",
      status: "failed", error_code: "TAKEOFF_USAGE_UNRECORDED", launch_unit_key: "plan:" + confirmed }], count: 1, error: null }),
    plan_files: () => ({ data: [confirmed, added].map((id, i) => ({ id, file_name: "Feuille " + i + ".pdf", created_at: "2026-03-01" })), count: 2, error: null }),
  } });
  const service = createSupabaseFake({ rpc: {
    read_takeoff_plan_preparation: (args) => {
      expect(args).toEqual({ p_tenant_id: M3_TENANT_ID, p_project_id: M3_PROJECT_ID, p_revision: 3 });
      return { data: { preparation_revision: 3, preparation: { objective: "count", sources: [
        { document_id: confirmed, kind: "plan", active: true, plan_set_id: M3_PLAN_SET_ID, pages: [2] },
      ] } }, error: null };
    },
  } });
  vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { tenantId: M3_TENANT_ID, supabase: member.client } } as never);
  vi.mocked(createServiceRoleClient).mockReturnValue(service.client as never);
  const sheet = await readPlanSheet(M3_PROJECT_ID, M3_PLAN_SET_ID, false);
  expect(sheet).toMatchObject({ revision: 3, objective: "count", rows: [
    { id: confirmed, confirmed: true, pages: [2], attempts: [{ id: M3_JOB_ID }] },
    { id: added, confirmed: false, attempts: [] },
  ] });
});
