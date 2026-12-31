import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("./feature-flags", () => ({ assertTakeoffEnabled: vi.fn(async () => undefined) }));
vi.mock("./item-list-server", () => ({
  readStoredItemList: vi.fn(),
  requireListWriter: vi.fn(async () => undefined),
  itemListGestureDigest: (gesture: Record<string, unknown>) => JSON.stringify(gesture).length.toString(16).padStart(64, "0"),
}));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { storedItemListRevision, type StoredItemListEntry } from "./item-list";
import { readStoredItemList } from "./item-list-server";
import { isManualPosteMeasuredUnit, manualPosteRequestSchema } from "./manual-poste-contracts";
import { isHandMeasureUnit } from "./plan-traces/hand-measures";
import { createManualPosteOnPlan, reusePosteOnPlan } from "./manual-poste-server";

// « Nouveau poste » from the plan over a database double: what the server sends (the session's member and tenant, the
// list it read kept whole, the poste's entry), what it answers, and each refusal in French. Fictional identifiers.

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TENANT = "77777777-7777-4777-8777-777777777777";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const JOB = "f0000000-0000-4000-8000-00000000000A";
const INTENT = "e0000000-0000-4000-8000-000000000001";
const LAVABO = "a0000000-0000-4000-8000-000000000001";
const ANSWER = "c0000000-0000-4000-8000-000000000001";

const lavabo: StoredItemListEntry = {
  item_id: LAVABO, source_key: "manual:lavabo", label: "Lavabo (fictif)", expected_unit: "u", measurement_basis: null, qualifiers: {},
  sections: [{ id: "sanitaires", title: "Sanitaires", order: 1 }], synonyms: [],
  origin: { kind: "manual", intentId: "e0000000-0000-4000-8000-000000000009", addedBy: MEMBER, addedAt: "2026-12-01T08:00:00Z",
    addedInRevision: 1 } as never,
  reference_quantity: null,
};

function stored(revision: number) {
  const scope = { tenantId: TENANT, projectId: PROJECT };
  return { row: { id: "b0000000-0000-4000-8000-000000000001", revision, cause: "initial", sources: {}, item_count: 1,
    content_sha256: "0".repeat(64), created_by: MEMBER, created_at: "2026-12-09T08:00:00Z", intent_key: INTENT },
  entries: [lavabo], history: [], continuities: [], registeredKeys: new Set(["dpgf:lavabo"]), registeredSources: new Map(),
  revision: storedItemListRevision(scope, { revision, entries: [lavabo], aliases: {} }) };
}

let answers: Array<{ data: unknown; error: { message: string; code?: string } | null }> = [];
/** What the list's revisions hold under the tap's intention key, look after look (none by default). */
let recorded: Array<{ revision: number } | null> = [];
const calls: Array<Record<string, unknown>> = [];

function request(values: Record<string, unknown> = {}) {
  return manualPosteRequestSchema.parse({ intent_key: INTENT, job_id: JOB, label: "  Siphon de sol  ", unit: "u", ...values });
}

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  answers = [];
  recorded = [];
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { supabase: {}, tenantId: TENANT, userId: MEMBER, tenantRole: "engineer" },
    project: { id: PROJECT, tenant_id: TENANT, user_id: MEMBER, name: "Affaire", reference: null, client_name: null, is_archived: false },
  } as never);
  vi.mocked(readStoredItemList).mockResolvedValue(stored(4) as never);
  vi.mocked(createServiceRoleClient).mockReturnValue({
    from: (table: string) => {
      expect(table).toBe("takeoff_list_revisions");
      const builder = { select: () => builder, eq: () => builder,
        maybeSingle: async () => ({ data: recorded.shift() ?? null, error: null }) };
      return builder;
    },
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      expect(name).toBe("create_takeoff_manual_poste");
      calls.push(args);
      return answers.shift() ?? { data: [{ item_id: args.p_item_id, answer_id: ANSWER, revision: 5, replayed: false }], error: null };
    }),
  } as never);
});

