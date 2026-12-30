// @vitest-environment jsdom
// Isolated: the real document, controller, payloads and price resolver, with a stored line in place of the database, show
// what each save sends and what the undo gives back. The same sequences run through the SQL writer in
// supabase/tests/database/estimate-line-supply-family.test.sql.
import { act, renderHook } from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({ batch: vi.fn(), reorder: vi.fn() }));
vi.mock("@/lib/estimates/batch-operations-client", () => ({ batchEstimateOperations: client.batch }));
vi.mock("@/lib/estimates/items-client", async (original) => ({
  ...await original<typeof import("@/lib/estimates/items-client")>(), reorderEstimateItems: client.reorder,
}));

import { useEstimateEditorItemsController, type EstimateEditorItemPatch } from "@/hooks/useEstimateEditorItemsController";
import type { EstimateEditorHistoryCommand } from "@/hooks/useEstimateEditorHistoryController";
import type { EstimateBatchOperationResult } from "@/lib/estimates/batch-contracts";
import { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import type { EditorEstimateItem } from "@/lib/estimates/editor-items";
import { readFoPriceOrigin, selectedFoPriceOrigin, siteFoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import { createFoPriceResolver } from "@/lib/estimates/fo-price-origin-server";
import { projectUnifiedKfo, storedSupplyUpdates, withBufferedFoProvision, withRederivedFoProvision } from "@/lib/estimates/fo-provision";
import { buildEstimateV3ItemUpdatePayload } from "@/lib/estimates/v3-editor";
import { ESTIMATE_V3_EDITOR_WRITER } from "@/lib/estimates/v3-editor-writer";
import type { Database } from "@/types/database";

const id = (n: number) => `5a600000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const DECLARED = id(11), BY_HAND = id(13);
/** `CARRIED` declares a family and its reference price includes the transport; `PLAIN` names no family. */
const CARRIED = id(21), PLAIN = id(23);
const families = [{ id: DECLARED, code: "sf-declared", name: "Famille déclarée" }, { id: BY_HAND, code: "sf-line", name: "Famille ligne" }];
const articles = [
  { id: CARRIED, supply_type_id: DECLARED, product_type: null, reference_transport_mode: "included" },
  { id: PLAIN, supply_type_id: null, product_type: "Pièce sans famille", reference_transport_mode: "excluded" },
];
const provisions = new Map([
  [DECLARED, { value: 1.2, transportIncluded: 1.08, transportSensitive: false, unified: true }],
  [BY_HAND, { value: 1.4, transportIncluded: 1.26, transportSensitive: false, unified: true }],
]);
const tables: Record<string, { id: string }[]> = { supply_types: families, products: articles, supplier_pricebook: [], estimate_items: [] };
const catalogue = { from: (table: string) => {
  let rows = tables[table];
  const query = {
    select: () => query, eq: () => query, order: () => query, range: () => query,
    in: (column: string, ids: string[]) => { if (column === "id") rows = rows.filter((row) => ids.includes(row.id)); return query; },
    then: (done: (answer: unknown) => unknown) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(done),
  };
  return query;
} } as unknown as SupabaseClient<Database>;

const VERSION = id(4), TENANT = id(9);
const revision = (n: number) => `2026-12-24T10:00:00.${String(n).padStart(6, "0")}Z`;
const reference = (article: string, transport: "included" | "excluded") =>
  selectedFoPriceOrigin({ price_source: "reference", product_id: article, transport_mode: transport });
const supply = (line: EditorEstimateItem | undefined) => line && {
  family: line.supply_type_id, k_fo: line.k_fo, manual: line.k_fo_manual, price: line.unit_price_ht_cents,
  article: line.product_id, origin: line.fo_price_origin,
};

function open(overrides: Partial<EditorEstimateItem>) {
  let saved = 0;
  let stored: EditorEstimateItem | undefined = {
    id: id(6), tenant_id: TENANT, version_id: VERSION, parent_id: null, item_type: "line", line_nature: "supply_only", position: 1,
    title: "Ligne", description: null, aid: null, quantity: 10, unit_price_ht_cents: 10_000, tax_rate_bp: 2000, k_fo_manual: false,
    fo_provision: 1, h_mo: null, h_mo_majoration: 1, k_mo: 1, unit_code: "u", pricing_status: "priced", selected_supplier_price_id: null,
    labor_role_id: null, category_id: null, source_provider: "manual", source_metadata: {}, status_reason: null,
    was_not_priced: false, offer_choice: null, imposed_pu_ht_cents: null, updated_at: revision(0), ...overrides,
  } as unknown as EditorEstimateItem;
  const document = new EstimateEditorDocument({ actorId: id(1), tenantId: TENANT, versionId: VERSION });
  document.setConfirmedVersion({ id: VERSION, tenant_id: TENANT, updated_at: revision(0), calc_engine_version: 3,
    estimate_projects: null } as unknown as Parameters<typeof document.setConfirmedVersion>[0]);
  document.acceptItems([stored], (source, merged) => withBufferedFoProvision(source, merged, provisions, true));
  const items = () => document.getSnapshot().items;
  const history: EstimateEditorHistoryCommand[] = [];

  async function write(data: Record<string, unknown>, previous?: EditorEstimateItem) {
    const resolve = createFoPriceResolver(catalogue, TENANT);
    const next = await resolve({ ...previous, ...data } as EditorEstimateItem, previous, data.fo_price_origin === null);
    stored = { ...next, ...projectUnifiedKfo(next, provisions, previous) } as EditorEstimateItem;
    return stored;
  }
  client.batch.mockImplementation(async (_version: string, _updatedAt: string, [operation]: [{ op: string; data: Record<string, unknown> }]) => {
    const versionToken = { id: VERSION, updated_at: revision(++saved) };
    let data: unknown;
    if (operation.op === "delete") { stored = undefined; data = { deleted_id: id(6), deleted_ids: [id(6)] }; }
    else data = { item: await write({ ...operation.data, id: id(60 + saved), tenant_id: TENANT, version_id: VERSION, updated_at: revision(saved) }) };
    return { committed: true, versionToken, receipt: { operationKey: id(80 + saved) }, results: [{ index: 0, op: operation.op, status: "ok", data }] };
  });

  client.reorder.mockImplementation(async () => ({ versionToken: { id: VERSION, updated_at: revision(++saved) } }));

  const hook = renderHook(() => useEstimateEditorItemsController({
    document, version: { id: VERSION, tenant_id: TENANT }, settings: null, isLaborSplitEnabled: false, isMutationBlocked: false,
    mutationBlockedMessage: "", getItemsSnapshot: items, getVersionSnapshot: () => document.getSnapshot().version,
    setItems: document.setDraftItems, setTotalsOutOfSync: vi.fn(), reportError: (message) => { if (message) throw new Error(message); },
    resolveErrorMessage: (message) => message, applyVersionToken: vi.fn(),
    normalizePatchedItem: (item) => withRederivedFoProvision(items().find((row) => row.id === item.id), item, provisions),
    enqueueItemUpdate: (line, payload, keep) => { document.enqueueItem(line, payload, keep); },
    pushHistoryCommand: (command) => { history.push(command); }, reloadItems: vi.fn(),
    buildItemUpdatePayload: buildEstimateV3ItemUpdatePayload, v3Writer: ESTIMATE_V3_EDITOR_WRITER,
  }));
  return {
    document, history,
    shown: () => supply(items()[0]),
    stored: () => supply(stored),
    patch: (patch: EstimateEditorItemPatch) => act(async () => { await hook.result.current.actions.patchItem(items()[0].id, patch, { persist: true }); }),
    remove: () => act(async () => { await hook.result.current.actions.deleteItem(items()[0].id); }),
    undo: (index = history.length - 1) => act(async () => { await history[index].undo(); }),
    redo: (index = history.length - 1) => act(async () => { await history[index].redo(); }),
    /** One autosave: what it sent. */
    save: async () => {
      const capture = document.captureSave();
      const sent = { ...capture.entries[0]?.updates } as Record<string, unknown>;
      const row = await write(sent, stored);
      const results = [{ index: 0, op: "update", status: "ok", data: { item: row } }] as unknown as EstimateBatchOperationResult[];
      act(() => document.transaction(() => {
        document.acceptSave(capture, revision(++saved));
        document.acknowledgeItems(storedSupplyUpdates(document.getSnapshot().confirmedItems, results));
      }));
      return sent;
    },
  };
}

beforeEach(() => { client.batch.mockReset(); });

const lines: Array<[string, Partial<EditorEstimateItem>]> = [
  ["a family set by hand", { supply_type_id: BY_HAND, k_fo: 1.26 }],
  ["no family", { supply_type_id: null, k_fo: 1.02 }],
  ["a manual K FO", { supply_type_id: BY_HAND, k_fo: 1.1, k_fo_manual: true }],
];

describe("undo of an article chosen on an engine 3 line", () => {
  it.each(lines)("gives back the line from before and the choice again, with %s", async (_label, line) => {
    const editor = open({ product_id: CARRIED, fo_price_origin: reference(CARRIED, "included"), ...line });
    const before = editor.stored();
    await editor.patch({ product_id: PLAIN, unit_price_ht_cents: 9_000, fo_price_origin: reference(PLAIN, "excluded") });
    await editor.save();
    const chosen = editor.stored();
    expect(chosen).toMatchObject({ family: line.supply_type_id, article: PLAIN, price: 9_000,
      k_fo: line.k_fo_manual ? 1.1 : line.supply_type_id ? 1.4 : 1.02 });
    for (let round = 0; round < 2; round += 1) {
      await editor.undo();
      // The family is already the stored one: only the origin tells the writer that this is the line from before.
      expect(await editor.save()).not.toHaveProperty("supply_type_id");
      expect(editor.stored()).toEqual(before);
      expect(editor.shown()).toEqual(before);
      await editor.redo();
      await editor.save();
      expect(editor.stored()).toEqual(chosen);
      expect(editor.shown()).toEqual(chosen);
    }
  });

  it("gives back a family that the choice had replaced", async () => {
    const editor = open({ product_id: PLAIN, supply_type_id: BY_HAND, k_fo: 1.4, fo_price_origin: reference(PLAIN, "excluded") });
    const before = editor.stored();
    await editor.patch({ product_id: CARRIED, supply_type_id: DECLARED, fo_price_origin: reference(CARRIED, "included") });
    await editor.save();
    expect(editor.stored()).toMatchObject({ family: DECLARED, k_fo: 1.08 });
    await editor.undo();
    await editor.save();
    expect(editor.stored()).toEqual(before);
    expect(editor.shown()).toEqual(before);
    await editor.redo();
    await editor.save();
    expect(editor.shown()).toMatchObject({ family: DECLARED, k_fo: 1.08 });
  });

  it("gives back a price typed by hand, two undos in one save included", async () => {
    const editor = open({ product_id: CARRIED, supply_type_id: BY_HAND, k_fo: 1.4, fo_price_origin: null });
    const before = editor.stored();
    await editor.patch({ product_id: PLAIN, unit_price_ht_cents: 9_000, fo_price_origin: reference(PLAIN, "excluded") });
    await editor.save();
    await editor.patch({ unit_price_ht_cents: 9_500 });
    await editor.save();
    expect(editor.stored()).toMatchObject({ article: PLAIN, price: 9_500, origin: null });
    await editor.undo(1);
    await editor.undo(0);
    expect(await editor.save()).toMatchObject({ product_id: CARRIED, fo_price_origin: null });
    expect(editor.stored()).toEqual(before);
    expect(editor.shown()).toEqual(before);
    // Nothing is left to send.
    expect(await editor.save()).toEqual({});
  });
});

describe("undo of an article detached from an engine 3 line with a site cost", () => {
  const site = siteFoPriceOrigin({ supplier: "Négoce Fictif", offerReference: "OF-12", offerDate: "2026-12-01", transportIncluded: false });
  // Only the selection token may differ: the site cost is named again when its article comes back.
  const known = (line: ReturnType<typeof supply>) => {
    const origin = readFoPriceOrigin(line?.origin);
    return line && { ...line, origin: origin && { ...origin, selection_id: null, source_id: null } };
  };
  const withSite = (line: Partial<EditorEstimateItem>) => open({ product_id: CARRIED, unit_price_ht_cents: 6_600, fo_price_origin: site, ...line });

  it.each([["a family set by hand", { supply_type_id: BY_HAND, k_fo: 1.4 }], lines[1], lines[2]])(
    "gives back the article, the price, the family and the source, with %s", async (_label, line) => {
      const editor = withSite(line);
      const before = known(editor.stored());
      await editor.patch({ product_id: null });
      expect(await editor.save()).toEqual({ product_id: null });
      const detached = known(editor.stored());
      expect(detached).toEqual({ ...before, article: null });
      for (let round = 0; round < 2; round += 1) {
        await editor.undo();
        await editor.save();
        expect(known(editor.stored())).toEqual(before);
        expect(editor.shown()).toEqual(editor.stored());
        expect(await editor.save()).toEqual({});
        await editor.redo();
        await editor.save();
        expect(known(editor.stored())).toEqual(detached);
        expect(editor.shown()).toEqual(editor.stored());
      }
    });

  it("sends nothing when the undo comes before the save", async () => {
    const editor = withSite({ supply_type_id: BY_HAND, k_fo: 1.4 });
    const before = editor.stored();
    await editor.patch({ product_id: null });
    await editor.undo();
    expect(await editor.save()).toEqual({});
    expect(editor.shown()).toEqual(before);
  });

  it("names the site cost again when the save of a choice, undone meanwhile, is refused", async () => {
    const editor = withSite({ supply_type_id: BY_HAND, k_fo: 1.4 });
    const before = known(editor.stored());
    await editor.patch({ product_id: null });
    await editor.save();
    // Same price and family as the site cost: the article and the origin are all that changes.
    await editor.patch({ product_id: PLAIN, fo_price_origin: reference(PLAIN, "excluded") });
    const refused = editor.document.captureSave();
    await editor.undo(1);
    await editor.undo(0);
    act(() => { editor.document.rejectSave(refused); });
    await editor.save();
    expect(known(editor.stored())).toEqual(before);
    expect(editor.shown()).toEqual(editor.stored());
  });

  // The coefficient of the family has changed since the line was saved at 1.3: a write of its origin alone would move its price.
  it("sends nothing of the site cost once the save of the detach, undone meanwhile, is refused", async () => {
    const editor = withSite({ supply_type_id: BY_HAND, k_fo: 1.3 });
    const before = editor.stored();
    await editor.patch({ product_id: null });
    const refused = editor.document.captureSave();
    await editor.undo();
    act(() => { editor.document.rejectSave(refused); });
    expect(await editor.save()).toEqual({});
    expect(editor.stored()).toEqual(before);
    expect(editor.shown()).toEqual(before);
  });

  it.each(["redo", "a new detach"])("sends nothing of the site cost when the article is detached again by %s", async (by) => {
    const editor = withSite({ supply_type_id: BY_HAND, k_fo: 1.3 });
    await editor.patch({ product_id: null });
    await editor.save();
    const detached = editor.stored();
    await editor.undo();
    if (by === "redo") await editor.redo();
    else await editor.patch({ product_id: null });
    expect(await editor.save()).toEqual({});
    await editor.patch({ title: "Autre titre" });
    expect(await editor.save()).toEqual({ title: "Autre titre" });
    expect(editor.stored()).toEqual(detached);
    expect(editor.shown()).toEqual(detached);
  });

  it.each([["price", { unit_price_ht_cents: 7_000 }], ["family", { supply_type_id: DECLARED }]])(
    "keeps the site cost named with a changed %s", async (_label, change) => {
      const editor = withSite({ supply_type_id: BY_HAND, k_fo: 1.4 });
      await editor.patch({ ...change, fo_price_origin: siteFoPriceOrigin({ supplier: "Négoce Fictif", offerReference: "OF-12",
        offerDate: "2026-12-01", transportIncluded: false }) });
      expect(await editor.save()).toMatchObject({ ...change, fo_price_origin: { kind: "site" } });
      expect(known(editor.stored())?.origin).toMatchObject({ kind: "site", site: { supplier: "Négoce Fictif" } });
      expect(editor.shown()).toEqual(editor.stored());
    });

  it("lets a new article replace the site cost, the same article included", async () => {
    const editor = withSite({ supply_type_id: BY_HAND, k_fo: 1.4 });
    await editor.patch({ product_id: null });
    await editor.save();
    await editor.patch({ product_id: CARRIED, supply_type_id: DECLARED, unit_price_ht_cents: 10_000, fo_price_origin: reference(CARRIED, "included") });
    await editor.save();
    expect(editor.stored()).toMatchObject({ family: DECLARED, k_fo: 1.08, price: 10_000, origin: { kind: "reference", source_id: CARRIED } });
    await editor.undo();
    await editor.save();
    expect(editor.stored()).toMatchObject({ family: BY_HAND, k_fo: 1.4, price: 6_600, article: null, origin: site });
  });
});

describe("undo of the deletion of an engine 3 line", () => {
  it.each(lines)("creates the same line again, with %s", async (_label, line) => {
    const editor = open({ product_id: CARRIED, fo_price_origin: reference(CARRIED, "included"),
      source_provider: "assembly_library", ...line });
    const before = editor.stored();
    await editor.remove();
    expect(editor.stored()).toBeUndefined();
    await editor.undo();
    expect(editor.stored()).toEqual(before);
    expect(editor.shown()).toEqual(before);
    await editor.redo();
    expect(editor.shown()).toBeUndefined();
    await editor.undo();
    expect(editor.stored()).toEqual(before);
  });
});
