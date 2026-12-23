// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEstimateEditorHistoryController, type EstimateEditorHistoryCommand } from "@/hooks/useEstimateEditorHistoryController";
import { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import { useEstimateEditorBulkController } from "@/hooks/useEstimateEditorBulkController";
import type {
  EditorEstimateItem,
  EstimateItem,
  EstimateVersionRow,
} from "@/lib/estimates/editor-items";
import { withRederivedFoProvision } from "@/lib/estimates/fo-provision";
import type { EstimateV3EditorWriter } from "@/lib/estimates/v3-editor-writer";

const clientMocks = vi.hoisted(() => ({
  bulkUpdateEstimateItems: vi.fn(),
  deleteEstimateItem: vi.fn(),
}));

vi.mock("@/lib/estimates/items-client", () => ({
  bulkUpdateEstimateItems: clientMocks.bulkUpdateEstimateItems,
  deleteEstimateItem: clientMocks.deleteEstimateItem,
}));

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve;
    reject = innerReject;
  });
  return { promise, resolve, reject };
}

function createVersion(
  overrides: Partial<EstimateVersionRow> = {}
): EstimateVersionRow {
  return {
    id: "version-1",
    updated_at: "token-initial",
    ...overrides,
  } as EstimateVersionRow;
}

function createLine(
  id: string,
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
    tenant_id: "tenant-1",
    version_id: "version-1",
    parent_id: "section-1",
    item_type: "line",
    position: 1,
    title: id,
    aid: null,
    description: null,
    quantity: 1,
    unit_price_ht_cents: 1000,
    tax_rate_bp: 2000,
    k_fo: 1,
    fo_price_origin: null, fo_provision: 1, status_reason: null, was_not_priced: false, offer_choice: null,
    h_mo: 1,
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

// Stands for the editor's persisted-totals calculation: the sums of the rows it receives, so that
// a call on the wrong rows sends wrong totals.
function totalsOf(rows: EditorEstimateItem[]) {
  const lines = rows.filter((row) => row.item_type === "line");
  const sum = (
    key: "line_total_ht_cents" | "line_tax_cents" | "line_total_ttc_cents"
  ) => lines.reduce((total, row) => total + (row[key] ?? 0), 0);
  return {
    total_ht_cents: sum("line_total_ht_cents"),
    total_tax_cents: sum("line_tax_cents"),
    total_ttc_cents: sum("line_total_ttc_cents"),
  };
}

function createBulkResult(updatedAt: string, updatedCount = 1) {
  return {
    updatedCount,
    versionToken: {
      id: "version-1",
      updated_at: updatedAt,
    },
  };
}

type HarnessInput = {
  document?: EstimateEditorDocument;
  items?: EditorEstimateItem[];
  version?: EstimateVersionRow | null;
  isMutationBlocked?: boolean;
  isLaborSplitEnabled?: boolean;
  v3Writer?: EstimateV3EditorWriter;
};

function createHarness(input: HarnessInput = {}) {
  let items = input.items ?? [];
  let version =
    "version" in input ? (input.version ?? null) : createVersion();

  const setItems = vi.fn(
    (
      update:
        | EditorEstimateItem[]
        | ((previous: EditorEstimateItem[]) => EditorEstimateItem[])
    ) => {
      if (input.document) input.document.setDraftItems(update);
      else items = typeof update === "function" ? update(items) : update;
    }
  );
  const setTotalsOutOfSync = vi.fn();
  const reportError = vi.fn();
  const resolveErrorMessage = vi.fn(
    (message: string) => `public:${message}`
  );
  const normalizeLine = vi.fn((item: EditorEstimateItem) => item);
  const computeVersionTotalsPatch = vi.fn(totalsOf);
  const applyVersionToken = vi.fn((updatedAt: string) => {
    if (version) {
      version = { ...version, updated_at: updatedAt };
    }
  });
  const markItemsSynced = vi.fn();
  const ensureGroupedActionCanProceed = vi.fn().mockResolvedValue(true);
  const handleVersionConflict = vi.fn().mockReturnValue(false);
  const triggerVersionReload = vi.fn();
  const pushHistoryCommand = vi.fn();
  const recreateItemsFromSnapshots = vi.fn().mockResolvedValue({
    idMap: new Map<string, string>(),
    createdItems: [],
  });
  const siblingOrderSnapshots: Array<Map<string | null, string[]>> = [];
  const applySiblingOrder = vi.fn(
    async (
      _versionId: string,
      remainingParents: Map<string | null, string[]>,
      _idMap?: Map<string, string>,
      isCurrentScope: () => boolean = () => true
    ) => {
      if (!isCurrentScope()) return;
      // The real helper consumes each acknowledged parent. Keep a copy before
      // consumption: Vitest records the original, mutable Map by reference.
      siblingOrderSnapshots.push(new Map(
        Array.from(remainingParents, ([parentId, ids]) => [parentId, [...ids]])
      ));
      remainingParents.clear();
    }
  );

  const rendered = renderHook(() =>
    useEstimateEditorBulkController({
      document: input.document,
      isMutationBlocked: input.isMutationBlocked ?? false,
      mutationBlockedMessage: "Mutation interdite.",
      isLaborSplitEnabled: input.isLaborSplitEnabled ?? true,
      getItemsSnapshot: () => input.document?.getSnapshot().items ?? items,
      getVersionSnapshot: () => input.document?.getSnapshot().version ?? version,
      setItems,
      setTotalsOutOfSync,
      reportError,
      resolveErrorMessage,
      normalizeLine,
      computeVersionTotalsPatch,
      applyVersionToken,
      markItemsSynced,
      ensureGroupedActionCanProceed,
      handleVersionConflict,
      triggerVersionReload,
      pushHistoryCommand,
      recreateItemsFromSnapshots,
      applySiblingOrder,
      v3Writer: input.v3Writer,
    })
  );

  return {
    ...rendered,
    getItems: () => input.document?.getSnapshot().items ?? items,
    getVersion: () => input.document?.getSnapshot().version ?? version,
    setItems,
    setTotalsOutOfSync,
    reportError,
    resolveErrorMessage,
    normalizeLine,
    computeVersionTotalsPatch,
    applyVersionToken,
    ensureGroupedActionCanProceed,
    handleVersionConflict,
    triggerVersionReload,
    pushHistoryCommand,
    recreateItemsFromSnapshots,
    applySiblingOrder,
    siblingOrderSnapshots,
  };
}

function readHistoryCommand(
  pushHistoryCommand: ReturnType<typeof vi.fn>,
  index = 0
): EstimateEditorHistoryCommand {
  const command = pushHistoryCommand.mock.calls[index]?.[0];
  if (!command) throw new Error("Expected an editor history command.");
  return command as EstimateEditorHistoryCommand;
}

beforeEach(() => {
  clientMocks.bulkUpdateEstimateItems.mockReset().mockResolvedValue(
    createBulkResult("token-next")
  );
  clientMocks.deleteEstimateItem.mockReset().mockImplementation(async (versionId: string, id: string) => ({
    versionToken: { id: versionId, updated_at: "token-delete" }, deletedIds: [id],
  }));
});

afterEach(() => {
  cleanup();
});

describe("useEstimateEditorBulkController", () => {
  it("rejects an outdated sale after the save barrier, before changing any PU", async () => {
    const item = createLine("line-1");
    const harness = createHarness({ items: [item], version: { ...createVersion(), updated_at: "2026-01-01T12:00:00.000002Z" } });
    await act(async () => {
      expect(await harness.result.current.actions.applyBulkCellPatches([{ itemId: item.id,
        expectedVersion: { id: "version-1", token: "2026-01-01T12:00:00.000001Z" }, patch: { imposed_pu_ht_cents: 3150 },
      }])).toBe(false);
    });
    expect(harness.setItems).not.toHaveBeenCalled();
  });

  it("lets the grouped-action barrier block every bulk mutation", async () => {
    const line = createLine("line-1");
    const harness = createHarness({ items: [line] });
    harness.ensureGroupedActionCanProceed.mockResolvedValue(false);

    await act(async () => {
      await harness.result.current.actions.applyBulkMajoration([line.id], 1.5);
      await harness.result.current.actions.bulkDeleteLines([line.id]);
      await harness.result.current.actions.bulkMoveLines([line.id], "target");
      await harness.result.current.actions.bulkSetCategory(
        [line.id],
        "category-new"
      );
      await harness.result.current.actions.bulkSetLaborRole(
        [line.id],
        "role-new"
      );
      await harness.result.current.actions.applyBulkCellPatches([
        { itemId: line.id, patch: { quantity: 4 } },
      ]);
    });

    expect(
      harness.ensureGroupedActionCanProceed.mock.calls.map(([label]) => label)
    ).toEqual([
      "appliquer la majoration en lot",
      "supprimer les lignes sélectionnées",
      "déplacer les lignes sélectionnées",
      "appliquer la catégorie en lot",
      "appliquer le rôle MO en lot",
      "modifier les cellules sélectionnées",
    ]);
    expect(harness.getItems()).toEqual([line]);
    expect(harness.setItems).not.toHaveBeenCalled();
    expect(harness.normalizeLine).not.toHaveBeenCalled();
    expect(clientMocks.bulkUpdateEstimateItems).not.toHaveBeenCalled();
    expect(clientMocks.deleteEstimateItem).not.toHaveBeenCalled();
    expect(harness.pushHistoryCommand).not.toHaveBeenCalled();
  });

  it("keeps both edits when one save barrier releases two bulk actions together", async () => {
    const line = createLine("line-1");
    const harness = createHarness({ items: [line] });
    const barrier = createDeferred<boolean>();
    harness.ensureGroupedActionCanProceed.mockReturnValue(barrier.promise);

    await act(async () => {
      const majoration = harness.result.current.actions.applyBulkMajoration([line.id], 2);
      const category = harness.result.current.actions.bulkSetCategory([line.id], "category-new");
      barrier.resolve(true);
      await Promise.all([majoration, category]);
    });

    // The second action reads the line the first one has just changed.
    expect(harness.getItems()[0]).toMatchObject({ h_mo_majoration: 2, category_id: "category-new" });
    expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(2);
  });

  it("writes the grid cells of several lines in one request and one history entry", async () => {
    const lineA = createLine("line-a", { quantity: 1, k_fo: 1 });
    const lineB = createLine("line-b", { quantity: 2, k_fo: 1 });
    const untouched = createLine("line-c", { quantity: 3 });
    const section = { ...createLine("section-1"), item_type: "section" as const, parent_id: null };
    const harness = createHarness({ items: [section, lineA, lineB, untouched] });

    let written: boolean | undefined;
    await act(async () => {
      written = await harness.result.current.actions.applyBulkCellPatches([
        { itemId: lineA.id, patch: { quantity: 10 } },
        // Two cells of the same line reach the server as one row.
        { itemId: lineA.id, patch: { k_fo: 1.2 } },
        { itemId: lineB.id, patch: { quantity: 20 } },
        // A section title is not a line: the grouped write leaves it alone.
        { itemId: section.id, patch: { title: "Autre lot" } },
        { itemId: "unknown", patch: { quantity: 99 } },
      ]);
    });

    expect(written).toBe(true);
    expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1);
    const updates = clientMocks.bulkUpdateEstimateItems.mock.calls[0][2] as Array<{ id: string }>;
    expect(updates.map((update) => update.id)).toEqual([lineA.id, lineB.id]);
    expect(harness.normalizeLine).toHaveBeenCalledTimes(2);
    expect(harness.getItems()).toEqual([
      section,
      expect.objectContaining({ id: lineA.id, quantity: 10, k_fo: 1.2 }),
      expect.objectContaining({ id: lineB.id, quantity: 20, k_fo: 1 }),
      untouched,
    ]);

    expect(harness.pushHistoryCommand).toHaveBeenCalledTimes(1);
    const command = readHistoryCommand(harness.pushHistoryCommand);
    expect(command.label).toBe("bulk-cell-patch");

    await act(async () => {
      await command.undo();
    });
    expect(harness.getItems()).toEqual([
      section,
      expect.objectContaining({ id: lineA.id, quantity: 1, k_fo: 1 }),
      expect.objectContaining({ id: lineB.id, quantity: 2, k_fo: 1 }),
      untouched,
    ]);

    await act(async () => {
      await command.redo();
    });
    expect(harness.getItems()).toEqual([
      section,
      expect.objectContaining({ id: lineA.id, quantity: 10, k_fo: 1.2 }),
      expect.objectContaining({ id: lineB.id, quantity: 20, k_fo: 1 }),
      untouched,
    ]);
    expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(3);
  });

  // N39: a role applied to a selection is labor, as when typed on one line. The full line is written with its
  // nature, so a « Fournitures seules » line left as is would reach the server as a blocking « Nature de ligne
  // incohérente ».
  it("turns supply-only lines into supply and labor when a role is applied to the selection, and undoes it", async () => {
    const supplyOnly = createLine("line-supply", { line_nature: "supply_only", h_mo: 0 });
    const laborOnly = createLine("line-labor", { line_nature: "labor_only", unit_price_ht_cents: 0 });
    const poseOnly = createLine("line-pose", { line_nature: "pose_only", unit_price_ht_cents: 0 });
    const harness = createHarness({ items: [supplyOnly, laborOnly, poseOnly], isLaborSplitEnabled: false });

    await act(async () => {
      await harness.result.current.actions.bulkSetLaborRole([supplyOnly.id, laborOnly.id, poseOnly.id], "role-plombier");
    });

    const natures = () => harness.getItems().map((item) => [item.id, item.labor_role_id, item.line_nature]);
    expect(natures()).toEqual([
      [supplyOnly.id, "role-plombier", "supply_and_labor"],
      [laborOnly.id, "role-plombier", "labor_only"],
      [poseOnly.id, "role-plombier", "pose_only"],
    ]);
    const updates = clientMocks.bulkUpdateEstimateItems.mock.calls[0][2] as Array<{ id: string; updates: { line_nature?: string } }>;
    expect(updates.find((update) => update.id === supplyOnly.id)?.updates).toMatchObject({ line_nature: "supply_and_labor" });

    const command = readHistoryCommand(harness.pushHistoryCommand);
    await act(async () => {
      await command.undo();
    });
    expect(natures()).toEqual([
      [supplyOnly.id, null, "supply_only"],
      [laborOnly.id, null, "labor_only"],
      [poseOnly.id, null, "pose_only"],
    ]);
    // Undo writes the original nature back, or the server would keep the promoted one.
    const undoUpdates = clientMocks.bulkUpdateEstimateItems.mock.calls[1][2] as Array<{ id: string; updates: { line_nature?: string } }>;
    expect(undoUpdates.find((update) => update.id === supplyOnly.id)?.updates).toMatchObject({ line_nature: "supply_only" });

    // Clearing the role keeps the nature: a missing value never demotes a line.
    await act(async () => {
      await command.redo();
      await harness.result.current.actions.bulkSetLaborRole([supplyOnly.id], null);
    });
    expect(natures()[0]).toEqual([supplyOnly.id, null, "supply_and_labor"]);
  });

  it("applies the role to the workshop and site roles too in split mode, with the same nature rule", async () => {
    const supplyOnly = createLine("line-supply", { line_nature: "supply_only", h_mo: 0 });
    const harness = createHarness({ items: [supplyOnly], isLaborSplitEnabled: true });

    await act(async () => {
      await harness.result.current.actions.bulkSetLaborRole([supplyOnly.id], "role-plombier");
    });

    expect(harness.getItems()[0]).toMatchObject({
      labor_role_id: "role-plombier",
      labor_role_atelier_id: "role-plombier",
      labor_role_chantier_id: "role-plombier",
      line_nature: "supply_and_labor",
    });
  });

  it("does nothing for an empty batch, a batch without a line, or a missing version", async () => {
    const section = { ...createLine("section-1"), item_type: "section" as const, parent_id: null };
    const harness = createHarness({ items: [section] });

    // The answer tells the grid that nothing was written, so it holds back the rest of the gesture.
    const answers: boolean[] = [];
    await act(async () => {
      answers.push(await harness.result.current.actions.applyBulkCellPatches([]));
    });
    expect(harness.ensureGroupedActionCanProceed).not.toHaveBeenCalled();

    await act(async () => {
      answers.push(
        await harness.result.current.actions.applyBulkCellPatches([
          { itemId: section.id, patch: { title: "Autre lot" } },
        ])
      );
    });
    expect(clientMocks.bulkUpdateEstimateItems).not.toHaveBeenCalled();
    expect(harness.pushHistoryCommand).not.toHaveBeenCalled();

    const line = createLine("line-1");
    const withoutVersion = createHarness({ items: [line], version: null });
    await act(async () => {
      answers.push(
        await withoutVersion.result.current.actions.applyBulkCellPatches([
          { itemId: line.id, patch: { quantity: 4 } },
        ])
      );
    });
    expect(answers).toEqual([false, false, false]);
    expect(withoutVersion.reportError).toHaveBeenCalledWith("Version introuvable.");
    expect(clientMocks.bulkUpdateEstimateItems).not.toHaveBeenCalled();
    expect(withoutVersion.getItems()).toEqual([line]);
  });

  it("keeps the live FO provision of a v3 line when a bulk edit is undone or redone (TI-534)", async () => {
    const TUBE = "8f9a1b2c-0000-4000-8000-000000000041";
    const legacy = createLine("line-1", { category_id: "category-old", supply_type_id: TUBE, fo_price_origin: null, fo_provision: 1 });
    const v3Writer: EstimateV3EditorWriter = {
      deleteItems: vi.fn(),
      updateItems: vi.fn().mockResolvedValue({ id: "version-1", updated_at: "token-v3" }),
      buildInsertPayload: vi.fn(),
      buildUpdatePayload: vi.fn((item: EstimateItem) => ({ category_id: item.category_id })),
    };
    const harness = createHarness({ items: [legacy], version: createVersion({ calc_engine_version: 3 }), v3Writer });
    harness.normalizeLine.mockImplementation((item) => withRederivedFoProvision(
      harness.getItems().find((candidate) => candidate.id === item.id), item, new Map([[TUBE, 1.03]])));

    await act(async () => {
      await harness.result.current.actions.bulkSetCategory([legacy.id], "category-new");
    });
    const command = readHistoryCommand(harness.pushHistoryCommand);
    // A Type FO change and its undo in between re-derived the tube's provision, on the server as in the editor.
    act(() => {
      harness.setItems((previous) => previous.map((item) => ({ ...item, fo_price_origin: null, fo_provision: 1.03 })));
    });

    await act(async () => {
      await command.undo();
    });
    expect(harness.getItems()[0]).toMatchObject({ category_id: "category-old", fo_price_origin: null, fo_provision: 1.03 });
    await act(async () => {
      await command.redo();
    });
    expect(harness.getItems()[0]).toMatchObject({ category_id: "category-new", fo_price_origin: null, fo_provision: 1.03 });
  });

  it.each([
    {
      name: "ordinary failure",
      error: new Error("bulk failed"),
      isConflict: false,
      expectedError: "public:bulk failed",
    },
    {
      name: "409 conflict",
      error: Object.assign(new Error("version conflict"), { status: 409 }),
      isConflict: true,
      expectedError: null,
    },
  ])(
    "rolls back an optimistic bulk update on $name",
    async ({ error, isConflict, expectedError }) => {
      const line = createLine("line-1", { category_id: "category-old" });
      const deferred = createDeferred<ReturnType<typeof createBulkResult>>();
      clientMocks.bulkUpdateEstimateItems.mockReturnValueOnce(deferred.promise);
      const harness = createHarness({ items: [line] });
      harness.handleVersionConflict.mockImplementation(
        (receivedError) => receivedError === error && isConflict
      );

      let request!: Promise<void>;
      act(() => {
        request = harness.result.current.actions.bulkSetCategory(
          [line.id],
          "category-new"
        );
      });
      await waitFor(() => {
        expect(harness.getItems()[0].category_id).toBe("category-new");
      });

      await act(async () => {
        deferred.reject(error);
        await request;
      });

      expect(harness.getItems()).toEqual([line]);
      expect(harness.handleVersionConflict).toHaveBeenCalledWith(error, {
        persistDraft: true,
      });
      if (expectedError) {
        expect(harness.reportError).toHaveBeenLastCalledWith(expectedError);
      } else {
        expect(harness.reportError).toHaveBeenCalledTimes(1);
        expect(harness.reportError).toHaveBeenCalledWith(null);
      }
      expect(harness.applyVersionToken).not.toHaveBeenCalled();
      expect(harness.pushHistoryCommand).not.toHaveBeenCalled();
    }
  );

  it("undoes and redoes a successful bulk delete with remapped ids", async () => {
    const lineA = createLine("line-a", { position: 1 });
    const survivor = createLine("line-survivor", { position: 2 });
    const lineB = createLine("line-b", { position: 3 });
    const harness = createHarness({ items: [lineA, survivor, lineB] });

    await act(async () => {
      await harness.result.current.actions.bulkDeleteLines([
        lineA.id,
        lineB.id,
      ]);
    });
    expect(harness.getItems()).toEqual([survivor]);
    expect(clientMocks.deleteEstimateItem.mock.calls).toEqual([
      ["version-1", "line-a"],
      ["version-1", "line-b"],
    ]);
    const command = readHistoryCommand(harness.pushHistoryCommand);
    expect(command.label).toBe("bulk-delete-lines");

    const recreatedLineA = createLine("line-a-new", { position: 1 });
    const recreatedLineB = createLine("line-b-new", { position: 3 });
    const idMap = new Map([
      [lineA.id, recreatedLineA.id],
      [lineB.id, recreatedLineB.id],
    ]);
    harness.recreateItemsFromSnapshots.mockResolvedValueOnce({
      idMap,
      createdItems: [recreatedLineA, recreatedLineB],
    });

    await act(async () => {
      await command.undo();
    });
    expect(harness.recreateItemsFromSnapshots).toHaveBeenCalledWith(
      "version-1",
      [lineA, lineB],
      {
        isCurrentScope: expect.any(Function),
        onProgress: expect.any(Function),
      }
    );
    const siblingOrder = harness.siblingOrderSnapshots[0];
    expect(siblingOrder.get("section-1")).toEqual([
      "line-a",
      "line-survivor",
      "line-b",
    ]);
    const remainingParents = harness.applySiblingOrder.mock.calls[0][1];
    expect(remainingParents.size).toBe(0);
    expect(harness.applySiblingOrder).toHaveBeenCalledWith(
      "version-1",
      remainingParents,
      idMap,
      expect.any(Function)
    );
    expect(new Set(harness.getItems().map((item) => item.id))).toEqual(
      new Set(["line-survivor", "line-a-new", "line-b-new"])
    );

    await act(async () => {
      await command.redo();
    });
    expect(clientMocks.deleteEstimateItem).toHaveBeenNthCalledWith(
      3,
      "version-1",
      "line-a-new"
    );
    expect(clientMocks.deleteEstimateItem).toHaveBeenNthCalledWith(
      4,
      "version-1",
      "line-b-new"
    );
    expect(harness.getItems()).toEqual([survivor]);
  });

  it("reloads and reports a partial delete after checking for conflict", async () => {
    const lines = [
      createLine("line-a", { position: 1 }),
      createLine("line-b", { position: 2 }),
      createLine("line-c", { position: 3 }),
    ];
    const failure = new Error("second delete failed");
    clientMocks.deleteEstimateItem
      .mockResolvedValueOnce({ versionToken: { id: "version-1", updated_at: "token-delete" }, deletedIds: ["line-a"] })
      .mockRejectedValueOnce(failure);
    const harness = createHarness({ items: lines });
    harness.handleVersionConflict.mockReturnValue(false);

    await act(async () => {
      await harness.result.current.actions.bulkDeleteLines(
        lines.map((line) => line.id)
      );
    });

    expect(clientMocks.deleteEstimateItem).toHaveBeenCalledTimes(2);
    expect(harness.getItems()).toEqual(lines);
    expect(harness.handleVersionConflict).toHaveBeenCalledWith(failure, {
      persistDraft: true,
    });
    expect(harness.triggerVersionReload).toHaveBeenCalledTimes(1);
    expect(harness.reportError).toHaveBeenLastCalledWith(
      "Suppression partielle détectée (1/3) : public:second delete failed. La version a été rechargee; vérifiez les lignes puis réessayez."
    );
    expect(harness.pushHistoryCommand).not.toHaveBeenCalled();
  });
});


