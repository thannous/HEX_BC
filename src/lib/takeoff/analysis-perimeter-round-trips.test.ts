import { beforeEach, describe, expect, it, vi } from "vitest";

// The reads behind the opening of the poste's detail in an analysis perimeter (the takeoff page's `posteAnalyse`), with
// the real checks: the review's scope, its link's facts and the analysis's opening. Each reads the job and its launch
// request with the member's session; within one request they read them once, and the affaire's access check runs with
// the first ones instead of after them. Every read takes one round trip here, so a read's wave is the number of round
// trips the request has waited for when it starts: the last wave is what the member waits for. Fictional rows.

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown>;
type Call = { table: string; columns: string; wave: number };
const reads = vi.hoisted(() => ({ calls: [] as Call[], settled: 0 }));

const T = "a1000000-0000-4000-8000-000000000001";
const P = "b1000000-0000-4000-8000-000000000001";
const J = "e1000000-0000-4000-8000-000000000001";
const R = "f1000000-0000-4000-8000-000000000001";
const V = "c1000000-0000-4000-8000-000000000001";
const PLAN = "d1000000-0000-4000-8000-000000000001";
const REV = "cc000000-0000-4000-8000-000000000001";
const ITEMS = Array.from({ length: 30 }, (_, n) => `aa000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`);

const tables: Record<string, Row[]> = {
  estimate_projects: [{ id: P, tenant_id: T, user_id: "member", is_archived: false }],
  takeoff_jobs: [{ id: J, tenant_id: T, project_id: P, estimate_version_id: V, launch_request_id: R, source_file_name: "plan-fictif.pdf",
    created_at: "2026-11-21T09:00:00.000Z", completed_at: "2026-11-21T09:05:00.000Z", measurement_basis: "dimensioned",
    preparation_snapshot: { preparation: { conventions: { measurement_basis: "dimensioned" } } } }],
  takeoff_launch_requests: [{ id: R, tenant_id: T, project_id: P, item_list_revision_id: REV }],
  takeoff_item_answers: ITEMS.map((item, n) => ({ id: `answer-${n}`, tenant_id: T, project_id: P, job_id: J, item_id: item,
    plan_logical_id: PLAN, outcome: "measured" })),
  takeoff_list_revisions: [{ id: REV, tenant_id: T, project_id: P, revision: 1, sources: { kind: "dpgf", filename: "dpgf-fictif.xlsx" } }],
  takeoff_list_revision_entries: ITEMS.map((item, position) => ({ tenant_id: T, project_id: P, revision_id: REV, item_id: item, position })),
};

/** A member's session over the rows above, each read one round trip (one turn of the event loop) long. */
function session() {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      let columns = "";
      let count = false;
      const run = <T,>(answer: () => T) => {
        const wave = reads.settled + 1;
        reads.calls.push({ table, columns, wave });
        return new Promise<T>((resolve) => setImmediate(() => {
          reads.settled = Math.max(reads.settled, wave);
          resolve(answer());
        }));
      };
      const builder = {
        select: (selected: string, options?: { count?: string }) => ((columns = selected, count = options?.count === "exact"), builder),
        eq: (column: string, value: unknown) => ((rows = rows.filter((row) => row[column] === value)), builder),
        match: (values: Row) => ((rows = rows.filter((row) => Object.entries(values).every(([key, value]) => row[key] === value))), builder),
        in: (column: string, values: unknown[]) => ((rows = rows.filter((row) => values.includes(row[column]))), builder),
        not: (column: string) => ((rows = rows.filter((row) => row[column] !== null && row[column] !== undefined)), builder),
        order: (column: string, options?: { ascending?: boolean }) => {
          const sign = options?.ascending === false ? -1 : 1;
          rows.sort((left, right) => (left[column] as string | number) > (right[column] as string | number) ? sign : -sign);
          return builder;
        },
        limit: (n: number) => ((rows = rows.slice(0, n)), builder),
        range: (from: number, to: number) => {
          const total = rows.length;
          return run(() => ({ data: rows.slice(from, to + 1), error: null, count: count ? total : null }));
        },
        maybeSingle: () => run(() => ({ data: rows[0] ?? null, error: null })),
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
          run(() => ({ data: rows, error: null, count: count ? rows.length : null })).then(resolve, reject),
      };
      return builder;
    },
  };
}

const member = vi.hoisted(() => ({ context: null as unknown as { supabase: unknown; tenantId: string; tenantRole: string; userId: string } }));

