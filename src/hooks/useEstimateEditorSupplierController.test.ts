// @vitest-environment jsdom

import { act,cleanup,renderHook,waitFor } from "@testing-library/react";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

const clientMocks = vi.hoisted(() => ({
  bulkUpdateEstimateItems: vi.fn(),
  batchEstimateOperations: vi.fn(),
}));

vi.mock("@/lib/estimates/items-client", () => ({
  bulkUpdateEstimateItems: clientMocks.bulkUpdateEstimateItems,
}));

vi.mock("@/lib/estimates/batch-operations-client", () => ({
  batchEstimateOperations: clientMocks.batchEstimateOperations,
}));

import { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";

import {
normalizeSupplierPreselectionReview,
useEstimateEditorSupplierController,
} from "@/hooks/useEstimateEditorSupplierController";
import { withBufferedFoProvision, withRederivedFoProvision } from "@/lib/estimates/fo-provision";
import { buildEstimateV3ItemUpdatePayload } from "@/lib/estimates/v3-editor";
import type {
EditorEstimateItem,
EstimateItem,
EstimateVersionRow,
EstimateVersionTotalsPatch,
} from "@/lib/estimates/editor-items";

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve;
    reject = innerReject;
  });
  return { promise, reject, resolve };
}

function createVersion(id = "version-1", updatedAt = "token-initial") {
  return { id, updated_at: updatedAt } as EstimateVersionRow;
}

function createLine(overrides: Partial<EstimateItem> = {}): EstimateItem {
  return {
    id: "line-1",
    version_id: "version-1",
    parent_id: null,
    item_type: "line",
    position: 1,
    title: "Ligne",
    description: "U",
    quantity: 1,
    unit_price_ht_cents: 1000,
    tax_rate_bp: 2000,
    k_fo: 1,
    h_mo: 0,
    h_mo_majoration: 1,
    k_mo: 1,
    pu_ht_cents: 1000,
    selected_supplier_price_id: null,
    line_total_ht_cents: 1000,
    line_tax_cents: 200,
    line_total_ttc_cents: 1200,
    ...overrides,
  } as EstimateItem;
}

function createReviewPayload(itemId = "line-1") {
  const alternative = {
    kind: "best_price",
    supplier_price_id: "price-1",
    supplier_id: "supplier-1",
    supplier_name: "Supplier",
    adjusted_unit_price_cents: 750,
    supplier_reference: "REF",
    catalogue_url: null,
    updated_at: "2026-07-15T10:00:00.000Z",
    is_stale: false,
    product_designation: "Produit",
    is_selected: false,
  };
  return {
    data: {
      bulk_preselection: {
        summary: { total_items: 1, proposed_items: 1 },
        proposals: [
          {
            item_id: itemId,
            item_title: "Ligne",
            current_alternative: null,
            proposed_alternative: alternative,
            patch: {
              unit_price_ht_cents: 750,
              selected_supplier_price_id: "price-1",
              description: "NE DOIT PAS ETRE APPLIQUEE",
            },
            reason: "single_clear_option",
            explanation: "Meilleur prix",
          },
        ],
        exceptions: [],
      },
    },
  };
}

function response(payload: unknown, ok = true) {
  return {
    ok,
    json: vi.fn().mockResolvedValue(payload),
  } as unknown as Response;
}

