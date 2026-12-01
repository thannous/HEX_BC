import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TenantRole } from "@/lib/auth/tenant-context";
import type { Database } from "@/types/database";

// The marker of an affaire's takeoff, read through a real supabase-js client whose fetch answers one PostgREST read of
// fictional rows and the database functions the screens' clock rules come from, and refuses any other request or a read
// that misses one of its filters. Fictional identifiers only.
const TENANT = "00000000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-000000000002";
const COLLEAGUE = "00000000-0000-4000-8000-000000000003";
const PROJECT = "00000000-0000-4000-8000-000000000004";
const REQUEST = "10000000-0000-4000-8000-000000000001";

type Row = Record<string, unknown> & { open: Record<string, unknown>[]; recent: Record<string, unknown>[]; moving: Record<string, unknown>[] };
const db = vi.hoisted(() => ({
  sent: [] as Array<{ path: string; params: URLSearchParams; body: unknown }>,
  violations: [] as string[],
  row: null as Row | null,
  rpc: {} as Record<string, unknown>,
}));
const viewer = vi.hoisted(() => ({ userId: "", role: "engineer" as TenantRole, execution: { hostId: null as string | null, planStatus: null as string | null } }));

const RPC_ARGS: Record<string, (body: Record<string, unknown>) => boolean> = {
  takeoff_launch_request_action: (body) => body.p_request_id === REQUEST && body.p_actor === viewer.userId,
  takeoff_launch_request_can_start: (body) => body.p_request_id === REQUEST && body.p_actor === viewer.userId,
  takeoff_running_analysis_outside_request: (body) => body.p_tenant_id === TENANT && body.p_project_id === PROJECT,
  takeoff_launch_is_active: () => true,
  takeoff_plan_dispatch_is_active: () => true,
};

function check(path: string, params: URLSearchParams, body: unknown) {
  if (path.startsWith("rpc/")) {
    const accepts = RPC_ARGS[path.slice(4)];
    return accepts && accepts((body ?? {}) as Record<string, unknown>) ? [] : [`${path} ${JSON.stringify(body)}`];
  }
  const missing: string[] = [];
  const expect = (key: string, value: string) => {
    if (!params.getAll(key).includes(value)) missing.push(`${key}=${value}`);
  };
  if (path !== "estimate_projects") return [`table ${path}`];
  expect("tenant_id", `eq.${TENANT}`);
  expect("id", `eq.${PROJECT}`);
  for (const embed of ["open:takeoff_launch_requests!takeoff_launch_requests_project_fkey(",
    "recent:takeoff_launch_requests!takeoff_launch_requests_project_fkey(", "requests:takeoff_launch_requests!takeoff_launch_requests_project_fkey(count)",
    "moving:takeoff_jobs!takeoff_jobs_project_tenant_fkey(", "jobs:takeoff_jobs!takeoff_jobs_project_tenant_fkey(count)",
    "applied:takeoff_jobs!takeoff_jobs_project_tenant_fkey(count)", "canceled:takeoff_jobs!takeoff_jobs_project_tenant_fkey(count)",
    "items:takeoff_items!takeoff_items_job_id_fkey(count)", "flags:feature_flags!feature_flags_tenant_id_fkey(",
    "sets:plan_sets!plan_sets_project_id_fkey(", "documents:affaire_intake_documents!affaire_intake_documents_project_id_fkey(count)"]) {
    if (!params.get("select")?.includes(embed)) missing.push(`select ∋ ${embed}`);
  }
  expect("open.state", "in.(evaluating,not_eligible,blocked,admitted)");
  expect("open.order", "created_at.desc,id.asc");
  expect("open.limit", "51");
  expect("open.jobs.items.is_excluded", "eq.false");
  expect("recent.order", "created_at.desc,id.asc");
  expect("recent.limit", "20");
  expect("moving.or", "(status.in.(pending,processing),and(status.eq.failed,next_retry_at.not.is.null))");
  expect("moving.order", "id.asc");
  expect("moving.limit", "51");
  for (const state of ["completed", "applied", "failed", "canceled"]) expect(`${state}.status`, `eq.${state}`);
  expect("sets.limit", "51");
  expect("sets.file_last.order", "updated_at.desc");
  expect("sets.file_last.limit", "1");
  expect("document_last.order", "updated_at.desc");
  expect("document_last.limit", "1");
  return missing;
}