describe("createManualPosteOnPlan", () => {
  it("sends the session's member and tenant, the list read kept whole and the poste's entry, and answers the poste", async () => {
    const created = await createManualPosteOnPlan(PROJECT, request({ section_of_item_id: LAVABO }));
    expect(calls).toHaveLength(1);
    const [args] = calls;
    expect(args).toMatchObject({ p_tenant_id: TENANT, p_project_id: PROJECT, p_actor: MEMBER, p_job_id: JOB.toLowerCase(),
      p_expected_revision: 4, p_intent_key: INTENT });
    const entries = args.p_entries as Array<Record<string, unknown>>;
    expect(entries).toHaveLength(2);
    expect(entries.find((entry) => entry.item_id === LAVABO)).toEqual(lavabo);
    const added = entries.find((entry) => entry.item_id === args.p_item_id)!;
    expect(added).toMatchObject({ label: "Siphon de sol", expected_unit: "u", reference_quantity: null,
      sections: lavabo.sections, origin: { kind: "manual", addedBy: MEMBER, addedInRevision: 5 } });
    expect(created).toEqual({ item_id: args.p_item_id, answer_id: ANSWER, list_revision: 5, replayed: false });
  });

  it("files the poste under « Postes ajoutés » without a section", async () => {
    await createManualPosteOnPlan(PROJECT, request());
    const added = (calls[0].p_entries as Array<Record<string, unknown>>).find((entry) => entry.item_id === calls[0].p_item_id)!;
    expect(added.sections).not.toEqual(lavabo.sections);
  });

  it("replays a tap whose answer was lost from its intention key alone, the list already holding its poste", async () => {
    recorded = [{ revision: 5 }];
    answers = [{ data: [{ item_id: LAVABO, answer_id: ANSWER, revision: 5, replayed: true }], error: null }];
    const replayed = await createManualPosteOnPlan(PROJECT, request());
    expect(readStoredItemList).not.toHaveBeenCalled();
    expect(calls).toEqual([expect.objectContaining({ p_expected_revision: 5, p_intent_key: INTENT, p_entries: [] })]);
    expect(replayed).toMatchObject({ answer_id: ANSWER, replayed: true });
  });

  it("replays a double tap recorded between the look for its key and the list's read", async () => {
    const own = { ...lavabo, item_id: "a0000000-0000-4000-8000-000000000002", source_key: "manual:own", label: "Siphon de sol",
      origin: { kind: "manual", intentId: INTENT, addedBy: MEMBER, addedAt: "2026-12-09T08:00:00Z", addedInRevision: 5 } as never };
    const scope = { tenantId: TENANT, projectId: PROJECT };
    vi.mocked(readStoredItemList).mockResolvedValue({ ...stored(5), entries: [lavabo, own],
      revision: storedItemListRevision(scope, { revision: 5, entries: [lavabo, own], aliases: {} }) } as never);
    recorded = [null, { revision: 5 }];
    answers = [{ data: [{ item_id: own.item_id, answer_id: ANSWER, revision: 5, replayed: true }], error: null }];
    expect(await createManualPosteOnPlan(PROJECT, request())).toMatchObject({ item_id: own.item_id, replayed: true });
    expect(calls).toEqual([expect.objectContaining({ p_expected_revision: 5, p_entries: [] })]);
  });

  it("reads the list again once when another writer recorded a revision meanwhile", async () => {
    answers = [{ data: null, error: { message: "TAKEOFF_ITEM_LIST_STALE" } }];
    vi.mocked(readStoredItemList).mockResolvedValueOnce(stored(4) as never).mockResolvedValueOnce(stored(5) as never);
    await createManualPosteOnPlan(PROJECT, request());
    expect(calls.map((args) => args.p_expected_revision)).toEqual([4, 5]);
  });

  it("refuses a member who may not operate the affaire's marks before any command", async () => {
    vi.mocked(requireAffaireAccess).mockResolvedValue({
      context: { supabase: {}, tenantId: TENANT, userId: MEMBER, tenantRole: "director" },
      project: { id: PROJECT, tenant_id: TENANT, user_id: MEMBER, is_archived: false },
    } as never);
    await expect(createManualPosteOnPlan(PROJECT, request())).rejects.toMatchObject({ status: 403,
      message: "Seuls un administrateur de l’entreprise ou l’ingénieur propriétaire de l’affaire ajoutent un poste." });
    expect(calls).toHaveLength(0);
  });

  it("refuses a section gone from the list before writing anything", async () => {
    await expect(createManualPosteOnPlan(PROJECT, request({ section_of_item_id: "a0000000-0000-4000-8000-000000000009" })))
      .rejects.toMatchObject({ status: 409, message: "La section choisie n’est plus dans la liste : choisissez-en une autre." });
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["TAKEOFF_MANUAL_POSTE_NOT_PUBLISHED", 409, "L’analyse de ce plan n’a pas encore publié ses postes : attendez sa fin pour en ajouter un."],
    ["TAKEOFF_MANUAL_POSTE_PLAN_SENT", 409, "Ce plan est déjà envoyé au devis : un nouveau poste ne s’y ajoute plus."],
    ["TAKEOFF_MANUAL_POSTE_SUPERSEDED", 409, "Une lecture plus récente de ce plan existe : ajoutez le poste depuis la dernière analyse du plan."],
    ["TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND", 404, "Cette analyse n’est plus disponible sur ce plan : rechargez la page."],
    ["TAKEOFF_MANUAL_POSTE_UNIT", 422, "Un poste ajouté sur le plan se compte à la pièce ou se mesure en mètres ou en m² : choisissez une de ces unités."],
    ["TAKEOFF_ITEM_LIST_FORBIDDEN", 403, "Seuls un administrateur de l’entreprise ou l’ingénieur propriétaire de l’affaire ajoutent un poste."],
    ["TAKEOFF_ITEM_LIST_INTENT_CONFLICT", 409, "Cet ajout a déjà été enregistré avec un autre contenu : rouvrez le formulaire."],
  ])("says the database's refusal %s in French", async (code, status, message) => {
    answers = [{ data: null, error: { message: code } }];
    await expect(createManualPosteOnPlan(PROJECT, request())).rejects.toMatchObject({ status, message });
  });

  it("refuses a stale list a second time rather than reading it forever", async () => {
    answers = [{ data: null, error: { message: "TAKEOFF_ITEM_LIST_STALE" } }, { data: null, error: { message: "TAKEOFF_ITEM_LIST_STALE" } }];
    await expect(createManualPosteOnPlan(PROJECT, request())).rejects.toMatchObject({ status: 409,
      message: "La liste des postes a changé pendant l’ajout : réessayez." });
    expect(calls).toHaveLength(2);
  });
});