function createHarness(input?: {
  document?: EstimateEditorDocument;
  routeVersionId?: string;
  items?: EditorEstimateItem[];
  isMutationBlocked?: boolean;
  normalizeLine?: (item: EditorEstimateItem) => EditorEstimateItem;
}) {
  let items = input?.items ?? [createLine()];
  let version = createVersion(input?.routeVersionId ?? "version-1");
  const setItems = vi.fn(
    (
      update:
        | EditorEstimateItem[]
        | ((previous: EditorEstimateItem[]) => EditorEstimateItem[])
    ) => {
      if (input?.document) input.document.setDraftItems(update);
      else items = typeof update === "function" ? update(items) : update;
    }
  );
  const normalizeLine = vi.fn(input?.normalizeLine ?? ((item: EditorEstimateItem) => ({
    ...item,
    pu_ht_cents: item.unit_price_ht_cents,
    line_total_ht_cents: item.unit_price_ht_cents,
  })));
  const applyVersionToken = vi.fn((updatedAt: string) => {
    version = { ...version, updated_at: updatedAt };
  });
  const ensureGroupedActionCanProceed = vi.fn().mockResolvedValue(true);
  const handleVersionConflict = vi.fn().mockReturnValue(false);
  const setTotalsOutOfSync = vi.fn();
  const reportError = vi.fn();
  const computeVersionTotalsPatch = vi.fn((): EstimateVersionTotalsPatch | undefined => ({
    total_ht_cents: 750,
    total_tax_cents: 150,
    total_ttc_cents: 900,
  }));

  const rendered = renderHook(
    ({ routeVersionId }: { routeVersionId: string }) =>
      useEstimateEditorSupplierController({
        document: input?.document,
        routeVersionId,
        items: input?.document?.getSnapshot().items ?? items,
        isMutationBlocked: input?.isMutationBlocked ?? false,
        mutationBlockedMessage: "Mutation interdite.",
        getItemsSnapshot: () => input?.document?.getSnapshot().items ?? items,
        getVersionSnapshot: () => input?.document?.getSnapshot().version ?? version,
        normalizeLine,
        setItems,
        setTotalsOutOfSync,
        reportError,
        resolveErrorMessage: (message) => `public:${message}`,
        computeVersionTotalsPatch,
        applyVersionToken,
        markItemsSynced: vi.fn(),
        ensureGroupedActionCanProceed,
        handleVersionConflict,
      }),
    { initialProps: { routeVersionId: input?.routeVersionId ?? "version-1" } }
  );

  return {
    ...rendered,
    applyVersionToken,
    computeVersionTotalsPatch,
    ensureGroupedActionCanProceed,
    getItems: () => input?.document?.getSnapshot().items ?? items,
    handleVersionConflict,
    normalizeLine,
    reportError,
    setItems,
    setTotalsOutOfSync,
    setVersion: (next: EstimateVersionRow) => {
      version = next;
    },
  };
}

