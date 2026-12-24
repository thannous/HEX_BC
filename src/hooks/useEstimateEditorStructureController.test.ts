// @vitest-environment jsdom

import { act,cleanup,renderHook } from "@testing-library/react";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

const clientMocks = vi.hoisted(() => ({
  deleteEstimateItem: vi.fn(),
  duplicateEstimateSection: vi.fn(),
  fetchEstimateEditorData: vi.fn(),
  insertAssemblyIntoVersion: vi.fn(),
  insertTemplateIntoVersion: vi.fn(),
}));

vi.mock("@/lib/estimates/items-client", () => ({
  deleteEstimateItem: clientMocks.deleteEstimateItem,
}));
vi.mock("@/lib/estimates/section-copy-client", () => ({
  duplicateEstimateSection: clientMocks.duplicateEstimateSection,
}));
vi.mock("@/lib/estimates/editor-read-client", () => ({
  fetchEstimateEditorData: clientMocks.fetchEstimateEditorData,
}));
vi.mock("@/lib/estimates/assemblies-client", () => ({
  insertAssemblyIntoVersion: clientMocks.insertAssemblyIntoVersion,
}));
vi.mock("@/lib/estimates/templates-client", () => ({
  insertTemplateIntoVersion: clientMocks.insertTemplateIntoVersion,
}));

import type { EstimateEditorHistoryCommand } from "@/hooks/useEstimateEditorHistoryController";
import { useEstimateEditorStructureController } from "@/hooks/useEstimateEditorStructureController";
import { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import { parseEstimateEditorData } from "@/lib/estimates/editor-read-contracts";
import { prepareEstimateEditorRead } from "@/lib/estimates/editor-read-snapshot";
import { createEstimateEditorResponseFixture } from "@/test/fixtures/estimate-editor-response";
import type {
EditorEstimateItem,
EstimateItem,
EstimateVersionRow,
} from "@/lib/estimates/editor-items";

function createItem(
  id: string,
  overrides: Partial<EstimateItem> = {}
): EstimateItem {
  return {
    id,
    version_id: "version-1",
    parent_id: null,
    item_type: "line",
    position: 1,
    title: id,
    ...overrides,
  } as EstimateItem;
}

function createVersion(id = "version-1", updatedAt = "token-initial") {
  return {
    id,
    updated_at: updatedAt,
  } as EstimateVersionRow;
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve;
    reject = innerReject;
  });
  return { promise, reject, resolve };
}

function createDuplicateResult(
  versionToken: { id: string; updated_at: string } | null
) {
  return {
    duplicatedSectionId: "section-copy",
    sourceVersionId: "version-1",
    targetVersionId: "version-1",
    copiedItemCount: 2,
    versionToken,
  };
}

function createHarness(input?: {
  document?: EstimateEditorDocument;
  items?: EditorEstimateItem[];
  version?: EstimateVersionRow | null;
  isMutationBlocked?: boolean;
  conflictHandled?: boolean;
  convertV3Items?: Parameters<typeof useEstimateEditorStructureController>[0]["convertV3Items"];
  undoV3Insertion?: Parameters<typeof useEstimateEditorStructureController>[0]["undoV3Insertion"];
}) {
  let items = input?.items ?? [];
  let version =
    input && "version" in input ? (input.version ?? null) : createVersion();
  const applyVersionToken = vi.fn();
  const clearHistory = vi.fn();
  const ensureGroupedActionCanProceed = vi.fn().mockResolvedValue(true);
  const handleVersionConflict = vi
    .fn()
    .mockReturnValue(input?.conflictHandled ?? false);
  const pushHistoryCommand = vi.fn();
  const reloadItems = vi.fn().mockResolvedValue(undefined);
  const reportError = vi.fn();
  const setTotalsOutOfSync = vi.fn();
  const highlightItems = vi.fn();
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

  const rendered = renderHook(() =>
    useEstimateEditorStructureController({
      document: input?.document,
      routeVersionId: version?.id ?? "version-1",
      isMutationBlocked: input?.isMutationBlocked ?? false,
      mutationBlockedMessage: "Mutation interdite.",
      getItemsSnapshot: () => input?.document ? input.document.getSnapshot().items : items,
      getVersionSnapshot: () => input?.document ? input.document.getSnapshot().version : version,
      setItems,
      setTotalsOutOfSync,
      reportError,
      resolveErrorMessage: (message) => `public:${message}`,
      applyVersionToken,
      handleVersionConflict,
      ensureGroupedActionCanProceed,
      pushHistoryCommand,
      reloadItems,
      convertV3Items: input?.convertV3Items,
      undoV3Insertion: input?.undoV3Insertion,
      clearHistory,
      highlightItems,
    })
  );

  return {
    ...rendered,
    applyVersionToken,
    clearHistory,
    highlightItems,
    ensureGroupedActionCanProceed,
    getItems: () => input?.document ? input.document.getSnapshot().items : items,
    handleVersionConflict,
    pushHistoryCommand,
    reloadItems,
    reportError,
    setItems,
    setTotalsOutOfSync,
    setVersion: (nextVersion: EstimateVersionRow | null) => {
      version = nextVersion;
      rendered.rerender();
    },
  };
}

