import { createClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database";

const HOUR = 3_600_000;
const JOB_LANE_DATES = {
  jobLive: ["updated_at", "activity"], jobRetry: ["completed_at", "activity"], jobAnalysisEnd: ["analysis_finished_at", "cutoff"],
  jobCompletedEnd: ["completed_at", "cutoff"], jobLegacyEnd: ["updated_at", "cutoff"],
} as const;

/**
 * A real supabase-js client whose fetch answers the PostgREST reads of the analysis progress poll from fictional rows:
 * the marker row on the tenant, the tenant's flag, one affaire of the member, and pieces. Each read is answered only
 * when it carries the tenant, the owner scope, the deletion and archive filters and the date windows of the viewer and
 * of the instant: any other request, or a read missing one of its filters, is refused and recorded in `violations`.
 */
export function createAnalysisProgressSupabaseFake({ projectId, viewer }: {
  projectId: string;
  /** The viewer the reads must be scoped to: their tenant, and the owner their affaires must have (null: any). */
  viewer: () => { tenantId: string; owner: string | null };
}) {
  const state = {
    sent: [] as Array<{ table: string; params: URLSearchParams }>,
    violations: [] as string[],
    markerRow: {} as Record<string, unknown>,
    requests: [] as Record<string, unknown>[],
    files: [] as Record<string, unknown>[],
    documents: { live: [] as Record<string, unknown>[], ended: [] as Record<string, unknown>[] },
    reset() {
      this.sent.length = 0;
      this.requests = [];
      this.files = [];
      this.violations.length = 0;
      this.markerRow = { id: viewer().tenantId, documentLive: [], documentEnd: [], requests: [], jobLive: [], flag: [{ enabled: true }] };
      this.documents = { live: [], ended: [] };
    },
  };
  state.reset();

  function check(table: string, params: URLSearchParams) {
    const { tenantId, owner } = viewer();
    const now = Date.now();
    const at = (offset: number) => new Date(now - offset).toISOString();
    const windows = { cutoff: at(24 * HOUR), activity: at(7 * 24 * HOUR), staleBefore: at(600_000), staleNoticeSince: at(24 * HOUR + 600_000) };
    const missing: string[] = [];
    const expect = (key: string, value: string | null) => {
      const values = params.getAll(key);
      if (value === null ? values.length > 0 : !values.includes(value)) missing.push(`${key}=${value ?? "(absent)"}`);
    };
    const contains = (key: string, ...fragments: string[]) => {
      const values = params.getAll(key).join(" ");
      for (const fragment of fragments) if (!values.includes(fragment)) missing.push(`${key} ∋ ${fragment}`);
    };
    const documents = (prefix: string, ended: boolean) => {
      expect(`${prefix}tenant_id`, `eq.${tenantId}`);
      expect(`${prefix}project.tenant_id`, `eq.${tenantId}`);
      expect(`${prefix}project.is_archived`, "eq.false");
      expect(`${prefix}upload_status`, "eq.uploaded");
      expect(`${prefix}deleted_at`, "is.null");
      expect(`${prefix}deletion_started_at`, "is.null");
      expect(`${prefix}project.user_id`, owner && `eq.${owner}`);
      if (ended) contains(`${prefix}or`, `updated_at.gt.${windows.cutoff}`, `updated_at.gte.${windows.staleNoticeSince}`);
      else contains(`${prefix}or`, `updated_at.gte.${windows.staleBefore}`);
    };
    const jobLanes = (projectIds: string | null) => {
      for (const [lane, [column, window]] of Object.entries(JOB_LANE_DATES)) {
        if (!params.get("select")?.includes(`${lane}:takeoff_jobs`)) {
          missing.push(`select ∋ ${lane}`);
          continue;
        }
        expect(`${lane}.tenant_id`, `eq.${tenantId}`);
        expect(`${lane}.project.tenant_id`, `eq.${tenantId}`);
        expect(`${lane}.project.is_archived`, "is.false");
        expect(`${lane}.launch_request_id`, "is.null");
        expect(`${lane}.project.user_id`, owner && `eq.${owner}`);
        expect(`${lane}.project_id`, projectIds);
        expect(`${lane}.${column}`, `gt.${windows[window]}`);
      }
    };
    const requestLanes = `and(state.eq.closed,closed_at.gt.${windows.cutoff}),and(state.eq.superseded,updated_at.gt.${windows.cutoff})`;

    const hasBriefs = params.get("select")?.includes("briefLive:");
    if (hasBriefs) {
      for (const lane of ["briefLive", "briefEnd"]) {
        expect(lane + ".tenant_id", "eq." + tenantId);
        expect(lane + ".project.tenant_id", "eq." + tenantId);
        expect(lane + ".project.user_id", owner && "eq." + owner);
        expect(lane + ".project.is_archived", "eq.false");
        expect(lane + ".launch_read_scans", "eq.false");
        expect(lane + ".pieces", "is.null");
      }
      expect("briefLive.status", "in.(launch_queued,launch_processing)");
      expect("briefEnd.completed_at", "gt." + windows.cutoff);
      expect("briefEnd.project.latest.order", "created_at.desc,id.desc");
      expect("briefEnd.project.latest.limit", "1");
    }
    if (table === "tenants" && params.get("select")?.includes("documentLive:")) {
      expect("id", `eq.${tenantId}`);
      documents("documentLive.", false);
      documents("documentEnd.", true);
      expect("requests.is_archived", "eq.false");
      expect("requests.launches.tenant_id", `eq.${tenantId}`);
      expect("requests.user_id", owner && `eq.${owner}`);
      contains("requests.launches.or", "reason_code.neq.ANALYSIS_NOT_REQUESTED", "state.in.(evaluating,not_eligible,blocked,admitted)", requestLanes);
      jobLanes(null);
      expect("flag.flag_key", "eq.TAKEOFF_MODULE_ENABLED");
    } else if (table === "tenants") {
      expect("id", `eq.${tenantId}`);
      if (!hasBriefs) jobLanes(owner ? `in.(${projectId})` : null);
    } else if (table === "feature_flags") {
      expect("tenant_id", `eq.${tenantId}`);
      expect("flag_key", "eq.TAKEOFF_MODULE_ENABLED");
    } else if (table === "estimate_projects" && owner) {
      expect("tenant_id", `eq.${tenantId}`);
      expect("user_id", `eq.${owner}`);
      expect("is_archived", "is.false");
    } else if (table === "affaire_intake_documents") {
      documents("", params.get("or")?.includes("classification_status.in.") ?? false);
    } else if (table === "plan_files") {
      expect("tenant_id", `eq.${tenantId}`);
      contains("id", "in.(");
      expect("limit", "32");
    } else if (table === "takeoff_launch_requests") {
      expect("tenant_id", `eq.${tenantId}`);
      expect("project.tenant_id", `eq.${tenantId}`);
      expect("project.is_archived", "eq.false");
      expect("project.user_id", owner && `eq.${owner}`);
      const live = params.getAll("or").some((value) => value.includes("state.in."));
      contains("or", "reason_code.neq.ANALYSIS_NOT_REQUESTED", live ? "state.in.(evaluating,not_eligible,blocked,admitted)" : requestLanes);
    } else {
      missing.push("an expected read");
    }
    return missing;
  }

  function answer(table: string, params: URLSearchParams): unknown[] {
    if (table === "tenants") return [params.get("select")?.includes("briefLive:") ? state.markerRow : {
      id: viewer().tenantId, controls: params.get("select")?.includes("controls:") ? state.markerRow.controls : undefined,
      gaps: params.get("select")?.includes("gaps:") ? state.markerRow.gaps : undefined,
    }];
    if (table === "feature_flags") return [{ enabled: true }];
    if (table === "plan_files") return state.files;
    if (table === "takeoff_launch_requests" && params.getAll("or").some(value => value.includes("state.in."))) return state.requests;
    if (table === "estimate_projects") return [{ id: projectId }];
    if (table === "affaire_intake_documents") {
      return params.get("or")?.includes("classification_status.in.") ? state.documents.ended : state.documents.live;
    }
    return [];
  }

  const supabase = createClient<Database>("http://127.0.0.1:54321", "fixture-public-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const table = url.pathname.replace("/rest/v1/", "");
        state.sent.push({ table, params: url.searchParams });
        const missing = check(table, url.searchParams);
        if (missing.length) {
          state.violations.push(`${table}: ${missing.join(", ")}`);
          return new Response(JSON.stringify({ message: "Unexpected read", code: "FAKE" }), { status: 400, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify(answer(table, url.searchParams)), { status: 200, headers: { "content-type": "application/json" } });
      },
    },
  });
  return { supabase, state };
}
