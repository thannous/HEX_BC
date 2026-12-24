// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** What the server holds, written through the real queue of editor writes. */
const server = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; parent_id: string | null; position: number }>,
  tick: 0,
  writes: [] as string[],
  answerMove: null as Promise<void> | null,
  insertTemplateIntoVersion: vi.fn(),
}));

vi.mock("@/lib/estimates/templates-client", () => ({ insertTemplateIntoVersion: server.insertTemplateIntoVersion }));
vi.mock("@/lib/estimates/items-client", () => ({
  moveEstimateItem: (versionId: string, move: { item_id: string; to_parent_id: string | null; ordered_source_ids: string[]; ordered_target_ids: string[] }) =>
    write(versionId, "move", () => {
      const placeOf = (id: string) => Math.max(move.ordered_source_ids.indexOf(id), move.ordered_target_ids.indexOf(id)) + 1;
      server.rows = server.rows.map((row) => ({ ...row, position: placeOf(row.id) || row.position,
        parent_id: row.id === move.item_id ? move.to_parent_id : row.parent_id }));
    }, server.answerMove),
  deleteEstimateItem: (versionId: string, id: string) => write(versionId, "delete", () => removeRows([id])),
}));

import { createEstimateDeletionRestorer } from "@/hooks/estimate-editor-deletion-history";
import { useEstimateEditorHistoryController } from "@/hooks/useEstimateEditorHistoryController";
import { useEstimateEditorOrderingController } from "@/hooks/useEstimateEditorOrderingController";
import { useEstimateEditorStructureController } from "@/hooks/useEstimateEditorStructureController";
import { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import { registerEstimateEditorMutations, runEstimateEditorMutation, waitForEstimateEditorMutations } from "@/lib/estimates/editor-mutations";
import { parseEstimateEditorData, type EstimateEditorData } from "@/lib/estimates/editor-read-contracts";
import { prepareEstimateEditorRead } from "@/lib/estimates/editor-read-snapshot";
import { createEstimateEditorResponseFixture } from "@/test/fixtures/estimate-editor-response";

type Row = EstimateEditorData["items"][number];

const wire = createEstimateEditorResponseFixture();
const data = parseEstimateEditorData(wire, wire.version.id);
const VERSION_ID = data.version.id;
const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const [ABOVE, LINE, SECTION, CHILD, COLLEAGUE] = [1, 2, 3, 4, 5].map(id);
const NOT_UNDONE = "Insertion non annulée : ses lignes ont été déplacées ou d'autres y ont été ajoutées.";

const token = () => `2026-10-28T10:00:00.${200000 + server.tick}Z`;
function removeRows(ids: string[]) {
  const removed = new Set(ids);
  for (const removedId of removed) server.rows.filter((row) => row.parent_id === removedId).forEach((row) => removed.add(row.id));
  server.rows = server.rows.filter((row) => !removed.has(row.id));
  return [...removed];
}
async function write(versionId: string, name: string, change: () => string[] | void, answer: Promise<void> | null = null) {
  return runEstimateEditorMutation(versionId, undefined, async () => {
    await answer;
    const deletedIds = change() ?? [];
    server.writes.push(name);
    server.tick += 1;
    const versionToken = { id: versionId, updated_at: token() };
    return { value: { versionToken, deletedIds }, version: versionToken };
  });
}

const row = (rowId: string, position: number, parentId: string | null = null, type: Row["item_type"] = "line"): Row =>
  ({ ...data.items[0], id: rowId, title: rowId, parent_id: parentId, position, item_type: type });
const placesOf = (rows: typeof server.rows) => Object.fromEntries(rows.map((item) => [item.id, [item.parent_id, item.position]]));

let unregister = () => {};

/** ABOVE and LINE, then a template inserted between them: a section and its line. */
async function insertedBetween(engine: 1 | 3) {
  const document = new EstimateEditorDocument({ actorId: "actor", tenantId: data.version.tenant_id, versionId: VERSION_ID });
  const read = () => document.acceptRead(prepareEstimateEditorRead(
    { ...data, items: structuredClone(server.rows) as Row[], version: { ...data.version, updated_at: token() } }, false));
  server.rows = [row(ABOVE, 1), row(LINE, 2)];
  read();
  unregister = registerEstimateEditorMutations(VERSION_ID, {
    getToken: () => document.getSnapshot().version?.updated_at ?? null,
    onCommit: ({ version }) => { document.setConfirmedVersion((current) => current && { ...current, updated_at: version.updated_at }); },
    onPendingChange: () => {},
  });
  const reportError = vi.fn();
  const getVersionSnapshot = () => document.getSnapshot().version;
  const { result } = renderHook(() => {
    const history = useEstimateEditorHistoryController({ scopeKey: VERSION_ID, reportError });
    const common = {
      document, isMutationBlocked: false, mutationBlockedMessage: "", getItemsSnapshot: () => document.getSnapshot().items, getVersionSnapshot,
      setItems: document.setDraftItems, setTotalsOutOfSync: () => {}, reportError, resolveErrorMessage: (message: string) => message,
      pushHistoryCommand: history.actions.push,
    };
    return {
      history,
      ordering: useEstimateEditorOrderingController(common),
      structure: useEstimateEditorStructureController({
        ...common, routeVersionId: VERSION_ID, applyVersionToken: () => {}, handleVersionConflict: () => false,
        ensureGroupedActionCanProceed: async () => { await waitForEstimateEditorMutations(VERSION_ID); return true; },
        reloadItems: async () => { read(); },
        undoV3Insertion: engine === 3 ? async (versionId, _token, rootIds, _parentId, orderedIds) =>
          (await write(versionId, "undo", () => {
            removeRows([...rootIds]);
            server.rows = server.rows.map((item) => orderedIds?.includes(item.id) ? { ...item, position: orderedIds.indexOf(item.id) + 1 } : item);
          })).versionToken : undefined,
      }),
    };
  });
  const olderUndo = vi.fn(async () => {});
  act(() => result.current.history.actions.push({ label: "older", undo: olderUndo, redo: async () => {} }));
  server.insertTemplateIntoVersion.mockImplementationOnce(async () => {
    const rows = [row(SECTION, 2, null, "section"), row(CHILD, 1, SECTION)];
    server.rows = [row(ABOVE, 1), row(LINE, 3), ...rows];
    server.tick += 1;
    return rows;
  });
  await act(async () => result.current.structure.actions.insertTemplate("template", ABOVE));
  reportError.mockClear();
  const errors = () => reportError.mock.calls.map(([message]) => message).filter(Boolean);
  const undo = () => act(async () => result.current.history.actions.undo());
  return { result, document, read, undo, errors, olderUndo };
}

beforeEach(() => { Object.assign(server, { rows: [], tick: 0, writes: [], answerMove: null }); });
afterEach(() => { cleanup(); unregister(); });

describe.each([3, 1] as const)("undo of an insertion, engine %s", (engine) => {
  const undoWrite = engine === 3 ? "undo" : "delete";

  it("keeps a line moved into the insertion while its move is unanswered, then undoes the move and the insertion", async () => {
    const { result, undo, errors, document } = await insertedBetween(engine);
    let answer!: () => void;
    server.answerMove = new Promise((resolve) => { answer = resolve; });
    await act(async () => {
      const moving = result.current.ordering.actions.move(LINE, null, SECTION, [ABOVE, SECTION], [CHILD, LINE]);
      const undoing = result.current.history.actions.undo();
      answer();
      await Promise.all([moving, undoing]);
    });
    expect(server.writes).toEqual(["move"]);
    expect(placesOf(server.rows)[LINE]).toEqual([SECTION, 2]);
    expect(errors()).toEqual([NOT_UNDONE]);

    server.answerMove = null;
    await undo();
    expect(placesOf(server.rows)[LINE]).toEqual([null, 3]);
    await undo();
    expect(server.writes).toEqual(["move", "move", undoWrite]);
    expect(server.rows.map((item) => item.id).sort()).toEqual([ABOVE, LINE]);
    expect(placesOf(document.getSnapshot().confirmedItems)).toEqual(placesOf(server.rows));
  });

  it.each([
    ["added a line to it", () => { server.rows.push(row(COLLEAGUE, 2, SECTION)); }],
    ["moved a line into it", () => { server.rows = server.rows.map((item) => item.id === LINE ? { ...item, parent_id: SECTION, position: 2 } : item); }],
    ["took one of its lines elsewhere", () => { server.rows = server.rows.map((item) => item.id === CHILD ? { ...item, parent_id: null, position: 4 } : item); }],
  ])("writes nothing once a colleague %s, and still reaches the older commands", async (_change, change) => {
    const { undo, errors, olderUndo, read } = await insertedBetween(engine);
    change();
    server.tick += 1;
    act(() => { read(); });
    const before = structuredClone(server.rows);

    await undo();
    expect(server.writes).toEqual([]);
    expect(server.rows).toEqual(before);
    expect(errors()).toEqual([NOT_UNDONE]);
    expect(olderUndo).not.toHaveBeenCalled();

    await undo();
    expect(olderUndo).toHaveBeenCalledOnce();
  });

  it.each([["its section", [SECTION, CHILD]], ["one of its lines", [CHILD]]])(
    "removes the insertion after %s was deleted then restored under new identifiers", async (_what, deletedIds) => {
      const { result, undo, errors, olderUndo, read } = await insertedBetween(engine);
      const snapshots = server.rows.filter((item) => deletedIds.includes(item.id)) as Row[];
      removeRows(deletedIds);
      const restorer = createEstimateDeletionRestorer({
        versionId: VERSION_ID, snapshots, siblingOrderByParent: new Map(), itemId: deletedIds[0], plural: false,
        isCurrentVersion: () => true, setItems: () => {}, onRestored: () => {}, applySiblingOrder: async () => {},
        recreateItemsFromSnapshots: async () => {
          const idMap = new Map(deletedIds.map((deletedId, index) => [deletedId, id(10 + index)]));
          const createdItems = snapshots.map((item) => ({ ...item, id: idMap.get(item.id)!, parent_id: idMap.get(item.parent_id ?? "") ?? item.parent_id }));
          server.rows.push(...createdItems);
          server.tick += 1;
          read();
          return { idMap, createdItems };
        },
      });
      act(() => { read(); result.current.history.actions.push({ label: "delete-item", undo: restorer.undo, redo: async () => {} }); });

      await undo();
      expect(server.rows).toHaveLength(4);
      await undo();
      expect(errors()).toEqual([]);
      expect(server.writes).toEqual([undoWrite]);
      expect(server.rows.map((item) => item.id).sort()).toEqual([ABOVE, LINE]);
      await undo();
      expect(olderUndo).toHaveBeenCalledOnce();
    });
});
