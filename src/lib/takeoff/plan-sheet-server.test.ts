import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { createSupabaseFake, servedRows, M3_JOB_ID, M3_PLAN_SET_ID, M3_PROJECT_ID, M3_TENANT_ID } from "./metre-m3.test-utils";
import { readPlanSheet } from "./plan-sheet-server";
import * as reviewPreview from "./analysis-review-preview-server";
import { recordedCopySources } from "./relaunch-plan-copies-server";

vi.mock("./object-reading/offered-server", () => ({ objectReadingOffered: vi.fn(async () => true) }));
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
  recordedCopySources: vi.fn(async () => new Map()),
}));

it("charge le manifeste privé avec le service, pour les seules demandes visibles du membre dans son affaire", async () => {
  const request = "11111111-2222-4333-8444-555555555555";
  const file = "aaaaaaaa-2222-4333-8444-555555555555";
  const old = "aaaaaaaa-2222-4333-8444-444444444444";
  let missing = false;
  const scope = { tenant_id: M3_TENANT_ID, project_id: M3_PROJECT_ID };
  const member = createSupabaseFake({ tables: {
    takeoff_preparations: () => ({ data: null, error: null }),
    takeoff_jobs: (query) => {
      expect(query.columns).not.toContain("takeoff_launch_requests");
      if (query.columns?.includes("sources:")) {
        expect(query.filters).toEqual([
          { kind: "eq", column: "tenant_id", value: M3_TENANT_ID },
          { kind: "eq", column: "project_id", value: M3_PROJECT_ID },
          { kind: "in", column: "id", value: [old] },
        ]);
        return servedRows(missing ? [] : [{ ...scope, id: old, sources: [
          { kind: "plan", active: true, document_id: file, plan_set_id: M3_PLAN_SET_ID, pages: [4] },
        ] }], query);
      }
      return servedRows([{ ...scope, id: old, plan_set_id: M3_PLAN_SET_ID, launch_unit_key: "grouped",
        launch_request_id: null, status: "failed", error_code: "AI_PROVIDER", created_at: "2026-03-31" },
        { ...scope, id: M3_JOB_ID, plan_set_id: M3_PLAN_SET_ID, launch_unit_key: "grouped",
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
  expect(sheet?.rows[0].attempts).toMatchObject([
    { id: M3_JOB_ID, requestId: request, listRevisionId: "revision", pages: [2] },
    { id: old, requestId: null, listRevisionId: null, pages: [4] },
  ]);
  expect(member.tablesTouched).not.toContain("takeoff_launch_requests");
  expect(service.queries).toMatchObject([{ table: "takeoff_launch_requests", filters: [
    { kind: "eq", column: "tenant_id", value: M3_TENANT_ID },
    { kind: "eq", column: "project_id", value: M3_PROJECT_ID },
    { kind: "in", column: "id", value: [request] },
  ] }]);
  missing = true;
  await expect(readPlanSheet(M3_PROJECT_ID, M3_PLAN_SET_ID, false)).rejects.toThrow("Impossible de charger les plans");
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

it("compte les propositions et les postes restant sur ce plan, y compris au-delà du premier millier", async () => {
  const request = "11111111-2222-4333-8444-555555555555";
  const file = "aaaaaaaa-2222-4333-8444-555555555555";
  const scope = { tenant_id: M3_TENANT_ID, project_id: M3_PROJECT_ID };
  const tables: Record<string, object[]> = {
    takeoff_preparations: [], takeoff_list_revisions: [],
    takeoff_item_review_events: [{ id: "approved", item_id: "retenu", plan_logical_id: file,
      note: "Relecture de la quantité · réponse prop-retenu" }],
    takeoff_jobs: [{ ...scope, id: M3_JOB_ID, plan_set_id: M3_PLAN_SET_ID, launch_unit_key: "plan:" + file,
      launch_request_id: request, status: "completed", created_at: "2026-04-02" }],
    plan_files: [{ id: file, plan_set_id: M3_PLAN_SET_ID, file_name: "Feuille.pdf", created_at: "2026-04-01" }],
    // The table already counts poste-0. One more proposal is open outside it, another was already accepted.
    takeoff_item_answers: ["poste-0", "complément", "retenu"].map((item, i) => ({
      id: "prop-" + item, item_id: item, job_id: M3_JOB_ID, plan_logical_id: file,
      quantity: 3 + i, unit: "u", searched_pages: [2], comparison_only: true, reading_revision: 2,
    })),
  };
  const offsets: number[] = [];
  const member = createClient("http://localhost:54321", "fictional-test-key", {
    global: { fetch: async (url, init) => {
      const http = new Request(url, init);
      const { pathname, searchParams } = new URL(http.url);
      if (pathname === "/rest/v1/rpc/read_takeoff_item_table") {
        const args = await http.json();
        expect(args).toEqual({ p_tenant_id: M3_TENANT_ID, p_project_id: M3_PROJECT_ID, p_plan_logical_id: file,
          p_states: ["measured", "uncertain"], p_decisions: ["pending"], p_limit: 1000, p_offset: expect.any(Number) });
        expect(searchParams.get("select")).toBe("item_id,matching_items,sent:readings->0->sent");
        offsets.push(args.p_offset);
        return Response.json(Array.from({ length: Math.min(args.p_limit, 1001 - args.p_offset) }, (_, index) => {
          const i = args.p_offset + index;
          return { item_id: "poste-" + i, matching_items: 1001, sent: i === 1 };
        }));
      }
      const rows = tables[pathname.split("/").at(-1)!];
      expect(rows, pathname).toBeDefined();
      return Response.json(rows, { headers: { "content-range": rows.length ? `0-${rows.length - 1}/${rows.length}` : "*/0" } });
    } },
  });
  const service = createSupabaseFake({ tables: {
    takeoff_launch_requests: query => servedRows([{ ...scope, id: request, item_list_revision_id: "revision",
      plans: [{ plan_file_id: file, name: "Feuille.pdf", pages: [2] }] }], query),
  } });
  vi.mocked(createServiceRoleClient).mockReturnValue(service.client as never);
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { tenantId: M3_TENANT_ID, supabase: member },
  } as never);

  const sheet = await readPlanSheet(M3_PROJECT_ID, M3_PLAN_SET_ID, false);
  expect(offsets).toEqual([0, 1000]);
  expect(sheet?.rows[0].proposals).toMatchObject([
    { itemId: "poste-0", quantity: 3 }, { itemId: "complément", quantity: 4 },
  ]);
  expect(sheet?.rows[0].pending).toBe(1001);
});

it("uses the member's facets to exclude empty plans, preserving proposals and older readings", async () => {
  const request = "11111111-2222-4333-8444-555555555555";
  const scope = { tenant_id: M3_TENANT_ID, project_id: M3_PROJECT_ID };
  const ids = Array.from({ length: 20 }, (_, i) => "aaaaaaaa-2222-4333-8444-" + String(i).padStart(12, "0"));
  const jobs = ids.map((id, i) => ({
    ...scope, id: "bbbbbbbb-2222-4333-8444-" + String(i).padStart(12, "0"), plan_set_id: M3_PLAN_SET_ID,
    launch_unit_key: "plan:" + id, launch_request_id: request, status: "completed", created_at: "2026-04-02",
  }));
  const tables: Record<string, object[]> = {
    takeoff_preparations: [], takeoff_list_revisions: [], takeoff_item_review_events: [], takeoff_jobs: jobs,
    plan_files: ids.map(id => ({ id, plan_set_id: M3_PLAN_SET_ID, file_name: id + ".pdf", created_at: "2026-04-01" })),
    takeoff_item_answers: [{ id: "proposal", item_id: "extra", job_id: jobs[0].id,
      plan_logical_id: ids[0], quantity: 3, unit: "u", searched_pages: [1], comparison_only: true, reading_revision: 2 }],
  };
  const read: string[] = [];
  let active = 0, peak = 0;
  let truncated = false;
  let fail = false;
  const member = createClient("http://localhost:54321", "fictional-test-key", {
    global: { fetch: async (url, init) => {
      const http = new Request(url, init);
      const { pathname, searchParams } = new URL(http.url);
      if (pathname.endsWith("/rpc/count_takeoff_item_table")) {
        expect(await http.json()).toEqual({ p_tenant_id: M3_TENANT_ID, p_project_id: M3_PROJECT_ID });
        expect(searchParams.get("select")).toBe("value");
        expect(searchParams.get("facet")).toBe("eq.plan");
        expect(searchParams.get("value")).toContain(ids[1]);
        expect(searchParams.get("value")).not.toContain(ids[19]);
        expect(http.headers.get("prefer")).toContain("count=exact");
        // Not in the latest manifest, but the member still has a reading for plan 1.
        return Response.json([{ value: ids[1] }], { headers: { "content-range": truncated ? "0-0/2" : "0-0/1" } });
      }
      if (pathname.endsWith("/rpc/read_takeoff_item_table")) {
        read.push((await http.json()).p_plan_logical_id);
        if (fail && read.length === 2) {
          return Response.json({ code: "42501", message: "Accès refusé" }, { status: 403 });
        }
        peak = Math.max(peak, ++active);
        await new Promise(resolve => setImmediate(resolve));
        active--;
        return Response.json([{ item_id: "retained", matching_items: 1, sent: false }]);
      }
      const rows = tables[pathname.split("/").at(-1)!];
      expect(rows, pathname).toBeDefined();
      return Response.json(rows, { headers: { "content-range": rows.length ? `0-${rows.length - 1}/${rows.length}` : "*/0" } });
    } },
  });
  const service = createSupabaseFake({ tables: {
    takeoff_launch_requests: query => servedRows([{ ...scope, id: request, item_list_revision_id: "revision",
      plans: ids.slice(9).map(id => ({ plan_file_id: id, logical_id: id, pages: [1] })) }], query),
  } });
  vi.mocked(createServiceRoleClient).mockReturnValue(service.client as never);
  vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { tenantId: M3_TENANT_ID, supabase: member } } as never);
  const sheet = await readPlanSheet(M3_PROJECT_ID, M3_PLAN_SET_ID, false);
  expect(read.sort()).toEqual([ids[1], ...ids.slice(9)]);
  expect(peak).toBeLessThanOrEqual(8);
  expect(sheet?.rows.find(r => r.key === ids[0])).toMatchObject({ pending: 1, proposals: [{ id: "proposal" }] });
  expect(sheet?.rows.find(r => r.key === ids[1])?.pending).toBe(1);
  expect(sheet?.rows.find(r => r.key === ids[2])?.pending).toBe(0);
  truncated = true;
  await expect(readPlanSheet(M3_PROJECT_ID, M3_PLAN_SET_ID, false)).rejects.toThrow("tronquée");
  truncated = false;
  fail = true;
  read.length = 0;
  await expect(readPlanSheet(M3_PROJECT_ID, M3_PLAN_SET_ID, false)).rejects.toThrow();
  expect(active).toBe(0);
  expect(read.length).toBeLessThan(12);
});

it.each([false, true])("réserve les repères automatiques au PDF lu, copie remplacée = %s", async (replaced) => {
  const original = "aaaaaaaa-2222-4333-8444-555555555555";
  const current = replaced ? "bbbbbbbb-2222-4333-8444-555555555555" : original;
  const request = "11111111-2222-4333-8444-555555555555";
  const scope = { tenant_id: M3_TENANT_ID, project_id: M3_PROJECT_ID };
  const member = createSupabaseFake({ tables: {
    takeoff_preparations: () => ({ data: null, error: null }),
    takeoff_jobs: query => servedRows([{ ...scope, id: M3_JOB_ID, plan_set_id: M3_PLAN_SET_ID,
      launch_unit_key: "plan:" + original, launch_request_id: request, method: "automatic",
      status: "completed", created_at: "2026-04-02" }], query),
    plan_files: query => servedRows([{ id: current, tenant_id: M3_TENANT_ID, "plan_sets.project_id": M3_PROJECT_ID,
      plan_set_id: M3_PLAN_SET_ID, file_name: "Local.pdf", created_at: "2026-04-01" }], query),
    takeoff_results: query => servedRows([], query),
  } });
  const service = createSupabaseFake({ tables: {
    takeoff_launch_requests: query => servedRows([{ ...scope, id: request, item_list_revision_id: null,
      plans: [{ plan_file_id: original, name: "Local.pdf", pages: [1] }] }], query),
  } });
  vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { tenantId: M3_TENANT_ID, supabase: member.client } } as never);
  vi.mocked(createServiceRoleClient).mockReturnValue(service.client as never);
  vi.spyOn(reviewPreview, "readTakeoffAnalysisReview").mockResolvedValueOnce(null);
  vi.mocked(recordedCopySources).mockResolvedValueOnce(new Map([[current, { kind: "plan", id: original }]]));
  const sheet = await readPlanSheet(M3_PROJECT_ID, M3_PLAN_SET_ID, false);
  expect(sheet?.rows[0]).toMatchObject({ id: current, attempts: [{ id: M3_JOB_ID }] });
  expect(sheet?.objectsOffered).toBe(true);
  expect(member.tablesTouched.includes("takeoff_results")).toBe(!replaced);
});
