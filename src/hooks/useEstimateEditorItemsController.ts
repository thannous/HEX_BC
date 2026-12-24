"use client";

import type { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import type { PriceSelectionOptions } from "@/lib/estimates/reference-quantity";
import { useEstimateEditorItemsOperation } from "@/hooks/useEstimateEditorItemsOperation";

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";

import { takeHistoryPlace, type EstimateEditorHistoryCommand } from "@/hooks/useEstimateEditorHistoryController";
import {
  createEstimateDeletionRestorer,
  currentRowId,
  rememberRowId,
  type EstimateDeletionRecreationOptions,
} from "@/hooks/estimate-editor-deletion-history";
import { batchEstimateOperations } from "@/lib/estimates/batch-operations-client";
import { buildBlankEstimateLine } from "@/lib/estimates/blank-line";
import { toEngineItemWrite } from "@/lib/estimates/editor-engine";
import { resolveActionError } from "@/lib/estimates/editor-presentation";
import { isRecord } from "@/lib/value-guards";
import {
  createEstimateItem,
  deleteEstimateItem,
  reorderEstimateItems,
} from "@/lib/estimates/items-client";
import type { EstimateVersionToken } from "@/lib/estimates/client-version";
import {
  buildEstimateItemInsertPayload,
  buildEstimateItemUpdatePayload,
  createOptimisticLineItem,
  createOptimisticSectionItem,
  createTempEstimateItemId,
  isPendingCreateEstimateItem,
  isTempEstimateItemId,
  type EditorEstimateItem,
  type EstimateItem,
  type EstimateItemInsertPayload,
  type EstimateItemUpdatePayload,
  type EstimateVersionRow,
  type LaborSplitItemFields,
} from "@/lib/estimates/editor-items";
import { supplyTypeChanged } from "@/lib/estimates/fo-provision";
import { applyLinePatch } from "@/lib/estimates/line-nature";
import {
  markTempItemsRemoved,
  reconcileCreatedItemWithLocalDraft,
  rollbackRemovedTempItems,
} from "@/lib/estimates/editor-optimistic";
import type { EstimateV3EditorWriter } from "@/lib/estimates/v3-editor-writer";
import { getDefaultSectionTitleForLevel } from "@/lib/estimates/hierarchy";
import {
  buildSiblingOrderByParent,
  collectSubtreeItemIds,
  insertionUndoRefusal,
  orderedChildIds,
  placeInOrder,
  sortItemsForTreeRecreation,
} from "@/lib/estimates/editor-item-tree";
import { type EstimateSettingsState } from "@/lib/estimates/editor-settings-state";

export type EstimateEditorItemPatch = Partial<
  Pick<
    EstimateItem,
    | "title"
    | "aid"
    | "line_nature"
    | "description"
    | "quantity"
    | "unit_price_ht_cents"
    | "tax_rate_bp"
    | "k_fo"
  | "k_fo_manual"
    | "h_mo"
    | "h_mo_majoration"
    | "k_mo"
    | "pu_ht_cents"
    | "labor_role_id"
    | "category_id"
    | "supply_type_id"
    | "product_id"
    | "selected_supplier_price_id"
    | "fo_price_origin"
    // Lot 2, sous-lot 2.6 : saisies d'une ligne v3 (D4, D9), jamais leurs totaux dérivés.
    | "unit_code" | "pricing_status" | "h_mo_per_unit" | "h_mo_atelier_per_unit" | "h_mo_chantier_per_unit"
    // TI-682, lot C : motif interne d'une exclusion, écrit avec le statut ou après lui.
    | "status_reason"
    // PU de vente HT imposé (centimes) ; null revient au PU calculé.
    | "imposed_pu_ht_cents"
  >
> &
  LaborSplitItemFields;

type EstimateEditorItemsControllerInput = {
  document?: EstimateEditorDocument;
  version: Pick<EstimateVersionRow, "id" | "tenant_id"> | null;
  settings: Pick<
    EstimateSettingsState,
    "margin_multiplier" | "tax_rate_bp" | "contractor_role"
  > | null;
  isLaborSplitEnabled: boolean;
  isMutationBlocked: boolean;
  mutationBlockedMessage: string;
  getItemsSnapshot: () => EditorEstimateItem[];
  getVersionSnapshot: () => EstimateVersionRow | null;
  setItems: Dispatch<SetStateAction<EditorEstimateItem[]>>;
  setTotalsOutOfSync: (value: boolean) => void;
  reportError: (message: string | null) => void;
  resolveErrorMessage: (message: string) => string;
  normalizePatchedItem: (item: EditorEstimateItem) => EditorEstimateItem;
  applyVersionToken: (updatedAt: string) => void;
  enqueueItemUpdate: (
    itemId: string,
    payload: EstimateItemUpdatePayload,
    keepKitTariff?: boolean
  ) => void;
  pushHistoryCommand: (command: EstimateEditorHistoryCommand) => void;
  reloadItems: () => Promise<void>;
  /** Lot 2, sous-lot 2.6 : charge de ligne du moteur (v3 : saisies seulement) ; historique par défaut. */
  buildItemUpdatePayload?: (item: EstimateItem) => EstimateItemUpdatePayload;
  /**
   * Lot 2, sous-lot 2.6 (revue, F26-21) : sur une v3, suppressions et recréations par l'écrivain de lot (qui
   * recalcule), jamais par la suppression directe que 2.5 refuse ; absent en v1 (chemins historiques).
   */
  v3Writer?: EstimateV3EditorWriter;
};

export function useEstimateEditorItemsController({
  document,
  version,
  settings,
  isLaborSplitEnabled,
  isMutationBlocked,
  mutationBlockedMessage,
  getItemsSnapshot,
  getVersionSnapshot,
  setItems,
  setTotalsOutOfSync,
  reportError,
  resolveErrorMessage,
  normalizePatchedItem,
  applyVersionToken,
  enqueueItemUpdate,
  pushHistoryCommand,
  reloadItems,
  buildItemUpdatePayload = buildEstimateItemUpdatePayload,
  v3Writer,
}: EstimateEditorItemsControllerInput) {
  // Stable, so the item actions (and the editor table props built from them) survive unrelated renders.
  const applyItemsVersionToken = useCallback((updatedAt: string) => applyVersionToken(updatedAt), [applyVersionToken]);
  const { beginItemsOperation, isItemsOperationCurrent, isItemsDocumentCurrent, rollbackItems, acceptItemsReceipt, acceptDeletedItems, releaseItemsOperation } = useEstimateEditorItemsOperation({
    document, getItemsSnapshot, setItems, applyVersionToken: applyItemsVersionToken,
  });
  const buildItemInsertPayload = v3Writer?.buildInsertPayload ?? buildEstimateItemInsertPayload;
  // v1 : suppression directe (inchangée) ; v3 : un lot `delete`, recalculé et vérifié (D12).
  const deleteItemRecord = useCallback(async (versionId: string, itemId: string, creationKeys?: ReadonlyMap<string, string>,
    restoredSubtree?: readonly EstimateItem[]) => {
    if (!v3Writer) return deleteEstimateItem(versionId, itemId);
    const updatedAt = getVersionSnapshot()?.updated_at ?? "";
    const versionToken = creationKeys?.size
      ? await v3Writer.deleteItems(versionId, updatedAt, [itemId], creationKeys, restoredSubtree)
      : await v3Writer.deleteItems(versionId, updatedAt, [itemId]);
    return { versionToken };
  }, [getVersionSnapshot, v3Writer]);
  const acceptDeletionReceipt = useCallback((operation: ReturnType<typeof beginItemsOperation>, receipt: Awaited<ReturnType<typeof deleteItemRecord>>) => {
    let accepted = false;
    const accept = () => {
      if (document && "deletedIds" in receipt && !acceptDeletedItems(operation, { version: receipt.versionToken, deletedIds: receipt.deletedIds })) {
        rollbackItems(operation);
        return;
      }
      accepted = acceptItemsReceipt(operation, { version: receipt.versionToken });
    };
    if (document) document.transaction(accept);
    else accept();
    return accepted;
  }, [acceptDeletedItems, acceptItemsReceipt, document, rollbackItems]);
  // Nettoyage d'un élément retiré pendant sa création : au mieux en v1 (inchangé) ; en v3, l'échec est signalé
  // et la grille relue, sinon une ligne orpheline resterait enregistrée, invisible jusqu'au prochain rechargement.
  const reportCleanupFailure = useCallback(async (error: unknown) => {
    if (!v3Writer) return;
    reportError(resolveActionError(error, "Impossible de supprimer la ligne.", resolveErrorMessage));
    await reloadItems();
  }, [reloadItems, reportError, resolveErrorMessage, v3Writer]);
  const queuedPatchesByTempIdRef = useRef<
    Map<string, EstimateItemUpdatePayload>
  >(new Map());
  const removedTempItemIdsRef = useRef<Set<string>>(new Set());
  const activeVersionIdRef = useRef(version?.id ?? null);

  useLayoutEffect(() => {
    if (activeVersionIdRef.current === (version?.id ?? null)) return;
    activeVersionIdRef.current = version?.id ?? null;
    queuedPatchesByTempIdRef.current.clear();
    removedTempItemIdsRef.current.clear();
  }, [version?.id]);

  const isCurrentVersion = useCallback(
    (versionId: string) => activeVersionIdRef.current === versionId,
    []
  );

  const applyCreatedItemVersionToken = useCallback(
    (versionToken: Pick<EstimateVersionRow, "id" | "updated_at">) => {
      if (!isCurrentVersion(versionToken.id)) return;
      const currentUpdatedAt = getVersionSnapshot()?.updated_at ?? null;
      const currentTimestamp = currentUpdatedAt
        ? Date.parse(currentUpdatedAt)
        : Number.NaN;
      const nextTimestamp = Date.parse(versionToken.updated_at);
      if (
        Number.isFinite(currentTimestamp) &&
        Number.isFinite(nextTimestamp) &&
        nextTimestamp < currentTimestamp
      ) {
        return;
      }
      applyVersionToken(versionToken.updated_at);
    },
    [applyVersionToken, getVersionSnapshot, isCurrentVersion]
  );

  /** Creates one row on the server and hands back its version token; without a document, the token applies at once. */
  const createItemWithToken = useCallback(async (
    versionId: string, payload: EstimateItemInsertPayload, isDocumentCurrent: () => boolean
  ) => {
    let versionToken: EstimateVersionToken | undefined;
    const created = await createEstimateItem(versionId, payload, {
      documentOwnsReceipt: Boolean(document),
      onVersionToken: (token) => {
        versionToken = token;
        if (!document && isDocumentCurrent()) applyCreatedItemVersionToken(token);
      },
    });
    return { created, versionToken };
  }, [applyCreatedItemVersionToken, document]);

  const getNextPosition = useCallback(
    (parentId: string | null) => {
      const siblings = getItemsSnapshot().filter(
        (item) => item.parent_id === parentId
      );
      return (
        siblings.reduce(
          (maximum, item) => Math.max(maximum, item.position),
          0
        ) + 1
      );
    },
    [getItemsSnapshot]
  );

  const resolveParentSectionLevel = useCallback(
    (parentId: string | null) => {
      if (!parentId) return 0;

      const itemById = new Map(
        getItemsSnapshot().map((item) => [item.id, item])
      );
      let level = 0;
      let cursorId: string | null = parentId;
      let guard = 0;

      while (cursorId && guard < 200) {
        guard += 1;
        const parent = itemById.get(cursorId);
        if (!parent || parent.item_type !== "section") break;
        level += 1;
        cursorId = parent.parent_id;
      }

      return level;
    },
    [getItemsSnapshot]
  );

  const recreateItemsFromSnapshots = useCallback(
    async (
      versionId: string,
      snapshots: EstimateItem[],
      options: EstimateDeletionRecreationOptions = {}
    ) => {
      const scope = document?.captureScope();
      const isDocumentCurrent = () => !document || Boolean(scope && document.isCurrent(scope));
      const idMap = new Map<string, string>();
      const createdItems: EstimateItem[] = [];
      if (!isItemsDocumentCurrent()) return { idMap, createdItems };

      for (const snapshotItem of sortItemsForTreeRecreation(snapshots)) {
        if (!isDocumentCurrent() || !isCurrentVersion(versionId) || options.isCurrentScope?.() === false) break;
        const mappedParentId = snapshotItem.parent_id
          ? (idMap.get(snapshotItem.parent_id) ?? snapshotItem.parent_id)
          : null;
        const payload = buildItemInsertPayload(versionId, snapshotItem, {
          parentId: mappedParentId,
          position: snapshotItem.position,
          title: snapshotItem.title,
        });
        let createdVersionToken: EstimateVersionToken | undefined;
        let created: EstimateItem;
        if (options.onCreationReceipt) {
          const batch = await batchEstimateOperations(versionId, getVersionSnapshot()?.updated_at ?? "", [{ op: "create", data: payload }]);
          const result = batch.results[0];
          const row = result?.status === "ok" ? result.data : null;
          if (!batch.committed || !isRecord(row) || !isRecord(row.item) || !batch.receipt) {
            throw new Error("Impossible de confirmer la recréation de la ligne.");
          }
          created = row.item as EstimateItem;
          createdVersionToken = batch.versionToken;
          options.onCreationReceipt(created.id, batch.receipt.operationKey);
          if (!document && isDocumentCurrent()) applyCreatedItemVersionToken(batch.versionToken);
        } else {
          ({ created, versionToken: createdVersionToken } = await createItemWithToken(versionId, payload, isDocumentCurrent));
        }
        if (!isDocumentCurrent() || !isCurrentVersion(versionId) || options.isCurrentScope?.() === false) break;
        if (document && !document.acceptCreatedItem(null, created, scope, undefined, createdVersionToken)) {
          throw new Error("Une version plus récente du devis a été chargée. Vérifiez les lignes restaurées avant de poursuivre.");
        }
        idMap.set(snapshotItem.id, created.id);
        createdItems.push(created);
        options.onProgress?.({ idMap: new Map(idMap), createdItems: [...createdItems] });
      }

      return { idMap, createdItems };
    },
    [isItemsDocumentCurrent, applyCreatedItemVersionToken, buildItemInsertPayload, createItemWithToken, document, getVersionSnapshot, isCurrentVersion]
  );

  const applySiblingOrder = useCallback(
    async (
      versionId: string,
      siblingOrderByParent: Map<string | null, string[]>,
      idMap: Map<string, string> = new Map(),
      isCurrentScope: () => boolean = () => true
    ) => {
      if (!isItemsDocumentCurrent()) return false;
      if (siblingOrderByParent.size === 0) return;
      const scope = document?.captureScope();
      const isDocumentCurrent = () => !document || Boolean(scope && document.isCurrent(scope));

      const currentItemIds = new Set(
        [...getItemsSnapshot().map((item) => item.id), ...idMap.values()]
      );

      for (const [parentId, orderedIds] of siblingOrderByParent.entries()) {
        if (!isDocumentCurrent() || !isCurrentScope()) return false;
        const mappedParentId = parentId ? (idMap.get(parentId) ?? parentId) : null;
        const mappedOrderedIds = orderedIds
          .map((itemId) => idMap.get(itemId) ?? itemId)
          .filter((itemId) => currentItemIds.has(itemId));
        // Rows added since the deletion are not in its list, which the server wants complete: they stay where they are.
        const restoredIds = new Set(idMap.values());
        orderedChildIds(getItemsSnapshot(), mappedParentId).filter((id) => !restoredIds.has(id)).forEach((id, index, present) => {
          if (!mappedOrderedIds.includes(id)) mappedOrderedIds.splice(mappedOrderedIds.indexOf(present[index - 1]) + 1, 0, id);
        });
        if (mappedOrderedIds.length === 0) {
          throw new Error("Impossible de confirmer l'ordre des lignes restaurées.");
        }

        const operation = beginItemsOperation((previous) => previous);
        if (!isItemsOperationCurrent(operation)) return false;
        try {
          const receipt = await reorderEstimateItems(versionId, mappedParentId, mappedOrderedIds);
          // Acknowledged parents are not written again when later ordering fails.
          if (!isDocumentCurrent() || !isCurrentScope()) return false;
          const updates = mappedOrderedIds.map((id, index) => ({ id, updates: { position: index + 1 } }));
          if (!acceptItemsReceipt(operation, { version: receipt.versionToken, updates })) return false;
          siblingOrderByParent.delete(parentId);
          if (!document) setItems(placeInOrder(mappedOrderedIds));
        } catch (error) {
          rollbackItems(operation);
          throw error;
        }
      }
    },
    [acceptItemsReceipt, beginItemsOperation, isItemsOperationCurrent, rollbackItems, isItemsDocumentCurrent, document, getItemsSnapshot, setItems]
  );

  const canAddUnder = useCallback((parentId: string | null) => {
    if (isMutationBlocked) {
      reportError(mutationBlockedMessage);
      return false;
    }
    if (parentId && (isTempEstimateItemId(parentId) || getItemsSnapshot().some((item) =>
      item.id === parentId && isPendingCreateEstimateItem(item)))) {
      reportError("La section est en cours d’enregistrement. Attendez sa confirmation avant d’ajouter une ligne ou un chapitre.");
      return false;
    }
    return true;
  }, [getItemsSnapshot, isMutationBlocked, mutationBlockedMessage, reportError]);

  /** Shows `optimistic` under its temporary id, creates it, then reconciles what was typed or removed meanwhile. */
  const createItem = useCallback(async ({ optimistic, payload, label, failureMessage, reconcile }: {
    optimistic: EditorEstimateItem;
    payload: EstimateItemInsertPayload;
    label: string;
    failureMessage: string;
    reconcile: (created: EstimateItem, local: EditorEstimateItem, queuedPatch?: EstimateItemUpdatePayload) => EditorEstimateItem;
  }) => {
    const { id: tempId, version_id: versionId } = optimistic;
    const place = takeHistoryPlace();
    const documentScope = document?.captureScope();
    const isDocumentCurrent = () => !document || Boolean(documentScope && document.isCurrent(documentScope));

    setItems((previous) => [...previous, optimistic]);

    try {
      const { created, versionToken: createdVersionToken } = await createItemWithToken(versionId, payload, isDocumentCurrent);

      if (!isDocumentCurrent() || !isCurrentVersion(versionId)) {
        queuedPatchesByTempIdRef.current.delete(tempId);
        removedTempItemIdsRef.current.delete(tempId);
        return;
      }

      if (removedTempItemIdsRef.current.has(tempId)) {
        removedTempItemIdsRef.current.delete(tempId);
        queuedPatchesByTempIdRef.current.delete(tempId);
        if (document && createdVersionToken && !document.setConfirmedVersion(
          (current) => current ? { ...current, ...createdVersionToken } : null, documentScope
        )) return;
        try {
          const receipt = await deleteItemRecord(versionId, created.id);
          if (isDocumentCurrent()) {
            if (document) document.confirmDeletedItems("deletedIds" in receipt ? receipt.deletedIds : [created.id], documentScope, receipt.versionToken);
            else applyVersionToken(receipt.versionToken.updated_at);
          }
        } catch (error) {
          // Best-effort cleanup after a temp item was removed in flight (v1).
          if (isDocumentCurrent()) await reportCleanupFailure(error);
        }
        return;
      }

      const queuedPatch = queuedPatchesByTempIdRef.current.get(tempId);
      queuedPatchesByTempIdRef.current.delete(tempId);
      const reconcileCreated = (item: EditorEstimateItem) => reconcile(created, item, queuedPatch);
      if (document) {
        const local = getItemsSnapshot().find((item) => item.id === tempId);
        let accepted = false;
        document.transaction(() => {
          if (queuedPatch) document.enqueueItem(tempId, queuedPatch);
          accepted = document.acceptCreatedItem(tempId, created, documentScope, local ? reconcileCreated(local) : undefined, createdVersionToken);
        });
        if (!accepted) return;
      } else {
        setItems((previous) => previous.map((item) => item.id === tempId ? reconcileCreated(item) : item));
      }
      if (queuedPatch) enqueueItemUpdate(created.id, queuedPatch);

      let currentItemId = created.id;
      pushHistoryCommand({
        label,
        place,
        undo: async (context) => {
          const versionSnapshot = getVersionSnapshot();
          if (!versionSnapshot) throw new Error("Version introuvable.");
          currentItemId = currentRowId(currentItemId, context);
          const snapshot = getItemsSnapshot();
          const idsToRemove = new Set([currentItemId]);
          // The server deletes a section with everything under it.
          const refusal = insertionUndoRefusal(
            [snapshot, document?.getSnapshot().confirmedItems ?? []], idsToRemove,
            new Set(snapshot.filter((item) => item.id === currentItemId).map((item) => item.id)),
            created.parent_id ? currentRowId(created.parent_id, context) : null);
          if (refusal) {
            (context?.reportError ?? reportError)(refusal);
            return "obsolete";
          }
          const undoOperation = beginItemsOperation((previous) =>
            previous.filter((item) => !idsToRemove.has(item.id))
          );
          if (!isItemsOperationCurrent(undoOperation)) return false;
          try {
            const receipt = await deleteItemRecord(versionSnapshot.id, currentItemId);
            if (!isItemsOperationCurrent(undoOperation) || (context && !context.isCurrentScope())) return false;
            if (!acceptDeletionReceipt(undoOperation, receipt)) return false;
            setTotalsOutOfSync(false);
          } catch (error) {
            if (!isItemsOperationCurrent(undoOperation) || (context && !context.isCurrentScope())) return false;
            rollbackItems(undoOperation);
            throw error;
          }
        },
        redo: async (context) => {
          if (!isDocumentCurrent() || (context && !context.isCurrentScope())) return;
          const versionSnapshot = getVersionSnapshot();
          if (!versionSnapshot) throw new Error("Version introuvable.");
          const { created: recreated, versionToken: recreatedVersionToken } = await createItemWithToken(
            versionSnapshot.id,
            buildItemInsertPayload(versionSnapshot.id, created, {
              parentId: optimistic.parent_id ? currentRowId(optimistic.parent_id, context) : null,
              position: created.position,
              title: created.title,
            }),
            isDocumentCurrent
          );
          if (!isDocumentCurrent() || (context && !context.isCurrentScope())) return;
          if (document) {
            if (!document.acceptCreatedItem(null, recreated, documentScope, undefined, recreatedVersionToken)) return false;
          } else setItems((previous) => [...previous, recreated]);
          rememberRowId(currentItemId, recreated.id, context);
          currentItemId = recreated.id;
          setTotalsOutOfSync(false);
        },
      });
    } catch (error) {
      queuedPatchesByTempIdRef.current.delete(tempId);
      if (!isDocumentCurrent() || !isCurrentVersion(versionId)) return;
      setItems((previous) =>
        previous.filter((item) => item.id !== tempId)
      );
      reportError(resolveActionError(error, failureMessage, resolveErrorMessage));
    }
  }, [
    acceptDeletionReceipt,
    applyVersionToken,
    beginItemsOperation,
    buildItemInsertPayload,
    createItemWithToken,
    deleteItemRecord,
    document,
    enqueueItemUpdate,
    getItemsSnapshot,
    getVersionSnapshot,
    isCurrentVersion,
    isItemsOperationCurrent,
    pushHistoryCommand,
    reportCleanupFailure,
    reportError,
    resolveErrorMessage,
    rollbackItems,
    setItems,
    setTotalsOutOfSync,
  ]);

  const addSection = useCallback(
    async (parentId: string | null) => {
      if (!isItemsDocumentCurrent() || !version || !canAddUnder(parentId)) return;
      reportError(null);
      const position = getNextPosition(parentId);
      const optimistic = createOptimisticSectionItem({
        tempId: createTempEstimateItemId(),
        tenantId: version.tenant_id,
        versionId: version.id,
        parentId,
        position,
        title: getDefaultSectionTitleForLevel(
          resolveParentSectionLevel(parentId) + 1
        ),
      });
      await createItem({
        optimistic,
        payload: { version_id: version.id, parent_id: parentId, item_type: "section", position, title: optimistic.title },
        label: "add-section",
        failureMessage: "Impossible de créer le chapitre.",
        reconcile: (created, local, queuedPatch) => reconcileCreatedItemWithLocalDraft(
          created, buildEstimateItemUpdatePayload(local), queuedPatch, local._clientKey ?? optimistic.id
        ) as EditorEstimateItem,
      });
    },
    [canAddUnder, createItem, getNextPosition, isItemsDocumentCurrent, reportError, resolveParentSectionLevel, version]
  );

  const addLine = useCallback(
    async (parentId: string | null) => {
      if (!isItemsDocumentCurrent() || !version || !settings || !canAddUnder(parentId)) return;
      reportError(null);
      const position = getNextPosition(parentId);
      const payload = buildBlankEstimateLine({ versionId: version.id, parentId, position, settings, isLaborSplitEnabled });
      const optimistic = createOptimisticLineItem({
        tempId: createTempEstimateItemId(),
        tenantId: version.tenant_id,
        versionId: version.id,
        parentId,
        position,
        title: payload.title,
        quantity: payload.quantity,
        taxRateBp: payload.tax_rate_bp,
        puHtCents: payload.pu_ht_cents,
        lineTotalHtCents: payload.line_total_ht_cents,
        lineTaxCents: payload.line_tax_cents,
        lineTotalTtcCents: payload.line_total_ttc_cents,
        isLaborSplitEnabled,
        // New v3 rows carry the adjustment in K FO, with no second provision.
        foProvision: 1,
      });
      if (v3Writer) Object.assign(optimistic, { k_fo: 1.02, k_fo_manual: false });
      await createItem({
        optimistic,
        payload,
        label: "add-line",
        failureMessage: "Impossible d'ajouter la ligne.",
        reconcile: (created, local, queuedPatch) => {
          const reconciled = reconcileCreatedItemWithLocalDraft(
            created, buildItemUpdatePayload(local), queuedPatch, local._clientKey ?? optimistic.id
          ) as EditorEstimateItem;
          if (local.selected_reference_price) reconciled.selected_reference_price = local.selected_reference_price;
          // Keep the provision derived from the FO type edited during creation.
          return v3Writer && supplyTypeChanged(created.supply_type_id, reconciled.supply_type_id)
            ? { ...reconciled, fo_provision: local.fo_provision, k_fo: local.k_fo, k_fo_manual: local.k_fo_manual }
            : reconciled;
        },
      });
    },
    [
      buildItemUpdatePayload,
      canAddUnder,
      createItem,
      getNextPosition,
      isItemsDocumentCurrent,
      isLaborSplitEnabled,
      reportError,
      settings,
      v3Writer,
      version,
    ]
  );

  const deleteItem = useCallback(
    async (itemId: string) => {
      if (isMutationBlocked) {
        reportError(mutationBlockedMessage);
        return;
      }

      const place = takeHistoryPlace();
      const snapshot = getItemsSnapshot();
      const idsToRemove = collectSubtreeItemIds(snapshot, itemId);
      reportError(null);

      const deletedSnapshots = snapshot.filter((item) =>
        idsToRemove.has(item.id)
      );
      const allSiblingOrders = buildSiblingOrderByParent(snapshot);
      const siblingOrderByParent = new Map<string | null, string[]>();
      const affectedParentIds = new Set<string | null>();
      deletedSnapshots.forEach((item) => {
        affectedParentIds.add(item.parent_id ?? null);
      });
      affectedParentIds.forEach((parentId) => {
        const order = allSiblingOrders.get(parentId);
        if (order) siblingOrderByParent.set(parentId, order);
      });
      const operation = beginItemsOperation((previous) =>
        previous.filter((item) => !idsToRemove.has(item.id))
      );
      if (!isItemsOperationCurrent(operation)) return;

      const removedTempIds = Array.from(idsToRemove).filter((id) =>
        isTempEstimateItemId(id)
      );
      const removedTempQueuedPatches = markTempItemsRemoved(
        removedTempIds,
        removedTempItemIdsRef.current,
        queuedPatchesByTempIdRef.current
      );
      const rollbackRemovedTempIds = () => {
        rollbackRemovedTempItems(
          removedTempIds,
          removedTempQueuedPatches,
          removedTempItemIdsRef.current,
          queuedPatchesByTempIdRef.current
        );
      };

      if (isTempEstimateItemId(itemId)) {
        releaseItemsOperation(operation);
        setTotalsOutOfSync(false);
        return;
      }

      const targetVersionId = version?.id;
      if (!targetVersionId) {
        rollbackItems(operation);
        rollbackRemovedTempIds();
        reportError("Version introuvable.");
        await reloadItems();
        return;
      }

      try {
        const receipt = await deleteItemRecord(targetVersionId, itemId);
        if (!isItemsOperationCurrent(operation) || !isCurrentVersion(targetVersionId)) return;
        if (!acceptDeletionReceipt(operation, receipt)) return;

        let currentDeletedRootId = itemId;
        const restorationKeys = new Map<string, string>();
        const restorer = createEstimateDeletionRestorer({
          versionId: targetVersionId,
          snapshots: deletedSnapshots,
          siblingOrderByParent,
          itemId,
          plural: deletedSnapshots.length > 1,
          onCreationReceipt: v3Writer ? (id, operationKey) => restorationKeys.set(id, operationKey) : undefined,
          isCurrentVersion: () => getVersionSnapshot()?.id === targetVersionId,
          recreateItemsFromSnapshots,
          applySiblingOrder,
          setItems: document ? () => undefined : setItems,
          onRestored: (idMap) => {
            currentDeletedRootId = idMap.get(itemId) ?? currentDeletedRootId;
          },
        });
        pushHistoryCommand({
          label: "delete-item",
          place,
          undo: async (context) => {
            if ((await restorer.undo(context)) === false) return false;
            if (context && !context.isCurrentScope()) return;
            if (getVersionSnapshot()?.id !== targetVersionId) return;
            setTotalsOutOfSync(false);
          },
          redo: async (context) => {
            if (context && !context.isCurrentScope()) return;
            const versionSnapshot = getVersionSnapshot();
            if (!versionSnapshot || versionSnapshot.id !== targetVersionId) return;
            const redoSnapshot = getItemsSnapshot();
            currentDeletedRootId = currentRowId(currentDeletedRootId, context);
            const redoIdsToRemove = collectSubtreeItemIds(
              redoSnapshot,
              currentDeletedRootId
            );
            const redoOperation = beginItemsOperation((previous) =>
              previous.filter((item) => !redoIdsToRemove.has(item.id))
            );
            if (!isItemsOperationCurrent(redoOperation)) return false;
            try {
              const receipt = await deleteItemRecord(
                versionSnapshot.id,
                currentDeletedRootId,
                restorationKeys,
                redoSnapshot.filter((item) => redoIdsToRemove.has(item.id)),
              );
              if (!isItemsOperationCurrent(redoOperation) || (context && !context.isCurrentScope())) return false;
              if (getVersionSnapshot()?.id !== targetVersionId) return;
              restorer.reset();
              restorationKeys.clear();
              if (!acceptDeletionReceipt(redoOperation, receipt)) return false;
              setTotalsOutOfSync(false);
            } catch (error) {
              if (!isItemsOperationCurrent(redoOperation) || (context && !context.isCurrentScope())) return false;
              rollbackItems(redoOperation);
              throw error;
            }
          },
        });
      } catch (error) {
        rollbackRemovedTempIds();
        if (!isItemsOperationCurrent(operation) || !isCurrentVersion(targetVersionId)) return;
        rollbackItems(operation);
        reportError(resolveActionError(error, "Impossible de supprimer la ligne.", resolveErrorMessage));
        await reloadItems();
      }
    },
    [
      acceptDeletionReceipt,
      beginItemsOperation,
      isItemsOperationCurrent,
      rollbackItems,
      releaseItemsOperation,
      applySiblingOrder,
      document,
      deleteItemRecord,
      getItemsSnapshot,
      getVersionSnapshot,
      isCurrentVersion,
      isMutationBlocked,
      mutationBlockedMessage,
      pushHistoryCommand,
      recreateItemsFromSnapshots,
      reloadItems,
      reportError,
      resolveErrorMessage,
      setItems,
      setTotalsOutOfSync,
      version?.id,
      v3Writer,
    ]
  );

  /** The item a patch makes of `current`: a K FO typed on a v3 line becomes manual, a line's nature and its rules follow. */
  const patchedItem = useCallback((current: EditorEstimateItem, patch: EstimateEditorItemPatch) => {
    if (v3Writer && "k_fo" in patch && patch.k_fo !== current.k_fo && !("k_fo_manual" in patch)) {
      patch = { ...patch, k_fo_manual: true };
    }
    const updated: EditorEstimateItem = { ...current, ...patch };
    return updated.item_type === "line" ? normalizePatchedItem(applyLinePatch(current, patch)) : updated;
  }, [normalizePatchedItem, v3Writer]);

  /**
   * What `patchItem` would make of a line, and the write the save sends for it (TI-746): the pricing round simulates
   * that very write, then applies the same patch through `patchItem`. Null without the line or the version.
   */
  const previewItemPatch = useCallback((itemId: string, patch: EstimateEditorItemPatch) => {
    const current = getItemsSnapshot().find((item) => item.id === itemId);
    const versionSnapshot = getVersionSnapshot();
    if (!current || !versionSnapshot) return null;
    const updated = patchedItem(current, patch);
    return { updated, data: toEngineItemWrite(buildItemUpdatePayload(updated), versionSnapshot) };
  }, [buildItemUpdatePayload, getItemsSnapshot, getVersionSnapshot, patchedItem]);

  const patchItem = useCallback(
    async (
      itemId: string,
      patch: EstimateEditorItemPatch,
      options?: PriceSelectionOptions
    ) => {
      if (isMutationBlocked) {
        reportError(mutationBlockedMessage);
        return;
      }

      const persist = options?.persist ?? false;
      const snapshot = getItemsSnapshot();
      const current = snapshot.find((item) => item.id === itemId);
      if (!current) return;
      const previousItem = current;
      const patched = patchedItem(current, patch);
      // The reference volume belongs to this selection, including undo/redo. It follows neither the product
      // into other rows nor an old price into a fresh read of the same version.
      const updated = options?.referencePrice || (current.selected_reference_price && (
        "product_id" in patch || "selected_supplier_price_id" in patch || "unit_price_ht_cents" in patch
      )) ? { ...patched, selected_reference_price: options?.referencePrice } : patched;

      const operation = beginItemsOperation((previous) =>
        previous.map((item) => (item.id === itemId ? updated : item))
      );
      if (!isItemsOperationCurrent(operation)) return;
      if (!persist) { releaseItemsOperation(operation); return; }

      if (isTempEstimateItemId(itemId) || isPendingCreateEstimateItem(current)) {
        const queuedPayload = buildItemUpdatePayload(updated);
        const existingPayload =
          queuedPatchesByTempIdRef.current.get(itemId) ?? {};
        queuedPatchesByTempIdRef.current.set(itemId, {
          ...existingPayload,
          ...queuedPayload,
        });
        setTotalsOutOfSync(false);
        releaseItemsOperation(operation);
        return;
      }

      if (!version?.id) {
        reportError("Version introuvable.");
        rollbackItems(operation);
        return;
      }

      const choseKitPrice = current.source_provider === "assembly_library" &&
        "selected_supplier_price_id" in patch && patch.unit_price_ht_cents != null;
      const previousTariffPending = choseKitPrice && Boolean(document?.getPendingUpdates().get(itemId)?.selected_supplier_price_id);
      const enqueuePatch = (item: EditorEstimateItem, keepKitTariff: boolean) => {
        const payload = buildItemUpdatePayload(item);
        if (choseKitPrice) enqueueItemUpdate(item.id, payload, keepKitTariff);
        else enqueueItemUpdate(item.id, payload);
      };
      enqueuePatch(updated, true);
      releaseItemsOperation(operation);
      setTotalsOutOfSync(false);
      // TI-534 : en v3, une ligne rétablie (annuler, rétablir) qui change de type FO en redérive la provision, et garde
      // sinon celle de la ligne en place, côté serveur comme ici.
      const restoreLine = (item: EditorEstimateItem) =>
        v3Writer && item.item_type === "line" ? normalizePatchedItem(item) : item;
      // The cell comes back in the row where it now stands: a gesture answered since may have moved it.
      const showLine = (line: EditorEstimateItem) => setItems((previous) => previous.map((item) =>
        item.id === line.id ? { ...line, position: item.position, parent_id: item.parent_id } : item));
      pushHistoryCommand({
        label: "patch-item",
        undo: async (context) => {
          const line = { ...previousItem, id: currentRowId(itemId, context) };
          showLine(restoreLine(line));
          enqueuePatch(line, previousTariffPending);
          setTotalsOutOfSync(false);
        },
        redo: async (context) => {
          const line = { ...updated, id: currentRowId(itemId, context) };
          showLine(restoreLine(line));
          enqueuePatch(line, true);
          setTotalsOutOfSync(false);
        },
      });
    },
    [
      isItemsOperationCurrent,
      beginItemsOperation,
      releaseItemsOperation,
      rollbackItems,
      buildItemUpdatePayload,
      document,
      enqueueItemUpdate,
      getItemsSnapshot,
      isMutationBlocked,
      mutationBlockedMessage,
      normalizePatchedItem,
      patchedItem,
      pushHistoryCommand,
      reportError,
      setItems,
      setTotalsOutOfSync,
      v3Writer,
      version?.id,
    ]
  );

  const actions = useMemo(
    () => ({
      addSection,
      addLine,
      deleteItem,
      patchItem,
      previewItemPatch,
      recreateItemsFromSnapshots,
      applySiblingOrder,
    }),
    [
      previewItemPatch,
      addLine,
      addSection,
      applySiblingOrder,
      deleteItem,
      patchItem,
      recreateItemsFromSnapshots,
    ]
  );

  return { actions };
}
