// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEstimateEditorSyncController } from "@/hooks/useEstimateEditorSyncController";
import type { EstimateTotals } from "@/lib/estimate-calculations";
import { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import { editorDocumentDraftStorageKey, UNOWNED_DOCUMENT_DRAFT_MESSAGE } from "@/lib/estimates/editor-document-drafts";
import { runEstimateEditorMutation } from "@/lib/estimates/editor-mutations";
import { withRederivedFoProvision } from "@/lib/estimates/fo-provision";
import type {
  EstimateItem,
  EstimateVersionRow,
} from "@/lib/estimates/editor-items";
import { type EstimateSettingsState } from "@/lib/estimates/editor-settings-state";

const mocks = vi.hoisted(() => ({
  batchEstimateOperations: vi.fn(),
  bulkUpdateEstimateItems: vi.fn(),
  isEstimateApiError: vi.fn(),
  useAutoSave: vi.fn(),
  scheduleAutoSave: vi.fn(),
  flushAutoSaveNow: vi.fn(),
  useAutoSaveNavigationGuard: vi.fn(),
  useDraftLock: vi.fn(),
  releaseDraftLock: vi.fn(),
  forceUnlockAndAcquireDraftLock: vi.fn(),
  acquireDraftLock: vi.fn(),
}));

vi.mock("@/lib/estimates/batch-operations-client", () => ({
  batchEstimateOperations: mocks.batchEstimateOperations,
}));
vi.mock("@/lib/estimates/items-client", () => ({
  bulkUpdateEstimateItems: mocks.bulkUpdateEstimateItems,
}));

// The API error guard now belongs to the transport boundary.
vi.mock("@/lib/estimates/client-errors", () => ({
  isEstimateApiError: mocks.isEstimateApiError,
}));

vi.mock("@/hooks/useAutoSave", () => ({
  resolveAutoSaveStatusLabel: (status: string) => status,
  isSaveShortcutKey: (event: KeyboardEvent) =>
    event.key.toLowerCase() === "s" && (event.ctrlKey || event.metaKey),
  useAutoSave: mocks.useAutoSave,
}));

vi.mock("@/hooks/useAutoSaveNavigationGuard", () => ({
  useAutoSaveNavigationGuard: mocks.useAutoSaveNavigationGuard,
}));

vi.mock("@/hooks/useDraftLock", () => ({
  useDraftLock: mocks.useDraftLock,
}));

type ControllerInput = Parameters<typeof useEstimateEditorSyncController>[0];

const DEFAULT_DRAFT_SCOPE = {
  actorId: "627ef080-0003-4000-8000-000000000001",
  tenantId: "627ef080-0002-4000-8000-000000000001",
  versionId: "627ef080-0001-4000-8000-000000000001",
};
function autoSaveStorageKey(versionId: string) {
  return editorDocumentDraftStorageKey("autosave", { ...DEFAULT_DRAFT_SCOPE, versionId })!;
}
function conflictStorageKey(versionId: string) {
  return editorDocumentDraftStorageKey("conflict", { ...DEFAULT_DRAFT_SCOPE, versionId })!;
}
function scopedDraftJson(draft: unknown) {
  return JSON.stringify({ schemaVersion: 2, identity: DEFAULT_DRAFT_SCOPE, draft });
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve;
    reject = innerReject;
  });
  return { promise, resolve, reject };
}

async function settleDeferredEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function createVersion(
  overrides: Partial<EstimateVersionRow> = {}
): EstimateVersionRow {
  return {
    commercial_rounding_cents: null,
    discount_applied_cents: null,
    gross_ht_cents: null,
    sale_coefficient_fo: null,
    sale_coefficient_mo: null,
    id: "627ef080-0001-4000-8000-000000000001",
    created_at: "2026-07-15T08:00:00.000Z",
    updated_at: "token-initial",
    tenant_id: "627ef080-0002-4000-8000-000000000001",
    project_id: "627ef080-0004-4000-8000-000000000001",
    version_number: 1,
    status: "draft",
    approval_status: "not_required",
    approval_summary: {},
    approval_evaluated_at: null,
    title: "Devis principal",
    exclusions: null,
    date_devis: "2026-07-15",
    validite_jours: 30,
    margin_multiplier: 1.2,
    margin_mode: "fixed",
    currency: "EUR",
    margin_bp: 2000,
    discount_bp: 0,
    discount_amount_cents: null,
    discount_mode: "simple",
    discount_steps: [],
    global_coefficient: 1,
    max_section_depth: 4,
    tax_rate_bp: 2000,
    rounding_mode: "none",
    rounding_step_cents: 1,
    total_ht_cents: 1000,
    total_tax_cents: 200,
    total_ttc_cents: 1200,
    rounding_adjustment_cents: 0,
    content_revision: 1,
    seal_hash: null,
    seal_payload_version: null,
    parent_version_id: null,
    variant_label: null,
    calc_engine_version: 1,
    contractor_role: "principal",
    ...overrides,
    calc_snapshot_content_revision:
      overrides.calc_snapshot_content_revision ?? null,
    calc_snapshot_context: overrides.calc_snapshot_context ?? null,
  };
}

function createItem(
  id = "line-1",
  overrides: Partial<EstimateItem> = {}
): EstimateItem {
  return {
    h_mo_atelier_per_unit: null,
    h_mo_chantier_per_unit: null,
    h_mo_per_unit: null,
    line_nature: null,
    pricing_status: "priced",
    product_id: null,
    snapshot_gross_fo_ht_cents: null,
    snapshot_gross_ht_cents: null,
    unit_code: null,
    id,
    created_at: "2026-07-15T08:00:00.000Z",
    updated_at: "2026-07-15T08:00:00.000Z",
    tenant_id: "627ef080-0002-4000-8000-000000000001",
    version_id: "627ef080-0001-4000-8000-000000000001",
    parent_id: null,
    item_type: "line",
    position: 1,
    title: "Ligne initiale",
    aid: null,
    description: null,
    quantity: 1,
    unit_price_ht_cents: 1000,
    tax_rate_bp: 2000,
    k_fo: 1,
    fo_price_origin: null, fo_provision: 1, status_reason: null, was_not_priced: false, offer_choice: null,
    h_mo: 0,
    h_mo_majoration: 1,
    k_mo: 1,
    h_mo_atelier: 0,
    k_mo_atelier: 1,
    labor_role_atelier_id: null,
    h_mo_chantier: 0,
    k_mo_chantier: 1,
    labor_role_chantier_id: null,
    pu_ht_cents: 1000,
    labor_role_id: null,
    category_id: null,
    supply_type_id: null,
    selected_supplier_price_id: null,
    source_provider: null,
    source_job_id: null,
    source_file_name: null,
    source_page: null,
    source_metadata: {},
    line_total_ht_cents: 1000,
    line_tax_cents: 200,
    line_total_ttc_cents: 1200,
    ...overrides,
    snapshot_pu_ht_cents: overrides.snapshot_pu_ht_cents ?? null,
    snapshot_fo_ht_cents: overrides.snapshot_fo_ht_cents ?? null,
    snapshot_mo_ht_cents: overrides.snapshot_mo_ht_cents ?? null,
    snapshot_mo_atelier_ht_cents:
      overrides.snapshot_mo_atelier_ht_cents ?? null,
    snapshot_mo_chantier_ht_cents:
      overrides.snapshot_mo_chantier_ht_cents ?? null,
  };
}

function createSettings(
  overrides: Partial<EstimateSettingsState> = {}
): EstimateSettingsState {
  return {
    title: "Devis principal",
    exclusions: "",
    date_devis: "2026-07-15",
    validite_jours: 30,
    currency: "EUR",
    margin_multiplier: 1.2,
    discount_cents: 0,
    tax_rate_bp: 2000,
    rounding_mode: "none",
    rounding_step_cents: 1,
    ...overrides,
  };
}

