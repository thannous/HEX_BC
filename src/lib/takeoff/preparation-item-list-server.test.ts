import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/launch-request-server", () => ({ isTakeoffLaunchActive: vi.fn() }));
vi.mock("@/lib/takeoff/local-dispatcher", () => ({ isTakeoffPlanDispatchActive: vi.fn() }));
vi.mock("@/lib/takeoff/item-list-server", () => ({ isItemListSealable: vi.fn(), loadAffaireItemList: vi.fn() }));
vi.mock("@/lib/takeoff/plans", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/takeoff/plans")>(), fetchPlanSetsForProject: vi.fn(),
}));
vi.mock("@/lib/takeoff/preparation-repository", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/takeoff/preparation-repository")>(), readPreparationSourceRows: vi.fn(),
}));

import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { isItemListSealable, loadAffaireItemList } from "@/lib/takeoff/item-list-server";
import { isTakeoffLaunchActive } from "@/lib/takeoff/launch-request-server";
import { isTakeoffPlanDispatchActive } from "@/lib/takeoff/local-dispatcher";
import { fetchPlanSetsForProject } from "@/lib/takeoff/plans";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { loadPreparationItemList } from "@/lib/takeoff/preparation-item-list-server";
import { readPreparationSourceRows } from "@/lib/takeoff/preparation-repository";
import { toPreparationPlanSource } from "@/lib/takeoff/preparation-sources";

// « Postes à mesurer » of the preparation, its server side: shown where a launch from the page reads a list (the owner's
// measuring order on), and to a request already waiting on its list whatever the flags say now. Fictional identifiers.

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TENANT = "77777777-7777-4777-8777-777777777777";
const PLANS = [{ document_id: "plan-1", plan_set_id: null, content_hash: null, pages: [1] }];

let waitingRequests: Array<{ id: string }>;
let requestFilters: Array<[string, unknown]>;

/** The plan files the member's session serves, by Storage path. */
let storedFiles: Map<string, Uint8Array>;
let downloads: string[];

/** The member's own session: what its read of the affaire's launch requests asked, and the rows it finds. */
function memberSession() {
  const builder = {
    select: () => builder,
    eq: (column: string, value: unknown) => { requestFilters.push([column, value]); return builder; },
    in: (column: string, values: unknown) => { requestFilters.push([column, values]); return builder; },
    limit: async () => ({ data: waitingRequests, error: null }),
  };
  const storage = { from: vi.fn(() => ({
    info: async (path: string) => storedFiles.has(path) ? { data: { size: storedFiles.get(path)!.byteLength }, error: null }
      : { data: null, error: new Error("absent") },
    download: async (path: string) => {
      downloads.push(path);
      const bytes = storedFiles.get(path);
      return bytes ? { data: new Blob([bytes as Uint8Array<ArrayBuffer>]), error: null } : { data: null, error: new Error("absent") };
    },
  })) };
  return { from: vi.fn((table: string) => { expect(table).toBe("takeoff_launch_requests"); return builder; }), storage };
}

let session: ReturnType<typeof memberSession>;

beforeEach(() => {
  vi.clearAllMocks();
  waitingRequests = [];
  requestFilters = [];
  storedFiles = new Map();
  downloads = [];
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

  // A preparation's plans hold no hash until their first launch, while a list proposed from the plans recorded the
  // hashes its own sealing read: the plans' hashes are read as the launch's sealing reads them before they are compared.
  it("compares a list from the plans with the hashes the launch would seal, read only for plans without one", async () => {
    const SET = "33333333-3333-4333-8333-333333333333";
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const bytes = await pdf.save();
    const file = (id: string) => ({ id, plan_set_id: SET, file_path: `${TENANT}/${SET}/${id}/plan.pdf`, file_name: `${id}.pdf`,
      file_size_bytes: bytes.byteLength, page_count: 1, updated_at: "2026-12-01T08:00:00.000Z", metadata: {} });
    storedFiles.set(file("plan-1").file_path, bytes);
    storedFiles.set(file("plan-2").file_path, bytes);
    vi.mocked(readPreparationSourceRows).mockResolvedValue({ sources: [file("plan-1"), file("plan-2")].map(toPreparationPlanSource),
      documents: new Map() });
    const kept = "b".repeat(64);
    let compared: readonly TakeoffPreparationSource[] = [];
    vi.mocked(isItemListSealable).mockImplementation(async (_service, input) => {
      compared = await input.hashPlans!(input.plans);
      return true;
    });
    const plans = [
      { document_id: "plan-1", plan_set_id: SET, content_hash: null, pages: [1] },
      { document_id: "plan-2", plan_set_id: SET, content_hash: kept, pages: [1] },
      // Not a plan of this affaire: nothing is read for it.
      { document_id: "plan-elsewhere", plan_set_id: SET, content_hash: null, pages: [1] },
    ];
    expect(await loadPreparationItemList(PROJECT, plans)).toMatchObject({ ready: true });
    expect(compared.map(({ document_id, content_hash }) => [document_id, content_hash])).toEqual([
      ["plan-1", createHash("sha256").update(bytes).digest("hex")], ["plan-2", kept], ["plan-elsewhere", null]]);
    // Only the plan without a hash is read, through the member's own session.
    expect(downloads).toEqual([file("plan-1").file_path]);
    expect(readPreparationSourceRows).toHaveBeenCalledWith(expect.objectContaining({ supabase: session, tenantId: TENANT }), PROJECT);
  });

  it("leaves without a hash a plan whose bytes the launch could not read either", async () => {
    const SET = "33333333-3333-4333-8333-333333333333";
    vi.mocked(readPreparationSourceRows).mockResolvedValue({ sources: [toPreparationPlanSource({ id: "plan-1", plan_set_id: SET,
      file_path: `${TENANT}/${SET}/plan-1/plan.pdf`, file_name: "plan-1.pdf", file_size_bytes: 10, page_count: 1 })], documents: new Map() });
    let compared: readonly TakeoffPreparationSource[] = [];
    vi.mocked(isItemListSealable).mockImplementation(async (_service, input) => {
      compared = await input.hashPlans!(input.plans);
      return false;
    });
    expect(await loadPreparationItemList(PROJECT, [{ document_id: "plan-1", plan_set_id: SET, content_hash: null, pages: [] }]))
      .toMatchObject({ ready: false });
    expect(compared).toEqual([expect.objectContaining({ document_id: "plan-1", content_hash: null })]);
  });
});
