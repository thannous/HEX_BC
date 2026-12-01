import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TenantRole } from "@/lib/auth/tenant-context";
import type { Database } from "@/types/database";

// The marker of an affaire's takeoff, read through a real supabase-js client whose fetch answers one PostgREST read of
// fictional rows, and refuses any other request or a read that misses one of its filters. Fictional identifiers only.
const TENANT = "00000000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-000000000002";
const COLLEAGUE = "00000000-0000-4000-8000-000000000003";
const PROJECT = "00000000-0000-4000-8000-000000000004";

type Row = Record<string, unknown> & { requests: Record<string, unknown>[]; moving: Record<string, unknown>[] };
const db = vi.hoisted(() => ({
  sent: [] as Array<{ table: string; params: URLSearchParams }>,
  violations: [] as string[],
  row: null as Row | null,
}));
const viewer = vi.hoisted(() => ({ userId: "", role: "engineer" as TenantRole, execution: { hostId: null as string | null, planStatus: null as string | null } }));

function check(table: string, params: URLSearchParams) {
  const missing: string[] = [];
  const expect = (key: string, value: string) => {
    if (!params.getAll(key).includes(value)) missing.push(`${key}=${value}`);
  };
  if (table !== "estimate_projects") return [`table ${table}`];
  expect("tenant_id", `eq.${TENANT}`);
  expect("id", `eq.${PROJECT}`);
  for (const embed of ["requests:takeoff_launch_requests!takeoff_launch_requests_project_fkey(",
    "moving:takeoff_jobs!takeoff_jobs_project_tenant_fkey(", "jobs:takeoff_jobs!takeoff_jobs_project_tenant_fkey(count)",
    "applied:takeoff_jobs!takeoff_jobs_project_tenant_fkey(count)"]) {
    if (!params.get("select")?.includes(embed)) missing.push(`select ∋ ${embed}`);
  }
  expect("requests.order", "created_at.desc,id.asc");
  expect("requests.limit", "51");
  expect("moving.or", "(status.in.(pending,processing),and(status.eq.failed,next_retry_at.not.is.null))");
  expect("moving.order", "id.asc");
  expect("moving.limit", "51");
  expect("applied.status", "eq.applied");
  return missing;
}

/** The row as PostgREST answers the select: only the columns it names, in each embedded collection too. */
function project(source: Record<string, unknown>, select: string) {
  const answer: Record<string, unknown> = {};
  for (const [, field, columns] of select.matchAll(/(?:^|,)\s*([a-z_]+)(?::[a-z_!]+)?(?:\(([^)]*)\))?/g)) {
    const value = source[field];
    answer[field] = columns && Array.isArray(value) && columns !== "count"
      ? value.map((entry: Record<string, unknown>) => Object.fromEntries(columns.split(",").map((column) => column.trim())
        .map((column) => [column, entry[column]])))
      : value;
  }
  return answer;
}

vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => createClient<Database>("http://127.0.0.1:54321", "fixture-service-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const table = url.pathname.replace("/rest/v1/", "");
        db.sent.push({ table, params: url.searchParams });
        const missing = check(table, url.searchParams);
        if (missing.length) {
          db.violations.push(`${table}: ${missing.join(", ")}`);
          return new Response(JSON.stringify({ message: "Unexpected read", code: "FAKE" }), { status: 400 });
        }
        return new Response(JSON.stringify(db.row ? [project(db.row, url.searchParams.get("select")!)] : []),
          { status: 200, headers: { "content-type": "application/json" } });
      },
    },
  }),
}));
vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: async () => ({ tenantId: TENANT, userId: viewer.userId, tenantRole: viewer.role,
    isTenantAdmin: viewer.role === "admin", supabase: null, membership: null }),
}));
vi.mock("@/lib/takeoff/resume-viewer-server", () => ({ readTakeoffExecution: async () => viewer.execution }));

import { readTakeoffActivityMarkerForMember, takeoffActivityPace } from "./activity-marker-server";

