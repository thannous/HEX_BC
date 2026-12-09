import { beforeEach, expect, it, vi } from "vitest";

import { createSupabaseFake } from "@/lib/takeoff/metre-m3.test-utils";

// The affaire's launch state as the zone reads it, on fakes that record every database call. Fictional identifiers.
const TENANT = "cccccccc-0000-4000-8000-000000000010";
const PROJECT = "cccccccc-0000-4000-8000-000000000020";
const REQUEST = "cccccccc-0000-4000-8000-000000000030";
const VIEWER = "cccccccc-0000-4000-8000-000000000001";

const fakes = vi.hoisted(() => ({ service: null as unknown, member: null as unknown }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => fakes.service }));
vi.mock("@/lib/takeoff/preparation-repository", () => ({ assertPreparationProjectAccess: vi.fn(async () => undefined) }));
vi.mock("@/lib/takeoff/resume-viewer-server", () => ({
  readTakeoffResumeViewers: async () => () => ({ executionHostId: null }),
}));

import { readAffaireTakeoffLaunchState } from "./launch-request-server";

const evaluating = { id: REQUEST, origin: "automatic", state: "evaluating", reason_code: null, reason_details: null,
  payer_id: VIEWER, mandate_revision: 1, created_at: "2026-12-01T09:00:00.000Z", updated_at: "2026-12-01T09:00:00.000Z",
  admitted_at: null, closed_at: null, outcome: null, units_expected: null, units_succeeded: 0, units_failed: 0,
  units_canceled: 0, units_not_started: 0 };
let service: ReturnType<typeof createSupabaseFake>;
/** The member's reads of the requests and the brief: refused unless filtered on the member's tenant and the affaire. */
function member(data: unknown) {
  const filters: string[] = [];
  const query: Record<string, unknown> = {};
  for (const method of ["select", "or", "order", "limit", "maybeSingle"]) query[method] = () => query;
  query.eq = (column: string, value: unknown) => {
    filters.push(`${column}=${String(value)}`);
    return query;
  };
  // A plan opened by hand is never the affaire's launch: the requests read leave it out.
  query.neq = (column: string, value: unknown) => {
    filters.push(`${column}!=${String(value)}`);
    return query;
  };
  query.then = (resolve: (value: unknown) => unknown) => resolve(
    filters.includes(`tenant_id=${TENANT}`) && filters.includes(`project_id=${PROJECT}`)
      ? { data, error: null } : { data: null, error: { message: `unfiltered read: ${filters.join(", ")}` } });
  return query;
}

beforeEach(() => {
  service = createSupabaseFake({ rpc: {
    takeoff_launch_is_active: () => ({ data: true, error: null }),
    takeoff_launch_request_action: () => ({ data: "take_on", error: null }),
  } });
  fakes.service = service.client;
  fakes.member = { from: (table: string) => member(table === "takeoff_launch_requests" ? [evaluating] : { status: "confirme" }) };
});

const read = (known?: Parameters<typeof readAffaireTakeoffLaunchState>[2]) => readAffaireTakeoffLaunchState(
  { supabase: fakes.member, tenantId: TENANT, userId: VIEWER, tenantRole: "engineer" } as never, PROJECT, known);

// The zone reads the activation for itself and the marker reads the gesture of the request it shows, a moment before:
// handed over, neither is asked of the database again, and the view is the same.
it("takes the activation and the gesture handed over instead of reading them again, with the same view", async () => {
  const own = await read();
  expect(service.rpcCalls.map(({ fn }) => fn).sort()).toEqual(["takeoff_launch_is_active", "takeoff_launch_request_action"]);
  service.rpcCalls.length = 0;
  const handed = await read({ active: true, shown: { requestId: REQUEST, action: "take_on" } });
  expect(service.rpcCalls).toEqual([]);
  expect(handed).toEqual(own);
  // The marker showed another request: its gesture is not this one's.
  await read({ active: true, shown: { requestId: "cccccccc-0000-4000-8000-000000000099", action: "none" } });
  expect(service.rpcCalls.map(({ fn }) => fn)).toEqual(["takeoff_launch_request_action"]);
});
