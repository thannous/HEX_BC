import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createSupabaseFake, servedRows, type FakeQuery } from "@/lib/takeoff/metre-m3.test-utils";
import { sealedMeasuringOrder } from "./item-list-seal-server";
import { isItemListSealable } from "./item-list-server";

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