function readHistoryCommand(
  pushHistoryCommand: ReturnType<typeof vi.fn>,
  index = 0
): EstimateEditorHistoryCommand {
  const command = pushHistoryCommand.mock.calls[index]?.[0];
  if (!command) {
    throw new Error("Expected an editor history command.");
  }
  return command as EstimateEditorHistoryCommand;
}

beforeEach(() => {
  vi.resetAllMocks();
  clientMocks.deleteEstimateItem.mockImplementation(async (versionId: string, itemId: string) => ({
    versionToken: { id: versionId, updated_at: "2026-10-28T10:00:00.123458Z" },
    deletedIds: [itemId],
  }));
  clientMocks.fetchEstimateEditorData.mockResolvedValue({
    version: createVersion("version-1", "token-refreshed"),
  });
});

afterEach(() => {
  cleanup();
});

describe("useEstimateEditorStructureController insertions", () => {
  it("does not start a structure mutation when the autosave barrier refuses", async () => {
    const harness = createHarness();
    harness.ensureGroupedActionCanProceed.mockResolvedValueOnce(false);

    await act(async () => {
      await harness.result.current.actions.insertAssembly("assembly-1", null);
    });

    expect(harness.ensureGroupedActionCanProceed).toHaveBeenCalledWith(
      "insérer l'assemblage"
    );
    expect(clientMocks.insertAssemblyIntoVersion).not.toHaveBeenCalled();
    expect(harness.pushHistoryCommand).not.toHaveBeenCalled();
  });

  it("serializes structure mutations while the first request is active", async () => {
    const deferred = createDeferred<EstimateItem[]>();
    clientMocks.insertAssemblyIntoVersion.mockReturnValueOnce(deferred.promise);
    const harness = createHarness();

    let firstRequest!: Promise<void | boolean>;
    await act(async () => {
      firstRequest = harness.result.current.actions.insertAssembly(
        "assembly-1",
        null
      );
      await Promise.resolve();
    });

    await act(async () => {
      await harness.result.current.actions.insertTemplate("template-1", null);
    });

    expect(clientMocks.insertAssemblyIntoVersion).toHaveBeenCalledTimes(1);
    expect(clientMocks.insertTemplateIntoVersion).not.toHaveBeenCalled();
    expect(harness.reportError).toHaveBeenLastCalledWith(
      "Une modification de structure est déjà en cours. Patientez avant de réessayer."
    );

    await act(async () => {
      deferred.resolve([]);
      await firstRequest;
    });
  });
});