function createTotals(): EstimateTotals {
  return {
    saleTotalCents: 12_000,
    adjustedTaxCents: 2_400,
    roundedTtcCents: 14_400,
  } as EstimateTotals;
}

function createInput(
  overrides: Partial<ControllerInput> = {}
): ControllerInput {
  const version = createVersion();
  return {
    routeVersionId: version.id,
    activeVersion: version,
    currentUserId: "627ef080-0003-4000-8000-000000000001",
    currentTenantId: "627ef080-0002-4000-8000-000000000001",
    isViewerReadOnly: false,
    hasPendingSettingsChanges: false,
    isSavingSettings: false,
    savePendingSettings: vi.fn().mockResolvedValue(undefined),
    items: [createItem()],
    settings: createSettings(),
    getVersionSnapshot: vi.fn(() => version),
    getPersistedTotals: vi.fn(() => null),
    replaceItems: vi.fn(),
    applyRestoredDraft: vi.fn(
      (draft: Parameters<ControllerInput["applyRestoredDraft"]>[0]) => ({
        restoredItems: draft.items,
        skippedItemCount: 0,
      })
    ),
    applyVersionFlushResult: vi.fn(),
    setTotalsOutOfSync: vi.fn(),
    clearHistory: vi.fn(),
    reportError: vi.fn(),
    reportNotice: vi.fn(),
    resolveErrorMessage: vi.fn((message: string) => `public:${message}`),
    ...overrides,
  };
}

function createBatchResult(
  versionId: string,
  updatedAt: string,
  canonicalTotals: EstimateTotals = createTotals()
) {
  return {
    committed: true,
    results: [
      {
        index: 0,
        op: "update",
        status: "success",
        itemId: "line-1",
      },
    ],
    versionToken: {
      id: versionId,
      updated_at: updatedAt,
    },
    totals: {
      total_ht_cents: canonicalTotals.saleTotalCents,
      total_tax_cents: canonicalTotals.adjustedTaxCents,
      total_ttc_cents: canonicalTotals.roundedTtcCents,
    },
  };
}

function createApiConflict(message = "La version a ete modifiee.") {
  return {
    __estimateApiError: true,
    name: "EstimateApiError",
    message,
    status: 409,
    details: { current_updated_at: "token-server" },
    code: "VERSION_CONFLICT",
  };
}

function readStoragePayload(storage: Storage, key: string) {
  const raw = storage.getItem(key);
  if (!raw) return null;
  const parsed = JSON.parse(raw);
  return parsed?.schemaVersion === 2 ? parsed.draft : parsed;
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();

  mocks.isEstimateApiError.mockImplementation(
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "__estimateApiError" in error
  );
  mocks.batchEstimateOperations.mockResolvedValue(
    createBatchResult("627ef080-0001-4000-8000-000000000001", "token-batch")
  );
  mocks.bulkUpdateEstimateItems.mockResolvedValue({
    updatedCount: 0,
    versionToken: {
      id: "627ef080-0001-4000-8000-000000000001",
      updated_at: "token-totals",
    },
  });
  mocks.flushAutoSaveNow.mockResolvedValue(undefined);
  mocks.useAutoSave.mockReturnValue({
    status: "idle",
    statusLabel: "À jour",
    isSaving: false,
    isOnline: true,
    lastSavedAt: null,
    flushNow: mocks.flushAutoSaveNow,
    scheduleSave: mocks.scheduleAutoSave,
  });
  mocks.releaseDraftLock.mockResolvedValue(true);
  mocks.forceUnlockAndAcquireDraftLock.mockResolvedValue(true);
  mocks.acquireDraftLock.mockResolvedValue(true);
  mocks.useDraftLock.mockReturnValue({
    holderName: null,
    isOwnedByCurrentUser: true,
    isLockedByOther: false,
    isAcquiring: false,
    isForcingUnlock: false,
    error: null,
    release: mocks.releaseDraftLock,
    forceUnlockAndAcquire: mocks.forceUnlockAndAcquireDraftLock,
    acquire: mocks.acquireDraftLock,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useEstimateEditorSyncController contract", () => {
  it("includes unsaved settings in status, navigation guard and Ctrl+S", async () => {
    const savePendingSettings = vi.fn().mockResolvedValue(undefined);
    const input = createInput({
      hasPendingSettingsChanges: true,
      savePendingSettings,
    });
    const { result } = renderHook(() =>
      useEstimateEditorSyncController(input)
    );

    await settleDeferredEffects();

    expect(result.current.state).toMatchObject({
      autoSaveStatus: "pending",
      autoSaveStatusLabel: "Non enregistré",
      hasPendingChanges: true,
    });
    expect(mocks.useAutoSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ enableShortcut: false })
    );
    expect(mocks.useAutoSaveNavigationGuard).toHaveBeenLastCalledWith(
      expect.objectContaining({
        hasPendingChanges: true,
        isSaving: false,
      })
    );

    const shortcutEvent = new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      cancelable: true,
    });
    await act(async () => {
      window.dispatchEvent(shortcutEvent);
      await Promise.resolve();
    });

    expect(shortcutEvent.defaultPrevented).toBe(true);
    expect(savePendingSettings).toHaveBeenCalledTimes(1);

    let canProceed = true;
    await act(async () => {
      canProceed =
        await result.current.actions.ensureGroupedActionCanProceed(
          "envoyer le chiffrage"
        );
    });
    expect(canProceed).toBe(false);
    expect(input.reportError).toHaveBeenLastCalledWith(
      "Le paramétrage comporte des modifications non enregistrées. Enregistrez-le avant l’action « envoyer le chiffrage »."
    );

    await act(async () => {
      canProceed =
        await result.current.actions.ensureGroupedActionCanProceed(
          "sauvegarder les paramètres",
          { allowPendingSettings: true }
        );
    });
    expect(canProceed).toBe(true);
  });
});

