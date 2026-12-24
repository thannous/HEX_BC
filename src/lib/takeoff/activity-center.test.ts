import { beforeEach, describe, expect, it, vi } from "vitest";

// Pagination faults are covered with the real SDK in read-all.test.ts.
vi.mock("@/lib/takeoff/activity-marker-server", () => ({ readTakeoffActivityMarker: vi.fn(async () => ({ marker: "marker-fictif", pace: null })) }));
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));


vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: vi.fn(),
}));

vi.mock("@/lib/takeoff/feature-flags", () => ({
  assertTakeoffEnabled: vi.fn(),
}));

// The request runs on the local Mac that launched the jobs (the resume policy compares the two); CI disables the real one.
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers({ host: "127.0.0.1:3000" })) }));
vi.mock("@/lib/ai/chatgpt-local-auth", () => ({
  isLocalChatGptEnabled: vi.fn(() => true), assertLocalChatGptHost: vi.fn(),
  hasLocalChatGptPlanAccess: vi.fn((profile: { accessToken?: string }) => Boolean(profile.accessToken)),
}));
vi.mock("@/lib/ai/chatgpt-local-store", () => ({
  getChatGptHostId: vi.fn(async () => "urn:uuid:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
  readChatGptHostId: vi.fn(async () => "urn:uuid:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
  readChatGptStore: vi.fn(async () => ({ selectedId: "profile-1", profiles: [{ id: "profile-1", accessToken: "fixture", model: "fixture-model" }] })),
}));

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { readChatGptStore } from "@/lib/ai/chatgpt-local-store";
import { assertTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { listActivityCenterJobs } from "@/lib/takeoff/activity-center";
import { readTakeoffActivityMarker } from "@/lib/takeoff/activity-marker-server";
import { takeoffActivityCenterResponseSchema } from "@/lib/takeoff/activity-center-contracts";
import { getTakeoffJobDetails } from "@/lib/takeoff/job-read-server";
import type { Database } from "@/types/database";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const PLAN_SET_A_ID = "44444444-4444-4444-8444-444444444444";
const PLAN_SET_B_ID = "55555555-5555-4555-8555-555555555555";
const JOB_A_ID = "66666666-6666-4666-8666-666666666666";
const JOB_B_ID = "77777777-7777-4777-8777-777777777777";
const JOB_C_ID = "88888888-8888-4888-8888-888888888888";
const EVENT_ID = "99999999-9999-4999-8999-999999999999";
const FINISHED_AT = "2026-11-20T08:00:00.000Z";

type QueryRow = Record<string, unknown>;
/** A stored row of the fixture: a column the table does not have must not compile, as the generated types refuse it in a query. */
type StoredRow<Table extends keyof Database["public"]["Tables"]> = Partial<Database["public"]["Tables"][Table]["Row"]>;
type SelectOptions = {
  count?: "exact";
  head?: boolean;
};

function compareValues(left: unknown, right: unknown) {
  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }

  return String(left ?? "").localeCompare(String(right ?? ""), "fr-FR");
}

function createSelectBuilder<T extends QueryRow>(
  rows: T[],
  options?: SelectOptions
) {
  const eqFilters = new Map<string, unknown>();
  const inFilters = new Map<string, unknown[]>();
  const gteFilters = new Map<string, string>();
  const orderBy: Array<{ column: string; ascending: boolean }> = [];
  let range: { start: number; end: number } | null = null;

  const evaluate = () => {
    const filtered = rows
      .filter((row) => {
        for (const [column, value] of eqFilters.entries()) {
          if (row[column] !== value) {
            return false;
          }
        }

        for (const [column, values] of inFilters.entries()) {
          if (!values.includes(row[column])) {
            return false;
          }
        }

        for (const [column, value] of gteFilters.entries()) {
          if (String(row[column] ?? "").localeCompare(value) < 0) {
            return false;
          }
        }

        return true;
      })
      .sort((left, right) => {
        for (const { column, ascending } of orderBy) {
          const comparison = compareValues(left[column], right[column]);
          if (comparison !== 0) {
            return ascending ? comparison : -comparison;
          }
        }

        return 0;
      });

    const count = filtered.length;
    const data = range
      ? filtered.slice(range.start, range.end + 1)
      : filtered;

    return {
      data: options?.head ? null : data,
      count: options?.count === "exact" ? count : null,
      error: null,
    };
  };

  const builder = {
    eq: vi.fn((column: string, value: unknown) => {
      eqFilters.set(column, value);
      return builder;
    }),
    in: vi.fn((column: string, values: unknown[]) => {
      inFilters.set(column, values);
      return builder;
    }),
    gte: vi.fn((column: string, value: string) => {
      gteFilters.set(column, value);
      return builder;
    }),
    order: vi.fn((column: string, order?: { ascending?: boolean }) => {
      orderBy.push({ column, ascending: order?.ascending ?? true });
      return builder;
    }),
    range: vi.fn((start: number, end: number) => {
      range = { start, end };
      return builder;
    }),
    limit: vi.fn((limit: number) => {
      range = { start: 0, end: limit - 1 };
      return builder;
    }),
    maybeSingle: vi.fn(async () => {
      const response = evaluate();
      const rowsData = (response.data as T[] | null) ?? [];
      return {
        data: rowsData[0] ?? null,
        error: null,
      };
    }),
    then: (
      onFulfilled?: (value: ReturnType<typeof evaluate>) => unknown,
      onRejected?: (reason: unknown) => unknown
    ) => Promise.resolve(evaluate()).then(onFulfilled, onRejected),
  };

  return builder;
}

function createSupabaseMock(input?: {
  estimateItems?: Array<StoredRow<"estimate_items">>;
  jobPatches?: Record<string, StoredRow<"takeoff_jobs">>;
  planFilePatches?: Record<string, StoredRow<"plan_files">>;
  archived?: boolean;
  director?: boolean;
  /** The affaire's shared ends, newest first, with the job each one ended. */
  completions?: Array<{ event_id: string; outcome: string; finished_at: string; reason_code: string | null; job_id: string }>;
  /** Replaces the three default jobs. */
  jobs?: Array<StoredRow<"takeoff_jobs">>;
  /** The count of lines each job has in the grouped read, when it differs from the fixture's line rows. */
  itemCounts?: Record<string, number>;
  projectOwner?: string;
}) {
  const versions = [
    {
      id: VERSION_ID,
      version_number: 3,
      project_id: PROJECT_ID,
      tenant_id: TENANT_ID,
    },
  ] satisfies Array<StoredRow<"estimate_versions">>;

  const takeoffJobs = [
    {
      id: JOB_A_ID,
      project_id: PROJECT_ID,
      estimate_version_id: VERSION_ID,
      source_file_name: "cvc-a.pdf",
      source_file_type: "application/pdf",
      level: "A",
      status: "completed",
      processing_strategy: "sync",
      provider_batch_id: null,
      provider_batch_state: null,
      provider_batch_updated_at: null,
      provider_reconcile_due_at: null,
      provider_reconcile_lease_expires_at: null,
      created_at: "2026-03-06T10:30:00.000Z",
      retry_count: 0,
      tenant_id: TENANT_ID,
    },
    {
      id: JOB_B_ID,
      project_id: PROJECT_ID,
      estimate_version_id: VERSION_ID,
      source_file_name: "cvc-b.pdf",
      source_file_type: "application/pdf",
      level: "A",
      status: "applied",
      processing_strategy: "sync",
      provider_batch_id: null,
      provider_batch_state: null,
      provider_batch_updated_at: null,
      provider_reconcile_due_at: null,
      provider_reconcile_lease_expires_at: null,
      created_at: "2026-03-06T09:30:00.000Z",
      retry_count: 0,
      tenant_id: TENANT_ID,
    },
    {
      id: JOB_C_ID,
      project_id: PROJECT_ID,
      estimate_version_id: VERSION_ID,
      source_file_name: "manual-upload.xlsx",
      source_file_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      level: "A",
      status: "processing",
      processing_strategy: "batch",
      provider_batch_id: "batch-job-c",
      provider_batch_state: "running",
      provider_batch_updated_at: "2026-03-06T08:31:00.000Z",
      provider_reconcile_due_at: null,
      provider_reconcile_lease_expires_at: null,
      created_at: "2026-03-06T08:30:00.000Z",
      retry_count: 0,
      tenant_id: TENANT_ID,
    },
  ] satisfies Array<StoredRow<"takeoff_jobs">>;

  const planSets = [
    {
      id: PLAN_SET_A_ID,
      name: "Plans architecte - Lot CVC",
      metadata: { lotLabel: "CVC" },
      estimate_version_id: VERSION_ID,
      created_at: "2026-03-05T09:00:00.000Z",
      project_id: PROJECT_ID,
      tenant_id: TENANT_ID,
    },
    {
      id: PLAN_SET_B_ID,
      name: "Plans execution - Lot CVC",
      metadata: { lotLabel: "CVC" },
      estimate_version_id: null,
      created_at: "2026-03-04T09:00:00.000Z",
      project_id: PROJECT_ID,
      tenant_id: TENANT_ID,
    },
  ] satisfies Array<StoredRow<"plan_sets">>;

  const planFiles = [
    {
      plan_set_id: PLAN_SET_A_ID,
      file_name: "cvc-a.pdf",
      created_at: "2026-03-05T10:00:00.000Z",
      tenant_id: TENANT_ID,
    },
    {
      plan_set_id: PLAN_SET_B_ID,
      file_name: "cvc-b.pdf",
      created_at: "2026-03-04T10:00:00.000Z",
      tenant_id: TENANT_ID,
    },
  ] satisfies Array<StoredRow<"plan_files">>;

  for (const job of takeoffJobs) Object.assign(job, input?.jobPatches?.[job.id]);
  const jobs: Array<StoredRow<"takeoff_jobs">> = input?.jobs ?? takeoffJobs;
  for (const file of planFiles) Object.assign(file, input?.planFilePatches?.[file.plan_set_id]);

  const reviewDecisions = [
    { takeoff_job_id: JOB_A_ID, tenant_id: TENANT_ID },
    { takeoff_job_id: JOB_B_ID, tenant_id: TENANT_ID },
  ] satisfies Array<StoredRow<"takeoff_dpgf_review_decisions">>;

  const takeoffItems = [
    { id: "item-a1", job_id: JOB_A_ID, tenant_id: TENANT_ID, confidence: 0.92 },
    { id: "item-a2", job_id: JOB_A_ID, tenant_id: TENANT_ID, confidence: 0.88 },
    { id: "item-b1", job_id: JOB_B_ID, tenant_id: TENANT_ID, confidence: 0.74 },
  ] satisfies Array<StoredRow<"takeoff_items">>;

  const dpgfLinks = [
    {
      takeoff_job_id: JOB_A_ID,
      version_id: VERSION_ID,
      estimate_item_id: "estimate-line-1",
      tenant_id: TENANT_ID,
    },
    {
      takeoff_job_id: JOB_A_ID,
      version_id: VERSION_ID,
      estimate_item_id: "estimate-line-1",
      tenant_id: TENANT_ID,
    },
    {
      takeoff_job_id: JOB_B_ID,
      version_id: VERSION_ID,
      estimate_item_id: "estimate-line-2",
      tenant_id: TENANT_ID,
    },
  ] satisfies Array<StoredRow<"takeoff_dpgf_links">>;

  const estimateItems: Array<StoredRow<"estimate_items">> = input?.estimateItems ?? [
    {
      id: "estimate-line-1",
      version_id: VERSION_ID,
      item_type: "line" as const,
      tenant_id: TENANT_ID,
    },
    {
      id: "estimate-line-2",
      version_id: VERSION_ID,
      item_type: "line" as const,
      tenant_id: TENANT_ID,
    },
    {
      id: "estimate-section-1",
      version_id: VERSION_ID,
      item_type: "section" as const,
      tenant_id: TENANT_ID,
    },
  ];

  return {
    rpc: vi.fn((
      name: string,
      args: { p_limit?: number; p_offset?: number; p_job_id?: string | null; p_tenant_id?: string } = {},
      options?: SelectOptions
    ) => {
      if (name === "read_role_policy") return { data: null, error: null };
      if (name === "read_takeoff_apply_items") {
        return {
          select: vi.fn(() => createSelectBuilder(
            takeoffItems.filter(item => item.tenant_id === args.p_tenant_id && item.job_id === args.p_job_id),
            options
          )),
        };
      }
      if (name !== "list_affaire_takeoff_completions") throw new Error(`Unexpected RPC: ${name}`);
      if (input?.completions) {
        const offset = args.p_offset ?? 0;
        const rows = input.completions.filter((row) => !args.p_job_id || row.job_id === args.p_job_id)
          .slice(offset, offset + Math.min(args.p_limit ?? 20, 101))
          .map((row) => ({ event_id: row.event_id, outcome: row.outcome, finished_at: row.finished_at, reason_code: row.reason_code }));
        return { data: rows, error: null };
      }
      return { data: input?.director ? [{ event_id: EVENT_ID, outcome: "success", finished_at: FINISHED_AT }] : [], error: null };
    }),
    from: vi.fn((table: string) => {
      if (table === "estimate_projects") {
        return { select: vi.fn(() => createSelectBuilder([
          { id: PROJECT_ID, tenant_id: TENANT_ID, user_id: input?.projectOwner ?? "owner", is_archived: input?.archived ?? false },
        ])) };
      }
      if (table === "estimate_versions") {
        return {
          select: vi.fn((_columns?: string, options?: SelectOptions) =>
            createSelectBuilder(versions, options)
          ),
        };
      }

      if (table === "takeoff_jobs") {
        return {
          select: vi.fn((columns?: string, options?: SelectOptions) => columns?.includes("(count)")
            ? createSelectBuilder((input?.director ? [] : jobs).map((job) => ({ id: job.id, tenant_id: job.tenant_id,
              items: [{ count: (input?.itemCounts ?? {})[String(job.id)] ?? takeoffItems.filter((item) => item.job_id === job.id).length }] })))
            : createSelectBuilder(input?.director ? [] : jobs, options)
          ),
        };
      }

      if (table === "plan_sets") {
        return {
          select: vi.fn((_columns?: string, options?: SelectOptions) =>
            createSelectBuilder(planSets, options)
          ),
        };
      }

      if (table === "plan_files") {
        return {
          select: vi.fn((_columns?: string, options?: SelectOptions) =>
            createSelectBuilder(planFiles, options)
          ),
        };
      }

      if (table === "takeoff_results") {
        return { select: vi.fn(() => createSelectBuilder([])) };
      }

      if (table === "takeoff_dpgf_review_decisions") {
        return {
          select: vi.fn((_columns?: string, options?: SelectOptions) =>
            createSelectBuilder(reviewDecisions, options)
          ),
        };
      }

      if (table === "takeoff_items") {
        return {
          select: vi.fn((_columns?: string, options?: SelectOptions) =>
            createSelectBuilder(takeoffItems, options)
          ),
        };
      }

      if (table === "takeoff_dpgf_links") {
        return {
          select: vi.fn((_columns?: string, options?: SelectOptions) =>
            createSelectBuilder(dpgfLinks, options)
          ),
        };
      }

      if (table === "estimate_items") {
        return {
          select: vi.fn((_columns?: string, options?: SelectOptions) =>
            createSelectBuilder(estimateItems, options)
          ),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    }),
  };
}

describe("listActivityCenterJobs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertTakeoffEnabled).mockResolvedValue(undefined);
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: TENANT_ID,
      tenantRole: "admin",
      supabase: createSupabaseMock() as never,
    } as unknown as Awaited<ReturnType<typeof getAuthenticatedContext>>);
  });

  // The screens read a page again when the affaire's marker moved: the page carries the marker read after the access
  // and the module checks and before any of its own reads, so that a change made meanwhile moves the next marker.
  it("carries the affaire's marker, read before the page", async () => {
    const supabase = createSupabaseMock();
    vi.mocked(getAuthenticatedContext).mockResolvedValue({ tenantId: TENANT_ID, tenantRole: "admin", supabase } as never);
    const response = await listActivityCenterJobs({ project_id: PROJECT_ID });
    expect(response.activityMarker).toBe("marker-fictif");
    const marker = vi.mocked(readTakeoffActivityMarker).mock.invocationCallOrder.at(-1)!;
    const reads = [
      ...supabase.from.mock.calls.map(([table], index) => [table, supabase.from.mock.invocationCallOrder[index]!] as const),
      ...supabase.rpc.mock.calls.map(([name], index) => [name, supabase.rpc.mock.invocationCallOrder[index]!] as const),
    ].filter(([table]) => table !== "estimate_projects" && table !== "read_role_policy");
    const policy = supabase.rpc.mock.calls.findIndex(([name]) => name === "read_role_policy");
    expect(supabase.rpc.mock.invocationCallOrder[policy]).toBeLessThan(marker);
    expect(reads.length).toBeGreaterThan(0);
    expect(Math.min(...reads.map(([, order]) => order))).toBeGreaterThan(marker);
    expect(vi.mocked(assertTakeoffEnabled).mock.invocationCallOrder.at(-1)!).toBeLessThan(marker);
  });

  it("returns just the shared end when a non-owner director cannot read the job", async () => {
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: TENANT_ID, tenantRole: "director", userId: "director", supabase: createSupabaseMock({ director: true }),
    } as never);
    const response = await listActivityCenterJobs({ project_id: PROJECT_ID });
    expect(response.jobs).toEqual([]);
    expect(response).toMatchObject({ analysisCompletions: [
      { eventId: EVENT_ID, outcome: "success", finishedAt: FINISHED_AT, failureReason: null },
    ] });
    const tracking = await listActivityCenterJobs({ project_id: PROJECT_ID, tracking: true });
    expect(tracking.jobs).toEqual([]);
    expect(tracking.analysisCompletions).toEqual([{ ...response.analysisCompletions[0], plans: [] }]);
  });

  it("lists only the job a failure link names, whatever page it would fall on", async () => {
    const all = await listActivityCenterJobs({ project_id: PROJECT_ID, limit: 1 });
    const older = all.jobs[0]?.jobId === JOB_C_ID ? JOB_A_ID : JOB_C_ID;
    const focused = await listActivityCenterJobs({ project_id: PROJECT_ID, limit: 1, jobId: older });
    expect(focused.jobs.map((job) => job.jobId)).toEqual([older]);
    expect(focused.pagination).toMatchObject({ offset: 0, total: 1 });
    // The facts of the page keep counting the whole affaire.
    expect(focused.counters).toEqual(all.counters);
  });

  it("gives a director who cannot read the job its shared end and French reason", async () => {
    const completions = [
      { event_id: EVENT_ID, outcome: "success", finished_at: FINISHED_AT, reason_code: null, job_id: JOB_B_ID },
      { event_id: "99999999-9999-4999-8999-999999999998", outcome: "failure", finished_at: "2026-11-19T08:00:00.000Z",
        reason_code: "AI_PROVIDER", job_id: JOB_A_ID },
    ];
    const supabase = createSupabaseMock({ director: true, completions });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: TENANT_ID, tenantRole: "director", userId: "director", supabase,
    } as never);
    const response = await listActivityCenterJobs({ project_id: PROJECT_ID, jobId: JOB_A_ID });
    expect(supabase.rpc).toHaveBeenCalledWith("list_affaire_takeoff_completions", expect.objectContaining({ p_job_id: JOB_A_ID }));
    expect(response.jobs).toEqual([]);
    expect(response.analysisCompletions).toEqual([{ eventId: "99999999-9999-4999-8999-999999999998", outcome: "failure",
      finishedAt: "2026-11-19T08:00:00.000Z", failureReason: "Le service d’analyse n’a pas pu terminer le métré." }]);
  });

  it("pages the shared ends for a reader who sees no job", async () => {
    const completions = ["1", "2", "3"].map((digit, index) => ({
      event_id: `99999999-9999-4999-8999-99999999999${digit}`, outcome: "success",
      finished_at: `2026-11-1${9 - index}T08:00:00.000Z`, reason_code: null, job_id: JOB_A_ID,
    }));
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: TENANT_ID, tenantRole: "director", userId: "director",
      supabase: createSupabaseMock({ director: true, completions }),
    } as never);
    const first = await listActivityCenterJobs({ project_id: PROJECT_ID, limit: 2 });
    expect(first.analysisCompletions.map((event) => event.eventId)).toEqual([completions[0].event_id, completions[1].event_id]);
    expect(first.analysisCompletionsHasOlder).toBe(true);
    // The ends have their own page, whatever page of jobs is shown.
    const next = await listActivityCenterJobs({ project_id: PROJECT_ID, limit: 2, offset: 0, completionsOffset: 2 });
    expect(next.analysisCompletions.map((event) => event.eventId)).toEqual([completions[2].event_id]);
    expect(next.analysisCompletionsHasOlder).toBe(false);
  });

  it("refuses to load even the shared end after the affaire is archived", async () => {
    const supabase = createSupabaseMock({ director: true, archived: true });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: TENANT_ID, tenantRole: "director", userId: "director", supabase,
    } as never);
    await expect(listActivityCenterJobs({ project_id: PROJECT_ID })).rejects.toMatchObject({ status: 404 });
    expect(supabase.rpc.mock.calls.map(([name]) => name)).toEqual(["read_role_policy"]);
  });

  it("computes blocking counters from the full filtered result set, not only the current page", async () => {
    const response = await listActivityCenterJobs({
      project_id: PROJECT_ID,
      limit: 1,
      offset: 0,
    });

    expect(response.jobs).toHaveLength(1);
    expect(response.jobs[0]?.jobId).toBe(JOB_A_ID);
    expect(response.pagination).toEqual({
      limit: 1,
      offset: 0,
      total: 3,
    });
    expect(response.counters).toEqual({
      technicalJobs: 1,
      usableJobs: 2,
      blockingExceptionsJobs: 2,
    });
  });

  it("applies lot and plan-set source filters before paginating rows", async () => {
    const response = await listActivityCenterJobs({
      project_id: PROJECT_ID,
      lot: "CVC",
      planSetId: PLAN_SET_A_ID,
      limit: 20,
      offset: 0,
    });

    expect(response.pagination.total).toBe(1);
    expect(response.counters).toEqual({
      technicalJobs: 0,
      usableJobs: 1,
      blockingExceptionsJobs: 1,
    });
    expect(response.jobs).toEqual([
      expect.objectContaining({
        jobId: JOB_A_ID,
        lotLabel: "CVC",
        planSetLabel: "Plans architecte - Lot CVC",
        versionLabel: "V3",
        statusRaw: "review_required",
      }),
    ]);
  });

  // M1b : un job de jeu de plans porte le libellé d'origine (« CVC A (R+1).pdf ») et son jeu ; le
  // fichier garde le nom nettoyé pour Storage, partagé par R+1 et R-1. Le jeu du job fait foi.
  it("resolves a plan-set job by its plan set, never by the sanitized file name", async () => {
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: TENANT_ID,
      tenantRole: "admin",
      supabase: createSupabaseMock({
        jobPatches: {
          [JOB_A_ID]: { plan_set_id: PLAN_SET_A_ID, source_file_name: "CVC A (R+1).pdf" },
          [JOB_B_ID]: { plan_set_id: PLAN_SET_B_ID, source_file_name: "CVC-A-R-1-.pdf" },
        },
        planFilePatches: { [PLAN_SET_A_ID]: { file_name: "CVC-A-R-1-.pdf" } },
      }) as never,
    } as unknown as Awaited<ReturnType<typeof getAuthenticatedContext>>);

    const filtered = await listActivityCenterJobs({
      project_id: PROJECT_ID,
      planSetId: PLAN_SET_A_ID,
      limit: 20,
      offset: 0,
    });
    expect(filtered.jobs.map((job) => [job.jobId, job.planSetLabel])).toEqual([
      [JOB_A_ID, "Plans architecte - Lot CVC"],
    ]);

    const all = await listActivityCenterJobs({ project_id: PROJECT_ID, limit: 20, offset: 0 });
    expect(all.jobs.map((job) => [job.jobId, job.planSetLabel])).toEqual([
      [JOB_A_ID, "Plans architecte - Lot CVC"],
      [JOB_B_ID, "Plans execution - Lot CVC"],
      [JOB_C_ID, null],
    ]);
  });

  it("computes coverage from unique linked DPGF lines only", async () => {
    const response = await listActivityCenterJobs({
      project_id: PROJECT_ID,
      limit: 20,
      offset: 0,
    });

    expect(response.jobs.find((job) => job.jobId === JOB_A_ID)?.coveragePercent).toBe(50);
    expect(response.jobs.find((job) => job.jobId === JOB_B_ID)?.coveragePercent).toBe(50);
    expect(response.jobs.find((job) => job.jobId === JOB_C_ID)?.coveragePercent).toBeNull();
  });

  it("uses only imported DPGF lines for tracking coverage", async () => {
    const estimateItems = [
      { id: "estimate-line-1", version_id: VERSION_ID, item_type: "line" as const, tenant_id: TENANT_ID, source_provider: "dpgf" },
      { id: "estimate-line-2", version_id: VERSION_ID, item_type: "line" as const, tenant_id: TENANT_ID, source_provider: null },
    ];
    const list = async (items: typeof estimateItems, tracking: boolean) => {
      vi.mocked(getAuthenticatedContext).mockResolvedValue({
        tenantId: TENANT_ID, tenantRole: "admin", supabase: createSupabaseMock({ estimateItems: items }),
      } as never);
      return (await listActivityCenterJobs({ project_id: PROJECT_ID, tracking })).jobs
        .find((job) => job.jobId === JOB_A_ID)?.coveragePercent;
    };

    expect(await list(estimateItems, true)).toBe(100);
    expect(await list(estimateItems.slice(1), true)).toBeNull();
    expect(await list(estimateItems, false)).toBe(50);
  });

  // A refused enrichment looked like « none » and nothing said it: the list still loads, and the server's log names it.
  it("loads the list and logs each read the database refuses", async () => {
    const supabase = createSupabaseMock();
    const answer = supabase.from.getMockImplementation()!;
    const refused = ["takeoff_dpgf_review_decisions", "takeoff_dpgf_links", "estimate_items"];
    supabase.from.mockImplementation(((table: string) => {
      if (!refused.includes(table)) return answer(table);
      const builder = Object.assign(Promise.resolve({ data: null, count: null, error: { code: "42703", message: `column ${table}.fictive does not exist` } }),
        { eq: () => builder, in: () => builder });
      return { select: () => builder };
    }) as never);
    vi.mocked(getAuthenticatedContext).mockResolvedValue({ tenantId: TENANT_ID, tenantRole: "admin", supabase } as never);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { jobs } = await listActivityCenterJobs({ project_id: PROJECT_ID });
      expect(jobs.find((job) => job.jobId === JOB_A_ID)).toMatchObject({ coveragePercent: null, exceptionCount: 0, itemCount: 2 });
      const [blocking, ...enrichments] = logged.mock.calls;
      expect(blocking).toEqual(["takeoff.review_exceptions.read_failed",
        { tenant_id: TENANT_ID, code: "42703", message: `column ${refused[0]}.fictive does not exist` }]);
      expect(enrichments).toEqual(["review_decisions", "dpgf_links", "dpgf_target_lines"].map((enrichment, index) => [
        "takeoff.activity_center.enrichment_failed", { enrichment, tenant_id: TENANT_ID, code: "42703", message: `column ${refused[index]}.fictive does not exist` }]));
    } finally {
      logged.mockRestore();
    }
  });

  it("returns no coverage when the target version has no DPGF line", async () => {
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: TENANT_ID,
      tenantRole: "admin",
      supabase: createSupabaseMock({
        estimateItems: [
          {
            id: "estimate-section-1",
            version_id: VERSION_ID,
            item_type: "section",
            tenant_id: TENANT_ID,
          },
        ],
      }) as never,
    } as unknown as Awaited<ReturnType<typeof getAuthenticatedContext>>);

    const response = await listActivityCenterJobs({
      project_id: PROJECT_ID,
      limit: 20,
      offset: 0,
    });

    expect(response.jobs.find((job) => job.jobId === JOB_A_ID)?.coveragePercent).toBeNull();
    expect(response.jobs.find((job) => job.jobId === JOB_B_ID)?.coveragePercent).toBeNull();
  });

  it("includes affaire-only jobs and excludes them when a version is selected", async () => {
    const supabase = createSupabaseMock({
      jobPatches: { [JOB_C_ID]: { estimate_version_id: null, plan_set_id: PLAN_SET_B_ID, status: "completed" } },
    });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase, tenantId: TENANT_ID, tenantRole: "admin",
    } as never);

    const all = await listActivityCenterJobs({ project_id: PROJECT_ID });
    const version = await listActivityCenterJobs({ project_id: PROJECT_ID, versionId: VERSION_ID });

    expect(all.jobs.find(job => job.jobId === JOB_C_ID)).toMatchObject({
      estimateVersionId: null, versionLabel: "Sans devis", coveragePercent: null,
    });
    expect(version.jobs.map(job => job.jobId)).toEqual([JOB_A_ID, JOB_B_ID]);
  });

  it("filters jobs by visible status instead of the raw database status", async () => {
    const response = await listActivityCenterJobs({
      project_id: PROJECT_ID,
      status: "review_required",
      limit: 20,
      offset: 0,
    });

    expect(response.jobs).toHaveLength(2);
    expect(response.jobs.map((job) => job.jobId)).toEqual([JOB_A_ID, JOB_B_ID]);
    expect(response.jobs.every((job) => job.statusRaw === "review_required")).toBe(true);
  });
});

