import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/role-policy-server", () => import("@/test/default-role-policy"));

// The HTTP pagination contract is exercised with the real SDK in read-all.test.ts.
// These retained domain tests supply complete query results at the reader boundary.
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));


vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: vi.fn(),
}));

vi.mock("@/lib/affaires/server", () => ({
  fetchAffaireHubPlansSummary: vi.fn(async () => null),
}));

vi.mock("@/lib/affaires/intake-workspace-server", () => ({
  fetchAffaireIntakeWorkspace: vi.fn(async () => null),
}));

vi.mock("@/lib/direction/alerts", () => ({
  buildDirectionSyntheticAlerts: vi.fn((input) =>
    input.alerts.map((alert: { alert_id: string; takeoff_job_id?: string | null }) => ({
      id: alert.alert_id,
      alertIds: [alert.alert_id],
      jobId: input.latestJobId,
      rawJobId: alert.takeoff_job_id ?? null,
      level: "warning",
      status: "to_process",
      label: `signal:${alert.alert_id}`,
      reasons: [],
      lotLabels: [],
      href: `/alerts/${alert.alert_id}`,
    }))
  ),
}));

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { buildDirectionSyntheticAlerts } from "@/lib/direction/alerts";
import {
  assignDirectionProjectOwner,
  fetchDirectionDashboardPageData,
  fetchDirectionProjectSignals,
} from "@/lib/direction/server";

type Row = Record<string, unknown>;

function createBuilder(resolve: () => { data: unknown; error: unknown }) {
  const state = {
    eq: new Map<string, unknown>(),
    in: new Map<string, unknown[]>(),
    or: null as string | null,
  };

  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn((column: string, value: unknown) => {
      state.eq.set(column, value);
      return builder;
    }),
    neq: vi.fn(() => builder),
    in: vi.fn((column: string, values: unknown[]) => {
      state.in.set(column, values);
      return builder;
    }),
    or: vi.fn((value: string) => {
      state.or = value;
      return builder;
    }),
    order: vi.fn(() => builder),
    is: vi.fn(() => builder),
    not: vi.fn(() => builder),
    maybeSingle: vi.fn(() => resolve()),
    getState: () => state,
    then: (onFulfilled: (value: { data: unknown; error: unknown }) => unknown) =>
      Promise.resolve(resolve()).then(onFulfilled),
  };

  return builder;
}