type Field = { name: string; children: Field[] | null };
/** The fields a select names, with their embedded selects, as PostgREST reads them. */
function parseSelect(select: string): Field[] {
  const fields: Field[] = [];
  let index = 0;
  const read = (): Field[] => {
    const list: Field[] = [];
    let token = "";
    while (index < select.length) {
      const char = select[index++];
      if (char === "(") {
        list.push({ name: token.trim().split(":")[0].split("!")[0], children: read() });
        token = "";
      } else if (char === ")") break;
      else if (char === ",") {
        if (token.trim()) list.push({ name: token.trim().split(":")[0], children: null });
        token = "";
      } else token += char;
    }
    if (token.trim()) list.push({ name: token.trim().split(":")[0], children: null });
    return list;
  };
  fields.push(...read());
  return fields;
}
/** The row as PostgREST answers the select: only the columns it names, in each embedded collection too. */
function project(source: unknown, fields: Field[]): unknown {
  if (Array.isArray(source)) return source.map((entry) => project(entry, fields));
  if (!source || typeof source !== "object") return source;
  if (fields.length === 1 && fields[0].name === "count" && fields[0].children === null) return source;
  return Object.fromEntries(fields.map((field) => {
    const value = (source as Record<string, unknown>)[field.name];
    return [field.name, field.children ? project(value, field.children) : value];
  }));
}

vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => createClient<Database>("http://127.0.0.1:54321", "fixture-service-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const path = url.pathname.replace("/rest/v1/", "");
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        db.sent.push({ path, params: url.searchParams, body });
        const missing = check(path, url.searchParams, body);
        if (missing.length) {
          db.violations.push(`${path}: ${missing.join(", ")}`);
          return new Response(JSON.stringify({ message: "Unexpected read", code: "FAKE" }), { status: 400 });
        }
        const answer = path.startsWith("rpc/") ? db.rpc[path.slice(4)] ?? null
          : db.row ? [project(db.row, parseSelect(url.searchParams.get("select")!))] : [];
        return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
      },
    },
  }),
}));
vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: async () => ({ tenantId: TENANT, userId: viewer.userId, tenantRole: viewer.role,
    isTenantAdmin: viewer.role === "admin", supabase: null, membership: null }),
}));
vi.mock("@/lib/takeoff/resume-viewer-server", () => ({ readTakeoffExecution: async () => viewer.execution }));

type MarkerModule = typeof import("./activity-marker-server");
let marker: MarkerModule;

const request = (patch: Record<string, unknown> = {}) => ({
  id: REQUEST, state: "admitted", reason_code: null, reason_details: null, outcome: null,
  mandate_revision: 1, payer_id: OWNER, created_at: "2026-11-30T09:00:00.000Z", admitted_at: "2026-11-30T09:00:05.000Z",
  closed_at: null, units_expected: 3, units_succeeded: 1, units_failed: 0, units_canceled: 0, units_not_started: 0,
  completion_event_id: null, ...patch,
});
const job = (patch: Record<string, unknown> = {}) => ({
  id: "20000000-0000-4000-8000-000000000001", status: "processing", launch_request_id: REQUEST,
  launch_unit_key: "plan:a", estimate_version_id: null, started_at: "2026-11-30T09:01:00.000Z", next_retry_at: null,
  analysis_queued_at: null, retry_count: 0, error_code: null, analysis_outcome: null, processing_strategy: "sync",
  provider_batch_state: null, execution_host_id: null, dispatch_status: "dispatched", ...patch,
});
const count = (value: number) => [{ count: value }];
const set = (patch: Record<string, unknown> = {}) => ({ id: "50000000-0000-4000-8000-000000000001",
  updated_at: "2026-11-30T08:00:00.000Z", files: count(3), file_last: [{ updated_at: "2026-11-30T08:00:00.000Z" }], ...patch });
const row = (patch: Partial<Row> = {}, requests = [request()]): Row => ({
  id: PROJECT, user_id: OWNER, is_archived: false,
  open: requests.filter((entry) => ["evaluating", "not_eligible", "blocked", "admitted"].includes(String(entry.state)))
    .map((entry) => ({ ...entry, jobs: [{ id: "20000000-0000-4000-8000-000000000001", items: count(2) }] })),
  recent: requests, requests: count(requests.length), moving: [job()], jobs: count(4),
  completed: count(1), applied: count(0), failed: count(0), canceled: count(0),
  tenant: { flags: [{ flag_key: "TAKEOFF_MODULE_ENABLED", enabled: true, value: null }] },
  sets: [set()], documents: count(5), document_last: [{ updated_at: "2026-11-30T07:00:00.000Z" }],
  ...patch,
});