describe("useEstimateEditorSyncController buffered updates", () => {
  // A shared-data E2E cannot safely inject failed/slow settings writes into the
  // locked demonstration estimate. This isolates the actual navigation race.
  it("does not save the new visit's settings when an old navigation flush completes after A to B to A", async () => {
    const batch = createDeferred<ReturnType<typeof createBatchResult>>();
    mocks.batchEstimateOperations.mockReturnValueOnce(batch.promise);
    const input = createInput();
    const newSaveSettings = vi.fn().mockResolvedValue(true);
    const { result, rerender } = renderHook(({ actorId, dirty, saveSettings }) => useEstimateEditorSyncController({
      ...input, currentUserId: actorId, hasPendingSettingsChanges: dirty, savePendingSettings: saveSettings,
    }), { initialProps: { actorId: input.currentUserId, dirty: false, saveSettings: input.savePendingSettings } });
    await settleDeferredEffects();
    act(() => { result.current.actions.enqueueItemUpdate("line-1", { title: "Old visit" }); });
    const oldGuard = mocks.useAutoSaveNavigationGuard.mock.calls.at(-1)?.[0];
    let navigation!: Promise<boolean>;
    act(() => { navigation = oldGuard.onBeforeNavigation(); });
    await waitFor(() => expect(mocks.batchEstimateOperations).toHaveBeenCalledOnce());
    rerender({ actorId: "627ef080-0003-4000-8000-000000000002", dirty: false, saveSettings: input.savePendingSettings });
    rerender({ actorId: input.currentUserId, dirty: true, saveSettings: newSaveSettings });
    await act(async () => {
      batch.resolve(createBatchResult(input.routeVersionId, "old-navigation-token"));
      expect(await navigation).toBe(false);
    });
    expect(newSaveSettings).not.toHaveBeenCalled();
    expect(input.applyVersionFlushResult).not.toHaveBeenCalled();
  });

  it("does not clear the new visit's dirty settings after an old settings save completes", async () => {
    const settings = createDeferred<boolean>();
    const oldSaveSettings = vi.fn(() => settings.promise);
    const newSaveSettings = vi.fn().mockResolvedValue(true);
    const input = createInput();
    const { rerender } = renderHook(({ actorId, saveSettings }) => useEstimateEditorSyncController({
      ...input, currentUserId: actorId, hasPendingSettingsChanges: true, savePendingSettings: saveSettings,
    }), { initialProps: { actorId: input.currentUserId, saveSettings: oldSaveSettings } });
    await settleDeferredEffects();
    const oldGuard = mocks.useAutoSaveNavigationGuard.mock.calls.at(-1)?.[0];
    let navigation!: Promise<boolean>;
    act(() => { navigation = oldGuard.onBeforeNavigation(); });
    await waitFor(() => expect(oldSaveSettings).toHaveBeenCalledOnce());
    rerender({ actorId: "627ef080-0003-4000-8000-000000000002", saveSettings: newSaveSettings });
    rerender({ actorId: input.currentUserId, saveSettings: newSaveSettings });
    await act(async () => { settings.resolve(true); expect(await navigation).toBe(false); });
    expect(newSaveSettings).not.toHaveBeenCalled();
    const currentGuard = mocks.useAutoSaveNavigationGuard.mock.calls.at(-1)?.[0];
    await act(async () => { expect(await currentGuard.onBeforeNavigation()).toBe(true); });
    expect(newSaveSettings).toHaveBeenCalledOnce();
  });

  it("waits for a settings save already in progress even after its dirty flag clears", async () => {
    const save = createDeferred<boolean>();
    const input = createInput({ isSavingSettings: true, savePendingSettings: vi.fn(() => save.promise) });
    renderHook(() => useEstimateEditorSyncController(input));
    await settleDeferredEffects();
    const guard = mocks.useAutoSaveNavigationGuard.mock.calls.at(-1)?.[0];
    let allowed: boolean | undefined;
    const navigation = guard.onBeforeNavigation().then((value: boolean) => { allowed = value; });
    await settleDeferredEffects();
    expect(allowed).toBeUndefined();
    await act(async () => { save.resolve(true); await navigation; });
    expect(allowed).toBe(true);
  });
  it("waits for an in-flight save and drains newer edits before navigation", async () => {
    const save = createDeferred<ReturnType<typeof createBatchResult>>();
    mocks.batchEstimateOperations.mockReturnValueOnce(save.promise);
    const input = createInput();
    const { result } = renderHook(() => useEstimateEditorSyncController(input));
    await settleDeferredEffects();
    act(() => { result.current.actions.enqueueItemUpdate("line-1", { title: "First" }); });
    let initialFlush!: Promise<string>;
    act(() => { initialFlush = result.current.actions.flushBufferedItemUpdates(); });
    act(() => { result.current.actions.enqueueItemUpdate("line-1", { title: "Second" }); });
    const guard = mocks.useAutoSaveNavigationGuard.mock.calls.at(-1)?.[0];
    let navigationAllowed: boolean | undefined;
    const navigation = guard.onBeforeNavigation().then((allowed: boolean) => { navigationAllowed = allowed; });
    expect(navigationAllowed).toBeUndefined();
    await act(async () => {
      save.resolve(createBatchResult("627ef080-0001-4000-8000-000000000001", "token-batch"));
      await initialFlush;
      await navigation;
    });
    expect(navigationAllowed).toBe(true);
    expect(mocks.batchEstimateOperations).toHaveBeenCalledTimes(2);
    expect(result.current.actions.hasPendingUpdatesNow()).toBe(false);
  });

  it("saves pending settings before leaving and refuses navigation on failure", async () => {
    const saveSettings = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const input = createInput({ hasPendingSettingsChanges: true, savePendingSettings: saveSettings });
    renderHook(() => useEstimateEditorSyncController(input));
    await settleDeferredEffects();
    const guard = mocks.useAutoSaveNavigationGuard.mock.calls.at(-1)?.[0];
    await act(async () => { expect(await guard.onBeforeNavigation()).toBe(false); });
    await act(async () => { expect(await guard.onBeforeNavigation()).toBe(true); });
    expect(saveSettings).toHaveBeenCalledTimes(2);
  });

  it("retains failed edits and does not approve navigation", async () => {
    mocks.batchEstimateOperations.mockRejectedValueOnce(new Error("Network unavailable"));
    const input = createInput();
    const { result } = renderHook(() => useEstimateEditorSyncController(input));
    await settleDeferredEffects();
    act(() => { result.current.actions.enqueueItemUpdate("line-1", { title: "Preserve this" }); });
    const guard = mocks.useAutoSaveNavigationGuard.mock.calls.at(-1)?.[0];
    await act(async () => { expect(await guard.onBeforeNavigation()).toBe(false); });
    expect(result.current.actions.hasPendingUpdatesNow()).toBe(true);
  });
  it("waits for deletion and excludes deleted descendants from the next autosave", async () => {
    const version = createVersion();
    const input = createInput({
      items: [createItem("child"), createItem("kept")],
      getVersionSnapshot: () => version,
      applyVersionFlushResult: ({ updatedAt }) => { version.updated_at = updatedAt; },
    });
    const { result } = renderHook(() => useEstimateEditorSyncController(input));
    await settleDeferredEffects();
    const deletion = createDeferred<void>();
    let removed!: Promise<void>;
    let saved!: Promise<unknown>;
    act(() => {
      result.current.actions.enqueueItemUpdate("child", { quantity: 2 });
      result.current.actions.enqueueItemUpdate("kept", { quantity: 3 });
      removed = runEstimateEditorMutation("627ef080-0001-4000-8000-000000000001", undefined, async () => {
        await deletion.promise;
        return { value: undefined, version: { id: "627ef080-0001-4000-8000-000000000001", updated_at: "token-delete" }, deletedIds: ["section", "child"], structural: true };
      });
      saved = result.current.actions.flushBufferedItemUpdates();
    });
    expect(mocks.batchEstimateOperations).not.toHaveBeenCalled();
    await act(async () => {
      deletion.resolve();
      await Promise.all([removed, saved]);
    });
    expect(mocks.batchEstimateOperations).toHaveBeenCalledWith("627ef080-0001-4000-8000-000000000001", "token-delete", [
      { op: "update", id: "kept", data: { quantity: 3 } },
    ], { attempt: { operationKey: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i) } });
    expect(result.current.state.conflict).toBeNull();
  });

  it("keeps buffered edits when a deletion fails", async () => {
    const { result } = renderHook(() => useEstimateEditorSyncController(createInput()));
    await settleDeferredEffects();
    act(() => result.current.actions.enqueueItemUpdate("line-1", { quantity: 2 }));
    await act(async () => {
      await expect(runEstimateEditorMutation("627ef080-0001-4000-8000-000000000001", undefined, async () => {
        throw new Error("Suppression refusée");
      })).rejects.toThrow("Suppression refusée");
      await result.current.actions.flushBufferedItemUpdates();
    });
    expect(mocks.batchEstimateOperations).toHaveBeenCalledWith("627ef080-0001-4000-8000-000000000001", "token-initial", [
      { op: "update", id: "line-1", data: { quantity: 2 } },
    ], { attempt: { operationKey: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i) } });
  });

  it("schedules fresh totals if a structural write commits during autosave", async () => {
    const totals = { saleTotalCents: 100, adjustedTaxCents: 20, roundedTtcCents: 120 } as EstimateTotals;
    const input = createInput({ getPersistedTotals: () => totals });
    const batch = createDeferred<ReturnType<typeof createBatchResult>>();
    mocks.batchEstimateOperations.mockReturnValueOnce(batch.promise);
    const { result } = renderHook(() => useEstimateEditorSyncController(input));
    await settleDeferredEffects();
    let saved!: Promise<unknown>;
    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", { quantity: 2 });
      saved = result.current.actions.flushBufferedItemUpdates();
    });
    await act(async () => {
      await runEstimateEditorMutation("627ef080-0001-4000-8000-000000000001", undefined, async () => ({
        value: undefined, version: { id: "627ef080-0001-4000-8000-000000000001", updated_at: "token-delete" }, structural: true,
      }));
      batch.resolve(createBatchResult("627ef080-0001-4000-8000-000000000001", "token-batch", totals));
      await saved;
    });
    expect(input.setTotalsOutOfSync).not.toHaveBeenCalledWith(true);
    expect(result.current.state.hasPendingChanges).toBe(true);
    await act(async () => { await result.current.actions.flushBufferedItemUpdates(); });
    expect(result.current.state.hasPendingChanges).toBe(false);
    expect(input.setTotalsOutOfSync).toHaveBeenLastCalledWith(false);
  });

  it("rehydrates buffered updates from localStorage and overlays the current items", async () => {
    const storageKey = autoSaveStorageKey("627ef080-0001-4000-8000-000000000001");
    window.localStorage.setItem(
      storageKey,
      scopedDraftJson({
        buffered_updates: [
          {
            id: "line-1",
            updates: { title: "Titre local", quantity: 3 },
          },
        ],
        saved_at: "2026-07-15T09:00:00.000Z",
      })
    );
    const input = createInput();
    const { result } = renderHook(() =>
      useEstimateEditorSyncController(input)
    );

    await waitFor(() => {
      expect(result.current.state.hasPendingBufferedUpdates).toBe(true);
    });

    expect(input.replaceItems).toHaveBeenCalledWith([
      expect.objectContaining({
        id: "line-1",
        title: "Titre local",
        quantity: 3,
      }),
    ]);
    expect(input.setTotalsOutOfSync).not.toHaveBeenCalledWith(true);
    expect(input.reportError).not.toHaveBeenCalledWith(expect.any(String));
    expect(result.current.actions.overlayPendingUpdates(input.items)).toEqual([
      expect.objectContaining({ title: "Titre local", quantity: 3 }),
    ]);
  });

  it("gives a recovered v3 line whose Type FO is pending the provision of that type (TI-534)", async () => {
    window.localStorage.setItem(
      autoSaveStorageKey("627ef080-0001-4000-8000-000000000001"),
      scopedDraftJson({
        buffered_updates: [{ id: "line-1", updates: { supply_type_id: "627ef080-0004-4000-8000-00000000000a" } }],
        saved_at: "2026-07-15T09:00:00.000Z",
      })
    );
    const provisions = new Map([
      ["627ef080-0004-4000-8000-00000000000a", 1.03],
      ["627ef080-0004-4000-8000-00000000000b", 1.01],
    ]);
    const input = createInput({
      items: [createItem("line-1", { supply_type_id: "627ef080-0004-4000-8000-00000000000b", fo_price_origin: null, fo_provision: 1.01 })],
      deriveBufferedItem: (source, merged) => withRederivedFoProvision(source, merged, provisions),
    });
    const { result } = renderHook(() => useEstimateEditorSyncController(input));

    await waitFor(() => {
      expect(result.current.state.hasPendingBufferedUpdates).toBe(true);
    });

    const recovered = { id: "line-1", supply_type_id: "627ef080-0004-4000-8000-00000000000a", fo_price_origin: null, fo_provision: 1.03 };
    expect(input.replaceItems).toHaveBeenCalledWith([expect.objectContaining(recovered)]);
    // Rechargement : la ligne serveur garde l'ancien type, la saisie en attente le remplace avec sa provision.
    expect(result.current.actions.overlayPendingUpdates(input.items)).toEqual([expect.objectContaining(recovered)]);
  });

  it("flushes pending edits when the page is hidden, never when nothing changed", async () => {
    const input = createInput();
    const { result } = renderHook(() =>
      useEstimateEditorSyncController(input)
    );

    await settleDeferredEffects();

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(mocks.flushAutoSaveNow).not.toHaveBeenCalled();

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        title: "Titre modifie",
      });
    });

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(mocks.flushAutoSaveNow).toHaveBeenCalledTimes(1);
  });

  it("clears saved buffers and the blocked-navigation alert after a successful flush", async () => {
    const version = createVersion();
    const totals = createTotals();
    const input = createInput({
      activeVersion: version,
      getVersionSnapshot: vi.fn(() => version),
      getPersistedTotals: vi.fn(() => totals),
    });
    const { result } = renderHook(() =>
      useEstimateEditorSyncController(input)
    );

    await settleDeferredEffects();

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        title: "Titre sauvegarde",
      });
    });

    const navigationGuardInput =
      mocks.useAutoSaveNavigationGuard.mock.calls.at(-1)?.[0];
    act(() => {
      navigationGuardInput?.onBlockedNavigation();
    });
    expect(input.reportError).toHaveBeenLastCalledWith(
      "L’enregistrement n’a pas abouti. Vos modifications sont conservées sur cette page. Enregistrez de nouveau avant de quitter."
    );

    let flushResult: string | undefined;
    await act(async () => {
      flushResult =
        await result.current.actions.flushBufferedItemUpdates();
    });

    expect(flushResult).toBe("saved");
    expect(input.setTotalsOutOfSync).toHaveBeenCalledWith(false);
    expect(input.reportError).toHaveBeenLastCalledWith(null);
    expect(input.clearHistory).toHaveBeenCalledTimes(1);
    expect(result.current.state.hasPendingBufferedUpdates).toBe(false);
    expect(result.current.actions.hasPendingUpdatesNow()).toBe(false);
    expect(
      window.localStorage.getItem(autoSaveStorageKey("627ef080-0001-4000-8000-000000000001"))
    ).toBeNull();
  });

  it("takes no draft lock for a member who only consults", () => {
    const lockInput = () => mocks.useDraftLock.mock.lastCall?.[0];
    const { rerender } = renderHook((input: ControllerInput) => useEstimateEditorSyncController(input),
      { initialProps: createInput() });
    expect(lockInput()).toMatchObject({ enabled: true });
    rerender(createInput({ isViewerReadOnly: true }));
    expect(lockInput()).toMatchObject({ enabled: false });
  });

  it("reacquires a missing draft lock and retries the buffered save", async () => {
    const lockRequiredError = {
      __estimateApiError: true,
      name: "EstimateApiError",
      message: "Un verrou actif est requis.",
      status: 409,
      details: { lock: null },
      code: "LOCK_REQUIRED",
    };
    mocks.batchEstimateOperations.mockRejectedValueOnce(lockRequiredError);
    const input = createInput();
    const { result } = renderHook(() =>
      useEstimateEditorSyncController(input)
    );

    await settleDeferredEffects();

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        unit_price_ht_cents: 1201,
      });
    });

    let flushResult: string | undefined;
    await act(async () => {
      flushResult =
        await result.current.actions.flushBufferedItemUpdates();
    });

    expect(flushResult).toBe("saved");
    expect(mocks.acquireDraftLock).toHaveBeenCalledTimes(1);
    expect(mocks.batchEstimateOperations).toHaveBeenCalledTimes(2);
    expect(input.reportError).not.toHaveBeenCalledWith(lockRequiredError.message);
  });

  it("preserves edits typed while a flush is in flight", async () => {
    const deferredBatch = createDeferred<ReturnType<typeof createBatchResult>>();
    mocks.batchEstimateOperations.mockReturnValueOnce(deferredBatch.promise);
    const input = createInput();
    const { result } = renderHook(() =>
      useEstimateEditorSyncController(input)
    );

    await settleDeferredEffects();

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        title: "Titre du premier lot",
      });
    });

    let flushPromise!: Promise<string>;
    act(() => {
      flushPromise = result.current.actions.flushBufferedItemUpdates();
    });
    expect(result.current.actions.isFlushInProgress()).toBe(true);

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        title: "Titre saisi pendant le flush",
        quantity: 7,
      });
    });

    await act(async () => {
      deferredBatch.resolve(createBatchResult("627ef080-0001-4000-8000-000000000001", "token-batch"));
      await flushPromise;
    });

    expect(result.current.state.hasPendingBufferedUpdates).toBe(true);
    expect(result.current.actions.hasPendingUpdatesNow()).toBe(true);
    expect(result.current.actions.overlayPendingUpdates(input.items)).toEqual([
      expect.objectContaining({
        title: "Titre saisi pendant le flush",
        quantity: 7,
      }),
    ]);
    expect(
      readStoragePayload(
        window.localStorage,
        autoSaveStorageKey("627ef080-0001-4000-8000-000000000001")
      )
    ).toMatchObject({
      buffered_updates: [
        {
          id: "line-1",
          updates: {
            title: "Titre saisi pendant le flush",
            quantity: 7,
          },
        },
      ],
    });
  });

  it("refuses a grouped action while a buffered flush is already in flight", async () => {
    const deferredBatch = createDeferred<ReturnType<typeof createBatchResult>>();
    mocks.batchEstimateOperations.mockReturnValueOnce(deferredBatch.promise);
    const input = createInput();
    const { result } = renderHook(() =>
      useEstimateEditorSyncController(input)
    );

    await settleDeferredEffects();

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        title: "Titre en cours d'envoi",
      });
    });

    let flushPromise!: Promise<string>;
    act(() => {
      flushPromise = result.current.actions.flushBufferedItemUpdates();
    });
    expect(result.current.actions.isFlushInProgress()).toBe(true);

    let canProceed = true;
    await act(async () => {
      canProceed =
        await result.current.actions.ensureGroupedActionCanProceed(
          "modifier la structure"
        );
    });

    expect(canProceed).toBe(false);
    expect(mocks.batchEstimateOperations).toHaveBeenCalledTimes(1);
    expect(input.reportError).toHaveBeenLastCalledWith(
      "Synchronisation des modifications en cours. Réessayez dans quelques secondes."
    );

    await act(async () => {
      deferredBatch.resolve(createBatchResult("627ef080-0001-4000-8000-000000000001", "token-batch"));
      await flushPromise;
    });
  });

  it("requeues failed updates without overwriting newer local edits", async () => {
    mocks.batchEstimateOperations.mockRejectedValueOnce(
      new Error("Reseau indisponible")
    );
    const input = createInput();
    const { result } = renderHook(() =>
      useEstimateEditorSyncController(input)
    );

    await settleDeferredEffects();

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        title: "Titre a reessayer",
        quantity: 2,
      });
    });

    let flushResult: string | undefined;
    await act(async () => {
      flushResult =
        await result.current.actions.flushBufferedItemUpdates();
    });

    expect(flushResult).toBe("error");
    expect(result.current.state.hasPendingBufferedUpdates).toBe(true);
    expect(result.current.actions.overlayPendingUpdates(input.items)).toEqual([
      expect.objectContaining({
        title: "Titre a reessayer",
        quantity: 2,
      }),
    ]);
    expect(
      readStoragePayload(
        window.localStorage,
        autoSaveStorageKey("627ef080-0001-4000-8000-000000000001")
      )
    ).toMatchObject({
      buffered_updates: [
        {
          id: "line-1",
          updates: { title: "Titre a reessayer", quantity: 2 },
        },
      ],
    });
    expect(input.setTotalsOutOfSync).toHaveBeenCalledWith(true);
    expect(input.reportError).toHaveBeenCalledWith(
      "public:Reseau indisponible"
    );
  });
});