describe("bulk receipts accepted by the document", () => {
  function documentWithLines() {
    const scope = { actorId: "actor-1", tenantId: "tenant-1", versionId: "version-1" };
    const document = new EstimateEditorDocument(scope);
    document.setConfirmedVersion({ ...createVersion({ tenant_id: scope.tenantId, calc_engine_version: 1,
      updated_at: "2026-10-28T10:00:00.123456Z" }), estimate_projects: null });
    document.acceptItems([createLine("line-a"), createLine("line-b", { position: 2 })]);
    return { document, scope };
  }

  it("ignores a stale successful bulk receipt after a newer read, including its success history", async () => {
    const { document } = documentWithLines();
    const request = createDeferred<ReturnType<typeof createBulkResult>>();
    clientMocks.bulkUpdateEstimateItems.mockReturnValueOnce(request.promise);
    const harness = createHarness({ document });
    let completion!: Promise<void>;
    act(() => { completion = harness.result.current.actions.applyBulkMajoration(["line-a"], 2); });
    await waitFor(() => expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1));
    act(() => document.transaction(() => {
      document.setConfirmedVersion((version) => version && { ...version, updated_at: "2026-10-28T10:00:00.123458Z" });
      document.acceptItems(document.getSnapshot().confirmedItems.map((item) => item.id === "line-a" ? { ...item, h_mo_majoration: 3 } : item));
    }));
    await act(async () => { request.resolve(createBulkResult("2026-10-28T10:00:00.123457Z")); await completion; });
    expect(document.getSnapshot().version?.updated_at).toBe("2026-10-28T10:00:00.123458Z");
    expect(document.getSnapshot().items[0].h_mo_majoration).toBe(3);
    expect(document.getSnapshot().confirmedItems[0].h_mo_majoration).toBe(3);
    expect(harness.pushHistoryCommand).not.toHaveBeenCalled();
    expect(harness.setTotalsOutOfSync).not.toHaveBeenCalledWith(false);
  });

  it.each(["undo", "redo"] as const)("keeps the real history pointer when a stale %s receipt is superseded", async (direction) => {
    const { document } = documentWithLines();
    clientMocks.bulkUpdateEstimateItems.mockResolvedValueOnce(createBulkResult("2026-10-28T10:00:00.123457Z"));
    const harness = createHarness({ document });
    const history = renderHook(() => useEstimateEditorHistoryController({ scopeKey: "actor-1:tenant-1:version-1", reportError: vi.fn() }));
    await act(async () => { await harness.result.current.actions.applyBulkMajoration(["line-a"], 2); });
    act(() => { history.result.current.actions.push(readHistoryCommand(harness.pushHistoryCommand)); });
    if (direction === "redo") {
      clientMocks.bulkUpdateEstimateItems.mockResolvedValueOnce(createBulkResult("2026-10-28T10:00:00.123458Z"));
      await act(async () => { await history.result.current.actions.undo(); });
    }
    const pending = createDeferred<ReturnType<typeof createBulkResult>>();
    clientMocks.bulkUpdateEstimateItems.mockReturnValueOnce(pending.promise);
    let completed!: Promise<void>;
    act(() => { completed = history.result.current.actions[direction](); });
    await waitFor(() => expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(direction === "undo" ? 2 : 3));
    act(() => document.transaction(() => {
      document.setConfirmedVersion((version) => version && { ...version, updated_at: "2026-10-28T10:00:00.123460Z" });
      document.acceptItems(document.getSnapshot().confirmedItems.map((item) => item.id === "line-a" ? { ...item, h_mo_majoration: 4 } : item));
    }));
    await act(async () => { pending.resolve(createBulkResult("2026-10-28T10:00:00.123459Z")); await completed; });
    expect(document.getSnapshot().items[0].h_mo_majoration).toBe(4);
    expect(history.result.current.state.canUndo).toBe(direction === "undo");
    expect(history.result.current.state.canRedo).toBe(direction === "redo");
    expect(history.result.current.state.feedback).toBeNull();
  });

  it("publishes accepted rows and their token in one document notification", async () => {
    const { document } = documentWithLines();
    const request = createDeferred<ReturnType<typeof createBulkResult>>();
    clientMocks.bulkUpdateEstimateItems.mockReturnValueOnce(request.promise);
    const harness = createHarness({ document });
    let completion!: Promise<void>;
    act(() => { completion = harness.result.current.actions.applyBulkMajoration(["line-a"], 2); });
    await waitFor(() => expect(clientMocks.bulkUpdateEstimateItems).toHaveBeenCalledTimes(1));
    const observed: Array<{ token: string | undefined; majoration: number }> = [];
    const stop = document.subscribe(() => observed.push({ token: document.getSnapshot().version?.updated_at,
      majoration: document.getSnapshot().confirmedItems[0].h_mo_majoration }));
    await act(async () => { request.resolve(createBulkResult("2026-10-28T10:00:00.123457Z")); await completion; });
    stop();
    expect(observed).toEqual([{ token: "2026-10-28T10:00:00.123457Z", majoration: 2 }]);
  });

  it("stops a legacy multi-delete between requests when the actor changes", async () => {
    const { document, scope } = documentWithLines();
    const initial = document.getSnapshot();
    const request = createDeferred<{ versionToken: { id: string; updated_at: string }; deletedIds: string[] }>();
    clientMocks.deleteEstimateItem.mockReturnValueOnce(request.promise);
    const harness = createHarness({ document });
    let completion!: Promise<void>;
    act(() => { completion = harness.result.current.actions.bulkDeleteLines(["line-a", "line-b"]); });
    await waitFor(() => expect(clientMocks.deleteEstimateItem).toHaveBeenCalledTimes(1));
    act(() => {
      document.changeScope({ ...scope, actorId: "actor-2" });
      document.setConfirmedVersion(initial.version);
      document.acceptItems(initial.confirmedItems);
    });
    await act(async () => { request.resolve({ versionToken: { id: scope.versionId, updated_at: "2026-10-28T10:00:00.123457Z" }, deletedIds: ["line-a"] }); await completion; });
    expect(clientMocks.deleteEstimateItem).toHaveBeenCalledTimes(1);
    expect(document.getSnapshot().confirmedItems).toEqual(initial.confirmedItems);
    expect(harness.pushHistoryCommand).not.toHaveBeenCalled();
  });
});