beforeEach(async () => {
  db.sent.length = 0;
  db.violations.length = 0;
  db.row = row();
  db.rpc = { takeoff_launch_is_active: true, takeoff_plan_dispatch_is_active: true };
  Object.assign(viewer, { userId: OWNER, role: "engineer", execution: { hostId: null, planStatus: null } });
  // Each test starts with a server that has not seen the activation switches yet.
  vi.resetModules();
  marker = await import("./activity-marker-server");
});

const read = () => marker.readTakeoffActivityMarkerForMember(PROJECT);
const rpcCalls = (name: string) => db.sent.filter(({ path }) => path === `rpc/${name}`).length;

describe("readTakeoffActivityMarkerForMember", () => {
  it("reads the affaire once by the server, in the member's tenant, with every collection bounded", async () => {
    await expect(read()).resolves.toMatchObject({ pace: "reading", viewer: { tenantId: TENANT, userId: OWNER } });
    expect(db.violations).toEqual([]);
    // The affaire, and the two activation switches until this server has seen them on.
    expect(db.sent.map(({ path }) => path).sort()).toEqual(["estimate_projects", "rpc/takeoff_launch_is_active", "rpc/takeoff_plan_dispatch_is_active"]);
    db.sent.length = 0;
    await read();
    expect(db.sent.map(({ path }) => path)).toEqual(["estimate_projects"]);
  });

  it("moves with every change the takeoff screens show, and only then", async () => {
    const { marker: before } = await read();
    expect((await read()).marker).toBe(before);
    const changes: Array<[string, () => void]> = [
      ["a request evaluated again", () => { db.row = row({}, [request({ state: "blocked", reason_code: "ADMISSION_LIMIT" })]); }],
      ["a request's reason details", () => { db.row = row({}, [request({ reason_details: { pieces: [{ id: "p", name: "Plan fictif" }] } })]); }],
      ["a unit ended", () => { db.row = row({}, [request({ units_succeeded: 2 })]); }],
      ["a request closed", () => { db.row = row({}, [request({ state: "closed", closed_at: "2026-11-30T09:10:00.000Z", outcome: "success" })]); }],
      ["a new request", () => { db.row = row({}, [request({ id: "10000000-0000-4000-8000-000000000002" }), request()]); }],
      ["another payer", () => { db.row = row({}, [request({ payer_id: COLLEAGUE })]); }],
      ["a request older than the newest twenty deleted", () => { db.row = row({ requests: count(2) }); }],
      ["a plan's analysis ended", () => { db.row = row({ moving: [] }); }],
      ["an analysis scheduled for a retry", () => { db.row = row({ moving: [job({ status: "failed", next_retry_at: "2026-11-30T09:20:00.000Z", retry_count: 1 })] }); }],
      ["an analysis queued", () => { db.row = row({ moving: [job(), job({ id: "20000000-0000-4000-8000-000000000002", status: "pending", started_at: null })] }); }],
      ["an analysis created", () => { db.row = row({ jobs: count(5) }); }],
      // Between two final states: a result reported to the estimate, a failure stopped for good.
      ["an analysis reported to the estimate", () => { db.row = row({ completed: count(0), applied: count(1) }); }],
      ["a failure stopped", () => { db.row = row({ failed: count(0), canceled: count(1) }); }],
      ["an analysis completed", () => { db.row = row({ completed: count(2) }); }],
      ["a line of the open request's analysis excluded", () => { db.row = row({ open: [{ ...request(), jobs: [{ id: "20000000-0000-4000-8000-000000000001", items: count(1) }] }] }); }],
      ["the tenant's takeoff module turned off", () => { db.row = row({ tenant: { flags: [{ flag_key: "TAKEOFF_MODULE_ENABLED", enabled: false, value: null }] } }); }],
      // The dossier of an admitted request: its sets, their copies, its pieces.
      ["a plan set changed", () => { db.row = row({ sets: [set({ updated_at: "2026-11-30T09:30:00.000Z" })] }); }],
      ["a plan copy added", () => { db.row = row({ sets: [set({ files: count(4) })] }); }],
      ["a plan copy changed", () => { db.row = row({ sets: [set({ file_last: [{ updated_at: "2026-11-30T09:30:00.000Z" }] })] }); }],
      ["a piece added", () => { db.row = row({ documents: count(6) }); }],
      ["a piece changed", () => { db.row = row({ document_last: [{ updated_at: "2026-11-30T09:30:00.000Z" }] }); }],
      // Each field a request's or a moving analysis's state is derived from, alone.
      ...Object.entries({ mandate_revision: 2, admitted_at: null, outcome: "partial", units_expected: 4, units_failed: 1,
        units_canceled: 1, units_not_started: 1, completion_event_id: "30000000-0000-4000-8000-000000000001",
        created_at: "2026-11-30T09:00:01.000Z" }).map(([field, value]): [string, () => void] =>
        [`the request's ${field}`, () => { db.row = row({}, [request({ [field]: value })]); }]),
      ...Object.entries({ launch_request_id: null, launch_unit_key: "plan:b", estimate_version_id: "40000000-0000-4000-8000-000000000001",
        started_at: null, next_retry_at: "2026-11-30T09:30:00.000Z", analysis_queued_at: "2026-11-30T09:02:00.000Z", retry_count: 1,
        error_code: "TIMEOUT", analysis_outcome: "failure", processing_strategy: "batch", provider_batch_state: "pending",
        execution_host_id: "urn:uuid:mac-fictif", dispatch_status: "trigger_failed" }).map(([field, value]): [string, () => void] =>
        [`the moving analysis's ${field}`, () => { db.row = row({ moving: [job({ [field]: value })] }); }]),
      ["the member's role", () => { viewer.role = "admin"; }],
      ["the member's Mac", () => { viewer.execution = { hostId: "urn:uuid:mac-fictif", planStatus: "ready" }; }],
    ];
    for (const [label, change] of changes) {
      change();
      expect((await read()).marker, label).not.toBe(before);
      db.row = row();
      Object.assign(viewer, { role: "engineer", execution: { hostId: null, planStatus: null } });
      expect((await read()).marker, `${label}, undone`).toBe(before);
    }
    expect(db.violations).toEqual([]);
  });

  it("follows the dossier only while the request shown is admitted", async () => {
    const closed = [request({ state: "closed", closed_at: "2026-11-30T09:10:00.000Z", outcome: "success" })];
    db.row = row({}, closed);
    const { marker: before } = await read();
    db.row = row({ documents: count(6), sets: [set({ files: count(4) })] }, closed);
    expect((await read()).marker).toBe(before);
  });

  it("binds the marker to the member who reads it and to the affaire's owner", async () => {
    viewer.role = "admin";
    const { marker: before } = await read();
    viewer.userId = COLLEAGUE;
    const colleague = (await read()).marker;
    expect(colleague).not.toBe(before);
    db.row = row({ user_id: COLLEAGUE });
    expect((await read()).marker).not.toBe(colleague);
  });

  // The database offers « Prendre en charge » / « Reprendre » 15 minutes after a request awaiting its Mac last changed:
  // the clock alone, no write. The marker carries what the database answers, by its own clock, for the request shown.
  it("moves when the database's clock alone changes the gesture offered on the request shown", async () => {
    const awaited = [request({ state: "evaluating", admitted_at: null })];
    db.row = row({ moving: [] }, awaited);
    db.rpc = { ...db.rpc, takeoff_launch_request_action: "none", takeoff_launch_request_can_start: true };
    const { marker: before, pace } = await read();
    expect(pace).toBe("waiting");
    db.rpc.takeoff_launch_request_action = "take_on";
    expect((await read()).marker).not.toBe(before);
    db.rpc.takeoff_launch_request_action = "none";
    db.rpc.takeoff_launch_request_can_start = false;
    expect((await read()).marker).not.toBe(before);
    // The request shown is the newest not set aside, other than a dossier whose analysis was not asked for.
    db.row = row({ moving: [] }, [request({ id: "10000000-0000-4000-8000-000000000009", state: "superseded", admitted_at: null }),
      request({ id: "10000000-0000-4000-8000-000000000008", state: "not_eligible", reason_code: "ANALYSIS_NOT_REQUESTED", admitted_at: null }),
      ...awaited]);
    db.sent.length = 0;
    const shownBehind = (await read()).marker;
    expect(rpcCalls("takeoff_launch_request_action")).toBe(1);
    db.rpc.takeoff_launch_request_action = "take_on";
    expect((await read()).marker).not.toBe(shownBehind);
    // Admitted or ended, nothing is offered: the functions are not read.
    db.sent.length = 0;
    db.row = row();
    await read();
    expect([rpcCalls("takeoff_launch_request_action"), rpcCalls("takeoff_launch_request_can_start")]).toEqual([0, 0]);
    expect(db.violations).toEqual([]);
  });

  it("moves when the database's clock alone ends a programmed retry outside any request", async () => {
    const retry = job({ launch_request_id: null, status: "failed", next_retry_at: "2026-11-30T09:20:00.000Z" });
    db.row = row({ moving: [retry] }, [request({ state: "closed", outcome: "success" })]);
    db.rpc = { ...db.rpc, takeoff_running_analysis_outside_request: retry.id };
    const { marker: before } = await read();
    // Past the wait ceiling, the database no longer counts it as running.
    db.rpc.takeoff_running_analysis_outside_request = null;
    expect((await read()).marker).not.toBe(before);
    db.sent.length = 0;
    db.row = row();
    await read();
    expect(rpcCalls("takeoff_running_analysis_outside_request")).toBe(0);
  });

  it("moves when an activation switch turns on, and stops reading it once seen on", async () => {
    db.rpc = { takeoff_launch_is_active: false, takeoff_plan_dispatch_is_active: false };
    const { marker: before } = await read();
    db.sent.length = 0;
    expect((await read()).marker).toBe(before);
    expect([rpcCalls("takeoff_launch_is_active"), rpcCalls("takeoff_plan_dispatch_is_active")]).toEqual([1, 1]);
    db.rpc.takeoff_launch_is_active = true;
    const launched = (await read()).marker;
    expect(launched).not.toBe(before);
    db.rpc.takeoff_plan_dispatch_is_active = true;
    expect((await read()).marker).not.toBe(launched);
    db.sent.length = 0;
    await read();
    expect([rpcCalls("takeoff_launch_is_active"), rpcCalls("takeoff_plan_dispatch_is_active")]).toEqual([0, 0]);
  });

  // An affaire's history of requests grows without bound: the closed ones are counted, the newest twenty read.
  it("vouches for an affaire with 51 and more requests, and keeps its pace", async () => {
    const history = Array.from({ length: 20 }, (_, index) => request({ id: `r-${index}`, state: "closed", outcome: "success" }));
    db.row = row({ moving: [], requests: count(60) }, history);
    const idle = await read();
    expect(idle).toMatchObject({ marker: expect.any(String), pace: null });
    db.row = row({ moving: [], requests: count(61) }, [request({ state: "evaluating", admitted_at: null }), ...history.slice(0, 19)]);
    db.rpc = { ...db.rpc, takeoff_launch_request_action: "none", takeoff_launch_request_can_start: false };
    const again = await read();
    expect(again.marker).not.toBe(idle.marker);
    expect(again.pace).toBe("waiting");
    expect(db.violations).toEqual([]);
  });

  it("vouches for nothing beyond 50 open requests or analyses in flight, and keeps the affaire's own pace", async () => {
    db.row = row({ moving: [], open: Array.from({ length: 51 }, (_, index) => ({ ...request({ id: `r-${index}` }), jobs: [] })) });
    await expect(read()).resolves.toMatchObject({ marker: null, pace: "waiting" });
    db.row = row({ moving: Array.from({ length: 51 }, (_, index) => job({ id: `j-${index}` })) });
    await expect(read()).resolves.toMatchObject({ marker: null, pace: "reading" });
    db.row = row({ moving: Array.from({ length: 50 }, (_, index) => job({ id: `j-${index}` })) });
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
  it("reads every 8 s while a plan is read or queued, every 30 s while anything is open or awaited, never otherwise", () => {
    expect(marker.takeoffActivityPace([request()], [job()])).toBe("reading");
    expect(marker.takeoffActivityPace([], [job({ status: "pending", launch_request_id: null })])).toBe("reading");
    // A provider's batch answers within hours: it is awaited, not read.
    expect(marker.takeoffActivityPace([request()], [job({ processing_strategy: "batch", provider_batch_state: "running" })])).toBe("waiting");
    expect(marker.takeoffActivityPace([], [job({ status: "failed", next_retry_at: "2026-11-30T09:20:00.000Z" })])).toBe("waiting");
    expect(marker.takeoffActivityPace([request()], [])).toBe("waiting");
    expect(marker.takeoffActivityPace([request({ state: "evaluating", admitted_at: null })], [])).toBe("waiting");
    expect(marker.takeoffActivityPace([blocked("ANOTHER_ANALYSIS_RUNNING")], [])).toBe("waiting");
    // Held for its dossier, its brief or a member: its Mac evaluates it again, a colleague acts on it.
    expect(marker.takeoffActivityPace([blocked("BRIEF_NOT_CONFIRMED")], [])).toBe("waiting");
    expect(marker.takeoffActivityPace([blocked("DOSSIER_PROCESSING")], [])).toBe("waiting");
    expect(marker.takeoffActivityPace([request({ state: "not_eligible", reason_code: "NO_PLAN" })], [])).toBe("waiting");
    // Nothing open (closed and set-aside requests are not read as open): nothing moves by itself.
    expect(marker.takeoffActivityPace([], [])).toBeNull();
  });
});