describe("useEstimateEditorSyncController conflicts and route changes", () => {
  it("preserves an unrestored session draft during unrelated saves and exposes its status", async () => {
    const key = conflictStorageKey("627ef080-0001-4000-8000-000000000001");
    const draft = scopedDraftJson({ settings: createSettings(), items: [createItem()], saved_at: "2026-07-15T09:30:00.000Z" });
    window.sessionStorage.setItem(key, draft);
    const input = createInput();
    const { result } = renderHook(() => useEstimateEditorSyncController(input));
    await settleDeferredEffects();
    expect(result.current.state.autoSaveStatusLabel).toBe("Brouillon à restaurer");
    // The recovery draft is already persisted; it must not trap navigation.
    expect(result.current.state.hasPendingChanges).toBe(false);
    act(() => result.current.actions.enqueueItemUpdate("line-1", { quantity: 2 }));
    await act(async () => { await result.current.actions.flushBufferedItemUpdates(); });
    act(() => result.current.actions.clearConflictDraft({ onlyIfRestored: true }));
    expect(window.sessionStorage.getItem(key)).toBe(draft);
    expect(result.current.state.hasRestorableDraft).toBe(true);
  });
  it("snapshots a VERSION_CONFLICT in sessionStorage, clears local data and reloads", async () => {
    const conflict = createApiConflict();
    mocks.batchEstimateOperations.mockRejectedValueOnce(conflict);
    const input = createInput();
    const { result } = renderHook(() =>
      useEstimateEditorSyncController(input)
    );

    await settleDeferredEffects();

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        title: "Edition en conflit",
      });
    });

    let flushResult: string | undefined;
    await act(async () => {
      flushResult =
        await result.current.actions.flushBufferedItemUpdates();
    });

    expect(flushResult).toBe("blocked");
    expect(result.current.state.conflict).toEqual({
      message: "public:La version a ete modifiee.",
      details: conflict.details,
    });
    expect(result.current.state.hasRestorableDraft).toBe(true);
    expect(result.current.state.isReloadingVersion).toBe(true);
    expect(result.current.meta).toMatchObject({
      reloadToken: 1,
      isConflictLocked: true,
      isSaveBlocked: true,
    });
    expect(
      readStoragePayload(
        window.sessionStorage,
        conflictStorageKey("627ef080-0001-4000-8000-000000000001")
      )
    ).toMatchObject({
      settings: input.settings,
      items: [expect.objectContaining({ ...input.items[0], title: "Edition en conflit" })],
    });
    expect(
      window.localStorage.getItem(autoSaveStorageKey("627ef080-0001-4000-8000-000000000001"))
    ).toBeNull();
    expect(result.current.actions.hasPendingUpdatesNow()).toBe(false);
    expect(input.reportError).toHaveBeenCalledWith(
      "public:La version a ete modifiee."
    );
  });

  it("does not lock the editor for an EST384_VERSION_NOT_EMPTY business conflict", async () => {
    const businessConflict = {
      ...createApiConflict("La version 384 contient deja des donnees."),
      code: "EST384_VERSION_NOT_EMPTY",
    };
    mocks.batchEstimateOperations.mockRejectedValueOnce(businessConflict);
    const input = createInput();
    const { result } = renderHook(() =>
      useEstimateEditorSyncController(input)
    );

    await settleDeferredEffects();

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        title: "Edition a conserver",
      });
    });

    let flushResult: string | undefined;
    await act(async () => {
      flushResult =
        await result.current.actions.flushBufferedItemUpdates();
    });

    expect(flushResult).toBe("error");
    expect(result.current.state.conflict).toBeNull();
    expect(result.current.meta).toMatchObject({
      reloadToken: 0,
      isConflictLocked: false,
      isSaveBlocked: false,
    });
    expect(result.current.state.hasRestorableDraft).toBe(false);
    expect(result.current.state.hasPendingBufferedUpdates).toBe(true);
    expect(
      window.sessionStorage.getItem(
        conflictStorageKey("627ef080-0001-4000-8000-000000000001")
      )
    ).toBeNull();
  });

  it("clears a restored conflict snapshot after its lines are synchronized", async () => {
    const draft = {
      settings: createSettings({ title: "Brouillon restaure" }),
      items: [createItem("line-restored", { title: "Ligne restauree" })],
      saved_at: "2026-07-15T09:30:00.000Z",
    };
    const storageKey = conflictStorageKey("627ef080-0001-4000-8000-000000000001");
    window.sessionStorage.setItem(storageKey, scopedDraftJson(draft));
    const input = createInput();
    const { result } = renderHook(() =>
      useEstimateEditorSyncController(input)
    );

    await waitFor(() => {
      expect(result.current.state.hasRestorableDraft).toBe(true);
    });

    act(() => {
      result.current.actions.restoreConflictDraft();
    });

    expect(input.applyRestoredDraft).toHaveBeenCalledWith(draft);
    expect(readStoragePayload(window.sessionStorage, storageKey)).toEqual(draft);
    expect(result.current.state.hasRestorableDraft).toBe(false);
    expect(result.current.state.hasPendingBufferedUpdates).toBe(true);
    expect(input.setTotalsOutOfSync).not.toHaveBeenCalledWith(true);
    expect(input.reportError).toHaveBeenCalledWith(null);
    expect(input.reportNotice).toHaveBeenLastCalledWith(
      "Modifications locales restaurées. Les lignes restent en attente de synchronisation ; enregistrez le paramétrage pour confirmer les réglages."
    );
    expect(
      readStoragePayload(
        window.localStorage,
        autoSaveStorageKey("627ef080-0001-4000-8000-000000000001")
      )
    ).toMatchObject({
      buffered_updates: [
        {
          id: "line-restored",
          updates: {
            title: "Ligne restauree",
            parent_id: null,
            position: 1,
          },
        },
      ],
    });

    await act(async () => {
      await result.current.actions.flushBufferedItemUpdates();
    });

    expect(window.sessionStorage.getItem(storageKey)).toBeNull();
    expect(result.current.state.hasRestorableDraft).toBe(false);
    expect(input.reportNotice).toHaveBeenLastCalledWith(null);
  });

  it("ignores a successful response from the previous route generation", async () => {
    const deferredBatch = createDeferred<ReturnType<typeof createBatchResult>>();
    mocks.batchEstimateOperations.mockReturnValueOnce(deferredBatch.promise);
    const versionOne = createVersion();
    const versionTwo = createVersion({
      id: "627ef080-0001-4000-8000-000000000002",
      version_number: 2,
      updated_at: "token-627ef080-0001-4000-8000-000000000002",
    });
    const sharedCallbacks = createInput();
    const { result, rerender } = renderHook(
      ({ version }: { version: EstimateVersionRow }) =>
        useEstimateEditorSyncController({
          ...sharedCallbacks,
          routeVersionId: version.id,
          activeVersion: version,
          items: [
            createItem("line-1", {
              version_id: version.id,
              title: `Ligne ${version.id}`,
            }),
          ],
          getVersionSnapshot: () => version,
        }),
      { initialProps: { version: versionOne } }
    );

    await settleDeferredEffects();

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        title: "Edition de la premiere route",
      });
    });

    let flushPromise!: Promise<string>;
    act(() => {
      flushPromise = result.current.actions.flushBufferedItemUpdates();
    });

    rerender({ version: versionTwo });

    let flushResult: string | undefined;
    await act(async () => {
      deferredBatch.resolve(createBatchResult("627ef080-0001-4000-8000-000000000001", "token-old-route"));
      flushResult = await flushPromise;
    });

    expect(flushResult).toBe("saved");
    expect(sharedCallbacks.applyVersionFlushResult).not.toHaveBeenCalled();
    expect(sharedCallbacks.clearHistory).not.toHaveBeenCalled();
    expect(sharedCallbacks.setTotalsOutOfSync).not.toHaveBeenCalledWith(false);
    expect(result.current.meta.reloadToken).toBe(0);
    expect(result.current.state.conflict).toBeNull();
  });

  it("releases a waiting save when its account changes, without acknowledging the old request", async () => {
    const pending = createDeferred<ReturnType<typeof createBatchResult>>();
    mocks.batchEstimateOperations.mockReturnValueOnce(pending.promise);
    const input = createInput();
    const { result, rerender } = renderHook(
      ({ actorId }: { actorId: string | null }) => useEstimateEditorSyncController({ ...input, currentUserId: actorId }),
      { initialProps: { actorId: input.currentUserId } }
    );
    await settleDeferredEffects();
    act(() => { result.current.actions.enqueueItemUpdate("line-1", { title: "Previous account" }); });
    let first!: Promise<string>;
    let waiting!: Promise<string>;
    act(() => {
      first = result.current.actions.flushBufferedItemUpdates();
      waiting = result.current.actions.flushBufferedItemUpdates();
    });
    rerender({ actorId: "627ef080-0003-4000-8000-000000000002" });
    await act(async () => { expect(await waiting).toBe("blocked"); });
    expect(input.applyVersionFlushResult).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve(createBatchResult(input.routeVersionId, "old-account-token"));
      await first;
    });
    expect(input.applyVersionFlushResult).not.toHaveBeenCalled();
    expect(input.clearHistory).not.toHaveBeenCalled();
    expect(mocks.batchEstimateOperations).toHaveBeenCalledTimes(1);
  });

  it("keeps a late conflict snapshot scoped to its original route", async () => {
    const versionOne = createVersion();
    const versionTwo = createVersion({
      id: "627ef080-0001-4000-8000-000000000002",
      version_number: 2,
      updated_at: "token-627ef080-0001-4000-8000-000000000002",
    });
    const sharedCallbacks = createInput();
    const { result, rerender } = renderHook(
      ({ version }: { version: EstimateVersionRow }) =>
        useEstimateEditorSyncController({
          ...sharedCallbacks,
          routeVersionId: version.id,
          activeVersion: version,
          items: [
            createItem(`line-${version.version_number}`, {
              version_id: version.id,
              title: `Ligne ${version.id}`,
            }),
          ],
          settings: createSettings({ title: `Devis ${version.id}` }),
          getVersionSnapshot: () => version,
        }),
      { initialProps: { version: versionOne } }
    );

    await settleDeferredEffects();
    const handleVersionOneConflict =
      result.current.actions.handleVersionConflict;

    rerender({ version: versionTwo });
    await settleDeferredEffects();

    let handled = false;
    act(() => {
      handled = handleVersionOneConflict(createApiConflict(), {
        persistDraft: true,
      });
    });

    expect(handled).toBe(true);
    expect(
      readStoragePayload(
        window.sessionStorage,
        conflictStorageKey("627ef080-0001-4000-8000-000000000001")
      )
    ).toMatchObject({
      settings: { title: "Devis 627ef080-0001-4000-8000-000000000001" },
      items: [{ title: "Ligne 627ef080-0001-4000-8000-000000000001", version_id: "627ef080-0001-4000-8000-000000000001" }],
    });
    expect(
      window.sessionStorage.getItem(conflictStorageKey("627ef080-0001-4000-8000-000000000002"))
    ).toBeNull();
    expect(result.current.state.conflict).toBeNull();
    expect(result.current.meta.reloadToken).toBe(0);
  });

  it("reloads from the server when another page takes over the draft lock", async () => {
    const version = createVersion();
    const input = createInput({
      activeVersion: version,
      getVersionSnapshot: vi.fn(() => version),
    });
    const { result, rerender } = renderHook(() =>
      useEstimateEditorSyncController(input)
    );

    await settleDeferredEffects();
    expect(result.current.meta.reloadToken).toBe(0);

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        title: "Saisie non synchronisee",
      });
    });

    // Un admin force le deverrouillage depuis une autre page.
    mocks.useDraftLock.mockReturnValue({
      holderName: "Bob Dupont",
      isOwnedByCurrentUser: false,
      isLockedByOther: true,
      isAcquiring: false,
      isForcingUnlock: false,
      error: null,
      release: mocks.releaseDraftLock,
      forceUnlockAndAcquire: mocks.forceUnlockAndAcquireDraftLock,
      acquire: mocks.acquireDraftLock,
    });

    await act(async () => {
      rerender();
    });

    expect(result.current.meta.reloadToken).toBe(1);
    expect(result.current.state.conflict).toBeNull();
    expect(result.current.state.isReloadingVersion).toBe(true);
    // Les modifications locales restent en attente, bloquees mais pas perdues.
    expect(result.current.actions.hasPendingUpdatesNow()).toBe(true);
    expect(result.current.meta.isSaveBlocked).toBe(true);

    await act(async () => {
      rerender();
    });
    expect(result.current.meta.reloadToken).toBe(1);
  });

  it("refuses force unlock while the active version does not match the route", async () => {
    const versionOne = createVersion();
    const input = createInput();
    const { result, rerender } = renderHook(
      ({ routeVersionId }: { routeVersionId: string }) =>
        useEstimateEditorSyncController({
          ...input,
          routeVersionId,
          activeVersion: versionOne,
        }),
      { initialProps: { routeVersionId: "627ef080-0001-4000-8000-000000000001" } }
    );

    await settleDeferredEffects();
    rerender({ routeVersionId: "627ef080-0001-4000-8000-000000000002" });

    await act(async () => {
      await result.current.actions.forceUnlockDraftLock();
    });

    expect(mocks.forceUnlockAndAcquireDraftLock).not.toHaveBeenCalled();
    expect(input.reportError).toHaveBeenLastCalledWith(
      "Version de brouillon introuvable."
    );
    expect(result.current.state.isDraftLockedByOther).toBe(false);
  });

  it("preserves newer edits when a previous-route flush fails late", async () => {
    const deferredBatch = createDeferred<ReturnType<typeof createBatchResult>>();
    mocks.batchEstimateOperations.mockReturnValueOnce(deferredBatch.promise);
    const versionOne = createVersion();
    const versionTwo = createVersion({
      id: "627ef080-0001-4000-8000-000000000002",
      version_number: 2,
      updated_at: "token-627ef080-0001-4000-8000-000000000002",
    });
    const sharedCallbacks = createInput();
    const { result, rerender } = renderHook(
      ({ version }: { version: EstimateVersionRow }) =>
        useEstimateEditorSyncController({
          ...sharedCallbacks,
          routeVersionId: version.id,
          activeVersion: version,
          items: [
            createItem("line-1", {
              version_id: version.id,
              title: `Ligne ${version.id}`,
            }),
          ],
          getVersionSnapshot: () => version,
        }),
      { initialProps: { version: versionOne } }
    );

    await settleDeferredEffects();

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        title: "Edition envoyee",
        quantity: 2,
      });
    });

    let flushPromise!: Promise<string>;
    act(() => {
      flushPromise = result.current.actions.flushBufferedItemUpdates();
    });

    act(() => {
      result.current.actions.enqueueItemUpdate("line-1", {
        title: "Edition plus recente",
      });
    });
    rerender({ version: versionTwo });

    let flushResult: string | undefined;
    await act(async () => {
      deferredBatch.reject(new Error("Ancienne route indisponible"));
      flushResult = await flushPromise;
    });

    expect(flushResult).toBe("blocked");
    expect(
      readStoragePayload(
        window.localStorage,
        autoSaveStorageKey("627ef080-0001-4000-8000-000000000001")
      )
    ).toMatchObject({
      buffered_updates: [
        {
          id: "line-1",
          updates: {
            title: "Edition plus recente",
            quantity: 2,
          },
        },
      ],
    });
    expect(sharedCallbacks.reportError).not.toHaveBeenCalledWith(
      "public:Ancienne route indisponible"
    );
    expect(sharedCallbacks.applyVersionFlushResult).not.toHaveBeenCalled();
  });
});