function createSupabaseMock(fixtures: {
  versions: Row[];
  jobs: Row[];
  alerts: Row[];
  requests?: Row[];
  memberships?: Row[];
  profiles?: Row[];
  reviewCycles?: Row[];
  reviewerStates?: Row[];
  registerEntries?: Row[];
  dpgfLinks?: Row[];
  reviewDecisions?: Row[];
  estimateItems?: Row[];
  maxInValues?: number;
}) {
  function createBatchLimitError(column: string) {
    return {
      code: "QUERY_TOO_LARGE",
      message: `too many values for ${column}`,
      details: null,
      hint: null,
    };
  }

  function getBatchLimitError(
    builder: ReturnType<typeof createBuilder>,
    column: string
  ) {
    const maxInValues = fixtures.maxInValues;
    const values = builder.getState().in.get(column) ?? [];

    if (maxInValues && values.length > maxInValues) {
      return createBatchLimitError(column);
    }

    return null;
  }

  return {
    from: vi.fn((table: string) => {
      if (table === "estimate_versions") {
        const builder = createBuilder(() => {
          const versionId = builder.getState().eq.get("id");
          const projectId = builder.getState().eq.get("project_id");

          if (typeof versionId === "string" && typeof projectId === "string") {
            return {
              data:
                fixtures.versions.find(
                  (row) => row.id === versionId && row.project_id === projectId
                ) ?? null,
              error: null,
            };
          }

          return {
            data: fixtures.versions,
            error: null,
          };
        });
        return builder;
      }

      if (table === "takeoff_launch_requests") {
        // The requests that sealed the affaire's list (`item_list_revision_id`), as the member reads them.
        const builder = createBuilder(() => {
          const ids = builder.getState().in.get("id") ?? [];
          return { data: (fixtures.requests ?? []).filter((row) => ids.includes(row.id) && row.item_list_revision_id), error: null };
        });
        return builder;
      }

      if (table === "takeoff_jobs") {
        const builder = createBuilder(() => {
          const jobIds = builder.getState().in.get("id");
          if (jobIds) {
            return { data: fixtures.jobs.filter((row) => jobIds.includes(row.id) && row.launch_request_id), error: null };
          }
          const batchError = getBatchLimitError(builder, "estimate_version_id");
          if (batchError) {
            return {
              data: null,
              error: batchError,
            };
          }

          const versionIds = builder.getState().in.get("estimate_version_id") ?? [];
          const statuses = builder.getState().in.get("status") ?? [];
          return {
            data: fixtures.jobs.filter(
              (row) =>
                versionIds.includes(row.estimate_version_id) &&
                (statuses.length === 0 || statuses.includes(row.status))
            ),
            error: null,
          };
        });
        return builder;
      }

      if (table === "estimate_risk_alerts") {
        const builder = createBuilder(() => {
          const batchError = getBatchLimitError(builder, "version_id");
          if (batchError) {
            return {
              data: null,
              error: batchError,
            };
          }

          const versionIds = builder.getState().in.get("version_id") ?? [];
          return {
            data: fixtures.alerts.filter((row) => versionIds.includes(row.version_id)),
            error: null,
          };
        });
        return builder;
      }

      if (table === "tenant_memberships") {
        return createBuilder(() => ({
          data: fixtures.memberships ?? [],
          error: null,
        }));
      }

      if (table === "profiles") {
        return createBuilder(() => ({
          data: fixtures.profiles ?? [],
          error: null,
        }));
      }

      if (table === "estimate_review_cycles") {
        const builder = createBuilder(() => {
          const batchError = getBatchLimitError(builder, "version_id");
          if (batchError) {
            return {
              data: null,
              error: batchError,
            };
          }

          const versionIds = builder.getState().in.get("version_id") ?? [];
          return {
            data: (fixtures.reviewCycles ?? []).filter((row) =>
              versionIds.includes(row.version_id)
            ),
            error: null,
          };
        });
        return builder;
      }

      if (table === "approval_queue_reviewer_states") {
        const builder = createBuilder(() => {
          const batchError = getBatchLimitError(builder, "cycle_id");
          if (batchError) {
            return {
              data: null,
              error: batchError,
            };
          }

          const cycleIds = builder.getState().in.get("cycle_id") ?? [];
          return {
            data: (fixtures.reviewerStates ?? []).filter((row) =>
              cycleIds.includes(row.cycle_id)
            ),
            error: null,
          };
        });
        return builder;
      }

      if (table === "affaire_register_entries") {
        const builder = createBuilder(() => {
          const batchError = getBatchLimitError(builder, "project_id");
          if (batchError) {
            return {
              data: null,
              error: batchError,
            };
          }

          return {
            data: fixtures.registerEntries ?? [],
            error: null,
          };
        });
        return builder;
      }

      if (table === "takeoff_dpgf_links") {
        const builder = createBuilder(() => {
          const batchError = getBatchLimitError(builder, "takeoff_job_id");
          if (batchError) {
            return {
              data: null,
              error: batchError,
            };
          }

          const jobIds = builder.getState().in.get("takeoff_job_id") ?? [];
          return {
            data: (fixtures.dpgfLinks ?? []).filter((row) =>
              jobIds.includes(row.takeoff_job_id)
            ),
            error: null,
          };
        });
        return builder;
      }

      if (table === "takeoff_dpgf_review_decisions") {
        const builder = createBuilder(() => {
          const batchError = getBatchLimitError(builder, "takeoff_job_id");
          if (batchError) {
            return {
              data: null,
              error: batchError,
            };
          }

          const jobIds = builder.getState().in.get("takeoff_job_id") ?? [];
          return {
            data: (fixtures.reviewDecisions ?? []).filter((row) =>
              jobIds.includes(row.takeoff_job_id)
            ),
            error: null,
          };
        });
        return builder;
      }

      if (table === "estimate_items") {
        const builder = createBuilder(() => {
          const batchError = getBatchLimitError(builder, "version_id");
          if (batchError) {
            return {
              data: null,
              error: batchError,
            };
          }

          const versionIds = builder.getState().in.get("version_id") ?? [];
          return {
            data: (fixtures.estimateItems ?? []).filter((row) =>
              versionIds.includes(row.version_id)
            ),
            error: null,
          };
        });
        return builder;
      }

      throw new Error(`Unexpected table: ${table}`);
    }),
  };
}