describe("listActivityCenterJobs: the resume of stopped analyses", () => {
  const MEMBER_ID = "aaaaaaaa-0000-4000-8000-000000000001";
  const THIS_MAC = "urn:uuid:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const ids = Array.from({ length: 7 }, (_, index) => `bbbbbbbb-0000-4000-8000-00000000000${index + 1}`);

  /** A whole row, as the detail reads it too. */
  function stoppedJob(index: number, patch: QueryRow = {}): QueryRow {
    return {
      id: ids[index], tenant_id: TENANT_ID, project_id: PROJECT_ID, estimate_version_id: VERSION_ID, plan_set_id: null,
      source_file_name: `plan-${index}.pdf`, source_file_type: "application/pdf", source_file_size_bytes: 20, level: "C",
      status: "failed", processing_strategy: "sync", provider_batch_id: null, provider_batch_state: null, provider_batch_updated_at: null,
      provider_reconcile_due_at: null, provider_reconcile_attempt_count: 0, provider_reconcile_lease_expires_at: null,
      prompt_version: null, schema_version: null, model: null, thinking_level: null, media_resolution: null,
      retry_count: 0, error_code: "AI_PROVIDER", error_message: "Raw provider text", next_retry_at: null,
      last_error_at: "2026-11-20T07:00:00.000Z", analysis_outcome: null, analysis_finished_at: null, analysis_completion_event_id: null,
      execution_provider: "chatgpt_local", execution_host_id: THIS_MAC, created_by: MEMBER_ID,
      dispatch_status: null, dispatch_outcome: null, dispatch_trigger: null, dispatch_correlation_id: null, dispatch_status_code: null,
      dispatch_updated_at: null, token_count: null, cost_cents: null, duration_ms: null, started_at: "2026-11-20T06:59:00.000Z",
      completed_at: "2026-11-20T07:00:00.000Z", created_at: `2026-11-20T0${index}:00:00.000Z`, updated_at: "2026-11-20T07:00:00.000Z",
      ...patch,
    };
  }

  const cases: Array<[QueryRow, { action: string; reason: string; availableAt: string | null }, string | null]> = [
    [{}, { action: "retry_now", reason: "retry_available", availableAt: null }, "AI_PROVIDER"],
    [{ analysis_outcome: "failure", analysis_finished_at: FINISHED_AT, analysis_completion_event_id: EVENT_ID },
      { action: "new_analysis", reason: "analysis_closed", availableAt: null }, "AI_PROVIDER"],
    [{ execution_provider: "gemini", execution_host_id: null }, { action: "new_analysis", reason: "legacy_provider", availableAt: null }, "AI_PROVIDER"],
    [{ error_code: "AI_TIMEOUT", next_retry_at: "2099-01-01T00:00:00.000Z" },
      { action: "wait_retry", reason: "retry_scheduled", availableAt: "2099-01-01T00:00:00.000Z" }, "AI_TIMEOUT"],
    // A row the previous application version wrote: no diagnostic, no end date, no recorded end.
    [{ error_code: null, error_message: null, completed_at: null, started_at: null },
      { action: "retry_now", reason: "retry_available", availableAt: null }, null],
    [{ error_code: "SOME_FUTURE_CODE" }, { action: "retry_now", reason: "retry_available", availableAt: null }, "SOME_FUTURE_CODE"],
    [{ status: "canceled", error_code: null, analysis_outcome: "canceled", analysis_finished_at: FINISHED_AT },
      { action: "new_analysis", reason: "analysis_closed", availableAt: null }, null],
  ];

  function signIn(supabase: ReturnType<typeof createSupabaseMock>, tenantRole = "engineer") {
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: TENANT_ID, tenantRole, userId: MEMBER_ID, supabase,
    } as unknown as Awaited<ReturnType<typeof getAuthenticatedContext>>);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertTakeoffEnabled).mockResolvedValue(undefined);
  });

  it("decides each failed analysis from the rows it already loaded, without a read per analysis", async () => {
    const supabase = createSupabaseMock({ jobs: cases.map(([patch], index) => stoppedJob(index, patch)), projectOwner: MEMBER_ID });
    signIn(supabase);

    const response = await listActivityCenterJobs({ project_id: PROJECT_ID, limit: 20, offset: 0 });

    expect(Object.fromEntries(response.jobs.map((job) => [job.jobId, [job.resume, job.errorCode, job.canResubmit]])))
      .toEqual(Object.fromEntries(cases.map(([, resume, errorCode], index) =>
        [ids[index], [resume, errorCode, resume.action === "retry_now"]])));
    // The jobs and the grouped count of their lines (fix round 1): two reads, whatever the number of rows.
    const tables = supabase.from.mock.calls.map(([table]) => table);
    expect(tables.filter((table) => table === "takeoff_jobs")).toHaveLength(2);
    expect(tables.filter((table) => table === "takeoff_items")).toHaveLength(0);
    expect(tables.filter((table) => table === "estimate_projects")).toHaveLength(1);
    expect(tables).not.toContain("takeoff_results");
  });

  it.each(["engineer", "director", "viewer"])("gives every row the decision of its detail for a member who is %s", async (tenantRole) => {
    const supabase = createSupabaseMock({ jobs: cases.map(([patch], index) => stoppedJob(index, patch)), projectOwner: MEMBER_ID });
    signIn(supabase, tenantRole);

    const response = await listActivityCenterJobs({ project_id: PROJECT_ID, limit: 20, offset: 0 });
    expect(response.jobs.map(row => row.jobId).sort()).toEqual(ids.slice(0, cases.length));
    expect(supabase.rpc.mock.calls.some(([name]) => name === "read_takeoff_apply_items")).toBe(false);
    for (const row of response.jobs) {
      const { job } = await getTakeoffJobDetails(row.jobId, {});
      expect(supabase.rpc).toHaveBeenCalledWith(
        "read_takeoff_apply_items",
        { p_tenant_id: TENANT_ID, p_job_id: row.jobId },
        { count: "exact" }
      );
      expect(row.resume, row.jobId).toBeDefined();
      expect(job.resume, row.jobId).toEqual({ action: row.resume!.action, reason: row.resume!.reason, available_at: row.resume!.availableAt });
      expect(job.can_resubmit, row.jobId).toBe(row.canResubmit);
      expect(job.can_cancel, row.jobId).toBe(row.canCancel);
    }
    if (tenantRole !== "engineer") expect(response.jobs.some((job) => job.canResubmit)).toBe(false);
  });

  it("answers the contract published in OpenAPI, for stopped and other analyses", async () => {
    signIn(createSupabaseMock({ jobs: cases.map(([patch], index) => stoppedJob(index, patch)), projectOwner: MEMBER_ID }));
    const stopped = await listActivityCenterJobs({ project_id: PROJECT_ID });
    signIn(createSupabaseMock({ projectOwner: MEMBER_ID }));
    const others = await listActivityCenterJobs({ project_id: PROJECT_ID });

    for (const response of [stopped, others]) {
      expect(takeoffActivityCenterResponseSchema.safeParse(response).error?.issues).toBeUndefined();
    }
    expect(others.jobs.map((job) => job.resume?.reason)).toEqual(["not_stopped", "not_stopped", "not_stopped"]);
  });

  // Fix round 1, point 6: two pages of line rows can add up to a count that never existed (a line of A gone, one of B
  // come between the pages, C read as 0). The counts of a page come from one statement, never from line rows.
  it("counts the lines of a page with one grouped read, never from line rows", async () => {
    const supabase = createSupabaseMock({ jobs: [stoppedJob(0), stoppedJob(1), stoppedJob(2)], projectOwner: MEMBER_ID,
      itemCounts: { [ids[0]]: 500, [ids[1]]: 0, [ids[2]]: 1 } });
    signIn(supabase);

    const response = await listActivityCenterJobs({ project_id: PROJECT_ID });
    expect(Object.fromEntries(response.jobs.map((job) => [job.jobId, job.itemCount])))
      .toEqual({ [ids[0]]: 500, [ids[1]]: 0, [ids[2]]: 1 });
    const itemReads = supabase.from.mock.calls.filter(([table]) => table === "takeoff_items");
    expect(itemReads).toHaveLength(0);
  });

  it("reads the member's ChatGPT connection once for every row, and tells the launcher to reconnect", async () => {
    vi.mocked(readChatGptStore).mockResolvedValueOnce({ selectedId: null, profiles: [] } as never);
    const supabase = createSupabaseMock({ jobs: [stoppedJob(0), stoppedJob(5)], projectOwner: MEMBER_ID });
    signIn(supabase);

    const response = await listActivityCenterJobs({ project_id: PROJECT_ID });
    expect(response.jobs.map((job) => job.resume)).toEqual([
      { action: "none", reason: "plan_disconnected", availableAt: null }, { action: "none", reason: "plan_disconnected", availableAt: null },
    ]);
    expect(readChatGptStore).toHaveBeenCalledTimes(1);
  });

  it("offers nothing but a new analysis to an operator who did not launch the job", async () => {
    const supabase = createSupabaseMock({ jobs: [stoppedJob(0, { created_by: "cccccccc-0000-4000-8000-000000000001" })] });
    signIn(supabase, "admin");

    const [row] = (await listActivityCenterJobs({ project_id: PROJECT_ID })).jobs;
    expect(row).toMatchObject({ canResubmit: false, resume: { action: "new_analysis", reason: "launched_by_other" } });
  });
});