async function openWithPayload(
  harness: ReturnType<typeof createHarness>,
  payload = createReviewPayload()
) {
  vi.mocked(fetch).mockResolvedValueOnce(response(payload));
  await act(async () => {
    await harness.result.current.actions.open();
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  clientMocks.bulkUpdateEstimateItems.mockReset().mockResolvedValue({
    updatedCount: 1,
    versionToken: { id: "version-1", updated_at: "token-next" },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("normalizeSupplierPreselectionReview", () => {
  it("keeps only the strict supplier patch and rejects malformed proposals", () => {
    const review = normalizeSupplierPreselectionReview(createReviewPayload());
    expect(review.proposals).toHaveLength(1);
    expect(review.proposals[0]?.patch).toEqual({
      unit_price_ht_cents: 750,
      selected_supplier_price_id: "price-1",
    });
    expect(normalizeSupplierPreselectionReview({}).proposals).toEqual([]);
  });
});

describe("useEstimateEditorSupplierController", () => {
  it("lets the autosave barrier stop the apply before any optimistic write", async () => {
    const harness = createHarness();
    await openWithPayload(harness);
    harness.ensureGroupedActionCanProceed.mockResolvedValue(false);
    harness.setItems.mockClear();

    await act(async () => {
      await harness.result.current.actions.apply();
    });

    expect(harness.ensureGroupedActionCanProceed).toHaveBeenCalledTimes(1);
    expect(harness.setItems).not.toHaveBeenCalled();
    expect(clientMocks.bulkUpdateEstimateItems).not.toHaveBeenCalled();
  });

  it("rolls back a same-route failure and delegates conflicts", async () => {
    const original = createLine();
    const conflict = new Error("conflict");
    clientMocks.bulkUpdateEstimateItems.mockRejectedValueOnce(conflict);
    const harness = createHarness({ items: [original] });
    harness.handleVersionConflict.mockReturnValue(true);
    await openWithPayload(harness);

    await act(async () => {
      await harness.result.current.actions.apply();
    });

    expect(harness.handleVersionConflict).toHaveBeenCalledWith(conflict, {
      persistDraft: true,
    });
    expect(harness.getItems()).toEqual([original]);
    expect(harness.result.current.state.isOpen).toBe(false);
  });

  it("does not apply an old token or rollback onto a new route", async () => {
    const deferred = createDeferred<{
      updatedCount: number;
      versionToken: { id: string; updated_at: string };
    }>();
    clientMocks.bulkUpdateEstimateItems.mockReturnValueOnce(deferred.promise);
    const harness = createHarness();
    await openWithPayload(harness);

    let applying!: Promise<void>;
    act(() => {
      applying = harness.result.current.actions.apply();
    });
    await waitFor(() => {
      expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1);
    });
    harness.setVersion(createVersion("version-2"));
    harness.rerender({ routeVersionId: "version-2" });
    expect(harness.result.current.state).toMatchObject({
      isOpen: false,
      isApplying: false,
      selectedItemIds: [],
    });

    await openWithPayload(harness, createReviewPayload("line-2"));
    expect(harness.result.current.state).toMatchObject({
      isOpen: true,
      selectedItemIds: ["line-2"],
    });
    harness.applyVersionToken.mockClear();
    harness.setItems.mockClear();
    await act(async () => {
      deferred.resolve({
        updatedCount: 1,
        versionToken: { id: "version-1", updated_at: "late-token" },
      });
      await applying;
    });

    expect(harness.applyVersionToken).not.toHaveBeenCalled();
    expect(harness.setItems).not.toHaveBeenCalled();
    expect(harness.result.current.state).toMatchObject({
      isOpen: true,
      isApplying: false,
      selectedItemIds: ["line-2"],
    });
    expect(harness.result.current.state.review.proposals[0]?.item_id).toBe(
      "line-2"
    );
  });
});


it("preserves a newer confirmed supplier choice when an earlier successful receipt arrives", async () => {
  const document = new EstimateEditorDocument({ actorId: "actor-1", tenantId: "tenant-1", versionId: "version-1" });
  document.setConfirmedVersion({ ...createVersion("version-1", "2026-10-28T10:00:00.123456Z"),
    tenant_id: "tenant-1", calc_engine_version: 1, estimate_projects: null });
  document.acceptItems([createLine()]);
  const harness = createHarness({ document });
  await openWithPayload(harness);
  const request = createDeferred<{ updatedCount: number; versionToken: { id: string; updated_at: string } }>();
  clientMocks.bulkUpdateEstimateItems.mockReturnValueOnce(request.promise);
  let completion!: Promise<void>;
  act(() => { completion = harness.result.current.actions.apply(); });
  await waitFor(() => expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1));
  act(() => document.transaction(() => {
    document.setConfirmedVersion((version) => version && { ...version, updated_at: "2026-10-28T10:00:00.123458Z" });
    document.acceptItems([createLine({ unit_price_ht_cents: 900, selected_supplier_price_id: "price-newer" })]);
  }));
  await act(async () => {
    request.resolve({ updatedCount: 1, versionToken: { id: "version-1", updated_at: "2026-10-28T10:00:00.123457Z" } });
    await completion;
  });
  expect(document.getSnapshot().items[0]).toMatchObject({ unit_price_ht_cents: 900, selected_supplier_price_id: "price-newer" });
  expect(document.getSnapshot().version?.updated_at).toBe("2026-10-28T10:00:00.123458Z");
  expect(harness.result.current.state.isOpen).toBe(true);
  expect(harness.setTotalsOutOfSync).not.toHaveBeenCalledWith(false);
  expect(harness.applyVersionToken).not.toHaveBeenCalled();
});

it.each([["was the one now stored", 1.08], ["was another one", 1.26]])(
  "shows the stored supply of a line that had a catalogue origin, and does not write the preview back, when its K FO %s", async (_label, k_fo) => {
  const [offer, article, declared, byHand] = [51, 21, 11, 13].map((n) => `5a600000-0000-4000-8000-${String(n).padStart(12, "0")}`);
  const provisions = new Map([[declared, { value: 1.2, transportIncluded: 1.08, transportSensitive: false, unified: true }],
    [byHand, { value: 1.4, transportIncluded: 1.26, transportSensitive: false, unified: true }]]);
  const origin = { selection_id: article, kind: "reference" as const, source_id: article, transport_mode: "included" as const };
  const document = new EstimateEditorDocument({ actorId: "actor-1", tenantId: "tenant-1", versionId: "version-1" });
  document.setConfirmedVersion({ ...createVersion("version-1", "2026-10-28T10:00:00.123456Z"),
    tenant_id: "tenant-1", calc_engine_version: 3, estimate_projects: null });
  const line = createLine({ supply_type_id: k_fo === 1.08 ? declared : byHand, k_fo, k_fo_manual: false, fo_provision: 1,
    product_id: article, fo_price_origin: origin, line_nature: "supply_only", aid: null, category_id: null, labor_role_id: null });
  document.acceptItems([line], (source, merged) => withBufferedFoProvision(source, merged, provisions, true));
  const shown = () => document.getSnapshot().items[0];
  const harness = createHarness({ document, normalizeLine: (item) => withRederivedFoProvision(shown(), item, provisions) });
  await openWithPayload(harness);
  const stored = { unit_price_ht_cents: 750, selected_supplier_price_id: "price-1", supply_type_id: declared, k_fo: 1.08, k_fo_manual: false,
    fo_price_origin: { ...origin, kind: "supplier" as const, source_id: offer } };
  clientMocks.batchEstimateOperations.mockImplementationOnce(async () => {
    // Until the answer, the preview has lost the old origin and its transport.
    expect(shown()).toMatchObject({ fo_price_origin: null, k_fo: k_fo === 1.08 ? 1.2 : 1.4 });
    return { committed: true, versionToken: { id: "version-1", updated_at: "2026-10-28T10:00:00.123457Z" },
      results: [{ index: 0, op: "update", status: "ok", data: { item: { ...line, ...stored } } }] };
  });
  await act(async () => { await harness.result.current.actions.apply(); });
  expect(shown()).toMatchObject(stored);
  expect(document.getSnapshot().confirmedItems[0]).toMatchObject(stored);
  document.enqueueItem(line.id, buildEstimateV3ItemUpdatePayload({ ...shown(), title: "Autre titre" }));
  expect(document.getPendingUpdates().get(line.id)).toEqual({ title: "Autre titre" });
});

it("shows the family and the K FO the database gave an engine 3 line with its offer", async () => {
  const document = new EstimateEditorDocument({ actorId: "actor-1", tenantId: "tenant-1", versionId: "version-1" });
  document.setConfirmedVersion({ ...createVersion("version-1", "2026-10-28T10:00:00.123456Z"),
    tenant_id: "tenant-1", calc_engine_version: 3, estimate_projects: null });
  const line = createLine({ supply_type_id: "family-line", k_fo: 1.4, k_fo_manual: false, fo_provision: 1, fo_price_origin: null });
  document.acceptItems([line]);
  const harness = createHarness({ document });
  await openWithPayload(harness);
  const origin = { selection_id: "53400000-0000-4000-8000-000000000001", kind: "supplier",
    source_id: "53400000-0000-4000-8000-000000000001", transport_mode: "excluded" };
  clientMocks.batchEstimateOperations.mockResolvedValueOnce({
    committed: true, versionToken: { id: "version-1", updated_at: "2026-10-28T10:00:00.123457Z" },
    results: [{ index: 0, op: "update", status: "ok", data: { item: { ...line, unit_price_ht_cents: 750,
      selected_supplier_price_id: "price-1", supply_type_id: "family-declared", k_fo: 1.2, fo_price_origin: origin } } }],
  });
  await act(async () => { await harness.result.current.actions.apply(); });
  // Only the price and the offer leave the browser: the family comes back from the write.
  expect(clientMocks.batchEstimateOperations.mock.calls[0]?.[2]).toEqual([
    { op: "update", id: "line-1", data: { unit_price_ht_cents: 750, selected_supplier_price_id: "price-1" } }]);
  const { items, confirmedItems } = document.getSnapshot();
  for (const row of [items[0], confirmedItems[0]]) expect(row).toMatchObject({ unit_price_ht_cents: 750,
    selected_supplier_price_id: "price-1", supply_type_id: "family-declared", k_fo: 1.2, fo_price_origin: origin });
});

describe("an apply that stops before its request", () => {
  const confirmedVersion = { ...createVersion("version-1", "2026-10-28T10:00:00.123456Z"),
    tenant_id: "tenant-1", calc_engine_version: 1, estimate_projects: null };

  /** The operation is stale as soon as it starts: the document changes hands while it publishes the applied prices. */
  async function applyWhileTheDocumentChangesHands() {
    const document = new EstimateEditorDocument({ actorId: "actor-1", tenantId: "tenant-1", versionId: "version-1" });
    document.setConfirmedVersion(confirmedVersion);
    document.acceptItems([createLine()]);
    const harness = createHarness({ document });
    await openWithPayload(harness);
    const stop = document.subscribe(() => {
      stop();
      document.changeScope({ actorId: "actor-2", tenantId: "tenant-1", versionId: "version-1" });
    });
    await act(async () => { await harness.result.current.actions.apply(); });
    expect(document.captureScope().actorId).toBe("actor-2");
    expect(clientMocks.bulkUpdateEstimateItems).not.toHaveBeenCalled();
    act(() => {
      document.setConfirmedVersion(confirmedVersion);
      document.acceptItems([createLine()]);
    });
    return harness;
  }

  it("accepts a new apply after a stale operation", async () => {
    const harness = await applyWhileTheDocumentChangesHands();
    expect(harness.result.current.state).toMatchObject({ isOpen: true, isApplying: false, error: null });
    await act(async () => { await harness.result.current.actions.apply(); });
    expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1);
    expect(harness.result.current.state).toMatchObject({ isOpen: false, isApplying: false });
  });

  it("accepts a reload after a stale operation", async () => {
    const harness = await applyWhileTheDocumentChangesHands();
    vi.mocked(fetch).mockClear();
    await openWithPayload(harness);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(harness.result.current.state).toMatchObject({ isOpen: true, isLoading: false, isApplying: false });
  });

  it("accepts a close after a stale operation", async () => {
    const harness = await applyWhileTheDocumentChangesHands();
    act(() => harness.result.current.actions.close());
    expect(harness.result.current.state).toMatchObject({ isOpen: false, isApplying: false });
  });

  it.each([
    ["starting the operation", (harness: ReturnType<typeof createHarness>) => {
      harness.setItems.mockImplementationOnce(() => { throw new Error("unreadable line"); });
    }],
    ["building the updates", (harness: ReturnType<typeof createHarness>) => {
      harness.normalizeLine.mockImplementationOnce((item) => Object.defineProperty(
        { ...item, pu_ht_cents: 750, line_total_ht_cents: 750 }, "labor_role_id",
        { get() { throw new Error("unreadable line"); } }
      ));
    }],
  ])("restores the lines, shows the error and accepts a new apply when %s fails", async (_step, failOnce) => {
    const original = createLine();
    const harness = createHarness({ items: [original] });
    await openWithPayload(harness);
    failOnce(harness);
    await act(async () => { await harness.result.current.actions.apply().catch(() => undefined); });
    expect(harness.result.current.state).toMatchObject({
      isOpen: true, isApplying: false, error: "public:unreadable line",
    });
    expect(harness.getItems()).toEqual([original]);
    expect(clientMocks.bulkUpdateEstimateItems).not.toHaveBeenCalled();

    await act(async () => { await harness.result.current.actions.apply(); });
    expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1);
    expect(harness.result.current.state).toMatchObject({ isOpen: false, isApplying: false });
  });
});

describe("an apply that waits for the pending edits", () => {
  type Harness = ReturnType<typeof createHarness>;

  /** Apply is clicked and the save barrier has not answered yet. */
  function applyWhileWaiting(harness: Harness) {
    const barrier = createDeferred<boolean>();
    harness.ensureGroupedActionCanProceed.mockReturnValueOnce(barrier.promise);
    let completion!: Promise<void>;
    act(() => { completion = harness.result.current.actions.apply(); });
    return { barrier, completion };
  }

  async function answer(run: ReturnType<typeof applyWhileWaiting>, allowed: boolean) {
    await act(async () => {
      run.barrier.resolve(allowed);
      await run.completion;
    });
  }

  it("sends the prices once when apply is clicked twice", async () => {
    const harness = createHarness();
    await openWithPayload(harness);
    const barrier = createDeferred<boolean>();
    harness.ensureGroupedActionCanProceed.mockReturnValue(barrier.promise);
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => { first = harness.result.current.actions.apply(); });
    act(() => { second = harness.result.current.actions.apply(); });
    await act(async () => {
      barrier.resolve(true);
      await Promise.all([first, second]);
    });
    expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1);
    expect(harness.ensureGroupedActionCanProceed).toHaveBeenCalledTimes(1);
    expect(harness.result.current.state).toMatchObject({ isOpen: false, isApplying: false, error: null });
  });

  it("shows the dialog as busy and keeps it open until the wait ends", async () => {
    const harness = createHarness();
    await openWithPayload(harness);
    vi.mocked(fetch).mockClear();
    const run = applyWhileWaiting(harness);
    expect(harness.result.current.state.isApplying).toBe(true);
    await act(async () => {
      harness.result.current.actions.close();
      await harness.result.current.actions.open();
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(harness.result.current.state).toMatchObject({ isOpen: true, isApplying: true, selectedItemIds: ["line-1"] });
    await answer(run, true);
    expect(harness.result.current.state).toMatchObject({ isOpen: false, isApplying: false });
  });

  const stops: Array<[string, string | null, (harness: Harness) => () => void, boolean?]> = [
    ["the pending edits are not saved", null, () => () => undefined, false],
    ["the version is missing", "Version introuvable.", (harness) => {
      harness.setVersion(createVersion("version-other"));
      return () => harness.setVersion(createVersion());
    }],
    ["nothing is selected", "Sélectionnez au moins une preselection fournisseur.", (harness) => {
      act(() => harness.result.current.actions.toggleAll(false));
      return () => act(() => harness.result.current.actions.toggleAll(true));
    }],
    ["no selected line is left", "Aucune ligne eligible sélectionnée.", (harness) => {
      harness.setItems([]);
      return () => harness.setItems([createLine()]);
    }],
    ["the totals cannot be computed", "Impossible de calculer les totaux du devis.", (harness) => {
      harness.computeVersionTotalsPatch.mockReturnValueOnce(undefined);
      return () => undefined;
    }],
    ["a line cannot be read", "public:unreadable line", (harness) => {
      harness.normalizeLine.mockImplementationOnce(() => { throw new Error("unreadable line"); });
      return () => undefined;
    }],
  ];

  async function stopAfterTheWait(harness: Harness, [, error, arrange, allowed = true]: (typeof stops)[number]) {
    await openWithPayload(harness);
    const restore = arrange(harness);
    await answer(applyWhileWaiting(harness), allowed);
    expect(clientMocks.bulkUpdateEstimateItems).not.toHaveBeenCalled();
    expect(harness.result.current.state).toMatchObject({ isOpen: true, isApplying: false, error });
    restore();
  }

  it.each(stops)("accepts a new apply when %s", async (...stop) => {
    const harness = createHarness();
    await stopAfterTheWait(harness, stop);
    await act(async () => { await harness.result.current.actions.apply(); });
    expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1);
    expect(harness.result.current.state).toMatchObject({ isOpen: false, isApplying: false, error: null });
  });

  it.each(stops)("accepts a reload then a close when %s", async (...stop) => {
    const harness = createHarness();
    await stopAfterTheWait(harness, stop);
    await openWithPayload(harness);
    expect(harness.result.current.state).toMatchObject({ isOpen: true, isLoading: false, error: null, selectedItemIds: ["line-1"] });
    act(() => harness.result.current.actions.close());
    expect(harness.result.current.state.isOpen).toBe(false);
  });

  it("keeps the last refusal during the wait and clears it once the prices are sent", async () => {
    const harness = createHarness();
    await stopAfterTheWait(harness, stops[2]);
    const request = createDeferred<never>();
    clientMocks.bulkUpdateEstimateItems.mockReturnValueOnce(request.promise);
    const run = applyWhileWaiting(harness);
    expect(harness.result.current.state).toMatchObject({ isApplying: true, error: stops[2][1] });
    await act(async () => { run.barrier.resolve(true); });
    expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1);
    expect(harness.result.current.state).toMatchObject({ isApplying: true, error: null });
    await act(async () => {
      request.reject(new Error("refused"));
      await run.completion;
    });
    expect(harness.result.current.state).toMatchObject({ isOpen: true, isApplying: false, error: "public:refused" });
  });

  it("shows the error and accepts a new apply when the wait itself fails", async () => {
    const harness = createHarness();
    await openWithPayload(harness);
    const run = applyWhileWaiting(harness);
    await act(async () => {
      run.barrier.reject(new Error("save failed"));
      await run.completion.catch(() => undefined);
    });
    expect(harness.result.current.state).toMatchObject({ isOpen: true, isApplying: false, error: "public:save failed" });
    await act(async () => { await harness.result.current.actions.apply(); });
    expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1);
  });

  it.each(["during", "after"])("keeps the proposals of a running load that answers %s the wait", async (moment) => {
    const harness = createHarness();
    const load = createDeferred<Response>();
    vi.mocked(fetch).mockReturnValueOnce(load.promise);
    let loading!: Promise<void>;
    act(() => { loading = harness.result.current.actions.open(); });
    const run = applyWhileWaiting(harness);
    const answerLoad = () => act(async () => {
      load.resolve(response(createReviewPayload()));
      await loading;
    });
    if (moment === "during") await answerLoad();
    await answer(run, true);
    if (moment === "after") await answerLoad();
    expect(clientMocks.bulkUpdateEstimateItems).not.toHaveBeenCalled();
    expect(harness.result.current.state).toMatchObject({
      isOpen: true, isLoading: false, isApplying: false, selectedItemIds: ["line-1"],
    });
  });

  function changeVersion(harness: Harness, versionId: string) {
    harness.setVersion(createVersion(versionId));
    harness.rerender({ routeVersionId: versionId });
  }

  it.each([true, false])("drops the wait of a version left and reopened (answer: %s)", async (allowed) => {
    const harness = createHarness();
    await openWithPayload(harness);
    const old = applyWhileWaiting(harness);
    changeVersion(harness, "version-2");
    expect(harness.result.current.state.isApplying).toBe(false);
    changeVersion(harness, "version-1");
    expect(harness.result.current.state).toMatchObject({ isOpen: true, isApplying: false });

    const next = applyWhileWaiting(harness);
    await answer(old, allowed);
    expect(clientMocks.bulkUpdateEstimateItems).not.toHaveBeenCalled();
    expect(harness.result.current.state).toMatchObject({ isOpen: true, isApplying: true });
    await act(async () => { await harness.result.current.actions.apply(); });
    expect(harness.ensureGroupedActionCanProceed).toHaveBeenCalledTimes(2);

    await answer(next, true);
    expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1);
    expect(harness.result.current.state).toMatchObject({ isOpen: false, isApplying: false });
  });

  it("leaves the apply of the new version alone when the old one is refused", async () => {
    const harness = createHarness();
    await openWithPayload(harness);
    const old = applyWhileWaiting(harness);
    changeVersion(harness, "version-2");
    await openWithPayload(harness);
    const next = applyWhileWaiting(harness);
    await answer(old, false);
    expect(harness.result.current.state).toMatchObject({ isOpen: true, isApplying: true, error: null });
    await answer(next, true);
    expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1);
    expect(clientMocks.bulkUpdateEstimateItems.mock.calls[0]?.[0]).toBe("version-2");
  });
});