function createVersionRow(projectId: string, versionId: string, versionNumber: number) {
  return {
    id: versionId,
    project_id: projectId,
    version_number: versionNumber,
    status: "draft",
    approval_status: "not_required",
    total_ht_cents: 150_000,
    margin_bp: 1_500,
    margin_multiplier: 1.25,
    margin_mode: "fixed",
    calc_engine_version: 1,
    content_revision: 1,
    calc_snapshot_content_revision: null,
    calc_snapshot_context: null,
    discount_bp: 0,
    updated_at: "2026-03-07T10:00:00.000Z",
    date_devis: "2026-03-07",
    validite_jours: 30,
    estimate_projects: {
      id: projectId,
      user_id: "owner-1",
      name: "Affaire test",
      client_name: "Client test",
      is_archived: false,
    },
  };
}

function createAlertRow(versionId: string, alertId: string, jobId: string, metadata: Row = {}) {
  return {
    id: alertId,
    created_at: "2026-03-07T10:00:00.000Z",
    updated_at: "2026-03-07T10:00:00.000Z",
    tenant_id: "tenant-1",
    project_id: "project-1",
    version_id: versionId,
    takeoff_job_id: jobId,
    scope_type: "line",
    scope_ref: "line-ref",
    scope_id: "line-1",
    scope_label: "Ligne test",
    cause_code: "missing_proof",
    severity: "warning",
    status: "to_process",
    risk_score: 42,
    margin_bucket: "thin",
    line_id: "line-1",
    lot_id: null,
    reason_labels: ["Missing proof"],
    provenance: [],
    metadata,
    review_note: null,
    reviewed_at: null,
    reviewed_by: null,
    is_active: true,
    first_detected_at: "2026-03-07T10:00:00.000Z",
    last_detected_at: "2026-03-07T10:00:00.000Z",
  };
}

describe("assignDirectionProjectOwner", () => {
  function fixture(role: string, targetRole: string, result: { data?: Row | null; error?: { code: string; message: string } }) {
    const project = {
      update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue(result),
    };
    const members = createSupabaseMock({
      versions: [], jobs: [], alerts: [], memberships: [{ user_id: "new", role: targetRole }],
      profiles: [{ id: "new", full_name: "Camille Fictive" }],
    });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: "tenant-1", tenantRole: role, userId: "owner-1",
      supabase: { from: (table: string) => table === "estimate_projects" ? project : members.from(table) },
    } as never);
    return project;
  }

  it.each(["engineer", "director", "viewer"])("never updates for %s", async (role) => {
    const project = fixture(role, "engineer", {});
    await expect(assignDirectionProjectOwner("affaire", "new", "old")).rejects.toMatchObject({ status: 403 });
    expect(project.update).not.toHaveBeenCalled();
  });

  it("checks the active organisation and the selected member before writing", async () => {
    const project = fixture("admin", "director", {});
    for (const next of ["outside", "new"]) {
      await expect(assignDirectionProjectOwner("affaire", next, "old")).rejects.toMatchObject({ status: 403 });
    }
    expect(project.update).not.toHaveBeenCalled();
  });

  it("only replaces the expected owner of an active project, without changing any roles", async () => {
    const project = fixture("admin", "engineer", { data: { user_id: "new" } });
    await assignDirectionProjectOwner("affaire", "new", "old");
    expect(project.update).toHaveBeenCalledWith({ user_id: "new" });
    expect(project.eq.mock.calls).toEqual([
      ["tenant_id", "tenant-1"], ["id", "affaire"], ["is_archived", false], ["user_id", "old"],
    ]);
  });

  it("does not claim success after a simultaneous transfer or a labour role conflict", async () => {
    fixture("admin", "engineer", { data: null });
    await expect(assignDirectionProjectOwner("affaire", "new", "old")).rejects.toMatchObject({ code: "OWNER_CHANGED" });
    fixture("admin", "engineer", { error: { code: "23503", message: "ESTIMATE_PROJECT_OWNER_LABOR_ROLE_MISMATCH" } });
    await expect(assignDirectionProjectOwner("affaire", "new", "old")).rejects.toMatchObject({ code: "OWNER_LABOR_ROLE_MISMATCH" });
  });
});

