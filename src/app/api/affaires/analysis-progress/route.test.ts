import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Database } from "@/types/database";

// The poll's conditional read through the route, on a real supabase-js client whose fetch records each PostgREST
// request and answers it from fictional rows. Fictional identifiers only.
const HOST = "http://127.0.0.1:54321";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TENANT = uuid(1), USER = uuid(2), PROJECT = uuid(3), DOCUMENT = uuid(4);
const T0 = new Date("2026-11-30T09:00:00.000Z");
const MINUTE = 60_000;

type Sent = { table: string; params: URLSearchParams };
const sent: Sent[] = [];
let markerRow: Record<string, unknown>;
let documentRows: Record<string, unknown>[];

function answer(table: string, params: URLSearchParams): unknown[] {
  if (table === "tenants") return [params.get("select")?.includes("documentLive:") ? markerRow : { id: TENANT }];
  if (table === "feature_flags") return [{ enabled: true }];
  if (table === "estimate_projects") return [{ id: PROJECT }];
  if (table === "affaire_intake_documents") return params.get("or")?.includes("classification_status.in.") ? documentRows : [];
  return [];
}

const supabase = createClient<Database>(HOST, "fixture-public-key", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const table = url.pathname.replace("/rest/v1/", "");
      sent.push({ table, params: url.searchParams });
      return new Response(JSON.stringify(answer(table, url.searchParams)), { status: 200, headers: { "content-type": "application/json" } });
    },
  },
});

vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: async () => ({ supabase, tenantId: TENANT, userId: USER, tenantRole: "engineer", isTenantAdmin: false, membership: null }),
}));

const { GET } = await import("./route");

function poll(etag?: string | null) {
  return GET(new Request("http://localhost/api/affaires/analysis-progress", { headers: etag ? { "if-none-match": etag } : {} }));
}

beforeEach(() => {
  vi.stubEnv("TAKEOFF_MODULE_FORCE_ENABLED", "");
  vi.stubEnv("TAKEOFF_MODULE_ENABLED_BY_DEFAULT", "");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  sent.length = 0;
  markerRow = { id: TENANT, documentLive: [], documentEnd: [], requests: [], jobLive: [], flag: [{ enabled: true }] };
  documentRows = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("answers an unchanged poll with 304 after a single PostgREST request carrying the lanes' filters", async () => {
  const first = await poll();
  expect(first.status).toBe(200);
  const etag = first.headers.get("etag");
  expect(etag).toMatch(/^"ap1\.[A-Za-z0-9_-]{43}\.[0-9a-z]+"$/);
  // The marker is read before the payload, so a change between the two reads changes the next marker.
  expect(sent[0].params.get("select")).toContain("documentLive:");
  expect(sent.slice(1).map(({ table }) => table).sort()).toEqual(["affaire_intake_documents", "affaire_intake_documents",
    "estimate_projects", "feature_flags", "takeoff_launch_requests", "takeoff_launch_requests", "tenants"]);

  sent.length = 0;
  const second = await poll(etag);
  expect(second.status).toBe(304);
  expect(second.headers.get("etag")).toBe(etag);
  expect(second.headers.get("cache-control")).toBe("private, no-store");
  expect(await second.text()).toBe("");
  expect(sent).toHaveLength(1);
  const [{ table, params }] = sent;
  expect(table).toBe("tenants");
  expect(params.get("id")).toBe(`eq.${TENANT}`);
  for (const lane of ["documentLive", "documentEnd", "jobLive", "jobRetry", "jobAnalysisEnd", "jobCompletedEnd", "jobLegacyEnd"]) {
    expect(params.get(`${lane}.project.user_id`)).toBe(`eq.${USER}`);
    expect(params.get(`${lane}.project.is_archived`)).toMatch(/^(eq|is)\.false$/);
    expect(params.get(`${lane}.limit`)).toBe("17");
  }
  expect(params.get("documentEnd.or")).toContain("classification_status.in.(classified,ambiguous,failed)");
  expect(params.get("documentEnd.or")).toContain(`updated_at.gt.${new Date(T0.getTime() - 24 * 60 * MINUTE).toISOString()}`);
  expect(params.get("requests.user_id")).toBe(`eq.${USER}`);
  expect(params.get("requests.is_archived")).toBe("eq.false");
  expect(params.getAll("requests.launches.or")).toEqual([
    "(reason_code.is.null,reason_code.neq.ANALYSIS_NOT_REQUESTED)",
    `(state.in.(evaluating,not_eligible,blocked,admitted),and(state.eq.closed,closed_at.gt.${new Date(T0.getTime() - 24 * 60 * MINUTE).toISOString()}),and(state.eq.superseded,updated_at.gt.${new Date(T0.getTime() - 24 * 60 * MINUTE).toISOString()}))`,
  ]);
  expect(params.get("flag.flag_key")).toBe("eq.TAKEOFF_MODULE_ENABLED");
  // The marker does not depend on the member's project prefilter.
  expect(params.get("jobLive.project_id")).toBeNull();
});

it("reads the payload again when a row of the marker changed", async () => {
  const etag = (await poll()).headers.get("etag");
  markerRow.jobLive = [{ id: uuid(9), status: "processing", exceptions: [] }];
  sent.length = 0;
  const response = await poll(etag);
  expect(response.status).toBe(200);
  expect(response.headers.get("etag")).not.toBe(etag);
  expect(sent.filter(({ table }) => table === "affaire_intake_documents")).toHaveLength(2);
});

it("reads the payload again once the clock alone changes it", async () => {
  // A piece classified 23 h 50 min ago is shown for 10 more minutes; its row does not change when it leaves.
  const classifiedAt = new Date(T0.getTime() - 24 * 60 * MINUTE + 10 * MINUTE).toISOString();
  documentRows = [{ id: DOCUMENT, classification_status: "classified", classified_at: classifiedAt, updated_at: classifiedAt,
    created_at: classifiedAt, issues: [], created_by: USER, proposal_at: null, project: { id: PROJECT, name: "Affaire fictive" } }];
  const first = await poll();
  const { data } = await first.json() as { data: { affaires: Array<{ lines: Array<{ status: string }> }> } };
  expect(data.affaires.flatMap(({ lines }) => lines.map(({ status }) => status))).toEqual(["1 pièce classée"]);
  const etag = first.headers.get("etag");

  vi.setSystemTime(T0.getTime() + 9 * MINUTE);
  expect((await poll(etag)).status).toBe(304);
  vi.setSystemTime(T0.getTime() + 10 * MINUTE);
  const expired = await poll(etag);
  expect(expired.status).toBe(200);
  const { data: after } = await expired.json() as { data: { affaires: unknown[] } };
  expect(after.affaires).toEqual([]);
});

it("reads the full payload at least every 30 minutes even when the marker never changes", async () => {
  const etag = (await poll()).headers.get("etag");
  vi.setSystemTime(T0.getTime() + 29 * MINUTE);
  expect((await poll(etag)).status).toBe(304);
  vi.setSystemTime(T0.getTime() + 30 * MINUTE);
  expect((await poll(etag)).status).toBe(200);
});

it("never answers 304 when the marker cannot vouch for every affaire with launch requests", async () => {
  markerRow.requests = Array.from({ length: 65 }, (_, index) => ({ id: uuid(100 + index), name: "Affaire fictive", launches: [] }));
  const first = await poll();
  expect(first.status).toBe(200);
  expect(first.headers.get("etag")).toBeNull();
  expect((await poll('"ap1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.zzzzzz"')).status).toBe(200);
});
