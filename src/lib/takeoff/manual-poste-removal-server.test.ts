import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("./feature-flags", () => ({ assertTakeoffEnabled: vi.fn(async () => undefined) }));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { manualPosteRemovalSummary } from "./manual-poste-contracts";
import { readManualPosteRemoval, removeManualPoste } from "./manual-poste-removal-server";

// « Supprimer ce poste » over a database double: what the server sends with the member's session, and each refusal of the
// database in French with its status. Fictional identifiers.

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TENANT = "77777777-7777-4777-8777-777777777777";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const ITEM = "A0000000-0000-4000-8000-000000000001";
const INTENT = "E0000000-0000-4000-8000-000000000001";

let answer: { data: unknown; error: { message: string; code?: string } | null };
const calls: Array<{ name: string; args: Record<string, unknown> }> = [];

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  answer = { data: null, error: null };
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { tenantId: TENANT, userId: MEMBER, tenantRole: "engineer", supabase: {
      rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        return answer;
      }),
    } },
    project: { id: PROJECT, tenant_id: TENANT, user_id: MEMBER, name: "Affaire", reference: null, client_name: null, is_archived: false },
  } as never);
});

const preview = (refusal: string | null, values: Record<string, unknown> = {}) => ({
  item_id: ITEM.toLowerCase(), label: "Siphon de sol (fictif)", list_revision: 4, traces: 2, marks: 3, refusal, ...values });

describe("readManualPosteRemoval", () => {
  it("reads in the session's company, with the member's read access, and says what goes with the poste", async () => {
    answer = { data: preview(null), error: null };
    expect(await readManualPosteRemoval(PROJECT, ITEM)).toEqual({ ...preview(null), reason: null });
    expect(requireAffaireAccess).toHaveBeenCalledWith(PROJECT, "read");
    expect(calls).toEqual([{ name: "read_takeoff_manual_poste_removal",
      args: { p_tenant_id: TENANT, p_project_id: PROJECT, p_item_id: ITEM.toLowerCase() } }]);
  });

  it.each([
    ["TAKEOFF_POSTE_REMOVAL_RETAINED", "Retirez d’abord la quantité retenue."],
    ["TAKEOFF_POSTE_REMOVAL_SENT", "Ce poste a été envoyé au devis : il ne se supprime plus."],
    ["TAKEOFF_POSTE_REMOVAL_NOT_MANUAL", expect.stringContaining("Seul un poste ajouté à la main se supprime")],
    ["TAKEOFF_ITEM_LIST_FORBIDDEN", expect.stringContaining("suppriment un poste")],
  ])("gives the refusal %s in the member's words", async (code, reason) => {
    answer = { data: preview(code), error: null };
    expect(await readManualPosteRemoval(PROJECT, ITEM)).toMatchObject({ refusal: code, reason });
  });

  it("treats a poste the member cannot read, or no longer in the list, as not found, and an unknown refusal as invalid", async () => {
    answer = { data: null, error: null };
    await expect(readManualPosteRemoval(PROJECT, ITEM)).rejects.toMatchObject({ status: 404,
      code: "TAKEOFF_POSTE_REMOVAL_NOT_FOUND", message: "Ce poste n’est plus dans la liste : rechargez la page." });
    answer = { data: preview("TAKEOFF_POSTE_REMOVAL_NOT_FOUND", { label: null }), error: null };
    await expect(readManualPosteRemoval(PROJECT, ITEM)).rejects.toMatchObject({ status: 404, code: "TAKEOFF_POSTE_REMOVAL_NOT_FOUND" });
    answer = { data: preview("SOMETHING_ELSE"), error: null };
    expect(await readManualPosteRemoval(PROJECT, ITEM)).toMatchObject({ refusal: "TAKEOFF_POSTE_REMOVAL_INVALID" });
  });
});

describe("removeManualPoste", () => {
  const input = { intent_key: INTENT, expected_revision: 4, traces: 2, marks: 3 };

  it("sends the revision and the counts confirmed with the session's company, and answers the removal", async () => {
    answer = { data: { item_id: ITEM.toLowerCase(), list_revision: 5, traces: 2, marks: 3, replayed: false }, error: null };
    expect(await removeManualPoste(PROJECT, ITEM, input)).toEqual({ item_id: ITEM.toLowerCase(), list_revision: 5, traces: 2,
      marks: 3, replayed: false });
    expect(calls).toEqual([{ name: "remove_takeoff_manual_poste", args: { p_tenant_id: TENANT, p_project_id: PROJECT,
      p_item_id: ITEM.toLowerCase(), p_expected_revision: 4, p_intent_key: INTENT.toLowerCase(), p_traces: 2, p_marks: 3 } }]);
  });

  it.each([
    ["TAKEOFF_POSTE_REMOVAL_RETAINED", 409, "Retirez d’abord la quantité retenue."],
    ["TAKEOFF_POSTE_REMOVAL_SENT", 409, "Ce poste a été envoyé au devis : il ne se supprime plus."],
    ["TAKEOFF_MARKS_PLAN_SENT", 409, "Ce poste a été envoyé au devis : il ne se supprime plus."],
    ["TAKEOFF_POSTE_REMOVAL_NOT_MANUAL", 409, expect.stringContaining("Seul un poste ajouté à la main")],
    ["TAKEOFF_ITEM_LIST_FORBIDDEN", 403, expect.stringContaining("suppriment un poste")],
    ["TAKEOFF_MARKS_FORBIDDEN", 403, expect.stringContaining("suppriment un poste")],
    ["TAKEOFF_POSTE_REMOVAL_NOT_FOUND", 404, "Ce poste n’est plus dans la liste : rechargez la page."],
    ["TAKEOFF_ITEM_LIST_STALE", 409, "La liste des postes a changé : rouvrez la suppression."],
    ["TAKEOFF_POSTE_REMOVAL_CHANGED", 409, expect.stringContaining("ont changé")],
    ["TAKEOFF_MARKS_REVISION_CONFLICT", 409, expect.stringContaining("ont changé")],
    ["TAKEOFF_ITEM_LIST_INTENT_CONFLICT", 409, expect.stringContaining("autre contenu")],
    ["TAKEOFF_POSTE_REMOVAL_INVALID", 422, "Ce poste n’a pas pu être supprimé : réessayez."],
  ])("refuses %s with status %i in French", async (code, status, message) => {
    answer = { data: null, error: { message: code } };
    await expect(removeManualPoste(PROJECT, ITEM, input)).rejects.toMatchObject({ status, message });
  });

  it("never answers an unexpected database answer as a removal", async () => {
    answer = { data: { item_id: ITEM }, error: null };
    await expect(removeManualPoste(PROJECT, ITEM, input)).rejects.toMatchObject({ status: 500 });
  });
});

describe("manualPosteRemovalSummary", () => {
  it.each([
    [2, 3, "2 tracés et 3 repères seront retirés."],
    [1, 0, "1 tracé sera retiré."],
    [0, 1, "1 repère sera retiré."],
    [1, 1, "1 tracé et 1 repère seront retirés."],
    [0, 4, "4 repères seront retirés."],
    [0, 0, null],
  ])("says %i tracés and %i marks as « %s »", (traces, marks, sentence) => {
    expect(manualPosteRemovalSummary(traces, marks)).toBe(sentence);
  });
});
