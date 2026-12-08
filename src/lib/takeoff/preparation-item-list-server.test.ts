import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/launch-request-server", () => ({ isTakeoffLaunchActive: vi.fn() }));
vi.mock("@/lib/takeoff/local-dispatcher", () => ({ isTakeoffPlanDispatchActive: vi.fn() }));
vi.mock("@/lib/takeoff/item-list-server", () => ({ isItemListSealable: vi.fn(), loadAffaireItemList: vi.fn() }));
vi.mock("@/lib/takeoff/plans", () => ({ fetchPlanSetsForProject: vi.fn() }));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { isItemListSealable, loadAffaireItemList } from "@/lib/takeoff/item-list-server";
import { isTakeoffLaunchActive } from "@/lib/takeoff/launch-request-server";
import { isTakeoffPlanDispatchActive } from "@/lib/takeoff/local-dispatcher";
import { fetchPlanSetsForProject } from "@/lib/takeoff/plans";
import { loadPreparationItemList } from "@/lib/takeoff/preparation-item-list-server";

// « Postes à mesurer » of the preparation, its server side: shown where a launch from the page reads a list (the owner's
// measuring order on), and to a request already waiting on its list whatever the flags say now. Fictional identifiers.

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TENANT = "77777777-7777-4777-8777-777777777777";
const PLANS = [{ document_id: "plan-1", plan_set_id: null, content_hash: null, pages: [1] }];

let waitingRequests: Array<{ id: string }>;
let requestFilters: Array<[string, unknown]>;

/** The member's own session: what its read of the affaire's launch requests asked, and the rows it finds. */
function memberSession() {
  const builder = {
    select: () => builder,
    eq: (column: string, value: unknown) => { requestFilters.push([column, value]); return builder; },
    in: (column: string, values: unknown) => { requestFilters.push([column, values]); return builder; },
    limit: async () => ({ data: waitingRequests, error: null }),
  };
  return { from: vi.fn((table: string) => { expect(table).toBe("takeoff_launch_requests"); return builder; }) };
}

let session: ReturnType<typeof memberSession>;

beforeEach(() => {
  vi.clearAllMocks();
  waitingRequests = [];
  requestFilters = [];
  session = memberSession();
  vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: vi.fn().mockResolvedValue({ data: true, error: null }) } as never);
  vi.mocked(isTakeoffLaunchActive).mockResolvedValue(true);
  vi.mocked(isTakeoffPlanDispatchActive).mockResolvedValue(true);
  vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { supabase: session, tenantId: TENANT, userId: "member" } } as never);
  vi.mocked(loadAffaireItemList).mockResolvedValue({ projectId: PROJECT, canProposeFromPlans: false, canWrite: true, current: null,
    proposal: null, sources: { kind: "choose", imports: 0, documents: 0 } } as never);
  vi.mocked(fetchPlanSetsForProject).mockResolvedValue([]);
  vi.mocked(isItemListSealable).mockResolvedValue(false);
});

describe("loadPreparationItemList", () => {
  it("reads the list where the owner's measuring order applies to a launch from the page", async () => {
    expect(await loadPreparationItemList(PROJECT, PLANS)).toMatchObject({ ready: false, dpgf: { state: "choose" }, canWrite: true });
    expect(session.from).not.toHaveBeenCalled();
  });

  it("reads none where the order is off and no request waits on its list", async () => {
    vi.mocked(isTakeoffPlanDispatchActive).mockResolvedValue(false);
    expect(await loadPreparationItemList(PROJECT, PLANS)).toBeNull();
    expect(loadAffaireItemList).not.toHaveBeenCalled();
  });

  it("still reads the list of a request waiting on it once the order is off, under the member's access", async () => {
    vi.mocked(isTakeoffLaunchActive).mockResolvedValue(false);
    waitingRequests = [{ id: "request-1" }];
    expect(await loadPreparationItemList(PROJECT, PLANS)).toMatchObject({ ready: false, dpgf: { state: "choose" } });
    expect(requireAffaireAccess).toHaveBeenCalledWith(PROJECT, "read");
    expect(requestFilters).toEqual(expect.arrayContaining([["tenant_id", TENANT], ["project_id", PROJECT],
      ["reason_code", "ITEM_LIST_TO_PREPARE"], ["state", ["evaluating", "not_eligible", "blocked"]]]));
    expect(loadAffaireItemList).toHaveBeenCalledWith(PROJECT, { includePersonalTemplates: true });
  });

  it("refuses a member without access to the affaire before looking for a waiting request", async () => {
    vi.mocked(isTakeoffLaunchActive).mockResolvedValue(false);
    vi.mocked(requireAffaireAccess).mockRejectedValue(new Error("Accès refusé à cette affaire."));
    await expect(loadPreparationItemList(PROJECT, PLANS)).rejects.toThrow("Accès refusé à cette affaire.");
    expect(session.from).not.toHaveBeenCalled();
    expect(loadAffaireItemList).not.toHaveBeenCalled();
  });
});