describe("fetchDirectionProjectSignals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loads signals for the requested non-latest version", async () => {
    const projectId = "project-non-latest";
    const versionId = "version-1";
    const latestVersionId = "version-2";

    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: "tenant-1",
      tenantRole: "director",
      userId: "user-1",
      supabase: createSupabaseMock({
        versions: [
          createVersionRow(projectId, latestVersionId, 2),
          createVersionRow(projectId, versionId, 1),
        ],
        jobs: [
          {
            id: "job-v1",
            estimate_version_id: versionId,
            status: "completed",
            created_at: "2026-03-07T10:00:00.000Z",
            completed_at: "2026-03-07T10:05:00.000Z",
          },
        ],
        alerts: [createAlertRow(versionId, "alert-v1", "job-v1")],
      }),
    } as never);

    const result = await fetchDirectionProjectSignals(projectId, versionId);

    expect(result.latestJobId).toBe("job-v1");
    expect(result.alerts).toHaveLength(1);
    expect(result.alerts[0]).toMatchObject({
      id: "alert-v1",
      rawJobId: "job-v1",
    });
  });

  // Lot 4, the entries: the radar's link of a version whose latest job was read against the affaire's list opens the
  // table's items to check (RiskAlertBanner, ApprovalQueueCard); a first-format latest job keeps its review's exceptions.
  it("says whether the version's latest job was read against the affaire's list", async () => {
    const projectId = "project-list";
    const versionId = "version-list";
    const listJob = "a0000000-0000-4000-8000-000000000001";
    const firstFormat = "a0000000-0000-4000-8000-000000000002";
    for (const [jobId, launchRequestId, expected] of [[listJob, "a0000000-0000-4000-8000-0000000000a1", true],
      [firstFormat, "a0000000-0000-4000-8000-0000000000a2", false], [firstFormat, null, false]] as const) {
      vi.mocked(getAuthenticatedContext).mockResolvedValue({
        tenantId: "tenant-1",
        tenantRole: "director",
        userId: "user-1",
        supabase: createSupabaseMock({
          versions: [createVersionRow(projectId, versionId, 1)],
          jobs: [{ id: jobId, estimate_version_id: versionId, status: "completed", created_at: "2026-11-22T10:00:00.000Z",
            completed_at: "2026-11-22T10:05:00.000Z", launch_request_id: launchRequestId }],
          requests: [{ id: "a0000000-0000-4000-8000-0000000000a1", item_list_revision_id: "a0000000-0000-4000-8000-0000000000b1" },
            { id: "a0000000-0000-4000-8000-0000000000a2", item_list_revision_id: null }],
          alerts: [createAlertRow(versionId, `alert-${jobId}`, jobId)],
        }),
      } as never);

      const result = await fetchDirectionProjectSignals(projectId, versionId);

      expect(result.latestJobId, String(launchRequestId)).toBe(jobId);
      expect(result.latestJobReadsList, String(launchRequestId)).toBe(expected);
      expect(vi.mocked(buildDirectionSyntheticAlerts).mock.lastCall?.[0], String(launchRequestId))
        .toMatchObject({ latestJobId: jobId, latestJobReadsList: expected });
    }
  });

  // The second reading of #501: the latest job's list reading is optional; when it fails, the radar keeps its signals
  // and its alerts keep today's link (the flag false), which the review's resolver redirects for a list job.
  it("keeps the version's signals when the latest job's list reading fails", async () => {
    const projectId = "project-list-failure";
    const versionId = "version-list-failure";
    const jobId = "a0000000-0000-4000-8000-000000000003";
    const supabase = createSupabaseMock({
      versions: [createVersionRow(projectId, versionId, 1)],
      jobs: [{ id: jobId, estimate_version_id: versionId, status: "completed", created_at: "2026-11-22T10:00:00.000Z",
        completed_at: "2026-11-22T10:05:00.000Z", launch_request_id: "a0000000-0000-4000-8000-0000000000a1" }],
      requests: [{ id: "a0000000-0000-4000-8000-0000000000a1", item_list_revision_id: "a0000000-0000-4000-8000-0000000000b1" }],
      alerts: [createAlertRow(versionId, `alert-${jobId}`, jobId)],
    });
    const from = supabase.from.bind(supabase);
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: "tenant-1",
      tenantRole: "director",
      userId: "user-1",
      supabase: { ...supabase, from: (table: string) => table === "takeoff_launch_requests"
        ? { select: () => { throw new Error("statement timeout"); } } : from(table) },
    } as never);

    const result = await fetchDirectionProjectSignals(projectId, versionId);

    expect(result.latestJobId).toBe(jobId);
    expect(result.latestJobReadsList).toBe(false);
    expect(result.alerts).toHaveLength(1);
  });

  // The affaire page's signals never show the owner filter's options: reading them only cost two requests.
  it("reads no owner options for one affaire's signals", async () => {
    const projectId = "project-owners";
    const versionId = "version-owners";
    const supabase = createSupabaseMock({
      versions: [createVersionRow(projectId, versionId, 1)],
      jobs: [],
      alerts: [],
      memberships: [{ user_id: "user-2", role: "engineer" }],
      profiles: [{ id: "user-2", full_name: "Responsable fictif" }],
    });
    const from = supabase.from.bind(supabase);
    const tables: string[] = [];
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: "tenant-1",
      tenantRole: "admin",
      userId: "user-1",
      supabase: { ...supabase, from: (table: string) => { tables.push(table); return from(table); } },
    } as never);

    const result = await fetchDirectionProjectSignals(projectId, versionId);

    expect(result.latestJobId).toBeNull();
    expect(tables).toContain("estimate_versions");
    expect(tables.filter((table) => table === "tenant_memberships" || table === "profiles")).toEqual([]);
  });

  it("filters out alerts that belong to older takeoff jobs", async () => {
    const projectId = "project-filter";
    const versionId = "version-filter";

    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: "tenant-1",
      tenantRole: "director",
      userId: "user-1",
      supabase: createSupabaseMock({
        versions: [createVersionRow(projectId, versionId, 3)],
        jobs: [
          {
            id: "job-latest",
            estimate_version_id: versionId,
            status: "completed",
            created_at: "2026-03-07T11:00:00.000Z",
            completed_at: "2026-03-07T11:05:00.000Z",
          },
        ],
        alerts: [
          createAlertRow(versionId, "alert-latest", "job-latest"),
          createAlertRow(versionId, "alert-stale", "job-old", {
            takeoff_job_id: "job-latest",
          }),
        ],
      }),
    } as never);

    const result = await fetchDirectionProjectSignals(projectId, versionId);

    expect(result.latestJobId).toBe("job-latest");
    expect(result.alerts).toHaveLength(1);
    expect(result.alerts[0]).toMatchObject({
      id: "alert-latest",
      rawJobId: "job-latest",
    });
  });
});

