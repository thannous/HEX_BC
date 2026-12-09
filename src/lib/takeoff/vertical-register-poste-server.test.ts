import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/takeoff/preparation-repository", () => ({ assertPreparationProjectAccess: vi.fn() }));
vi.mock("@/lib/takeoff/vertical-register-server", () => ({ loadTakeoffVerticalRegister: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { countTakeoffVerticals, loadPosteVerticalRegister, writePosteVerticalPart } from "@/lib/takeoff/vertical-register-poste-server";
import { loadTakeoffVerticalRegister } from "@/lib/takeoff/vertical-register-server";

const TENANT = "c7b30000-0000-4000-8000-000000000010";
const PROJECT = "c7b30000-0000-4000-8000-000000000020";
const ITEM = "c7b30000-0000-4000-8000-000000000030";
const REVISION = "c7b30000-0000-4000-8000-000000000050";
const stored = { revision: 4, stack_revision: 2, levels: [], shafts: [], verticals: [] };
const MEMBER = "c7b30000-0000-4000-8000-000000000060";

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
  vi.mocked(getAuthenticatedContext).mockResolvedValue({ supabase: { from }, tenantId: TENANT, userId: MEMBER } as never);
  return calls;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(assertPreparationProjectAccess).mockResolvedValue(undefined as never);
  vi.mocked(loadTakeoffVerticalRegister).mockResolvedValue({ ...stored, can_write: true });
});

describe("countTakeoffVerticals", () => {
  it("counts the verticals and the active parts of the affaire in the active company, after the affaire check", async () => {
    const calls = session({ takeoff_verticals: { count: 3 }, takeoff_item_vertical_parts: { count: 1 } });
    await expect(countTakeoffVerticals({ projectId: PROJECT })).resolves.toEqual({ verticals: 3, parts: 1 });
    expect(calls).toEqual([{ table: "takeoff_verticals", filters: [["tenant_id", TENANT], ["project_id", PROJECT]] },
      { table: "takeoff_item_vertical_parts", filters: [["tenant_id", TENANT], ["project_id", PROJECT], ["active", true]] }]);
    expect(assertPreparationProjectAccess).toHaveBeenCalledWith(expect.anything(), PROJECT);
  });

  it("refuses a count it could not read", async () => {
    session({ takeoff_verticals: { count: 3 }, takeoff_item_vertical_parts: { error: { code: "42501", message: "denied" } } });
    await expect(countTakeoffVerticals({ projectId: PROJECT })).rejects.toThrow();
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

describe("writePosteVerticalPart (lot 2c)", () => {
  // A fictional rubric: one gaine, two EU columns of 3 m (RDC → R+1, levels 3 m apart), one EV column of 6 m.
  const lid = (n: number) => `c7b30000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
  const GT = lid(90);
  const levels = [
    { id: lid(1), building: "", level: "RDC", rank: 0, altitude_m: 10, altitude_nature: "fini", altitude_datum: "NGF" },
    { id: lid(2), building: "", level: "R+1", rank: 1, altitude_m: 13, altitude_nature: "fini", altitude_datum: "NGF" },
    { id: lid(3), building: "", level: "R+2", rank: 2, altitude_m: 16, altitude_nature: "fini", altitude_datum: "NGF" },
  ];
  const column = (n: number, nature: string, top: number) => ({ id: lid(10 + n), nature, number: String(n), shaft_id: GT, rank: n, note: null,
    set_by: MEMBER, set_at: "2026-12-09T08:00:00Z", runs: [{ id: lid(30 + n), position: 0, bottom_level_id: lid(1), bottom_level_label: "RDC",
      top_level_id: lid(top), top_level_label: top === 2 ? "R+1" : "R+2", crosses_top_slab: true, typed_height_m: null, extra_length_m: 0,
      extra_note: null, material: "PVC", diameter: "Ø100" }] });
  const rubric = { revision: 5, stack_revision: 3, levels, shafts: [{ id: GT, number: 1, label: "palier fictif" }],
    verticals: [column(1, "EU", 2), column(2, "EU", 2), column(3, "EV", 3)] };
  const EU = JSON.stringify(["EU", "pvc", "ø:100"]);
  const INTENT = "c7b30000-0000-4000-8000-000000000070";
  const PART = "c7b30000-0000-4000-8000-000000000080";
  const set = (changes: Record<string, unknown> = {}) => ({ gesture: "set", projectId: PROJECT, itemId: ITEM, intentKey: INTENT,
    expectedRevision: 0, scope: { kind: "affaire" }, keys: [EU],
    shown: { quantity: 6, unit: "ml", leftOut: 0, registerRevision: 5, stackRevision: 3 }, ...changes });
  const stored = (changes: Record<string, unknown> = {}) => ({ id: PART, item_id: ITEM, active: true, revision: 1, measure: "length", quantity: 6,
    unit: "ml", scope_kind: "all", shaft_id: null, shaft_number: null, shaft_label: null,
    lines: [{ nature: "EU", material_key: "pvc", diameter_key: "ø:100", material: "PVC", diameter: "Ø100" }], verticals_count: 2,
    left_out_count: 0, register_revision: 5, stack_revision: 3, list_revision: 8, set_by: MEMBER, set_at: "2026-12-09T09:00:00Z", ...changes });
  const writer = vi.fn();

  beforeEach(() => {
    vi.mocked(loadTakeoffVerticalRegister).mockResolvedValue({ ...rubric, can_write: true } as never);
    writer.mockResolvedValue({ data: { ...stored(), action: "set", replayed: false }, error: null });
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: writer } as never);
  });
  const poste = (unit: string | null = " ml ") => ({ takeoff_list_revisions: { data: { id: REVISION, revision: 8 } },
    takeoff_list_revision_entries: { data: { expected_unit: unit } } });

  it("computes the part again from the rubric it reads and hands the writer its facts, for the member of the session", async () => {
    session(poste());
    await expect(writePosteVerticalPart(set())).resolves.toMatchObject({ action: "set", replayed: false,
      part: { id: PART, quantity: 6, unit: "ml", scope: { kind: "all" }, verticals: 2 } });
    expect(writer).toHaveBeenCalledWith("set_takeoff_item_vertical_part", { p_tenant_id: TENANT, p_project_id: PROJECT, p_actor: MEMBER,
      p_command: { intent_key: INTENT, item_id: ITEM, gesture: "set", expected_revision: 0, part: { measure: "length", quantity: 6,
        unit: "ml", scope_kind: "all", shaft_id: null, shaft_number: null, shaft_label: null,
        lines: [{ nature: "EU", material_key: "pvc", diameter_key: "ø:100", material: "PVC", diameter: "Ø100" }], verticals_count: 2,
        left_out_count: 0, register_revision: 5, stack_revision: 3, list_revision: 8 } } });
  });

  it("names a gaine by its identifier, number and label as the rubric reads them now", async () => {
    session(poste());
    await writePosteVerticalPart(set({ scope: { kind: "shaft", id: GT.toUpperCase() } }));
    expect(writer.mock.calls[0][1].p_command.part).toMatchObject({ scope_kind: "shaft", shaft_id: GT, shaft_number: 1, shaft_label: "palier fictif" });
  });

  it("refuses, before any write, a figure other than the one shown, a line the rubric no longer has or a gaine gone", async () => {
    session(poste());
    for (const command of [set({ shown: { quantity: 9, unit: "ml", leftOut: 0, registerRevision: 5, stackRevision: 3 } }),
      set({ shown: { quantity: 6, unit: "ml", leftOut: 0, registerRevision: 4, stackRevision: 3 } }),
      set({ keys: [EU, JSON.stringify(["EP", "pvc", "ø:100"])] }),
      set({ keys: [EU, EU] }),
      set({ scope: { kind: "shaft", id: lid(91) } })]) {
      await expect(writePosteVerticalPart(command)).rejects.toMatchObject({ status: 409, message: "La rubrique a changé : relisez le total." });
    }
    expect(writer).not.toHaveBeenCalled();
  });

  it("says the poste changed, not the rubric, when its unit is no longer the one the figure was shown in", async () => {
    session(poste("m"));
    await expect(writePosteVerticalPart(set())).rejects.toMatchObject({ status: 409,
      message: "Le poste a changé entre-temps : relisez-le avant de modifier ses liaisons verticales." });
    expect(writer).not.toHaveBeenCalled();
  });

  it("adds nothing to a poste whose unit takes neither lengths nor slabs, nor to a poste gone from the list", async () => {
    session(poste("m2"));
    await expect(writePosteVerticalPart(set())).rejects.toMatchObject({ status: 422 });
    session({ takeoff_list_revisions: { data: { id: REVISION, revision: 8 } }, takeoff_list_revision_entries: { data: null } });
    await expect(writePosteVerticalPart(set())).rejects.toMatchObject({ status: 404, message: "Ce poste n’est plus dans la liste de l’affaire." });
    expect(writer).not.toHaveBeenCalled();
  });

  it("takes slabs on a poste counted in units", async () => {
    session(poste("u"));
    await writePosteVerticalPart(set({ shown: { quantity: 2, unit: "u", leftOut: 0, registerRevision: 5, stackRevision: 3 } }));
    expect(writer.mock.calls[0][1].p_command.part).toMatchObject({ measure: "slabs", quantity: 2, unit: "u" });
  });

  it("words the writer's refusals itself", async () => {
    session(poste());
    const cases: Array<[string, number, string]> = [
      ["TAKEOFF_VERTICAL_PART_WHOLE_ENTRY", 409, "Ce poste a un total saisi pour toute l’affaire : rattachez-le à un plan ou retirez-le avant d’ajouter les liaisons verticales."],
      ["TAKEOFF_VERTICAL_PART_STALE", 409, "La rubrique a changé : relisez le total."],
      ["TAKEOFF_VERTICAL_PART_FORBIDDEN", 403, "Seuls les chiffreurs de l’affaire ajoutent des liaisons verticales à un poste."],
      ["TAKEOFF_VERTICAL_PART_INTENT_CONFLICT", 409, "Cette modification a déjà été envoyée avec un autre contenu : relisez le poste avant de recommencer."],
    ];
    for (const [code, status, message] of cases) {
      writer.mockResolvedValueOnce({ data: null, error: { message: code } });
      await expect(writePosteVerticalPart(set())).rejects.toMatchObject({ status, message });
    }
  });

  it("says which fact a stale refusal of the writer names: the rubric, or the poste (its part, list or unit)", async () => {
    session(poste());
    writer.mockResolvedValueOnce({ data: null, error: { message: "TAKEOFF_VERTICAL_PART_STALE", details: "rubric" } });
    await expect(writePosteVerticalPart(set())).rejects.toMatchObject({ status: 409, message: "La rubrique a changé : relisez le total." });
    writer.mockResolvedValueOnce({ data: null, error: { message: "TAKEOFF_VERTICAL_PART_STALE", details: "poste" } });
    await expect(writePosteVerticalPart(set())).rejects.toMatchObject({ status: 409,
      message: "Le poste a changé entre-temps : relisez-le avant de modifier ses liaisons verticales." });
    writer.mockResolvedValueOnce({ data: null, error: { message: "TAKEOFF_VERTICAL_PART_STALE", details: "poste" } });
    await expect(writePosteVerticalPart({ gesture: "withdraw", projectId: PROJECT, itemId: ITEM, intentKey: INTENT, expectedRevision: 2 }))
      .rejects.toMatchObject({ status: 409, message: "Le poste a changé entre-temps : relisez-le avant de modifier ses liaisons verticales." });
  });

  it("answers a command already written by its receipt, even once the rubric changed; another content under its key is a conflict", async () => {
    session({ ...poste(), takeoff_item_vertical_part_events: { data: { item_id: ITEM, action: "set", actor_id: MEMBER, revision: 1,
      after: stored() } } });
    vi.mocked(loadTakeoffVerticalRegister).mockResolvedValue({ ...rubric, revision: 6, verticals: [], can_write: true } as never);
    await expect(writePosteVerticalPart(set())).resolves.toMatchObject({ action: "set", replayed: true, part: { quantity: 6 } });
    await expect(writePosteVerticalPart(set({ keys: [JSON.stringify(["EV", "pvc", "ø:100"])] }))).rejects.toMatchObject({ status: 409,
      message: "Cette modification a déjà été envoyée avec un autre contenu : relisez le poste avant de recommencer." });
    expect(loadTakeoffVerticalRegister).not.toHaveBeenCalled();
    expect(writer).not.toHaveBeenCalled();
  });

  it("withdraws the part at the revision the member saw, without reading the rubric", async () => {
    session(poste());
    writer.mockResolvedValue({ data: { ...stored({ active: false, revision: 3 }), action: "withdrawn", replayed: false }, error: null });
    await expect(writePosteVerticalPart({ gesture: "withdraw", projectId: PROJECT, itemId: ITEM, intentKey: INTENT, expectedRevision: 2 }))
      .resolves.toMatchObject({ action: "withdrawn", part: { active: false, revision: 3 } });
    expect(writer.mock.calls[0][1].p_command).toEqual({ intent_key: INTENT, item_id: ITEM, gesture: "withdraw", expected_revision: 2 });
    expect(loadTakeoffVerticalRegister).not.toHaveBeenCalled();
  });

  it("refuses a malformed command before any read", async () => {
    const calls = session(poste());
    await expect(writePosteVerticalPart({ ...set(), quantity: 6 })).rejects.toMatchObject({ status: 422 });
    await expect(writePosteVerticalPart(set({ keys: [] }))).rejects.toMatchObject({ status: 422 });
    expect(calls).toEqual([]);
  });
});