vi.mock("@/lib/takeoff/job-read-server", () => ({
  getAuthenticatedTakeoffContext: async () => member.context,
  // The scope's own read before the shared rows, kept so that this test also measures the earlier reads.
  getTakeoffJobDetailByIdOrThrow: async (input: { jobId: string; projectId: string }) => {
    const { data } = await (member.context.supabase as ReturnType<typeof session>).from("takeoff_jobs").select("detail")
      .eq("tenant_id", member.context.tenantId).eq("project_id", input.projectId).eq("id", input.jobId).maybeSingle();
    if (!data) throw Object.assign(new Error("absent"), { status: 404 });
    return data;
  },
}));
vi.mock("@/lib/affaires/access-server", async () => {
  const { requestMemo } = await import("@/lib/supabase/request-memo");
  // Once per request, as the real check (requestMemo).
  const check = requestMemo(async (projectId: string) => {
    const { data } = await (member.context.supabase as ReturnType<typeof session>).from("estimate_projects").select("id,user_id,is_archived")
      .eq("tenant_id", member.context.tenantId).eq("id", projectId).maybeSingle();
    return data as Row | null;
  });
  return {
    requireAffaireAccess: async (projectId: string) => {
      const project = await check(projectId);
      if (!project) throw Object.assign(new Error("Affaire introuvable."), { status: 404 });
      return { context: member.context, project };
    },
  };
});
vi.mock("@/lib/takeoff/feature-flags", () => ({ assertTakeoffEnabled: async () => undefined }));
vi.mock("@/lib/takeoff/source-visibility-server", () => ({ readTakeoffVisibleSources: async () => "all" }));
vi.mock("@/lib/takeoff/item-table-server", () => ({
  // The page's lines: one read here, as many as it takes in the real table, the same before and after.
  loadAnalysisReviewLines: async (access: { context: { supabase: ReturnType<typeof session> } }, planKey: string, itemIds: string[]) => {
    await access.context.supabase.from("takeoff_items").select("lines").in("id", itemIds);
    return { list: { revisionId: REV }, canReview: true, names: {}, plans: [],
      lines: itemIds.map((itemId) => ({ itemId, readings: [{ planKey, answer: { jobId: J } }] })) };
  },
}));

import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { openAnalysisPerimeter } from "@/lib/takeoff/analysis-perimeter-server";

beforeEach(() => {
  reads.calls = [];
  reads.settled = 0;
  member.context = { supabase: session(), tenantId: T, tenantRole: "admin", userId: "member" };
});

const open = (search: string) => runInRouteRequestScope(() =>
  openAnalysisPerimeter({ projectId: P, jobId: J, planKey: PLAN, versionId: undefined, search: new URLSearchParams(search) }));
const count = (table: string) => reads.calls.filter((call) => call.table === table).length;
const waves = () => Math.max(...reads.calls.map((call) => call.wave));

describe("the analysis perimeter's reads", () => {
  it("reads the job, its launch request and the affaire once, the affaire alongside the job", async () => {
    const opened = await open(`poste=${ITEMS[0]}`);
    expect(opened?.analysis).toMatchObject({ jobId: J, requestId: R, method: "Cotes explicites", listSource: "DPGF · dpgf-fictif.xlsx" });
    expect(opened?.analysis.initial.page).toMatchObject({ offset: 0, focusFound: true });
    expect({ jobs: count("takeoff_jobs"), requests: count("takeoff_launch_requests"), affaire: count("estimate_projects") })
      .toEqual({ jobs: 1, requests: 1, affaire: 1 });
    expect(reads.calls.find((call) => call.table === "estimate_projects")?.wave).toBe(1);
    // Job · request · plan's answers · page (answers and list) · entries · lines.
    expect(waves()).toBe(6);
    expect(reads.calls.length).toBe(9);
    // The preparation's measurement basis only, not the whole snapshot.
    expect(reads.calls.filter((call) => call.table === "takeoff_jobs").map((call) => call.columns))
      .toEqual([expect.stringContaining("preparation_snapshot->preparation->conventions->>measurement_basis")]);
  });

  it("opens at its start, its first page read again only, when the resumed poste is another selection's", async () => {
    const suivi = `suiviLecture=request:${ITEMS[29]}&suiviFiltres=${encodeURIComponent("tab=jobs")}&posteRepris=${ITEMS[29]}`;
    const opened = await open(suivi);
    expect(opened?.analysis.initial.page).toMatchObject({ offset: 0, focusFound: false });
    expect(opened?.navigation).toBeNull();
    expect({ jobs: count("takeoff_jobs"), requests: count("takeoff_launch_requests"), lists: count("takeoff_list_revisions") })
      .toEqual({ jobs: 1, requests: 1, lists: 3 });
    expect(waves()).toBe(9);
  });
});