describe("document-owned structure transitions", () => {
  function connected(convertV3Items?: Parameters<typeof useEstimateEditorStructureController>[0]["convertV3Items"],
    undoV3Insertion?: Parameters<typeof useEstimateEditorStructureController>[0]["undoV3Insertion"]) {
    const wire = createEstimateEditorResponseFixture();
    const data = parseEstimateEditorData(wire, wire.version.id);
    const prepared = prepareEstimateEditorRead(data, false);
    const scope = { actorId: "actor-1", tenantId: data.version.tenant_id, versionId: data.version.id };
    const document = new EstimateEditorDocument(scope);
    document.acceptRead(prepared);
    clientMocks.fetchEstimateEditorData.mockResolvedValue(data);
    const harness = createHarness({ document, version: data.version, convertV3Items, undoV3Insertion });
    const acceptServerRead = (items: typeof data.items, updatedAt = "2026-10-28T10:00:00.123457Z") => {
      const lines = items.filter((item) => item.item_type === "line");
      const read = { ...data, items, version: { ...data.version, updated_at: updatedAt,
        content_revision: data.version.content_revision + 1,
        total_ht_cents: lines.reduce((sum, item) => sum + (item.line_total_ht_cents ?? 0), 0),
        total_tax_cents: lines.reduce((sum, item) => sum + (item.line_tax_cents ?? 0), 0),
        total_ttc_cents: lines.reduce((sum, item) => sum + (item.line_total_ttc_cents ?? 0), 0),
      } };
      document.acceptRead(prepareEstimateEditorRead(read, false));
    };
    const queueServerRead = (items: typeof data.items, updatedAt?: string) => {
      harness.reloadItems.mockImplementationOnce(async () => { acceptServerRead(items, updatedAt); });
    };
    return { ...harness, document, data, prepared, scope, acceptServerRead, queueServerRead };
  }

  it("confirms inserted template rows and shifted positions without overwriting a newer local title", async () => {
    const harness = connected();
    const inserted = { ...harness.data.items[0], id: "55555555-5555-4555-8555-555555555555", title: "Ligne template" };
    harness.queueServerRead([{ ...harness.data.items[0], position: 2 }, inserted]);
    const response = createDeferred<EstimateItem[]>();
    clientMocks.insertTemplateIntoVersion.mockReturnValueOnce(response.promise);
    let pending!: Promise<void | boolean>;
    await act(async () => { pending = harness.result.current.actions.insertTemplate("template", null); });
    act(() => harness.document.setDraftItems((items) => items.map((item) => ({ ...item, title: "Saisie pendant insertion" }))));
    await act(async () => { response.resolve([inserted]); await pending; });
    expect(harness.document.getSnapshot().confirmedItems).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: harness.data.items[0].id, position: 2, title: harness.data.items[0].title }),
      inserted,
    ]));
    expect(harness.document.getSnapshot().items.find((item) => item.id === harness.data.items[0].id)?.title).toBe("Saisie pendant insertion");
    expect(harness.setItems).not.toHaveBeenCalled();
  });

  it("rolls back a refused template undo while preserving edits made during its request", async () => {
    const harness = connected();
    const inserted = { ...harness.data.items[0], id: "55555555-5555-4555-8555-555555555555", title: "Ligne template" };
    clientMocks.insertTemplateIntoVersion.mockResolvedValueOnce([inserted]);
    harness.queueServerRead([{ ...harness.data.items[0], position: 2 }, inserted]);
    await act(async () => harness.result.current.actions.insertTemplate("template", null));
    const command = readHistoryCommand(harness.pushHistoryCommand);
    const deletion = createDeferred<{ versionToken: { id: string; updated_at: string }; deletedIds: string[] }>();
    clientMocks.deleteEstimateItem.mockReturnValueOnce(deletion.promise);
    let undo!: ReturnType<EstimateEditorHistoryCommand["undo"]>;
    await act(async () => { undo = command.undo({ isCurrentScope: () => true }); });
    act(() => harness.document.setDraftItems((items) => items.map((item) => ({ ...item, title: "Saisie après annulation" }))));
    await act(async () => {
      const rejection = expect(undo).rejects.toThrow("Refus");
      deletion.reject(new Error("Refus"));
      await rejection;
    });
    expect(harness.document.getSnapshot().items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: inserted.id, title: inserted.title }),
      expect.objectContaining({ id: harness.data.items[0].id, title: "Saisie après annulation" }),
    ]));
    expect(harness.document.getSnapshot().itemOperationCount).toBe(0);
  });

  it("retains acknowledged deletions when a later template root cannot be deleted", async () => {
    const harness = connected();
    const first = { ...harness.data.items[0], id: "55555555-5555-4555-8555-555555555555" };
    const second = { ...first, id: "66666666-6666-4666-8666-666666666666", position: 2 };
    clientMocks.insertTemplateIntoVersion.mockResolvedValueOnce([first, second]);
    harness.queueServerRead([{ ...harness.data.items[0], position: 3 }, first, second]);
    await act(async () => harness.result.current.actions.insertTemplate("template", null));
    clientMocks.deleteEstimateItem.mockResolvedValueOnce({
      versionToken: { id: harness.data.version.id, updated_at: "2026-10-28T10:00:00.123458Z" }, deletedIds: [first.id],
    }).mockRejectedValueOnce(new Error("Deuxième suppression refusée"));
    const command = readHistoryCommand(harness.pushHistoryCommand);
    await act(async () => { await expect(command.undo({ isCurrentScope: () => true })).rejects.toThrow("Deuxième"); });
    expect(harness.document.getSnapshot().confirmedItems.some((item) => item.id === first.id)).toBe(false);
    expect(harness.document.getSnapshot().items.some((item) => item.id === first.id)).toBe(false);
    expect(harness.document.getSnapshot().items.some((item) => item.id === second.id)).toBe(true);
    expect(harness.document.getSnapshot().itemOperationCount).toBe(0);
  });

  describe("undo of an insertion on engine 3", () => {
    /** Two template roots inserted above the only line of the estimate, which moves from position 1 to position 3. */
    async function inserted() {
      const undoV3Insertion = vi.fn();
      const harness = connected(undefined, undoV3Insertion);
      const line = harness.data.items[0];
      const first = { ...line, id: "55555555-5555-4555-8555-555555555555", item_type: "section" as const, position: 1 };
      const child = { ...line, id: "77777777-7777-4777-8777-777777777777", parent_id: first.id };
      const second = { ...line, id: "66666666-6666-4666-8666-666666666666", position: 2 };
      clientMocks.insertTemplateIntoVersion.mockResolvedValueOnce([first, child, second]);
      harness.queueServerRead([{ ...line, position: 3 }, first, child, second]);
      await act(async () => harness.result.current.actions.insertTemplate("template", null));
      const reportError = vi.fn();
      const run = (direction: "undo" | "redo", isCurrentScope = () => true) =>
        readHistoryCommand(harness.pushHistoryCommand)[direction]({ isCurrentScope, reportError });
      return { ...harness, undoV3Insertion, line, first, child, second, run, reportError };
    }
    const ids = (harness: { document: EstimateEditorDocument }) => harness.document.getSnapshot().confirmedItems.map((item) => item.id).sort();
    const positionOf = (harness: { document: EstimateEditorDocument }, id: string) =>
      harness.document.getSnapshot().confirmedItems.find((item) => item.id === id)?.position;

    it("removes every root and puts the following rows back in their places, in one write", async () => {
      const harness = await inserted();
      const token = harness.document.getSnapshot().version!.updated_at;
      harness.undoV3Insertion.mockResolvedValueOnce({ id: harness.data.version.id, updated_at: "2026-10-28T10:00:00.123458Z" });
      await act(async () => { await harness.run("undo"); });
      expect(harness.undoV3Insertion.mock.calls).toEqual([
        [harness.data.version.id, token, [harness.first.id, harness.second.id], harness.line.parent_id, [harness.line.id]],
      ]);
      expect(clientMocks.deleteEstimateItem).not.toHaveBeenCalled();
      expect(ids(harness)).toEqual([harness.line.id]);
      expect(positionOf(harness, harness.line.id)).toBe(1);
      expect(harness.document.getSnapshot().version?.updated_at).toBe("2026-10-28T10:00:00.123458Z");
      expect(harness.document.getSnapshot().itemOperationCount).toBe(0);
    });

    it("keeps every inserted row and says why when the write is refused", async () => {
      const harness = await inserted();
      harness.undoV3Insertion.mockRejectedValueOnce(new Error("Classez la ligne non chiffrée avant de la supprimer."));
      await act(async () => { await expect(harness.run("undo")).rejects.toThrow("Classez"); });
      expect(harness.document.getSnapshot().items.map((item) => item.id).sort())
        .toEqual([harness.line.id, harness.first.id, harness.child.id, harness.second.id].sort());
      expect(positionOf(harness, harness.line.id)).toBe(3);
      expect(harness.reportError).toHaveBeenCalledExactlyOnceWith("public:Classez la ligne non chiffrée avant de la supprimer.");
      expect(harness.document.getSnapshot().itemOperationCount).toBe(0);
    });

    it("leaves the rows of a newer read alone when the answer comes after it", async () => {
      const harness = await inserted();
      const answer = createDeferred<{ id: string; updated_at: string }>();
      harness.undoV3Insertion.mockReturnValueOnce(answer.promise);
      let undo!: ReturnType<EstimateEditorHistoryCommand["undo"]>;
      await act(async () => { undo = Promise.resolve(harness.run("undo")); });
      const newer = { ...harness.line, title: "Lue après l’annulation", position: 1 };
      act(() => harness.acceptServerRead([newer], "2026-10-28T10:00:00.123460Z"));
      await act(async () => {
        answer.resolve({ id: harness.data.version.id, updated_at: "2026-10-28T10:00:00.123458Z" });
        expect(await undo).toBe(false);
      });
      expect(harness.document.getSnapshot().confirmedItems).toEqual([expect.objectContaining({ id: newer.id, title: newer.title })]);
      expect(harness.document.getSnapshot().version?.updated_at).toBe("2026-10-28T10:00:00.123460Z");
    });

    it("sends nothing once the page has moved on, and undoes the rows of the redo afterwards", async () => {
      const harness = await inserted();
      await act(async () => { expect(await harness.run("undo", () => false)).toBe(false); });
      expect(harness.undoV3Insertion).not.toHaveBeenCalled();

      harness.undoV3Insertion.mockResolvedValueOnce({ id: harness.data.version.id, updated_at: "2026-10-28T10:00:00.123458Z" });
      await act(async () => { await harness.run("undo"); });
      const again = { ...harness.second, id: "88888888-8888-4888-8888-888888888888", position: 1 };
      clientMocks.insertTemplateIntoVersion.mockResolvedValueOnce([again]);
      harness.queueServerRead([{ ...harness.line, position: 2 }, again], "2026-10-28T10:00:00.123459Z");
      await act(async () => { await harness.run("redo"); });
      harness.undoV3Insertion.mockResolvedValueOnce({ id: harness.data.version.id, updated_at: "2026-10-28T10:00:00.123460Z" });
      await act(async () => { await harness.run("undo"); });
      expect(harness.undoV3Insertion).toHaveBeenLastCalledWith(harness.data.version.id, "2026-10-28T10:00:00.123459Z",
        [again.id], harness.line.parent_id, [harness.line.id]);
      expect(ids(harness)).toEqual([harness.line.id]);
    });
  });

  it("keeps a newer versioned read when an earlier template deletion receipt arrives", async () => {
    const harness = connected();
    const inserted = { ...harness.data.items[0], id: "55555555-5555-4555-8555-555555555555", title: "Ligne template" };
    clientMocks.insertTemplateIntoVersion.mockResolvedValueOnce([inserted]);
    const confirmedRows = [{ ...harness.data.items[0], position: 2 }, inserted];
    harness.queueServerRead(confirmedRows);
    await act(async () => harness.result.current.actions.insertTemplate("template", null));
    const command = readHistoryCommand(harness.pushHistoryCommand);
    const deletion = createDeferred<{ versionToken: { id: string; updated_at: string }; deletedIds: string[] }>();
    clientMocks.deleteEstimateItem.mockReturnValueOnce(deletion.promise);
    let undo!: ReturnType<EstimateEditorHistoryCommand["undo"]>;
    await act(async () => { undo = command.undo({ isCurrentScope: () => true }); });
    act(() => harness.acceptServerRead(confirmedRows.map((item) => item.id === inserted.id
      ? { ...item, title: "Titre confirmé plus récent" } : item), "2026-10-28T10:00:00.123459Z"));
    harness.setTotalsOutOfSync.mockClear();
    await act(async () => {
      deletion.resolve({ versionToken: { id: harness.data.version.id, updated_at: "2026-10-28T10:00:00.123458Z" }, deletedIds: [inserted.id] });
      expect(await undo).toBe(false);
    });
    expect(harness.document.getSnapshot().version?.updated_at).toBe("2026-10-28T10:00:00.123459Z");
    expect(harness.document.getSnapshot().confirmedItems.find((item) => item.id === inserted.id)?.title).toBe("Titre confirmé plus récent");
    expect(harness.document.getSnapshot().items.find((item) => item.id === inserted.id)?.title).toBe("Titre confirmé plus récent");
    expect(harness.document.getSnapshot().itemOperationCount).toBe(0);
    expect(harness.setTotalsOutOfSync).not.toHaveBeenCalledWith(false);
  });

  it.each(["insertAssembly", "insertTemplate"] as const)("does not publish %s history or highlight for roots absent from the full read", async (action) => {
    const harness = connected();
    const inserted = { ...harness.data.items[0], id: "55555555-5555-4555-8555-555555555555" };
    const insertMock = action === "insertAssembly" ? clientMocks.insertAssemblyIntoVersion : clientMocks.insertTemplateIntoVersion;
    insertMock.mockResolvedValueOnce([inserted]);
    harness.queueServerRead(harness.data.items, "2026-10-28T10:00:00.123459Z");
    await act(async () => { await harness.result.current.actions[action]("source", null); });
    expect(harness.document.getSnapshot().confirmedItems).toEqual(harness.data.items);
    expect(harness.pushHistoryCommand).not.toHaveBeenCalled();
    expect(harness.highlightItems).not.toHaveBeenCalled();
    expect(harness.setTotalsOutOfSync).not.toHaveBeenCalledWith(false);
  });

  it.each(["insertAssembly", "insertTemplate"] as const)("returns false for %s redo when its roots are absent from the full read", async (action) => {
    const harness = connected();
    const inserted = { ...harness.data.items[0], id: "55555555-5555-4555-8555-555555555555" };
    const recreated = { ...inserted, id: "66666666-6666-4666-8666-666666666666" };
    const insertMock = action === "insertAssembly" ? clientMocks.insertAssemblyIntoVersion : clientMocks.insertTemplateIntoVersion;
    insertMock.mockResolvedValueOnce([inserted]).mockResolvedValueOnce([recreated]);
    harness.queueServerRead([...harness.data.items, inserted]);
    await act(async () => { await harness.result.current.actions[action]("source", null); });
    const command = readHistoryCommand(harness.pushHistoryCommand);
    harness.queueServerRead(harness.data.items, "2026-10-28T10:00:00.123459Z");
    harness.setTotalsOutOfSync.mockClear();
    await act(async () => { expect(await command.redo({ isCurrentScope: () => true })).toBe(false); });
    expect(harness.document.getSnapshot().confirmedItems).toEqual(harness.data.items);
    expect(harness.setTotalsOutOfSync).not.toHaveBeenCalledWith(false);
  });

  it("ignores stale actor callbacks and their late insertion replies", async () => {
    const harness = connected();
    const oldInsert = harness.result.current.actions.insertTemplate;
    const response = createDeferred<EstimateItem[]>();
    clientMocks.insertTemplateIntoVersion.mockReturnValueOnce(response.promise);
    let pending!: Promise<void | boolean>;
    await act(async () => { pending = oldInsert("template", null); });
    act(() => {
      harness.document.changeScope({ ...harness.scope, actorId: "actor-2" });
      harness.document.acceptRead(harness.prepared);
    });
    const before = harness.document.getSnapshot();
    await act(async () => { await oldInsert("other-template", null); });
    expect(clientMocks.insertTemplateIntoVersion).toHaveBeenCalledTimes(1);
    await act(async () => { response.resolve([{ ...harness.data.items[0], id: "55555555-5555-4555-8555-555555555555" }]); await pending; });
    expect(harness.document.getSnapshot()).toBe(before);
    expect(harness.pushHistoryCommand).not.toHaveBeenCalled();
  });

  it("rolls back only the failed conversion while preserving a concurrent edit elsewhere", async () => {
    const response = createDeferred<Awaited<ReturnType<NonNullable<Parameters<typeof useEstimateEditorStructureController>[0]["convertV3Items"]>>>>();
    const convert = vi.fn().mockReturnValue(response.promise);
    const harness = connected(convert);
    const other = { ...harness.data.items[0], id: "55555555-5555-4555-8555-555555555555", position: 2 };
    act(() => harness.document.acceptCreatedItem(null, other));
    let pending!: Promise<boolean>;
    await act(async () => { pending = harness.result.current.actions.convertItems([harness.data.items[0].id], "section"); });
    act(() => harness.document.setDraftItems((items) => items.map((item) => ({ ...item, title: "Saisie concurrente" }))));
    await act(async () => { response.reject(new Error("Conversion refusée")); expect(await pending).toBe(false); });
    expect(harness.document.getSnapshot().items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: harness.data.items[0].id, title: harness.data.items[0].title }),
      expect.objectContaining({ id: other.id, title: "Saisie concurrente" }),
    ]));
    expect(harness.document.getSnapshot().itemOperationCount).toBe(0);
  });
});

