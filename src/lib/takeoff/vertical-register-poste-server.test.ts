import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/takeoff/preparation-repository", () => ({ assertPreparationProjectAccess: vi.fn() }));
vi.mock("@/lib/takeoff/vertical-register-server", () => ({ loadTakeoffVerticalRegister: vi.fn() }));

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";
import { countTakeoffVerticals, loadPosteVerticalRegister } from "@/lib/takeoff/vertical-register-poste-server";
import { loadTakeoffVerticalRegister } from "@/lib/takeoff/vertical-register-server";

const TENANT = "c7b30000-0000-4000-8000-000000000010";
const PROJECT = "c7b30000-0000-4000-8000-000000000020";
const ITEM = "c7b30000-0000-4000-8000-000000000030";
const REVISION = "c7b30000-0000-4000-8000-000000000050";
const stored = { revision: 4, stack_revision: 2, levels: [], shafts: [], verticals: [] };

/** A session whose every query records its filters and answers from `answers`, by table. */
function session(answers: Record<string, { data?: unknown; count?: number | null; error?: { code?: string; message: string } | null }>) {
  const calls: Array<{ table: string; filters: Array<[string, unknown]> }> = [];
  const from = vi.fn((table: string) => {
    const call = { table, filters: [] as Array<[string, unknown]> };
    calls.push(call);
    const answer = { data: null, count: null, error: null, ...answers[table] };
    const query = {
      select: () => query, order: () => query, limit: () => query,
      eq: (column: string, value: unknown) => { call.filters.push([column, value]); return query; },
      maybeSingle: async () => answer,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(answer).then(resolve),
    };
    return query;
  });
  vi.mocked(getAuthenticatedContext).mockResolvedValue({ supabase: { from }, tenantId: TENANT } as never);
  return calls;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(assertPreparationProjectAccess).mockResolvedValue(undefined as never);
  vi.mocked(loadTakeoffVerticalRegister).mockResolvedValue({ ...stored, can_write: true });
});

describe("countTakeoffVerticals", () => {
  it("counts the verticals of the affaire in the active company, after the affaire check", async () => {
    const calls = session({ takeoff_verticals: { count: 3 } });
    await expect(countTakeoffVerticals({ projectId: PROJECT })).resolves.toBe(3);
    expect(calls).toEqual([{ table: "takeoff_verticals", filters: [["tenant_id", TENANT], ["project_id", PROJECT]] }]);
    expect(assertPreparationProjectAccess).toHaveBeenCalledWith(expect.anything(), PROJECT);
  });

  it("reads nothing for an affaire the member cannot see", async () => {
    const calls = session({ takeoff_verticals: { count: 3 } });
    vi.mocked(assertPreparationProjectAccess).mockRejectedValue(new Error("Projet cible introuvable ou non autorise."));
    await expect(countTakeoffVerticals({ projectId: PROJECT })).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe("loadPosteVerticalRegister", () => {
  it("returns the rubric and the poste's qualifiers from the affaire's current list", async () => {
    const calls = session({ takeoff_list_revisions: { data: { id: REVISION } },
      takeoff_list_revision_entries: { data: { qualifiers: { network: "EU", material: "PVC", diameter: " Ø100 ", scope: "fourniture" } } } });
    await expect(loadPosteVerticalRegister({ projectId: PROJECT, itemId: ITEM })).resolves.toEqual({ register: stored,
      qualifiers: { network: "EU", material: "PVC", diameter: "Ø100" } });
    expect(calls).toEqual([
      { table: "takeoff_list_revisions", filters: [["tenant_id", TENANT], ["project_id", PROJECT]] },
      { table: "takeoff_list_revision_entries", filters: [["revision_id", REVISION], ["tenant_id", TENANT], ["project_id", PROJECT], ["item_id", ITEM]] },
    ]);
  });

  it("gives no qualifiers for a poste absent from the list or with malformed ones", async () => {
    session({ takeoff_list_revisions: { data: null } });
    await expect(loadPosteVerticalRegister({ projectId: PROJECT, itemId: ITEM })).resolves.toMatchObject({ qualifiers: {} });
    session({ takeoff_list_revisions: { data: { id: REVISION } }, takeoff_list_revision_entries: { data: { qualifiers: { material: 12 } } } });
    await expect(loadPosteVerticalRegister({ projectId: PROJECT, itemId: ITEM })).resolves.toMatchObject({
      qualifiers: { network: null, material: null, diameter: null } });
  });

  it("refuses a malformed poste before any read", async () => {
    const calls = session({});
    await expect(loadPosteVerticalRegister({ projectId: PROJECT, itemId: "poste-1" })).rejects.toThrow();
    expect(loadTakeoffVerticalRegister).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });
});
