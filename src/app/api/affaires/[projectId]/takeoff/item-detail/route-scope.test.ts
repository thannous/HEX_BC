import { beforeEach, describe, expect, it, vi } from "vitest";

// The routes the poste's detail reads as the member opens and browses postes. Their readers resolve the member more than
// once (the takeoff module's context, then the affaire's check: getAuthenticatedTakeoffContext and requireAffaireAccess
// each read it); React `cache` does not memoize in a Route Handler, so each route runs as one request scope
// (runInRouteRequestScope): Auth is asked and the membership read once per call, and nothing is kept for the next call.
// The readers are stood in for by two reads of the member each. Fictional identifiers.

vi.mock("server-only", () => ({}));
const auth = vi.hoisted(() => ({ sessionChecks: 0, membershipReads: 0 }));
vi.mock("@/lib/auth/session-check", () => ({
  checkSessionWithAuth: async () => {
    auth.sessionChecks += 1;
    return { user: { id: "11111111-1111-4111-8111-111111111111" }, error: null };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from: () => {
      const builder = {
        select: () => builder, eq: () => builder, order: () => builder,
        limit: async () => {
          auth.membershipReads += 1;
          return { data: [{ id: "m", tenant_id: "22222222-2222-4222-8222-222222222222", user_id: "11111111-1111-4111-8111-111111111111",
            role: "engineer", is_default: true, tenants: { is_active: true, name: "Entreprise fictive" } }], error: null };
        },
      };
      return builder;
    },
  }),
}));

const twice = vi.hoisted(() => async () => {
  const { getAuthenticatedContext } = await import("@/lib/auth/tenant-context");
  await getAuthenticatedContext();
  await getAuthenticatedContext();
  return { ok: true };
});
vi.mock("@/lib/takeoff/item-detail-plan-server", () => ({ resolveItemDetailPlan: twice }));
vi.mock("@/lib/takeoff/item-table-server", () => ({ readAffaireItemTable: twice }));
vi.mock("@/lib/takeoff/vectors/read-server", () => ({ getTakeoffVectorReading: twice,
  openAttestedTakeoffPlan: async () => ({ ...await twice(), contentHash: "a".repeat(64),
    entityTag: `"${"a".repeat(64)}-${"b".repeat(32)}"`, notModified: true }) }));
vi.mock("@/lib/takeoff/count-marks-server", () => ({ readCountMarksView: async () => ({ ...await twice(),
  summary: { counted: false }, edit: { reason: null } }), editCountMarksAsMember: vi.fn() }));
vi.mock("@/lib/takeoff/count-marks-symbol-server", () => ({ readSymbolSearch: twice, searchCountSymbols: vi.fn() }));
vi.mock("@/lib/takeoff/unlisted-finds-server", () => ({ readUnlistedFinds: twice, decideUnlistedFinds: vi.fn() }));
vi.mock("@/lib/takeoff/unlisted-find-source-server", () => ({ openDismissedFindDossierPlan: vi.fn() }));
vi.mock("@/lib/takeoff/plan-layers/server", () => ({ readPlanLayers: twice }));

import { GET as countMarks } from "@/app/api/affaires/[projectId]/takeoff/count-marks/route";
import { GET as symbolSearch } from "@/app/api/affaires/[projectId]/takeoff/count-marks/symbol-search/route";
import { GET as itemDetailPlan } from "@/app/api/affaires/[projectId]/takeoff/item-detail/plan/route";
import { GET as finds } from "@/app/api/affaires/[projectId]/takeoff/items/finds/route";
import { GET as items } from "@/app/api/affaires/[projectId]/takeoff/items/route";
import { GET as planLayers } from "@/app/api/affaires/[projectId]/takeoff/plan-layers/route";
import { GET as vectorPages } from "@/app/api/takeoff/jobs/[jobId]/vector-pages/route";
import { GET as vectorPlan } from "@/app/api/takeoff/jobs/[jobId]/vector-plans/[fileId]/route";

const PROJECT = "33333333-3333-4333-8333-333333333333";
const JOB = "44444444-4444-4444-8444-444444444444";
const FILE = "55555555-5555-4555-8555-555555555555";
const ANSWER = "66666666-6666-4666-8666-666666666666";
const PLAN = "77777777-7777-4777-8777-777777777777";
const ITEM = "88888888-8888-4888-8888-888888888888";
const base = `http://localhost/api/affaires/${PROJECT}/takeoff`;
const project = { params: Promise.resolve({ projectId: PROJECT }) };

const routes: Array<[string, () => Promise<Response>]> = [
  ["the plan of the detail", () => itemDetailPlan(new Request(`${base}/item-detail/plan?plan=${PLAN}&lecture=${JOB}&poste=${ITEM}`), project)],
  ["the table's page or line", () => items(new Request(`${base}/items?detail=1`), project)],
  ["the count marks", () => countMarks(new Request(`${base}/count-marks?reponse=${ANSWER}&page=1`), project)],
  ["the symbol search kept", () => symbolSearch(new Request(`${base}/count-marks/symbol-search?poste=${ITEM}`), project)],
  ["the findings", () => finds(new Request(`${base}/items/finds`), project)],
  ["the plan's layers", () => planLayers(new Request(`${base}/plan-layers?plan=${PLAN}&empreinte=${"b".repeat(64)}&page=1`), project)],
  ["the vector reading", () => vectorPages(new Request(`http://localhost/api/takeoff/jobs/${JOB}/vector-pages`),
    { params: Promise.resolve({ jobId: JOB }) })],
  ["the attested plan's bytes", () => vectorPlan(new Request(`http://localhost/api/takeoff/jobs/${JOB}/vector-plans/${FILE}`),
    { params: Promise.resolve({ jobId: JOB, fileId: FILE }) })],
];

beforeEach(() => {
  auth.sessionChecks = 0;
  auth.membershipReads = 0;
});

describe("the poste detail's routes", () => {
  it.each(routes)("read the member once per call: %s", async (_name, call) => {
    const response = await call();
    expect(response.status, await response.clone().text()).toBeLessThan(400);
    expect(auth).toEqual({ sessionChecks: 1, membershipReads: 1 });
    // A next call is another request: the member is read again.
    await call();
    expect(auth).toEqual({ sessionChecks: 2, membershipReads: 2 });
  });
});