describe("useEstimateEditorStructureController history", () => {
  it("uses remapped template roots across undo, redo, then undo", async () => {
    const initialItems = [
      createItem("existing", { item_type: "section", position: 1 }),
    ];
    const firstInsertion = [
      createItem("old-root-a", { item_type: "section", position: 2 }),
      createItem("old-child", { parent_id: "old-root-a", position: 1 }),
      createItem("old-root-b", { item_type: "section", position: 3 }),
    ];
    const recreatedInsertion = [
      createItem("new-root-a", { item_type: "section", position: 2 }),
      createItem("new-child", { parent_id: "new-root-a", position: 1 }),
      createItem("new-root-b", { item_type: "section", position: 3 }),
    ];
    clientMocks.insertTemplateIntoVersion
      .mockResolvedValueOnce(firstInsertion)
      .mockResolvedValueOnce(recreatedInsertion);
    const harness = createHarness({ items: initialItems });

    await act(async () => {
      await harness.result.current.actions.insertTemplate("template-1", null);
    });
    const command = readHistoryCommand(harness.pushHistoryCommand);

    await act(async () => {
      await command.undo();
    });

    expect(harness.getItems().map((item) => item.id)).toEqual(["existing"]);
    expect(clientMocks.deleteEstimateItem).toHaveBeenNthCalledWith(
      1,
      "version-1",
      "old-root-a"
    );
    expect(clientMocks.deleteEstimateItem).toHaveBeenNthCalledWith(
      2,
      "version-1",
      "old-root-b"
    );

    await act(async () => {
      await command.redo();
    });

    expect(harness.getItems().map((item) => item.id)).toEqual([
      "existing",
      "new-root-a",
      "new-child",
      "new-root-b",
    ]);

    await act(async () => {
      await command.undo();
    });

    expect(clientMocks.deleteEstimateItem).toHaveBeenNthCalledWith(
      3,
      "version-1",
      "new-root-a"
    );
    expect(clientMocks.deleteEstimateItem).toHaveBeenNthCalledWith(
      4,
      "version-1",
      "new-root-b"
    );
    expect(clientMocks.fetchEstimateEditorData).toHaveBeenCalledTimes(2);
  });
});