describe("fetchDirectionDashboardPageData", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the confirmed client deadline independent of the estimate edit date and never invents one", async () => {
    const confirmed = createVersionRow("confirmed", "v2", 2);
    const pending = createVersionRow("pending", "v1", 1);
    const instant = "2027-01-22T11:00:00.000Z";
    const versions = [confirmed, pending].map((version, index) => ({
      ...version, updated_at: "2026-12-12T11:00:00.000Z",
      estimate_projects: { ...version.estimate_projects, submission_deadline_at: index ? null : instant },
    }));
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: "tenant-1", tenantRole: "admin", userId: "owner-1",
      supabase: createSupabaseMock({ versions, jobs: [], alerts: [] }),
    } as never);
    const query = { page: 1, ownerUserId: null, lot: null, horizon: "all", onlyExceptions: false } as const;
    const result = await fetchDirectionDashboardPageData(query);
    expect(result.cards.find((card) => card.projectId === "confirmed")).toMatchObject({
      submissionDeadlineAt: instant, internalTargetAt: "2026-12-19T11:00:00.000Z", riskScore: null,
    });
    expect(result.cards.find((card) => card.projectId === "pending")?.submissionDeadlineAt).toBeNull();
    const weekly = await fetchDirectionDashboardPageData({ ...query, horizon: "this_week" });
    expect(weekly.cards.some((card) => card.projectId === "pending")).toBe(false);
    await fetchDirectionProjectSignals("confirmed", "v2");
    expect(vi.mocked(buildDirectionSyntheticAlerts).mock.lastCall?.[0]?.sendTargetAt).toBe(instant);
  });

  it("counts the lines of each file without a purchase price", async () => {
    const line = (id: string, version_id: string, unit_price_ht_cents: number | null) =>
      ({ id, version_id, item_type: "line", pricing_status: "priced", line_nature: "supply_only", unit_price_ht_cents });
    const supabase = createSupabaseMock({
      versions: [createVersionRow("partial", "v1", 1), createVersionRow("complete", "v2", 1)], jobs: [], alerts: [],
      estimateItems: [line("a", "v1", null), line("b", "v1", 0), line("c", "v2", 1_250)],
    });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({ tenantId: "tenant-1", tenantRole: "admin", userId: "owner-1", supabase } as never);
    const { cards } = await fetchDirectionDashboardPageData({ page: 1, ownerUserId: null, lot: null, horizon: "all", onlyExceptions: false });
    expect(cards.map((card) => [card.projectId, card.missingPrices]).toSorted()).toEqual([["complete", 0], ["partial", 2]]);
    // One read for the whole page.
    expect(supabase.from.mock.calls.filter(([table]) => table === "estimate_items")).toHaveLength(1);
  });

  it("bounds client horizons from now and only prioritises late work that has not been submitted", async () => {
    const now = Date.parse("2026-12-12T12:00:00Z");
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const day = 86_400_000;
      const version = (id: string, status: string, offset: number) => {
        const row = createVersionRow(id, "v-" + id, 1);
        return { ...row, status, estimate_projects: {
          ...row.estimate_projects, name: id, submission_deadline_at: new Date(now + offset).toISOString(),
        } };
      };
      const versions = [
        version("A", "accepted", -180 * day), version("B", "sent", -day), version("C", "draft", -1),
        version("D", "draft", 0), version("E", "draft", 7 * day), version("F", "draft", 7 * day + 1),
        version("G", "draft", 31 * day), version("H", "draft", 31 * day + 1),
      ];
      vi.mocked(getAuthenticatedContext).mockResolvedValue({
        tenantId: "tenant-1", tenantRole: "admin", userId: "owner-1",
        supabase: createSupabaseMock({ versions, jobs: [], alerts: [] }),
      } as never);
      const query = { page: 1, ownerUserId: null, lot: null, onlyExceptions: false };
      const all = await fetchDirectionDashboardPageData({ ...query, horizon: "all" });
      expect(all.summary.weeklyCount).toBe(2);
      expect(all.cards.slice(0, 4).map((card) => card.projectId)).toEqual(["C", "D", "E", "F"]);
      const week = await fetchDirectionDashboardPageData({ ...query, horizon: "this_week" });
      expect(week.cards.map((card) => card.projectId)).toEqual(["D", "E"]);
      const month = await fetchDirectionDashboardPageData({ ...query, horizon: "this_month" });
      expect(month.cards.map((card) => card.projectId)).toEqual(["D", "E", "F", "G"]);
    } finally {
      clock.mockRestore();
    }
  });

  it("batches large version filters before querying Supabase", async () => {
    const versions = Array.from({ length: 205 }, (_, index) =>
      createVersionRow(
        `project-${index + 1}`,
        `version-${index + 1}`,
        index + 1
      )
    );

    const jobs = versions
      .filter((_, index) => index % 40 === 0)
      .map((version, index) => ({
        id: `job-${index + 1}`,
        estimate_version_id: version.id,
        status: "completed",
        created_at: "2026-03-07T10:00:00.000Z",
        completed_at: "2026-03-07T10:05:00.000Z",
      }));

    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: "tenant-1",
      tenantRole: "director",
      userId: "user-1",
      supabase: createSupabaseMock({
        versions,
        jobs,
        alerts: [],
        maxInValues: 100,
      }),
    } as never);

    const result = await fetchDirectionDashboardPageData({
      page: 1,
      ownerUserId: null,
      lot: null,
      horizon: "all",
      onlyExceptions: false,
    });

    expect(result.summary.totalAffaires).toBe(205);
    expect(result.cards).toHaveLength(24);
    expect(result.pagination.totalPages).toBe(9);
  });

  it("computes plans metrics from estimate item version ids", async () => {
    const projectId = "project-metrics";
    const versionId = "version-metrics";

    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: "tenant-1",
      tenantRole: "director",
      userId: "user-1",
      supabase: createSupabaseMock({
        versions: [createVersionRow(projectId, versionId, 1)],
        jobs: [
          {
            id: "job-metrics",
            estimate_version_id: versionId,
            status: "completed",
            created_at: "2026-03-07T10:00:00.000Z",
            completed_at: "2026-03-07T10:05:00.000Z",
          },
        ],
        alerts: [],
        registerEntries: [
          {
            project_id: projectId,
            version_id: versionId,
            status: "open",
          },
        ],
        dpgfLinks: [{ takeoff_job_id: "job-metrics" }],
        reviewDecisions: [{ takeoff_job_id: "job-metrics" }],
        estimateItems: [{ version_id: versionId }, { version_id: versionId }],
      }),
    } as never);

    const result = await fetchDirectionDashboardPageData({
      page: 1,
      ownerUserId: null,
      lot: null,
      horizon: "all",
      onlyExceptions: false,
    });

    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]).toMatchObject({
      projectId,
      versionId,
      coveragePercent: 50,
      exceptionCount: 1,
      openHypothesesCount: 1,
    });
  });


  it("does not project a stale margin on Direction cards", async () => {
    const stale = {
      ...createVersionRow("project-stale", "version-stale", 1),
      calc_engine_version: 3,
      margin_mode: "tiered",
      content_revision: 3,
      calc_snapshot_content_revision: 2,
      calc_snapshot_context: { effective_margin_multiplier: 1.6 },
    };
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: "tenant-1",
      tenantRole: "director",
      userId: "user-1",
      supabase: createSupabaseMock({ versions: [stale], jobs: [], alerts: [] }),
    } as never);

    const result = await fetchDirectionDashboardPageData({
      page: 1,
      ownerUserId: null,
      lot: null,
      horizon: "all",
      onlyExceptions: false,
    });

    expect(result.cards[0]?.marginBp).toBeNull();
  });

  it("does not issue dead owner-options queries during fetchDirectionProjectSignals", async () => {
    const supabase = createSupabaseMock({
      versions: [createVersionRow("project-1", "version-1", 1)],
      jobs: [],
      alerts: [],
    });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      tenantId: "tenant-1",
      tenantRole: "director",
      userId: "user-1",
      supabase,
    } as never);

    await fetchDirectionProjectSignals("project-1", "version-1");

    const queriedTables = supabase.from.mock.calls.map(([table]) => table);
    expect(queriedTables).not.toContain("tenant_memberships");
    expect(queriedTables).not.toContain("profiles");
  });
});