const request = (patch: Record<string, unknown> = {}) => ({
  id: "10000000-0000-4000-8000-000000000001", state: "admitted", reason_code: null, reason_details: null, outcome: null,
  mandate_revision: 1, payer_id: OWNER, created_at: "2026-11-30T09:00:00.000Z", admitted_at: "2026-11-30T09:00:05.000Z",
  closed_at: null, units_expected: 3, units_succeeded: 1, units_failed: 0, units_canceled: 0, units_not_started: 0,
  completion_event_id: null, ...patch,
});
const job = (patch: Record<string, unknown> = {}) => ({
  id: "20000000-0000-4000-8000-000000000001", status: "processing", launch_request_id: "10000000-0000-4000-8000-000000000001",
  launch_unit_key: "plan:a", estimate_version_id: null, started_at: "2026-11-30T09:01:00.000Z", next_retry_at: null,
  retry_count: 0, error_code: null, analysis_outcome: null, processing_strategy: "sync", provider_batch_state: null,
  execution_host_id: null, ...patch,
});
const row = (patch: Partial<Row> = {}): Row => ({
  id: PROJECT, user_id: OWNER, is_archived: false, requests: [request()], moving: [job()], jobs: [{ count: 4 }], applied: [{ count: 0 }],
  ...patch,
});

beforeEach(() => {
  db.sent.length = 0;
  db.violations.length = 0;
  db.row = row();
  Object.assign(viewer, { userId: OWNER, role: "engineer", execution: { hostId: null, planStatus: null } });
});

const read = () => readTakeoffActivityMarkerForMember(PROJECT);

describe("readTakeoffActivityMarkerForMember", () => {
  it("reads the affaire once, by the server, in the member's tenant, with every collection bounded", async () => {
    await expect(read()).resolves.toMatchObject({ pace: "reading", viewer: { tenantId: TENANT, userId: OWNER } });
    expect(db.violations).toEqual([]);
    expect(db.sent).toHaveLength(1);
  });

  it("moves with every change the takeoff screens show, and only then", async () => {
    const { marker } = await read();
    expect((await read()).marker).toBe(marker);
    const changes: Array<[string, () => void]> = [
      ["a request evaluated again", () => { db.row = row({ requests: [request({ state: "blocked", reason_code: "ADMISSION_LIMIT" })] }); }],
      ["a request's reason details", () => { db.row = row({ requests: [request({ reason_details: { pieces: [{ id: "p", name: "Plan fictif" }] } })] }); }],
      ["a unit ended", () => { db.row = row({ requests: [request({ units_succeeded: 2 })] }); }],
      ["a request closed", () => { db.row = row({ requests: [request({ state: "closed", closed_at: "2026-11-30T09:10:00.000Z", outcome: "success" })] }); }],
      ["a new request", () => { db.row = row({ requests: [request({ id: "10000000-0000-4000-8000-000000000002" }), request()] }); }],
      ["another payer", () => { db.row = row({ requests: [request({ payer_id: COLLEAGUE })] }); }],
      ["a plan's analysis ended", () => { db.row = row({ moving: [] }); }],
      ["an analysis scheduled for a retry", () => { db.row = row({ moving: [job({ status: "failed", next_retry_at: "2026-11-30T09:20:00.000Z", retry_count: 1 })] }); }],
      ["an analysis queued", () => { db.row = row({ moving: [job(), job({ id: "20000000-0000-4000-8000-000000000002", status: "pending", started_at: null })] }); }],
      ["an analysis created", () => { db.row = row({ jobs: [{ count: 5 }] }); }],
      ["an analysis reported to the estimate", () => { db.row = row({ applied: [{ count: 1 }] }); }],
      // Each field a request's or a moving analysis's state is derived from, alone.
      ...Object.entries({ mandate_revision: 2, admitted_at: null, outcome: "partial", units_expected: 4, units_failed: 1,
        units_canceled: 1, units_not_started: 1, completion_event_id: "30000000-0000-4000-8000-000000000001",
        created_at: "2026-11-30T09:00:01.000Z" }).map(([field, value]): [string, () => void] =>
        [`the request's ${field}`, () => { db.row = row({ requests: [request({ [field]: value })] }); }]),
      ...Object.entries({ launch_request_id: null, launch_unit_key: "plan:b", estimate_version_id: "40000000-0000-4000-8000-000000000001",
        started_at: null, next_retry_at: "2026-11-30T09:30:00.000Z", retry_count: 1, error_code: "TIMEOUT", analysis_outcome: "failure", processing_strategy: "batch",
        provider_batch_state: "pending", execution_host_id: "urn:uuid:mac-fictif" }).map(([field, value]): [string, () => void] =>
        [`the moving analysis's ${field}`, () => { db.row = row({ moving: [job({ [field]: value })] }); }]),
      ["the member's role", () => { viewer.role = "admin"; }],
      ["the member's Mac", () => { viewer.execution = { hostId: "urn:uuid:mac-fictif", planStatus: "ready" }; }],
    ];
    for (const [label, change] of changes) {
      change();
      expect((await read()).marker, label).not.toBe(marker);
      db.row = row();
      Object.assign(viewer, { role: "engineer", execution: { hostId: null, planStatus: null } });
      expect((await read()).marker, `${label}, undone`).toBe(marker);
    }
  });

  it("binds the marker to the member who reads it and to the affaire's owner", async () => {
    viewer.role = "admin";
    const { marker } = await read();
    viewer.userId = COLLEAGUE;
    const colleague = (await read()).marker;
    expect(colleague).not.toBe(marker);
    db.row = row({ user_id: COLLEAGUE });
    expect((await read()).marker).not.toBe(colleague);
  });

  it("vouches for nothing beyond 50 requests or 50 analyses in flight, and still says how the affaire moves", async () => {
    db.row = row({ requests: Array.from({ length: 51 }, (_, index) => request({ id: `r-${index}`, state: "closed" })), moving: [] });
    await expect(read()).resolves.toMatchObject({ marker: null, pace: "waiting" });
    db.row = row({ moving: Array.from({ length: 51 }, (_, index) => job({ id: `j-${index}` })) });
    await expect(read()).resolves.toMatchObject({ marker: null, pace: "reading" });
    db.row = row({ requests: Array.from({ length: 50 }, (_, index) => request({ id: `r-${index}`, state: "closed" })), moving: [] });
    expect((await read()).marker).toEqual(expect.any(String));
  });

  it("applies the affaire's read rule: its owner, an administrator or a director; never an archived affaire", async () => {
    viewer.userId = COLLEAGUE;
    await expect(read()).rejects.toMatchObject({ status: 403 });
    viewer.role = "director";
    await expect(read()).resolves.toMatchObject({ pace: "reading" });
    db.row = row({ is_archived: true });
    await expect(read()).rejects.toMatchObject({ status: 404 });
    db.row = null;
    await expect(read()).rejects.toMatchObject({ status: 404 });
  });
});

