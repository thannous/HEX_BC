import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createSupabaseFake, servedRows, type FakeQuery } from "@/lib/takeoff/metre-m3.test-utils";
import { sealedMeasuringOrder } from "./item-list-seal-server";
import { isItemListSealable } from "./item-list-server";
import { proposalPlanScopeDigest } from "./dossier-item-proposal";
import { createEmptyTakeoffPreparation, takeoffPreparationSourceSchema } from "./preparation";

const input = { tenantId: "tenant", projectId: "project", payerId: "payer", perPlan: true, plans: [] };
const none = () => ({ data: [], error: null, count: 0 });

describe("the measuring order a launch request seals", () => {
  // Lot 4: the list is answered plan by plan. Until one analysis per plan is active, a request is grouped and seals the free
  // extraction, whatever the second order's activation says: a grouped manifest never carries a list.
  it("seals the free extraction while one analysis per plan is not active, reading nothing", async () => {
    const fake = createSupabaseFake({});
    await expect(sealedMeasuringOrder(fake.client as never, { ...input, perPlan: false }))
      .resolves.toEqual({ order: { kind: "free_extraction", version: 1, list: null }, items: [] });
    expect(fake.rpcCalls).toEqual([]);
  });

  it("seals the free extraction while the second order is not activated, reading nothing of the list", async () => {
    // Every table or function without a handler throws: the inactive path reads only the activation.
    const fake = createSupabaseFake({ rpc: { takeoff_item_list_order_is_active: () => ({ data: false, error: null }) } });
    await expect(sealedMeasuringOrder(fake.client as never, input))
      .resolves.toEqual({ order: { kind: "free_extraction", version: 1, list: null }, items: [] });
  });

  it("admet la méthode automatique confirmée sans créer de liste et refuse une nouvelle DPGF", async () => {
    const method = { kind: "automatic" as const, list_revision: 0 };
    const client = (document: boolean) => createSupabaseFake({
      rpc: { takeoff_item_list_order_is_active: () => ({ data: true, error: null }) },
      tables: { takeoff_list_revisions: none, dpgf_imports: none,
        affaire_intake_documents: document ? () => ({ data: [{ id: "dpgf" }], error: null }) : none },
    }).client as never;
    await expect(sealedMeasuringOrder(client(false), { ...input, method })).resolves.toMatchObject({
      order: { kind: "free_extraction", list: null }, items: [],
    });
    await expect(sealedMeasuringOrder(client(true), { ...input, method })).resolves.toEqual({ blocked: "PREPARATION_NEEDS_REVIEW" });
    await expect(sealedMeasuringOrder(client(false), { ...input, method: { ...method, list_revision: 4 } }))
      .resolves.toEqual({ blocked: "PREPARATION_NEEDS_REVIEW" });
  });

  it("suspends the admission while the affaire's DPGF is to prepare", async () => {
    const fake = createSupabaseFake({
      rpc: { takeoff_item_list_order_is_active: () => ({ data: true, error: null }) },
      tables: { takeoff_list_revisions: none, dpgf_imports: none, affaire_intake_documents: () => ({ data: [{ id: "doc" }], error: null }) },
    });
    await expect(sealedMeasuringOrder(fake.client as never, input)).resolves.toEqual({ blocked: "ITEM_LIST_TO_PREPARE" });
  });

  it("does not instantiate the default template while the first list awaits approval", async () => {
    const fake = createSupabaseFake({
      rpc: { takeoff_item_list_order_is_active: () => ({ data: true, error: null }) },
      tables: { takeoff_list_revisions: none, dpgf_imports: none, affaire_intake_documents: none, takeoff_item_template_versions: none },
    });
    await expect(sealedMeasuringOrder(fake.client as never, input)).resolves.toEqual({ blocked: "ITEM_LIST_TO_PREPARE" });
    expect(fake.rpcCalls.map(({ fn }) => fn)).toEqual(["takeoff_item_list_order_is_active"]);
  });

  it("seals an approved plan list only on the cited version and pages", async () => {
    const revision = { id: "revision-1", revision: 1, cause: "initial",
      sources: { kind: "dossier", planSetId: "set", plans: [{ id: "plan", sha256: "version-a", pages: [2, 4], allPages: false }] },
      item_count: 1, content_sha256: "a".repeat(64), created_by: "payer", created_at: "2026-11-21T00:00:00Z",
      intent_key: "k", tenant_id: "tenant", project_id: "project" };
    const entry = { item_id: "poste", revision_id: revision.id, source_key: '["dossier","cta"]', label: "Centrale de traitement d’air",
      qualifiers: {}, sections: [{ id: "technical_rooms", title: "Locaux techniques et production", order: 0 }],
      origin: { kind: "dossier", key: "cta", evidence: [{ name: "CVC.pdf", documentId: "plan", page: 2, indication: "CTA-01" }] },
      reference_quantity: null };
    const fake = createSupabaseFake({
      rpc: { takeoff_item_list_order_is_active: () => ({ data: true, error: null }) },
      tables: {
        takeoff_list_revisions: (query: FakeQuery) => servedRows([revision], query),
        takeoff_list_revision_entries: (query: FakeQuery) => servedRows([entry], query),
        takeoff_list_item_sources: none,
      },
    });
    const plan = { kind: "plan", active: true, plan_set_id: "set", document_id: "plan", content_hash: "version-a", pages: [2] } as const;
    const seal = (changes: { pages?: number[]; content_hash?: string }) => sealedMeasuringOrder(fake.client as never,
      { ...input, plans: [{ ...plan, pages: [2], ...changes }] as never });
    await expect(seal({})).resolves.toMatchObject({
      order: { kind: "item_list", version: 2, list: { revision_id: "revision-1", revision: 1, item_count: 1 } },
      items: [{ id: "poste", origin: entry.origin }],
    });
    await expect(seal({ content_hash: "version-b" })).resolves.toEqual({ blocked: "ITEM_LIST_TO_PREPARE" });
    await expect(seal({ pages: [1, 2] })).resolves.toEqual({ blocked: "ITEM_LIST_TO_PREPARE" });
    await expect(seal({ pages: [] })).resolves.toEqual({ blocked: "ITEM_LIST_TO_PREPARE" });
    // A broader preparation can offer A without offering B, but a full-plan command cannot narrow A's pages silently.
    const other = { ...plan, document_id: "other-plan", pages: [] };
    const selectable = (pages: number[]) => sealedMeasuringOrder(fake.client as never, {
      ...input, plans: [{ ...plan, pages }, other] as never, limitToApprovedPlans: true,
    });
    await expect(selectable([2, 4])).resolves.toMatchObject({ approvedPlanIds: ["plan"] });
    await expect(selectable([1, 2, 4])).resolves.toEqual({ blocked: "ITEM_LIST_TO_PREPARE" });
  });

  // The preparation's « Postes à mesurer » asks the seal's own rule, read only: the same plans, the same answer.
  it("tells the preparation whether its plans would find the list, by the seal's rule", async () => {
    const revision = { id: "revision-1", revision: 1, cause: "initial",
      sources: { kind: "dossier", planSetId: "set", plans: [{ id: "plan", sha256: "version-a", pages: [2], allPages: false }] },
      item_count: 1, content_sha256: "a".repeat(64), created_by: "payer", created_at: "2026-11-21T00:00:00Z",
      intent_key: "k", tenant_id: "tenant", project_id: "project" };
    const entry = { item_id: "poste", revision_id: revision.id, source_key: '["dossier","cta"]', label: "Centrale de traitement d’air",
      qualifiers: {}, sections: [], origin: { kind: "dossier", key: "cta", evidence: [{ name: "CVC.pdf", documentId: "plan", page: 2, indication: "CTA-01" }] },
      reference_quantity: null };
    const fake = createSupabaseFake({ tables: {
      takeoff_list_revisions: (query: FakeQuery) => servedRows([revision], query),
      takeoff_list_revision_entries: (query: FakeQuery) => servedRows([entry], query),
      takeoff_list_item_sources: none,
    } });
    const plan = { kind: "plan", active: true, plan_set_id: "set", document_id: "plan", content_hash: "version-a", pages: [2] };
    const ready = (changes: object) => isItemListSealable(fake.client as never, { ...input, plans: [{ ...plan, ...changes }] as never });
    await expect(ready({})).resolves.toBe(true);
    await expect(ready({ content_hash: "version-b" })).resolves.toBe(false);
    await expect(ready({ pages: [1, 2] })).resolves.toBe(false);

    const toPrepare = createSupabaseFake({ tables: { takeoff_list_revisions: none, dpgf_imports: none,
      affaire_intake_documents: () => ({ data: [{ id: "doc" }], error: null }) } });
    await expect(isItemListSealable(toPrepare.client as never, input)).resolves.toBe(false);
  });

  it("autorise la relecture partielle mais exige une nouvelle liste si le contour, la consigne ou le rôle change", async () => {
    const { scope } = createEmptyTakeoffPreparation();
    const hash = "a".repeat(64);
    const plan = takeoffPreparationSourceSchema.parse({ document_id: "plan", document_name: "Atelier.pdf",
      kind: "plan", source_version: "v1", revision: null, pages: [1, 2], plan_scope: "zone",
      active: true, confirmed: true, plan_set_id: "set", content_hash: hash });
    scope.plan_areas = [1, 2].map(page => ({
      page, id: "c540bbf4-7037-411b-870c-33fe9c06a30" + page, label: "Atelier", document_id: "plan",
      source_sha256: hash, mode: "include", outline: [{ x: .1, y: .1 }, { x: .7, y: .1 }, { x: .7, y: .9 }],
    }));
    const digest = proposalPlanScopeDigest(scope, plan);
    const revision = { id: "revision-1", revision: 1, cause: "initial",
      sources: { kind: "dossier", planSetId: "set", plans: [{ id: "plan", sha256: hash, pages: [1, 2], allPages: true, scopeDigest: digest }] },
      item_count: 1, content_sha256: "a".repeat(64), created_by: "payer", created_at: "2026-11-21T00:00:00Z",
      intent_key: "k", tenant_id: "tenant", project_id: "project" };
    const entry = { item_id: "poste", revision_id: revision.id, source_key: '["dossier","cta"]', label: "Centrale de traitement d’air",
      qualifiers: {}, sections: [], origin: { kind: "dossier", key: "cta", evidence: [{ name: "Atelier.pdf", documentId: "plan", page: 1, indication: "CTA-01" }] },
      reference_quantity: null };
    const fake = createSupabaseFake({
      rpc: { takeoff_item_list_order_is_active: () => ({ data: true, error: null }) },
      tables: {
        takeoff_list_revisions: (query: FakeQuery) => servedRows([revision], query),
        takeoff_list_revision_entries: (query: FakeQuery) => servedRows([entry], query),
        takeoff_list_item_sources: none,
      },
    });
    const seal = () => sealedMeasuringOrder(fake.client as never, { ...input, scope, plans: [{ ...plan, pages: [1] }] });
    scope.confirmed = true;
    await expect(seal()).resolves.toMatchObject({ order: { kind: "item_list" } });
    plan.plan_scope = "reference";
    await expect(seal()).resolves.toEqual({ blocked: "ITEM_LIST_TO_PREPARE" });
    plan.plan_scope = "zone";
    scope.instruction = { text: "Atelier uniquement", mode: "areas" };
    await expect(seal()).resolves.toEqual({ blocked: "ITEM_LIST_TO_PREPARE" });
    delete scope.instruction;
    scope.plan_areas[0].outline[0].x = .2;
    await expect(seal()).resolves.toEqual({ blocked: "ITEM_LIST_TO_PREPARE" });
    await expect(isItemListSealable(fake.client as never, { ...input, plans: [plan],
      scopeDigests: new Map([["plan", proposalPlanScopeDigest(scope, plan)]]) })).resolves.toBe(false);
  });

  // A preparation not launched yet holds no hash of its plans: the readiness compares the hashes its launch would seal,
  // and the launch, sealing them, finds the same list.
  it("answers for a preparation not hashed yet as its launch's seal answers, reading hashes only for a list from the plans", async () => {
    const revision = { id: "revision-1", revision: 1, cause: "initial",
      sources: { kind: "dossier", planSetId: "set", plans: [{ id: "plan", sha256: "version-a", pages: [2], allPages: false }] },
      item_count: 1, content_sha256: "a".repeat(64), created_by: "payer", created_at: "2026-11-21T00:00:00Z",
      intent_key: "k", tenant_id: "tenant", project_id: "project" };
    const entry = { item_id: "poste", revision_id: revision.id, source_key: '["dossier","cta"]', label: "Centrale de traitement d’air",
      qualifiers: {}, sections: [], origin: { kind: "dossier", key: "cta", evidence: [{ name: "CVC.pdf", documentId: "plan", page: 2, indication: "CTA-01" }] },
      reference_quantity: null };
    const fake = createSupabaseFake({
      rpc: { takeoff_item_list_order_is_active: () => ({ data: true, error: null }) },
      tables: {
        takeoff_list_revisions: (query: FakeQuery) => servedRows([revision], query),
        takeoff_list_revision_entries: (query: FakeQuery) => servedRows([entry], query),
        takeoff_list_item_sources: none,
      },
    });
    const unhashed = { kind: "plan", active: true, plan_set_id: "set", document_id: "plan", content_hash: null, pages: [2] };
    const sealedBytes = (hash: string) => vi.fn(async (plans: readonly object[]) => plans.map((plan) => ({ ...plan, content_hash: hash })));
    const readyFor = (hashPlans?: ReturnType<typeof sealedBytes>) => isItemListSealable(fake.client as never,
      { ...input, plans: [unhashed] as never, ...(hashPlans && { hashPlans: hashPlans as never }) });

    const sameBytes = sealedBytes("version-a");
    await expect(readyFor(sameBytes)).resolves.toBe(true);
    expect(sameBytes).toHaveBeenCalledOnce();
    // The launch seals the same plans with the hashes of their bytes: the same list.
    await expect(sealedMeasuringOrder(fake.client as never, { ...input, plans: [{ ...unhashed, content_hash: "version-a" }] as never }))
      .resolves.toMatchObject({ order: { kind: "item_list", list: { revision_id: "revision-1" } } });
    // Other bytes than the list was proposed from: no list, here as at the launch.
    await expect(readyFor(sealedBytes("version-b"))).resolves.toBe(false);
    await expect(sealedMeasuringOrder(fake.client as never, { ...input, plans: [{ ...unhashed, content_hash: "version-b" }] as never }))
      .resolves.toEqual({ blocked: "ITEM_LIST_TO_PREPARE" });
    // Left without the hashes its launch would seal, the plan matches no list: hence the readiness reads them.
    await expect(readyFor()).resolves.toBe(false);

    // A plan that holds its hash is not read again, nor any plan of a list that does not come from the plans.
    const hashedRead = sealedBytes("version-a");
    await expect(isItemListSealable(fake.client as never, { ...input, plans: [{ ...unhashed, content_hash: "version-a" }] as never,
      hashPlans: hashedRead as never })).resolves.toBe(true);
    expect(hashedRead).not.toHaveBeenCalled();
    const toPrepare = createSupabaseFake({ tables: { takeoff_list_revisions: none, dpgf_imports: none,
      affaire_intake_documents: () => ({ data: [{ id: "doc" }], error: null }) } });
    const dpgfRead = sealedBytes("version-a");
    await expect(isItemListSealable(toPrepare.client as never, { ...input, plans: [unhashed] as never, hashPlans: dpgfRead as never }))
      .resolves.toBe(false);
    expect(dpgfRead).not.toHaveBeenCalled();
  });

  // Fix round, point 9: a revision with no item (a DPGF of structural rows only) asks nothing: the free extraction.
  it("seals the free extraction for a list without any item", async () => {
    const empty = { id: "revision-0", revision: 1, cause: "initial", sources: {}, item_count: 0, content_sha256: "b".repeat(64),
      created_by: "payer", created_at: "2026-11-21T00:00:00Z", intent_key: "k", tenant_id: "tenant", project_id: "project" };
    const fake = createSupabaseFake({
      rpc: { takeoff_item_list_order_is_active: () => ({ data: true, error: null }) },
      tables: {
        dpgf_imports: none, affaire_intake_documents: none, takeoff_item_template_versions: none,
        takeoff_list_revisions: (query: FakeQuery) => servedRows([empty], query),
        takeoff_list_revision_entries: none, takeoff_list_item_sources: none,
      },
    });
    await expect(sealedMeasuringOrder(fake.client as never, input)).resolves.toEqual({
      order: { kind: "free_extraction", version: 1, list: null }, items: [] });
  });
});