describe("useEstimateEditorStructureController route races", () => {
  it("ignores a late token refresh from the previous route generation", async () => {
    const deferredRefresh = createDeferred<{
      version: EstimateVersionRow;
    }>();
    clientMocks.insertAssemblyIntoVersion.mockResolvedValue([
      createItem("assembly-root", { item_type: "section" }),
    ]);
    clientMocks.fetchEstimateEditorData.mockReturnValueOnce(
      deferredRefresh.promise
    );
    const harness = createHarness();

    let request!: Promise<void | boolean>;
    await act(async () => {
      request = harness.result.current.actions.insertAssembly(
        "assembly-1",
        null
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(clientMocks.fetchEstimateEditorData).toHaveBeenCalledWith(
      "version-1"
    );

    act(() => {
      harness.setVersion(createVersion("version-2", "token-version-2"));
    });
    await act(async () => {
      deferredRefresh.resolve({
        version: createVersion("version-1", "late-token-version-1"),
      });
      await request;
    });

    expect(harness.applyVersionToken).not.toHaveBeenCalled();
    expect(harness.pushHistoryCommand).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "assembly",
      call: (
        actions: ReturnType<
          typeof useEstimateEditorStructureController
        >["actions"]
      ) => actions.insertAssembly("assembly-1", null),
      mock: clientMocks.insertAssemblyIntoVersion,
    },
    {
      label: "template",
      call: (
        actions: ReturnType<
          typeof useEstimateEditorStructureController
        >["actions"]
      ) => actions.insertTemplate("template-1", null),
      mock: clientMocks.insertTemplateIntoVersion,
    },
  ])("ignores a late $label response after a version change", async ({ call, mock }) => {
    const deferred = createDeferred<EstimateItem[]>();
    mock.mockReturnValueOnce(deferred.promise);
    const harness = createHarness({
      items: [createItem("existing", { item_type: "section" })],
    });

    let request!: Promise<void | boolean>;
    act(() => {
      request = call(harness.result.current.actions);
    });
    harness.setVersion(createVersion("version-2", "token-version-2"));

    await act(async () => {
      deferred.resolve([
        createItem("late-root", { item_type: "section", position: 2 }),
      ]);
      await request;
    });

    expect(harness.getItems().map((item) => item.id)).toEqual(["existing"]);
    expect(harness.setItems).not.toHaveBeenCalled();
    expect(harness.pushHistoryCommand).not.toHaveBeenCalled();
    expect(harness.applyVersionToken).not.toHaveBeenCalled();
    expect(clientMocks.fetchEstimateEditorData).not.toHaveBeenCalled();
  });

  it("ignores a late duplication response after a version change", async () => {
    const deferred = createDeferred<
      ReturnType<typeof createDuplicateResult>
    >();
    clientMocks.duplicateEstimateSection.mockReturnValueOnce(deferred.promise);
    const harness = createHarness();

    let request!: Promise<void | boolean>;
    act(() => {
      request = harness.result.current.actions.duplicateSection("section-1");
    });
    harness.setVersion(createVersion("version-2", "token-version-2"));

    await act(async () => {
      deferred.resolve(
        createDuplicateResult({
          id: "version-1",
          updated_at: "late-token",
        })
      );
      await request;
    });

    expect(harness.reloadItems).not.toHaveBeenCalled();
    expect(harness.setTotalsOutOfSync).not.toHaveBeenCalled();
    expect(harness.applyVersionToken).not.toHaveBeenCalled();
    expect(clientMocks.fetchEstimateEditorData).not.toHaveBeenCalled();
  });

  it("keeps its actions across renders whose inputs did not change", () => {
    // The editor table props are built from these actions: new ones on every render redraw every row.
    const version = createVersion();
    const input: Parameters<typeof useEstimateEditorStructureController>[0] = {
      routeVersionId: version.id,
      isMutationBlocked: false,
      mutationBlockedMessage: "Mutation interdite.",
      getItemsSnapshot: () => [],
      getVersionSnapshot: () => version,
      setItems: vi.fn(),
      setTotalsOutOfSync: vi.fn(),
      reportError: vi.fn(),
      resolveErrorMessage: (message) => `public:${message}`,
      applyVersionToken: vi.fn(),
      handleVersionConflict: vi.fn().mockReturnValue(false),
      ensureGroupedActionCanProceed: vi.fn().mockResolvedValue(true),
      pushHistoryCommand: vi.fn(),
      reloadItems: vi.fn().mockResolvedValue(undefined),
      clearHistory: vi.fn(),
      highlightItems: vi.fn(),
    };
    const { result, rerender } = renderHook(() => useEstimateEditorStructureController(input));
    const firstActions = result.current.actions;

    rerender();

    expect(result.current.actions).toBe(firstActions);
  });
});
