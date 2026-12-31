// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEstimateEditorBulkController } from "@/hooks/useEstimateEditorBulkController";
import { useEstimateEditorHistoryController, useTrackedGestures } from "@/hooks/useEstimateEditorHistoryController";
import { useEstimateEditorItemsController } from "@/hooks/useEstimateEditorItemsController";
import { useEstimateEditorOrderingController } from "@/hooks/useEstimateEditorOrderingController";
import { useEstimateEditorPasteController } from "@/hooks/useEstimateEditorPasteController";
import { useEstimateEditorStructureController } from "@/hooks/useEstimateEditorStructureController";
import { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import { registerEstimateEditorMutations, waitForEstimateEditorMutations } from "@/lib/estimates/editor-mutations";
import { parseEstimateEditorData, type EstimateEditorData } from "@/lib/estimates/editor-read-contracts";
import { prepareEstimateEditorRead } from "@/lib/estimates/editor-read-snapshot";
import { ESTIMATE_V3_EDITOR_WRITER, undoEstimateV3Insertion } from "@/lib/estimates/v3-editor-writer";
import { createEstimateEditorResponseFixture } from "@/test/fixtures/estimate-editor-response";

type Row = EstimateEditorData["items"][number];
type Operation = { op: "create" | "update" | "delete" | "reorder"; id: string; data: Partial<Row> & { ordered_ids: string[]; parent_id: string | null } };

const wire = createEstimateEditorResponseFixture();
const data = parseEstimateEditorData(wire, wire.version.id);
const VERSION_ID = data.version.id;
const ACTOR_ID = "55555555-5555-4555-8555-555555555555";
const uid = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const [A, L, Z] = [1, 2, 3].map(uid);
const NOT_UNDONE = "Insertion non annulée : ses lignes ont été déplacées ou d'autres y ont été ajoutées.";
type Editor = Awaited<ReturnType<typeof openEditor>>;
type Gesture = Parameters<Editor["run"]>[0];
/** Long enough for a gesture to have sent its request. */
const sent = async () => { for (let turn = 0; turn < 50; turn += 1) await Promise.resolve(); };

/** A server that holds the rows, refuses a stale list as the database does, and can keep one answer waiting. */
const db = { rows: [] as Row[], tick: 0, next: 100, writes: 0, gate: null as Promise<void> | null };
const line = (id: string, title: string, parentId: string | null, position: number): Row =>
  ({ ...data.items[0], id, title, parent_id: parentId, position });
const section = (id: string, title: string, parentId: string | null, position: number): Row => ({
  ...line(id, title, parentId, position), item_type: "section", quantity: null, unit_price_ht_cents: null, pu_ht_cents: null,
  tax_rate_bp: null, k_fo: null, h_mo: null, k_mo: null, line_total_ht_cents: null, line_tax_cents: null, line_total_ttc_cents: null,
  line_nature: null, unit_code: null, fo_provision: null, h_mo_per_unit: null,
});
const childrenOf = <T extends Pick<Row, "parent_id" | "position">>(rows: readonly T[], parentId: string | null) =>
  rows.filter((row) => row.parent_id === parentId).sort((left, right) => left.position - right.position);
/** "A M1{l1} L": the titles in their order, the content of a section between braces. */
const outline = (rows: ReadonlyArray<Pick<Row, "id" | "parent_id" | "position" | "title" | "item_type">> = db.rows, parentId: string | null = null): string => childrenOf(rows, parentId)
  .map((row) => row.item_type === "section" ? `${row.title}{${outline(rows, row.id)}}` : row.title).join(" ");
const idOf = (title: string) => db.rows.find((row) => row.title === title)!.id;
const idsOf = (titles: string) => titles.split(" ").map(idOf);
const version = () => ({ id: VERSION_ID, updated_at: `2026-10-28T10:00:00.${200000 + db.tick}Z`, content_revision: 4 + db.tick });

class Refused extends Error {}
function removeRow(rows: Row[], id: string) {
  if (!rows.some((row) => row.id === id)) throw new Refused("Élément introuvable.");
  const removed = [id];
  for (const parentId of removed) removed.push(...childrenOf(rows, parentId).map((row) => row.id));
  return { rows: rows.filter((row) => !removed.includes(row.id)), removed };
}
function orderRows(rows: Row[], parentId: string | null, orderedIds: string[]) {
  const known = childrenOf(rows, parentId).map((row) => row.id).sort();
  if (known.join() !== [...orderedIds].sort().join()) throw new Refused("La liste de réordonnancement est obsolète.");
  return rows.map((row) => orderedIds.includes(row.id) ? { ...row, position: orderedIds.indexOf(row.id) + 1 } : row);
}
function createRow(rows: Row[], input: Partial<Row>) {
  if (input.parent_id && !rows.some((row) => row.id === input.parent_id)) throw new Refused("Parent introuvable.");
  const make = input.item_type === "section" ? section : line;
  return make(uid(db.next++), input.title!, input.parent_id ?? null, input.position!);
}

function respond(method: string, url: string, body: Record<string, unknown> & { operations?: Operation[] }): unknown {
  if (url.includes("/templates/")) {
    const after = db.rows.find((row) => row.id === body.afterItemId)!;
    const rows = [section(uid(db.next++), "M1", null, after.position + 1), section(uid(db.next++), "M2", null, after.position + 2)];
    const lines = rows.map((row, index) => line(uid(db.next++), `l${index + 1}`, row.id, 1));
    db.rows = [...db.rows.map((row) => !row.parent_id && row.position > after.position ? { ...row, position: row.position + 2 } : row), ...rows, ...lines];
    db.tick += 1;
    return { items: [...rows, ...lines] };
  }
  if (url.endsWith("/items/move")) {
    const { item_id, from_parent_id, to_parent_id, ordered_source_ids, ordered_target_ids } = body as {
      item_id: string; from_parent_id: string | null; to_parent_id: string | null; ordered_source_ids: string[]; ordered_target_ids: string[];
    };
    const moved = db.rows.map((row) => row.id === item_id ? { ...row, parent_id: to_parent_id } : row);
    db.rows = orderRows(orderRows(moved, from_parent_id, ordered_source_ids), to_parent_id, ordered_target_ids);
    db.tick += 1;
    return { ...body, updated_count: ordered_source_ids.length + ordered_target_ids.length, version: version() };
  }
  if (url.endsWith("/items/reorder")) {
    db.rows = orderRows(db.rows, body.parent_id as string | null, body.ordered_ids as string[]);
    db.tick += 1;
    return { ...body, updated_count: (body.ordered_ids as string[]).length, version: version() };
  }
  if (url.endsWith("/items/bulk")) {
    const updates = body.updates as Array<Partial<Row>>;
    db.rows = db.rows.map((row) => ({ ...row, ...updates.find((update) => update.id === row.id) }));
    db.tick += 1;
    return { updated_count: updates.length, version: version() };
  }
  if (method === "DELETE") {
    const { rows, removed } = removeRow(db.rows, body.id as string);
    db.rows = rows;
    db.tick += 1;
    return { deleted_id: body.id, deleted_ids: removed, version: version() };
  }
  if (url.endsWith("/items")) {
    const item = createRow(db.rows, body as Partial<Row>);
    db.rows = [...db.rows, item];
    db.tick += 1;
    return { item, version: version() };
  }
  let rows = db.rows;
  const results = body.operations!.map((operation, index) => {
    const done = (value: unknown) => ({ index, op: operation.op, status: "ok", data: value });
    if (operation.op === "delete") {
      const removal = removeRow(rows, operation.id);
      rows = removal.rows;
      return done({ deleted_id: operation.id, deleted_ids: removal.removed });
    }
    if (operation.op === "create") {
      const item = createRow(rows, operation.data);
      rows = [...rows, item];
      return done({ item });
    }
    if (operation.op === "update") {
      rows = rows.map((row) => row.id === operation.id ? { ...row, ...operation.data } : row);
      return done({ item: rows.find((row) => row.id === operation.id) });
    }
    rows = orderRows(rows, operation.data.parent_id, operation.data.ordered_ids);
    return done({ ...operation.data, updated_count: operation.data.ordered_ids.length });
  });
  db.rows = rows;
  db.tick += 1;
  return {
    committed: true, results, version: version(), replayed: false, current_version: { ...version(), status: "draft" },
    totals: { total_ht_cents: 0, total_tax_cents: 0, total_ttc_cents: 0 },
    receipt: { operation_key: body.operation_key, actor_id: ACTOR_ID, version_id: VERSION_ID, expected_updated_at: body.concurrency_token,
      operations: body.operations, committed_at: version().updated_at },
  };
}

async function server(input: unknown, init: RequestInit = {}) {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  await db.gate;
  try {
    if (!init.body) return json({ ok: true, data: { ...wire, items: db.rows, version: { ...wire.version, ...version() } } });
    const answer = respond(init.method ?? "GET", String(input).replace(/\?.*/, ""), JSON.parse(String(init.body)));
    db.writes += 1;
    return json({ ok: true, data: answer });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return json({ ok: false, error: { code: "CONFLICT", message: error.message } }, 409);
  }
}

let unregister = () => {};

async function openEditor(engine: 1 | 3) {
  const document = new EstimateEditorDocument({ actorId: ACTOR_ID, tenantId: data.version.tenant_id, versionId: VERSION_ID });
  const read = () => {
    const items = structuredClone(db.rows);
    document.acceptRead(prepareEstimateEditorRead({ ...data, items, version: { ...data.version, ...version(), calc_engine_version: engine } }, false));
  };
  db.rows = [line(A, "A", null, 1), line(L, "L", null, 2), line(Z, "Z", null, 3)];
  read();
  unregister = registerEstimateEditorMutations(VERSION_ID, {
    getToken: () => document.getSnapshot().version?.updated_at ?? null,
    getIdentity: () => ({ actorId: ACTOR_ID, tenantId: data.version.tenant_id, versionId: VERSION_ID }),
    onCommit: ({ version: committed, deletedIds }) => document.transaction(() => {
      document.setConfirmedVersion((current) => current && { ...current, updated_at: committed.updated_at });
      if (deletedIds?.length) document.confirmDeletedItems(deletedIds, undefined, committed);
    }),
    onPendingChange: () => {},
  });
  const reportError = vi.fn();
  const v3Writer = engine === 3 ? ESTIMATE_V3_EDITOR_WRITER : undefined;
  const ensureGroupedActionCanProceed = async () => { await waitForEstimateEditorMutations(VERSION_ID); return true; };
  const reloadItems = async () => { read(); };
  const { result, rerender } = renderHook(({ isReadOnly }) => {
    const history = useEstimateEditorHistoryController({ scopeKey: VERSION_ID, reportError });
    const { trackGesture, push: pushHistoryCommand } = history.actions;
    const common = {
      document, isMutationBlocked: isReadOnly || history.state.isExecuting, isHistoryMutationBlocked: isReadOnly, mutationBlockedMessage: "bloqué",
      getItemsSnapshot: () => document.getSnapshot().items, getVersionSnapshot: () => document.getSnapshot().version,
      setItems: document.setDraftItems, setTotalsOutOfSync: () => {}, reportError, resolveErrorMessage: (message: string) => message,
      pushHistoryCommand, applyVersionToken: () => {}, handleVersionConflict: () => false, triggerVersionReload: () => {},
      ensureGroupedActionCanProceed, reloadItems, isLaborSplitEnabled: false, v3Writer,
    };
    const items = useEstimateEditorItemsController({
      ...common, version: document.getSnapshot().version, settings: document.getSnapshot().settings,
      normalizePatchedItem: (item) => item, enqueueItemUpdate: document.enqueueItem,
    });
    const bulk = useEstimateEditorBulkController({
      ...common, normalizeLine: (item) => item, markItemsSynced: () => {},
      computeVersionTotalsPatch: () => ({ total_ht_cents: 0, total_tax_cents: 0, total_ttc_cents: 0 }),
      recreateItemsFromSnapshots: items.actions.recreateItemsFromSnapshots, applySiblingOrder: items.actions.applySiblingOrder,
    });
    const structure = useEstimateEditorStructureController({
      ...common, routeVersionId: VERSION_ID, undoV3Insertion: engine === 3 ? undoEstimateV3Insertion : undefined,
    });
    const paste = useEstimateEditorPasteController({
      ...common, settings: document.getSnapshot().settings, supplyTypeIdByLowerName: new Map(),
      recreateItemsFromSnapshots: items.actions.recreateItemsFromSnapshots,
    });
    return {
      history,
      items: useTrackedGestures(items.actions, trackGesture),
      bulk: useTrackedGestures(bulk.actions, trackGesture),
      ordering: useTrackedGestures(useEstimateEditorOrderingController(common).actions, trackGesture),
      paste: useTrackedGestures(paste.actions, trackGesture),
      structure: useTrackedGestures(structure.actions, trackGesture),
    };
  }, { initialProps: { isReadOnly: false } });
  const run = (gesture: (editor: typeof result.current) => Promise<unknown>) => act(async () => { await gesture(result.current); });
  return {
    read, run,
    lock: () => rerender({ isReadOnly: true }),
    drag: (titles: string) => run((editor) => editor.ordering.reorder(null, idsOf(titles))),
    insert: () => run((editor) => editor.structure.insertTemplate(uid(999), A)),
    undo: () => run((editor) => editor.history.actions.undo()),
    redo: () => run((editor) => editor.history.actions.redo()),
    /** Types a quantity in the cell of a line; it is not saved. */
    type: (id: string, quantity: number) => { void result.current.items.patchItem(id, { quantity }, { persist: true }); },
    displayed: (id: string) => document.getSnapshot().items.find((item) => item.id === id)?.quantity,
    /** « Annuler » or « Rétablir » pressed while the server has not answered the gesture yet. */
    during: async (gesture: (editor: typeof result.current) => Promise<unknown>, direction: "undo" | "redo") => {
      let answer!: () => void;
      db.gate = new Promise((resolve) => { answer = resolve; });
      let pending!: Promise<unknown>;
      await act(async () => { pending = gesture(result.current); });
      await act(async () => { pending = Promise.all([pending, result.current.history.actions[direction]()]); });
      expect(result.current.history.state.isExecuting).toBe(true);
      await act(async () => { db.gate = null; answer(); await pending; });
    },
    can: () => [result.current.history.state.canUndo, result.current.history.state.canRedo],
    errors: () => { const messages = reportError.mock.calls.map(([message]) => message).filter(Boolean); reportError.mockClear(); return messages; },
    /** The rows as the person sees them. */
    listed: () => outline(document.getSnapshot().items),
    /** What the page holds as confirmed is what the server holds. */
    shown: () => outline(document.getSnapshot().confirmedItems),
  };
}

beforeEach(() => {
  Object.assign(db, { rows: [], tick: 0, next: 100, writes: 0, gate: null });
  vi.stubGlobal("fetch", server);
});
afterEach(() => { cleanup(); unregister(); vi.unstubAllGlobals(); });

describe.each([3, 1] as const)("« Annuler » pressed before the last gesture is answered, engine %s", (engine) => {
  it("undoes the second of two drags, then the first", async () => {
    const editor = await openEditor(engine);
    await editor.drag("Z A L");
    await editor.during((page) => page.ordering.reorder(null, idsOf("L Z A")), "undo");
    expect(outline()).toBe("Z A L");
    await editor.undo();
    expect(outline()).toBe("A L Z");
    await editor.redo();
    await editor.redo();
    expect(outline()).toBe("L Z A");
    expect(editor.shown()).toBe("L Z A");
    expect(editor.errors()).toEqual([]);
  });

  it("goes back through every value of a quantity changed twice", async () => {
    const editor = await openEditor(engine);
    const quantity = () => db.rows.find((row) => row.id === L)!.quantity;
    const start = quantity();
    await editor.run((page) => page.bulk.applyBulkCellPatches([{ itemId: L, patch: { quantity: 20 } }]));
    await editor.during((page) => page.bulk.applyBulkCellPatches([{ itemId: L, patch: { quantity: 30 } }]), "undo");
    expect(quantity()).toBe(20);
    await editor.undo();
    expect(quantity()).toBe(start);
    expect(editor.can()).toEqual([false, true]);
  });

  it.each([
    ["a drag", "reorder"],
    ["the deletion of an inserted line", "delete"],
  ])("undoes %s made after an insertion, then the insertion, then what came before", async (_gesture, kind) => {
    const editor = await openEditor(engine);
    await editor.drag("A Z L");
    await editor.insert();
    expect(outline()).toBe("A M1{l1} M2{l2} Z L");
    await editor.during((page) => kind === "reorder" ? page.ordering.reorder(null, idsOf("A M1 M2 L Z")) : page.items.deleteItem(idOf("l1")), "undo");
    expect(outline()).toBe("A M1{l1} M2{l2} Z L");
    await editor.undo();
    expect(outline()).toBe("A Z L");
    await editor.undo();
    expect(outline()).toBe("A L Z");
    expect(editor.errors()).toEqual([]);
  });

  it.each([
    ["a line being added", "line"],
    ["a template being inserted", "template"],
  ])("undoes %s before the drag that came first", async (_gesture, kind) => {
    const editor = await openEditor(engine);
    await editor.drag("Z A L");
    await editor.during((page) => kind === "line" ? page.items.addLine(null) : page.structure.insertTemplate(uid(999), A), "undo");
    expect(outline()).toBe("Z A L");
    await editor.undo();
    expect(outline()).toBe("A L Z");
    expect(editor.errors()).toEqual([]);
  });

  it("undoes the move of a line into the insertion, then the insertion without that line", async () => {
    const editor = await openEditor(engine);
    await editor.insert();
    await editor.during((page) => page.ordering.move(L, null, idOf("M1"), idsOf("A M1 M2 Z"), [idOf("l1"), L]), "undo");
    expect(outline()).toBe("A M1{l1} M2{l2} L Z");
    await editor.undo();
    expect(outline()).toBe("A L Z");
    expect(editor.shown()).toBe("A L Z");
    expect(editor.errors()).toEqual([]);
  });

  it("puts nothing back over a drag made since the undo", async () => {
    const editor = await openEditor(engine);
    await editor.insert();
    await editor.undo();
    await editor.during((page) => page.ordering.reorder(null, idsOf("Z A L")), "redo");
    expect(outline()).toBe("Z A L");
    await editor.undo();
    expect(outline()).toBe("A L Z");
  });

  it("undoes nothing older when the server refuses the gesture", async () => {
    const editor = await openEditor(engine);
    await editor.drag("Z A L");
    // Added elsewhere: the list of the drag is no longer complete.
    db.rows.push(line(uid(50), "X", null, 9));
    await editor.during((page) => page.ordering.reorder(null, idsOf("L Z A")), "undo");
    expect(outline()).toBe("Z A L X");
    expect(editor.shown()).toBe("Z A L");
    expect(editor.errors()).toEqual(["Impossible de reordonner les lignes."]);
    expect(editor.can()).toEqual([true, false]);
  });
});

describe.each([3, 1] as const)("undo of an insertion, engine %s", (engine) => {
  it.each([
    ["added a line to it", () => { db.rows.push(line(uid(50), "X", idOf("M1"), 2)); }],
    ["moved a line into it", () => { Object.assign(db.rows.find((row) => row.id === L)!, { parent_id: idOf("M1"), position: 2 }); }],
    ["took one of its lines elsewhere", () => { Object.assign(db.rows.find((row) => row.title === "l1")!, { parent_id: null, position: 9 }); }],
  ])("writes nothing once a colleague %s, and still reaches the older commands", async (_change, change) => {
    const editor = await openEditor(engine);
    await editor.run((page) => page.bulk.applyBulkCellPatches([{ itemId: A, patch: { quantity: 20 } }]));
    await editor.insert();
    change();
    db.tick += 1;
    act(() => editor.read());
    const [before, writes] = [outline(), db.writes];

    await editor.undo();
    expect([outline(), db.writes]).toEqual([before, writes]);
    expect(editor.errors()).toEqual([NOT_UNDONE]);
    await editor.undo();
    expect(db.rows.find((row) => row.id === A)!.quantity).toBe(data.items[0].quantity);
    expect(outline()).toBe(before);
  });

  it.each([["its section", "M1"], ["one of its lines", "l1"]])(
    "removes the insertion after %s was deleted then restored under a new identifier", async (_what, title) => {
      const editor = await openEditor(engine);
      await editor.insert();
      const deletedId = idOf(title);
      await editor.run((page) => page.items.deleteItem(deletedId));
      await editor.undo();
      expect(outline()).toBe("A M1{l1} M2{l2} L Z");
      expect(idOf(title)).not.toBe(deletedId);
      await editor.undo();
      expect(outline()).toBe("A L Z");
      expect(editor.errors()).toEqual([]);
    });

  it("removes the insertion after a line added to it was deleted, restored, then undone", async () => {
    const editor = await openEditor(engine);
    await editor.insert();
    await editor.run((page) => page.items.addLine(idOf("M1")));
    const added = childrenOf(db.rows, idOf("M1"))[1];
    await editor.run((page) => page.items.deleteItem(added.id));
    await editor.undo();
    expect(childrenOf(db.rows, idOf("M1"))).toHaveLength(2);
    await editor.undo();
    expect(outline()).toBe("A M1{l1} M2{l2} L Z");
    await editor.undo();
    expect(outline()).toBe("A L Z");
    expect(editor.errors()).toEqual([]);
  });
});

describe.each([3, 1] as const)("undo of added rows, engine %s", (engine) => {
  const gestures: Array<[string, Gesture]> = [
    ["a section added", (page) => page.items.addSection(null)],
    ["a section added below a line", (page) => page.paste.insertSectionBelow(A)],
    ["pasted sections", (page) => page.paste.appendSections(null, ["S1", "S2"], () => {}, () => {})],
  ];

  it.each(gestures)("keeps a line that was already there and now stands in %s", async (_name, gesture) => {
    const editor = await openEditor(engine);
    await editor.drag("A Z L");
    await editor.run(gesture);
    const added = db.rows.find((row) => row.item_type === "section")!;
    Object.assign(db.rows.find((row) => row.id === L)!, { parent_id: added.id, position: 1 });
    db.tick += 1;
    act(() => editor.read());
    const [before, writes] = [outline(), db.writes];

    await editor.undo();
    expect([outline(), db.writes]).toEqual([before, writes]);
    expect(editor.errors()).toEqual([NOT_UNDONE]);
    expect(editor.can()).toEqual([true, false]);
  });

  it.each(gestures)("undoes the move of a line into %s, then the addition without that line, and puts it back", async (_name, gesture) => {
    const editor = await openEditor(engine);
    await editor.run(gesture);
    const added = db.rows.find((row) => row.item_type === "section")!;
    const [start, rest] = [outline(), childrenOf(db.rows, null).map((row) => row.id).filter((id) => id !== L)];
    await editor.run((page) => page.ordering.move(L, null, added.id, rest, [L]));
    await editor.undo();
    expect(outline()).toBe(start);
    await editor.undo();
    expect(outline()).toBe("A L Z");
    await editor.redo();
    expect(outline()).toBe(start);
    expect(editor.errors()).toEqual([]);
  });

  it("removes pasted sections after one of them, then an older line, were deleted and restored under a new identifier", async () => {
    const editor = await openEditor(engine);
    await editor.run(gestures[2][1]);
    for (const title of ["S1", "L"]) {
      const deletedId = idOf(title);
      await editor.run((page) => page.items.deleteItem(deletedId));
      await editor.undo();
      expect(idOf(title)).not.toBe(deletedId);
    }
    await editor.undo();
    expect(outline()).toBe("A L Z");
    expect(editor.errors()).toEqual([]);
  });
});

const additions: Array<[string, Gesture]> = [
  ["template", (page) => page.structure.insertTemplate(uid(999), A)],
  ["line below another", (page) => page.paste.insertLineBelow(A)],
  ["line", (page) => page.items.addLine(null)],
];

describe.each([3, 1] as const)("a gesture made while another is in flight, engine %s", (engine) => {
  const start = data.items[0].quantity;
  const quantities = (editor: Editor) => [editor.displayed(A), editor.displayed(L)];

  it.each(["before", "after"])("undoes the cell typed, then the drag, when « Annuler » comes %s the answer", async (when) => {
    const editor = await openEditor(engine);
    const gesture: Gesture = (page) => {
      const answer = page.ordering.reorder(null, idsOf("Z A L"));
      editor.type(L, 50);
      return answer;
    };
    if (when === "before") await editor.during(gesture, "undo");
    else { await editor.run(gesture); await editor.undo(); }
    expect([outline(), editor.displayed(L)]).toEqual(["Z A L", start]);
    await editor.undo();
    expect([outline(), editor.displayed(L)]).toEqual(["A L Z", start]);
    await editor.redo();
    await editor.redo();
    expect([outline(), editor.displayed(L)]).toEqual(["Z A L", 50]);
    expect(editor.errors()).toEqual([]);
  });

  it.each([["another line", L], ["the same line", A]])("undoes the cell typed on %s, then the grouped change", async (_line, typedId) => {
    const editor = await openEditor(engine);
    await editor.during(async (page) => {
      const answer = page.bulk.applyBulkCellPatches([{ itemId: A, patch: { quantity: 9 } }]);
      await sent();
      editor.type(typedId, 50);
      await answer;
    }, "undo");
    expect(quantities(editor)).toEqual([9, start]);
    await editor.undo();
    expect(quantities(editor)).toEqual([start, start]);
    expect(db.rows.find((row) => row.id === A)!.quantity).toBe(start);
  });

  it("undoes a grouped change that was still waiting for a save before the cell typed on its line meanwhile", async () => {
    const editor = await openEditor(engine);
    await editor.during(async (page) => {
      const drag = page.ordering.reorder(null, idsOf("Z A L"));
      const grouped = page.bulk.applyBulkCellPatches([{ itemId: A, patch: { quantity: 9 } }]);
      await sent();
      editor.type(A, 50);
      await Promise.all([drag, grouped]);
    }, "undo");
    expect([outline(), ...quantities(editor)]).toEqual(["Z A L", 50, start]);
    await editor.undo();
    expect([outline(), ...quantities(editor)]).toEqual(["Z A L", start, start]);
    await editor.undo();
    expect([outline(), ...quantities(editor)]).toEqual(["A L Z", start, start]);
  });

  it.each(additions)("undoes the cell typed, then the %s being added", async (_what, gesture) => {
    const editor = await openEditor(engine);
    await editor.during(async (page) => {
      const answer = gesture(page);
      await sent();
      editor.type(L, 50);
      await answer;
    }, "undo");
    const added = outline();
    expect(added).not.toBe("A L Z");
    expect([editor.listed(), editor.displayed(L)]).toEqual([added, start]);
    await editor.undo();
    expect([editor.listed(), outline()]).toEqual(["A L Z", "A L Z"]);
    await editor.redo();
    await editor.redo();
    expect([editor.listed(), outline(), editor.displayed(L)]).toEqual([added, added, 50]);
    expect(editor.errors()).toEqual([]);
  });

  it.each(additions)("restores a line deleted meanwhile, then removes the %s being added", async (_what, gesture) => {
    const editor = await openEditor(engine);
    await editor.drag("A Z L");
    await editor.during(async (page) => {
      const answer = gesture(page);
      await sent();
      await Promise.all([answer, page.items.deleteItem(L)]);
    }, "undo");
    expect(childrenOf(db.rows, null).map((row) => row.title)).toContain("L");
    expect(outline()).not.toBe("A Z L");
    await editor.undo();
    expect(outline()).toBe("A Z L");
    expect(editor.errors()).toEqual([]);
  });

  it.each([
    ...additions.slice(0, 2),
    ["grouped change", (page) => page.bulk.applyBulkCellPatches([{ itemId: A, patch: { title: "A bis" } }])],
  ] satisfies typeof additions)("undoes a %s that was still waiting for a save, puts it back, and lets nothing new begin meanwhile", async (_what, gesture) => {
    const editor = await openEditor(engine);
    await editor.drag("A Z L");
    let answer!: () => void;
    db.gate = new Promise((resolve) => { answer = resolve; });
    let pending!: Promise<unknown>;
    // The drag stands for the save the gesture waits for.
    await editor.run(async (page) => { pending = Promise.all([page.ordering.reorder(null, idsOf("Z A L")), gesture(page)]); await sent(); });
    await editor.run(async (page) => { pending = Promise.all([pending, page.history.actions.undo()]); });
    await editor.run((page) => page.structure.insertTemplate(uid(998), A));
    await editor.run(gesture);
    expect(editor.errors()).toEqual(["bloqué", "bloqué"]);
    await act(async () => { db.gate = null; answer(); await pending; });

    expect(outline()).toBe("Z A L");
    expect(editor.errors()).toEqual([]);
    expect(editor.can()).toEqual([true, true]);
    await editor.redo();
    expect(outline()).not.toBe("Z A L");
    await editor.undo();
    await editor.undo();
    expect(outline()).toBe("A Z L");
  });

  it("refuses an insertion that was waiting for a save once the page itself has become read-only", async () => {
    const editor = await openEditor(engine);
    let answer!: () => void;
    db.gate = new Promise((resolve) => { answer = resolve; });
    let pending!: Promise<unknown>;
    await editor.run(async (page) => {
      pending = Promise.all([page.ordering.reorder(null, idsOf("Z A L")), page.structure.insertTemplate(uid(999), A)]);
      await sent();
    });
    editor.lock();
    await act(async () => { db.gate = null; answer(); await pending; });
    expect(outline()).toBe("Z A L");
    expect(editor.errors()).toEqual(["bloqué"]);
  });
});

describe.each([3, 1] as const)("history across recreated ids, engine %s", (engine) => {
  it.each(additions.slice(1))("replays deletion of a recreated %s without duplicates", async (_, add) => {
    const editor = await openEditor(engine);
    await editor.run(add);
    const added = db.rows.find((row) => ![A, L, Z].includes(row.id))!;
    const withLine = outline();
    await editor.run((page) => page.items.deleteItem(added.id));
    await editor.undo();
    await editor.undo();
    expect(outline()).toBe("A L Z");
    await editor.redo();
    expect(outline()).toBe(withLine);
    await editor.redo();
    expect([outline(), editor.listed()]).toEqual(["A L Z", "A L Z"]);
    await editor.undo();
    expect(db.rows).toHaveLength(4);
    act(() => editor.read());
    expect([outline(), editor.listed(), editor.shown()]).toEqual([withLine, withLine, withLine]);
    expect(editor.errors()).toEqual([]);
  });

  it("undoes and redoes a drag and a grouped edit across deletion", async () => {
    const editor = await openEditor(engine);
    const start = editor.displayed(L);
    await editor.drag("L A Z");
    await editor.run((page) => page.bulk.applyBulkCellPatches([{ itemId: L, patch: { quantity: 20 } }]));
    await editor.run((page) => page.items.deleteItem(L));
    await editor.undo();
    await editor.undo();
    expect(editor.displayed(idOf("L"))).toBe(start);
    await editor.undo();
    expect(outline()).toBe("A L Z");
    await editor.redo();
    await editor.redo();
    act(() => editor.read());
    expect([outline(), editor.displayed(idOf("L"))]).toEqual(["L A Z", 20]);
    expect(editor.errors()).toEqual([]);
  });
});

describe.each([3, 1] as const)("recreated parent, engine %s", (engine) => {
  it("replays paste and restores a child under the current section", async () => {
    const editor = await openEditor(engine);
    await editor.run((page) => page.items.addSection(null));
    const parent = () => db.rows.find((row) => row.item_type === "section")!.id;
    await editor.run((page) => page.paste.appendSections(parent(), ["Child"], () => {}, () => {}));
    const expected = outline();
    expect(childrenOf(db.rows, parent())).toHaveLength(1);
    await editor.undo();
    await editor.undo();
    await editor.redo();
    await editor.redo();
    expect(outline()).toBe(expected);
    await editor.run((page) => page.items.deleteItem(idOf("Child")));
    await editor.run((page) => page.items.deleteItem(parent()));
    await editor.undo();
    await editor.undo();
    act(() => editor.read());
    expect([outline(), editor.listed()]).toEqual([expected, expected]);
    expect(editor.errors()).toEqual([]);
  });
});

describe.each([3, 1] as const)("gestures before deletion, engine %s", (engine) => {
  it("moves the restored line back and forth across sections", async () => {
    const editor = await openEditor(engine);
    await editor.insert();
    await editor.run((page) => page.ordering.move(L, null, idOf("M1"), idsOf("A M1 M2 Z"), [idOf("l1"), L]));
    await editor.run((page) => page.items.deleteItem(L));
    await editor.undo();
    await editor.undo();
    expect(outline()).toBe("A M1{l1} M2{l2} L Z");
    await editor.redo();
    act(() => editor.read());
    expect(editor.listed()).toBe("A M1{l1 L} M2{l2} Z");
    expect(editor.errors()).toEqual([]);
  });

  it("applies the typed cell to the restored row", async () => {
    const editor = await openEditor(engine);
    const start = editor.displayed(L);
    act(() => editor.type(L, 50));
    await editor.run((page) => page.items.deleteItem(L));
    await editor.undo();
    const restored = idOf("L");
    expect(restored).not.toBe(L);
    await editor.undo();
    expect(editor.displayed(restored)).toBe(start);
    await editor.redo();
    expect(editor.displayed(restored)).toBe(50);
    expect(editor.errors()).toEqual([]);
  });
});