describe("legacy document drafts", () => {
  it("leaves identity-free drafts intact and never applies or exposes them as restorable", async () => {
    const input = createInput();
    const autoKey = `estimate:edit:autosave-buffer:${input.routeVersionId}`;
    const conflictKey = `estimate:edit:conflict-draft:${input.routeVersionId}`;
    const auto = JSON.stringify({ buffered_updates: [{ id: "line-1", updates: { title: "Unknown author's draft" } }],
      saved_at: "2026-10-28T12:00:00.000Z" });
    const conflict = JSON.stringify({ settings: input.settings, items: input.items, saved_at: "2026-10-28T12:00:00.000Z" });
    window.localStorage.setItem(autoKey, auto);
    window.sessionStorage.setItem(conflictKey, conflict);
    const { result } = renderHook(() => useEstimateEditorSyncController(input));
    await settleDeferredEffects();
    expect(input.replaceItems).not.toHaveBeenCalled();
    expect(result.current.state.hasRestorableDraft).toBe(false);
    expect(result.current.state.hasPendingBufferedUpdates).toBe(false);
    expect(input.reportNotice).toHaveBeenCalledWith(UNOWNED_DOCUMENT_DRAFT_MESSAGE);
    act(() => { result.current.actions.clearBufferedItemUpdates({ clearPersisted: true }); result.current.actions.clearConflictDraft(); });
    expect(window.localStorage.getItem(autoKey)).toBe(auto);
    expect(window.sessionStorage.getItem(conflictKey)).toBe(conflict);
  });
});