describe("manualPosteRequestSchema", () => {
  it("asks a designation and a unit counted in pieces, or measured in metres or m² by its tracés", () => {
    expect(manualPosteRequestSchema.safeParse({ intent_key: INTENT, job_id: JOB, label: "   ", unit: "u" }).error?.issues[0]?.message)
      .toBe("Désignation obligatoire.");
    expect(manualPosteRequestSchema.safeParse({ intent_key: INTENT, job_id: JOB, label: "Siphon", unit: "Ft" }).error?.issues[0]?.message)
      .toBe("Choisissez une unité comptée à la pièce, ou mesurée en mètres ou en m².");
    for (const unit of ["ml", "m", "m²", "M2", "cm"]) {
      expect(manualPosteRequestSchema.safeParse({ intent_key: INTENT, job_id: JOB, label: "Gaine", unit }).success).toBe(true);
    }
  });

  it("measures by tracés exactly the units the hand measures serve", () => {
    for (const unit of ["m", "ml", "cm", "mm", "km", "m²", "m2", "Ft", "ft", "u", "kg", "cm²", null]) {
      expect(isManualPosteMeasuredUnit(unit)).toBe(isHandMeasureUnit(unit));
    }
  });
});

it("reuses a saved item with the authenticated writer and exact list revision, without rebuilding the list", async () => {
  const rpc = vi.fn().mockResolvedValueOnce({ data: [{ item_id: LAVABO, answer_id: ANSWER, revision: 4, replayed: true }] })
    .mockResolvedValueOnce({ error: { message: "TAKEOFF_ITEM_LIST_STALE" } });
  vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never);
  const input = { job_id: JOB, expected_revision: 4 };
  await expect(reusePosteOnPlan(PROJECT, LAVABO, input)).resolves.toEqual({
    item_id: LAVABO, answer_id: ANSWER, list_revision: 4, replayed: true,
  });
  expect(rpc).toHaveBeenCalledWith("use_takeoff_poste_on_plan", {
    p_actor: MEMBER, p_project_id: PROJECT, p_tenant_id: TENANT, p_item_id: LAVABO, p_job_id: JOB, p_expected_revision: 4,
  });
  await expect(reusePosteOnPlan(PROJECT, LAVABO, input)).rejects.toMatchObject({ status: 409 });
  expect(readStoredItemList).not.toHaveBeenCalled();
});
