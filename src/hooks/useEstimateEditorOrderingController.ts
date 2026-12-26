"use client";

import { currentRowId } from "@/hooks/estimate-editor-deletion-history";
import type { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import { useEstimateEditorItemsOperation } from "@/hooks/useEstimateEditorItemsOperation";

import { useCallback, useMemo, type Dispatch, type SetStateAction } from "react";

import {
  takeHistoryPlace,
  type EstimateEditorHistoryCommand,
  type EstimateEditorHistoryCommandContext,
} from "@/hooks/useEstimateEditorHistoryController";
import { moveEstimateItem, reorderEstimateItems } from "@/lib/estimates/items-client";
import {
  applyInterParentMoveOptimistically,
  isPendingCreateEstimateItem,
  isTempEstimateItemId,
  type EditorEstimateItem,
  type EstimateItemMovePayload,
  type EstimateVersionRow,
} from "@/lib/estimates/editor-items";
import { orderedChildIds } from "@/lib/estimates/editor-item-tree";
import { resolveActionError } from "@/lib/estimates/editor-presentation";

function hasPendingCreation(items: readonly EditorEstimateItem[], ids: readonly string[]) {
  const wantedIds = new Set(ids);
  return items.some((item) =>
    wantedIds.has(item.id) && (isPendingCreateEstimateItem(item) || isTempEstimateItemId(item.id)));
}

function withChildOrder(items: EditorEstimateItem[], parentId: string | null, orderedIds: readonly string[]) {
  const positionById = new Map(orderedIds.map((id, index) => [id, index + 1]));
  return items.map((item) => {
    const position = item.parent_id === parentId ? positionById.get(item.id) : undefined;
    return position === undefined ? item : { ...item, position };
  });
}

function persistMoveItem(versionId: string, move: EstimateItemMovePayload) {
  return moveEstimateItem(versionId, {
    item_id: move.itemId,
    from_parent_id: move.fromParentId,
    to_parent_id: move.toParentId,
    ordered_source_ids: move.orderedSourceIds,
    ordered_target_ids: move.orderedTargetIds,
  });
}

type EstimateEditorOrderingControllerInput = {
  document?: EstimateEditorDocument;
  isMutationBlocked: boolean;
  mutationBlockedMessage: string;
  getItemsSnapshot: () => EditorEstimateItem[];
  getVersionSnapshot: () => EstimateVersionRow | null;
  setItems: Dispatch<SetStateAction<EditorEstimateItem[]>>;
  setTotalsOutOfSync: (value: boolean) => void;
  reportError: (message: string | null) => void;
  resolveErrorMessage: (message: string) => string;
  pushHistoryCommand: (command: EstimateEditorHistoryCommand) => void;
};

export function useEstimateEditorOrderingController({
  document,
  isMutationBlocked,
  mutationBlockedMessage,
  getItemsSnapshot,
  getVersionSnapshot,
  setItems,
  setTotalsOutOfSync,
  reportError,
  resolveErrorMessage,
  pushHistoryCommand,
}: EstimateEditorOrderingControllerInput) {
  const { beginItemsOperation, isItemsOperationCurrent, rollbackItems, acceptItemsReceipt } = useEstimateEditorItemsOperation({
    document, getItemsSnapshot, setItems,
  });
  /** Undo or redo: optimistic rows, write, receipt; rolls back and rethrows, or answers false for a superseded command. */
  const replay = useCallback(
    async (
      context: EstimateEditorHistoryCommandContext | undefined,
      update: (items: EditorEstimateItem[]) => EditorEstimateItem[],
      send: (versionId: string) => ReturnType<typeof moveEstimateItem | typeof reorderEstimateItems>
    ) => {
      const currentVersion = getVersionSnapshot();
      if (!currentVersion) throw new Error("Version introuvable.");
      const operation = beginItemsOperation(update(getItemsSnapshot()));
      if (!isItemsOperationCurrent(operation)) return false;
      try {
        const receipt = await send(currentVersion.id);
        if (!isItemsOperationCurrent(operation) || (context && !context.isCurrentScope())) return false;
        if (!acceptItemsReceipt(operation, { version: receipt.versionToken })) return false;
        setTotalsOutOfSync(false);
      } catch (error) {
        if (!isItemsOperationCurrent(operation) || (context && !context.isCurrentScope())) return false;
        rollbackItems(operation);
        throw error;
      }
    },
    [
      acceptItemsReceipt,
      beginItemsOperation,
      getItemsSnapshot,
      getVersionSnapshot,
      isItemsOperationCurrent,
      rollbackItems,
      setTotalsOutOfSync,
    ]
  );

  const reorder = useCallback(
    async (parentId: string | null, orderedIds: string[]) => {
      if (isMutationBlocked) {
        reportError(mutationBlockedMessage);
        return;
      }

      const place = takeHistoryPlace();
      const snapshot = getItemsSnapshot();
      if (hasPendingCreation(snapshot, orderedIds)) {
        reportError(
          "Impossible de réordonner tant que des éléments en création ne sont pas synchronisés."
        );
        return;
      }

      const previousOrderedIds = orderedChildIds(snapshot, parentId);
      if (previousOrderedIds.join("|") === orderedIds.join("|")) return;

      const operation = beginItemsOperation(withChildOrder(snapshot, parentId, orderedIds));
      if (!isItemsOperationCurrent(operation)) return;

      const versionSnapshot = getVersionSnapshot();
      if (!versionSnapshot) {
        reportError("Version introuvable.");
        rollbackItems(operation);
        return;
      }
      const targetVersionId = versionSnapshot.id;

      try {
        const receipt = await reorderEstimateItems(targetVersionId, parentId, orderedIds);
        if (!isItemsOperationCurrent(operation) || getVersionSnapshot()?.id !== targetVersionId) return;
        if (!acceptItemsReceipt(operation, { version: receipt.versionToken })) return;

        const replayOrder = (ids: string[]): EstimateEditorHistoryCommand["redo"] => (context) => {
          const parent = parentId ? currentRowId(parentId, context) : null;
          const order = ids.map((id) => currentRowId(id, context));
          return replay(context, (items) => withChildOrder(items, parent, order),
            (versionId) => reorderEstimateItems(versionId, parent, order));
        };
        pushHistoryCommand({
          label: "reorder",
          place,
          undo: replayOrder(previousOrderedIds),
          redo: replayOrder(orderedIds),
        });
      } catch {
        if (!isItemsOperationCurrent(operation) || getVersionSnapshot()?.id !== targetVersionId) return;
        reportError("Impossible de reordonner les lignes.");
        rollbackItems(operation);
      }
    },
    [
      getItemsSnapshot,
      getVersionSnapshot,
      isMutationBlocked,
      mutationBlockedMessage,
      pushHistoryCommand,
      reportError,
      acceptItemsReceipt,
      beginItemsOperation,
      isItemsOperationCurrent,
      replay,
      rollbackItems,
    ]
  );

  const move = useCallback(
    async (
      itemId: string,
      fromParentId: string | null,
      toParentId: string | null,
      orderedSourceIds: string[],
      orderedTargetIds: string[]
    ) => {
      if (isMutationBlocked) {
        reportError(mutationBlockedMessage);
        return;
      }
      if (fromParentId === toParentId) {
        await reorder(fromParentId, orderedTargetIds);
        return;
      }

      const place = takeHistoryPlace();
      const snapshot = getItemsSnapshot();
      if (hasPendingCreation(snapshot, [itemId, ...orderedSourceIds, ...orderedTargetIds])) {
        reportError(
          "Impossible de déplacer tant que des éléments en création ne sont pas synchronisés."
        );
        return;
      }

      const movedItem = snapshot.find((item) => item.id === itemId);
      if (!movedItem) return;
      const previousSourceOrderedIds = orderedChildIds(snapshot, fromParentId);
      const previousTargetOrderedIds = orderedChildIds(snapshot, toParentId);

      const movePayload: EstimateItemMovePayload = {
        itemId,
        fromParentId,
        toParentId,
        orderedSourceIds: [...orderedSourceIds],
        orderedTargetIds: [...orderedTargetIds],
      };
      const undoSourceOrderedIds = movePayload.orderedTargetIds.filter(
        (targetItemId) => targetItemId !== itemId
      );
      const undoTargetOrderedIds = movePayload.orderedSourceIds.filter(
        (sourceItemId) => sourceItemId !== itemId
      );
      const previousSourceIndex = previousSourceOrderedIds.indexOf(itemId);
      undoTargetOrderedIds.splice(
        previousSourceIndex === -1
          ? undoTargetOrderedIds.length
          : Math.min(previousSourceIndex, undoTargetOrderedIds.length),
        0,
        itemId
      );
      const undoMovePayload: EstimateItemMovePayload = {
        itemId,
        fromParentId: toParentId,
        toParentId: fromParentId,
        orderedSourceIds: undoSourceOrderedIds,
        orderedTargetIds: undoTargetOrderedIds,
      };
      if (
        (movedItem.parent_id ?? null) === toParentId &&
        previousSourceOrderedIds.join("|") === orderedSourceIds.join("|") &&
        previousTargetOrderedIds.join("|") === orderedTargetIds.join("|")
      ) {
        return;
      }

      reportError(null);
      const operation = beginItemsOperation(applyInterParentMoveOptimistically(snapshot, movePayload));
      if (!isItemsOperationCurrent(operation)) return;
      const versionSnapshot = getVersionSnapshot();
      if (!versionSnapshot) {
        reportError("Version introuvable.");
        rollbackItems(operation);
        return;
      }
      const targetVersionId = versionSnapshot.id;

      try {
        const receipt = await persistMoveItem(targetVersionId, movePayload);
        if (!isItemsOperationCurrent(operation) || getVersionSnapshot()?.id !== targetVersionId) return;
        if (!acceptItemsReceipt(operation, { version: receipt.versionToken })) return;
        setTotalsOutOfSync(false);
        const replayMove = (payload: EstimateItemMovePayload): EstimateEditorHistoryCommand["redo"] => (context) => {
          const current = (id: string) => currentRowId(id, context);
          const move = {
            itemId: current(payload.itemId),
            fromParentId: payload.fromParentId ? current(payload.fromParentId) : null,
            toParentId: payload.toParentId ? current(payload.toParentId) : null,
            orderedSourceIds: payload.orderedSourceIds.map(current),
            orderedTargetIds: payload.orderedTargetIds.map(current),
          };
          return replay(context, (items) => applyInterParentMoveOptimistically(items, move),
            (versionId) => persistMoveItem(versionId, move));
        };
        pushHistoryCommand({
          label: "move-item",
          place,
          undo: replayMove(undoMovePayload),
          redo: replayMove(movePayload),
        });
      } catch (error) {
        if (!isItemsOperationCurrent(operation) || getVersionSnapshot()?.id !== targetVersionId) return;
        rollbackItems(operation);
        reportError(resolveActionError(error, "Impossible de déplacer l'élément.", resolveErrorMessage));
      }
    },
    [
      getItemsSnapshot,
      getVersionSnapshot,
      isMutationBlocked,
      mutationBlockedMessage,
      pushHistoryCommand,
      reorder,
      replay,
      reportError,
      resolveErrorMessage,
      acceptItemsReceipt,
      beginItemsOperation,
      isItemsOperationCurrent,
      rollbackItems,
      setTotalsOutOfSync,
    ]
  );

  const actions = useMemo(
    () => ({ reorder, move }),
    [move, reorder]
  );

  return { actions };
}