describe("the shared document owns save intentions", () => {
  function withDocument(input: ControllerInput) {
    const document = new EstimateEditorDocument({
      actorId: input.currentUserId, tenantId: input.currentTenantId, versionId: input.routeVersionId,
    });
    const version = input.getVersionSnapshot();
    document.setConfirmedVersion(version ? { ...version, estimate_projects: null } : null);
    document.acceptItems(input.items);
    document.setConfirmedSettings(input.settings);
    document.setDraftSettings(input.settings);
    return { ...input, document };
  }

  it("recovers and autosaves a purchase price after a Strict Mode reload before the debounce", async () => {
    const { useAutoSave } = await vi.importActual<typeof import("@/hooks/useAutoSave")>("@/hooks/useAutoSave");
    mocks.useAutoSave.mockImplementation(useAutoSave);
    vi.useFakeTimers();
    const price = { unit_price_ht_cents: 2065 };
    const version = createVersion({ calc_engine_version: 3 });
    const fresh = () => withDocument(createInput({
      activeVersion: version,
      getVersionSnapshot: () => version,
      items: [createItem("line-1", { unit_price_ht_cents: 0 })],
    }));
    const first = fresh();
    const editor = renderHook(() => useEstimateEditorSyncController(first));
    await settleDeferredEffects();
    act(() => editor.result.current.actions.enqueueItemUpdate("line-1", price));
    editor.unmount();
    const key = autoSaveStorageKey(version.id);
    expect(readStoragePayload(window.localStorage, key)).toMatchObject({
      buffered_updates: [{ id: "line-1", updates: price }],
    });

    const reloaded = fresh();
    const { result } = renderHook(() => useEstimateEditorSyncController(reloaded), { reactStrictMode: true });
    await settleDeferredEffects();
    expect(reloaded.document.getSnapshot().items[0]).toMatchObject(price);
    expect(result.current.state.hasPendingChanges).toBe(true);
    expect(result.current.state.autoSaveStatusLabel).toBe("Saisie récupérée · en attente");
    expect(reloaded.setTotalsOutOfSync).not.toHaveBeenCalledWith(true);
    expect(reloaded.reportError).not.toHaveBeenCalledWith(expect.any(String));
    expect(mocks.batchEstimateOperations).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(key)).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(mocks.batchEstimateOperations).toHaveBeenCalledTimes(1);
    expect(mocks.batchEstimateOperations).toHaveBeenCalledWith(
      version.id, version.updated_at, [{ op: "update", id: "line-1", data: price }], expect.anything()
    );
    expect(reloaded.document.getSnapshot().confirmedItems[0]).toMatchObject(price);
    expect(window.localStorage.getItem(key)).toBeNull();
    expect(result.current.state.autoSaveStatusLabel).toBe("Enregistré");
    act(() => result.current.actions.enqueueItemUpdate("line-1", { unit_price_ht_cents: 2100 }));
    expect(result.current.state.autoSaveStatusLabel).toBe("En attente");
  });

  it("retires a recovered price already present in the server read without writing it again", async () => {
    const input = withDocument(createInput({ items: [createItem("line-1", { unit_price_ht_cents: 0 })] }));
    const key = autoSaveStorageKey(input.routeVersionId);
    const price = { unit_price_ht_cents: 2065 };
    window.localStorage.setItem(key, scopedDraftJson({
      buffered_updates: [{ id: "line-1", updates: price }],
      saved_at: "2026-07-15T09:00:00.000Z",
    }));
    const editor = renderHook(() => useEstimateEditorSyncController(input), { reactStrictMode: true });
    await settleDeferredEffects();
    expect(editor.result.current.state.hasPendingChanges).toBe(true);
    act(() => { input.document.acceptItems([createItem("line-1", price)]); });
    expect(editor.result.current.state.hasPendingChanges).toBe(false);
    editor.unmount();
    expect(window.localStorage.getItem(key)).toBeNull();
    expect(mocks.batchEstimateOperations).not.toHaveBeenCalled();
  });

  it("keeps an in-flight intention through a read and saves a newer return to the original value", async () => {
    const input = withDocument(createInput());
    const save = createDeferred<ReturnType<typeof createBatchResult>>();
    mocks.batchEstimateOperations.mockReturnValueOnce(save.promise);
    const { result } = renderHook(() => useEstimateEditorSyncController(input));
    await settleDeferredEffects();
    act(() => { result.current.actions.enqueueItemUpdate("line-1", { quantity: 2 }); });
    let pending!: Promise<unknown>;
    act(() => { pending = result.current.actions.flushBufferedItemUpdates(); });
    await waitFor(() => expect(mocks.batchEstimateOperations).toHaveBeenCalledTimes(1));
    act(() => {
      input.document.acceptItems([createItem("line-1", { title: "Fresh server title" })]);
    });
    expect(input.document.getSnapshot().items[0]).toMatchObject({ quantity: 2, title: "Fresh server title" });
    expect(result.current.state.hasPendingChanges).toBe(true);
    act(() => { result.current.actions.enqueueItemUpdate("line-1", { quantity: 1 }); });
    await act(async () => {
      save.resolve(createBatchResult(input.routeVersionId, "2026-07-15T08:00:01.000Z"));
      await pending;
    });
    expect(input.document.getSnapshot().items[0].quantity).toBe(1);
    expect(input.document.getPendingUpdates().get("line-1")).toMatchObject({ quantity: 1 });
    expect(result.current.state.hasPendingBufferedUpdates).toBe(true);
    await act(async () => { await result.current.actions.flushBufferedItemUpdates(); });
    expect(mocks.batchEstimateOperations).toHaveBeenLastCalledWith(
      input.routeVersionId, expect.any(String), [{ op: "update", id: "line-1", data: { quantity: 1 } }], expect.anything()
    );
    expect(input.document.getPendingUpdates().size).toBe(0);
  });

  it("ignores a mediated deletion receipt older than the document read", async () => {
    const input = withDocument(createInput({ items: [createItem("child"), createItem("kept")] }));
    const initial = "2026-10-28T12:00:00.123456Z";
    const receiptToken = "2026-10-28T12:00:00.123457Z";
    const latest = "2026-10-28T12:00:00.123458Z";
    input.document.setConfirmedVersion((version) => version && { ...version, updated_at: initial });
    input.getVersionSnapshot = () => input.document.getSnapshot().version;
    input.applyVersionFlushResult = vi.fn(({ updatedAt }) => {
      input.document.setConfirmedVersion((version) => version && { ...version, updated_at: updatedAt });
    });
    renderHook(() => useEstimateEditorSyncController(input));
    await settleDeferredEffects();
    const reply = createDeferred<void>();
    let pending!: Promise<unknown>;
    act(() => {
      pending = runEstimateEditorMutation(input.routeVersionId, undefined, async () => {
        await reply.promise;
        return { value: undefined, version: { id: input.routeVersionId, updated_at: receiptToken },
          deletedIds: ["child"], structural: true, needsReload: true };
      });
    });
    await settleDeferredEffects();
    act(() => {
      input.document.transaction(() => {
        input.document.setConfirmedVersion((version) => version && { ...version, updated_at: latest });
        input.document.acceptItems([createItem("child", { quantity: 3 }), createItem("kept")]);
        input.document.enqueueItem("child", { quantity: 4 });
      });
    });
    await act(async () => { reply.resolve(); await pending; });
    expect(input.document.getSnapshot().version?.updated_at).toBe(latest);
    expect(input.document.getSnapshot().confirmedItems.find((item) => item.id === "child")?.quantity).toBe(3);
    expect(input.document.getSnapshot().items.find((item) => item.id === "child")?.quantity).toBe(4);
    expect(input.document.getPendingUpdates().get("child")).toEqual({ quantity: 4 });
    expect(input.applyVersionFlushResult).not.toHaveBeenCalled();
  });

  it("publishes a structural deletion together with its confirmed token", async () => {
    const input = withDocument(createInput({ items: [createItem("child"), createItem("kept")] }));
    input.getVersionSnapshot = () => input.document.getSnapshot().version;
    input.applyVersionFlushResult = ({ updatedAt }) => {
      input.document.setConfirmedVersion((version) => version && { ...version, updated_at: updatedAt });
    };
    renderHook(() => useEstimateEditorSyncController(input));
    await settleDeferredEffects();
    const observed: Array<{ token: string | undefined; ids: string[] }> = [];
    const stop = input.document.subscribe(() => observed.push({
      token: input.document.getSnapshot().version?.updated_at,
      ids: input.document.getSnapshot().confirmedItems.map((item) => item.id),
    }));
    await act(async () => {
      await runEstimateEditorMutation(input.routeVersionId, undefined, async () => ({
        value: undefined, version: { id: input.routeVersionId, updated_at: "2026-07-15T08:00:02.000Z" },
        deletedIds: ["child"], structural: true,
      }));
    });
    stop();
    expect(observed).toEqual([{ token: "2026-07-15T08:00:02.000Z", ids: ["kept"] }]);
    expect(input.document.getSnapshot().items.map((item) => item.id)).toEqual(["kept"]);
  });

  it("does not invalidate an in-flight save for a UUID casing-only change", async () => {
    const input = withDocument(createInput());
    const save = createDeferred<ReturnType<typeof createBatchResult>>();
    mocks.batchEstimateOperations.mockReturnValueOnce(save.promise);
    const { result, rerender } = renderHook((props: ControllerInput) => useEstimateEditorSyncController(props), {
      initialProps: input,
    });
    await settleDeferredEffects();
    act(() => { result.current.actions.enqueueItemUpdate("line-1", { quantity: 2 }); });
    let pending!: Promise<unknown>;
    act(() => { pending = result.current.actions.flushBufferedItemUpdates(); });
    rerender({ ...input, routeVersionId: input.routeVersionId.toUpperCase(),
      currentUserId: input.currentUserId!.toUpperCase(), currentTenantId: input.currentTenantId!.toUpperCase() });
    await act(async () => {
      save.resolve(createBatchResult(input.routeVersionId, "2026-07-15T08:00:01.000Z"));
      await pending;
    });
    expect(input.applyVersionFlushResult).toHaveBeenCalledTimes(1);
    expect(input.document.getSnapshot().confirmedItems[0].quantity).toBe(2);
    expect(input.document.getSnapshot().inFlightCount).toBe(0);
  });

  it("captures the current document draft on conflict even before its consumer rerenders", async () => {
    const input = withDocument(createInput());
    mocks.batchEstimateOperations.mockRejectedValueOnce(createApiConflict());
    const { result } = renderHook(() => useEstimateEditorSyncController(input));
    await settleDeferredEffects();
    act(() => {
      input.document.setDraftItems((items) => items.map((item) => ({ ...item, title: "New local title" })));
      result.current.actions.enqueueItemUpdate("line-1", { title: "New local title" });
    });
    await act(async () => { await result.current.actions.flushBufferedItemUpdates(); });
    const conflictDraft = readStoragePayload(window.sessionStorage, conflictStorageKey(input.routeVersionId)) as {
      items: EstimateItem[];
    };
    expect(conflictDraft.items[0].title).toBe("New local title");
    expect(input.document.getPendingUpdates().size).toBe(0);
    expect(result.current.state.hasRestorableDraft).toBe(true);
  });
});