describe("takeoffActivityPace", () => {
  const blocked = (reason: string) => request({ state: "blocked", reason_code: reason, admitted_at: null });
  it("reads every 8 s while a plan is read or queued, every 30 s while something is awaited, never otherwise", () => {
    expect(takeoffActivityPace([request()], [job()])).toBe("reading");
    expect(takeoffActivityPace([], [job({ status: "pending", launch_request_id: null })])).toBe("reading");
    // A provider's batch answers within hours: it is awaited, not read.
    expect(takeoffActivityPace([request()], [job({ processing_strategy: "batch", provider_batch_state: "running" })])).toBe("waiting");
    expect(takeoffActivityPace([], [job({ status: "failed", next_retry_at: "2026-11-30T09:20:00.000Z" })])).toBe("waiting");
    expect(takeoffActivityPace([request()], [])).toBe("waiting");
    expect(takeoffActivityPace([request({ state: "evaluating", admitted_at: null })], [])).toBe("waiting");
    expect(takeoffActivityPace([blocked("ANOTHER_ANALYSIS_RUNNING")], [])).toBe("waiting");
    // Held for the member (a brief to confirm), ended or set aside: nothing moves by itself.
    expect(takeoffActivityPace([blocked("BRIEF_NOT_CONFIRMED")], [])).toBeNull();
    expect(takeoffActivityPace([request({ state: "closed" }), request({ state: "superseded" }), request({ state: "not_eligible" })], [])).toBeNull();
  });
});
