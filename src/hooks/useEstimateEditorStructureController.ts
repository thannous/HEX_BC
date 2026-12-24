"use client";

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";

import type {
  EstimateEditorHistoryCommand,
  EstimateEditorHistoryCommandContext,
} from "@/hooks/useEstimateEditorHistoryController";
import { useEstimateEditorItemsOperation } from "@/hooks/useEstimateEditorItemsOperation";
import type { EstimateEditorDocument, EstimateEditorDocumentScopeToken } from "@/lib/estimates/editor-document-state";
import type { EstimateEditorData } from "@/lib/estimates/editor-read-contracts";
import { batchEstimateOperations } from "@/lib/estimates/batch-operations-client";
import { deleteEstimateItem } from "@/lib/estimates/items-client";
import { duplicateEstimateSection } from "@/lib/estimates/section-copy-client";
import { fetchEstimateEditorData } from "@/lib/estimates/editor-read-client";
import { insertAssemblyIntoVersion } from "@/lib/estimates/assemblies-client";
import type { KitPriceChoice } from "@/lib/estimates/kit-price-sources";
import { insertTemplateIntoVersion } from "@/lib/estimates/templates-client";
import { usesPerUnitLabor } from "@/lib/estimates/engine/capabilities";
import { requireEstimateEngineVersion } from "@/lib/estimates/engine/capabilities";
import { ouvrageQuantity, resizeOuvrage } from "@/lib/estimates/ouvrage-quantity";
import type {
  EditorEstimateItem,
  EstimateItem,
  EstimateVersionRow,
} from "@/lib/estimates/editor-items";
import { resolveActionError } from "@/lib/estimates/editor-presentation";
import { waitForEstimateEditorMutations } from "@/lib/estimates/editor-mutations";
import { refreshVersionTokenAfterAssemblyInsert } from "@/lib/estimates/editor-version-refresh";
import type { EstimateV3ItemConversionTarget } from "@/lib/estimates/v3-editor";
import type { convertEstimateV3Items, undoEstimateV3Insertion } from "@/lib/estimates/v3-editor-writer";
import {
  applyOptimisticTemplateInsertion,
  isInsertionIntact,
  orderedChildIds,
  placeInOrder,
  resolveTopLevelItemIds,
} from "@/lib/estimates/editor-item-tree";
import { userErrorMessage } from "@/lib/http/user-error-message";

function isPersistedAssemblyInsertion(error: unknown, versionId: string) {
  if (typeof error !== "object" || error === null || !("code" in error) ||
    error.code !== "ESTIMATE_ASSEMBLY_INSERT_PERSISTED" || !("details" in error) ||
    typeof error.details !== "object" || error.details === null) return false;
  const details = error.details as Record<string, unknown>;
  return details.versionId === versionId && details.insertionState === "persisted" && details.retryInsertionAllowed === false;
}

type EstimateEditorStructureControllerInput = {
  document?: EstimateEditorDocument;
  routeVersionId: string;
  isMutationBlocked: boolean;
  /** History may execute while controls are busy, but never while access/status/lock blocks writes. */
  isHistoryMutationBlocked?: boolean;
  mutationBlockedMessage: string;
  getItemsSnapshot: () => EditorEstimateItem[];
  getVersionSnapshot: () => EstimateVersionRow | null;
  setItems: Dispatch<SetStateAction<EditorEstimateItem[]>>;
  setTotalsOutOfSync: (value: boolean) => void;
  highlightItems?: (itemIds: readonly string[]) => void;
  reportError: (message: string | null) => void;
  resolveErrorMessage: (message: string) => string;
  applyVersionToken: (updatedAt: string, contentRevision?: number) => void;
  handleVersionConflict: (
    error: unknown,
    options?: { persistDraft?: boolean }
  ) => boolean;
  ensureGroupedActionCanProceed: (actionLabel: string) => Promise<boolean>;
  pushHistoryCommand: (command: EstimateEditorHistoryCommand) => void;
  reloadItems: () => Promise<void>;
  onResizeConfirmed?: (data: EstimateEditorData) => void;
  /** Lot 3.2, entrée 1 : conversion ligne ↔ section d'une v3 par l'écrivain de lot ; absent en v1. */
  convertV3Items?: typeof convertEstimateV3Items;
  /** Annulation d'une insertion sur une v3 : un seul lot ; absent en v1, qui supprime racine par racine. */
  undoV3Insertion?: typeof undoEstimateV3Insertion;
  /** Vide l'historique d'annulation, dont les commandes visent les anciens identifiants d'une conversion. */
  clearHistory?: () => void;
};

export function useEstimateEditorStructureController({
  document,
  routeVersionId,
  isMutationBlocked,
  isHistoryMutationBlocked = isMutationBlocked,
  mutationBlockedMessage,
  getItemsSnapshot,
  getVersionSnapshot,
  setItems,
  setTotalsOutOfSync,
  highlightItems = () => undefined,
  reportError,
  resolveErrorMessage,
  applyVersionToken,
  handleVersionConflict,
  ensureGroupedActionCanProceed,
  pushHistoryCommand,
  reloadItems,
  onResizeConfirmed,
  convertV3Items,
  undoV3Insertion,
  clearHistory,
}: EstimateEditorStructureControllerInput) {
  // Stable, so the structure actions (and the editor table props built from them) survive unrelated renders.
  const applyItemsVersionToken = useCallback(
    (updatedAt: string, _totals?: unknown, contentRevision?: number) => applyVersionToken(updatedAt, contentRevision),
    [applyVersionToken]
  );
  const { beginItemsOperation, isItemsOperationCurrent, isItemsDocumentCurrent, rollbackItems, acceptItemsReceipt, releaseItemsOperation } = useEstimateEditorItemsOperation({
    document, getItemsSnapshot, setItems,
    applyVersionToken: applyItemsVersionToken,
  });
  const documentGeneration = document?.getSnapshot().generation;
  const documentGenerationRef = useRef(documentGeneration);
  const routeVersionIdRef = useRef(routeVersionId);
  const routeGenerationRef = useRef(0);
  const nextMutationIdRef = useRef(0);
  const activeMutationIdRef = useRef<number | null>(null);
  const refreshGenerationRef = useRef(0);
  const assemblyInsertionsToReviewRef = useRef(new Set<string>());
  const mutationGuardRef = useRef({
    isBlocked: isMutationBlocked,
    isHistoryBlocked: isHistoryMutationBlocked,
    message: mutationBlockedMessage,
  });

  useLayoutEffect(() => {
    mutationGuardRef.current = {
      isBlocked: isMutationBlocked,
      isHistoryBlocked: isHistoryMutationBlocked,
      message: mutationBlockedMessage,
    };
  }, [isMutationBlocked, isHistoryMutationBlocked, mutationBlockedMessage]);

  useLayoutEffect(() => {
    if (routeVersionIdRef.current === routeVersionId && documentGenerationRef.current === documentGeneration) return;
    documentGenerationRef.current = documentGeneration;
    routeVersionIdRef.current = routeVersionId;
    routeGenerationRef.current += 1;
    activeMutationIdRef.current = null;
    refreshGenerationRef.current += 1;
  }, [documentGeneration, routeVersionId]);

  type StructureMutationScope = {
    id: number;
    routeGeneration: number;
    version: EstimateVersionRow;
    documentScope?: EstimateEditorDocumentScopeToken;
  };

  const isCurrentMutation = useCallback(
    (scope: StructureMutationScope) =>
      activeMutationIdRef.current === scope.id &&
      routeGenerationRef.current === scope.routeGeneration &&
      routeVersionIdRef.current === scope.version.id &&
      (!document || Boolean(scope.documentScope && document.isCurrent(scope.documentScope))) &&
      getVersionSnapshot()?.id === scope.version.id,
    [document, getVersionSnapshot]
  );

  const finishMutation = useCallback((scope: StructureMutationScope) => {
    if (activeMutationIdRef.current === scope.id) {
      activeMutationIdRef.current = null;
    }
  }, []);

  const beginMutation = useCallback(
    async (actionLabel: string, history = false): Promise<StructureMutationScope | null> => {
      if (!isItemsDocumentCurrent()) return null;
      const documentScope = document?.captureScope();
      const initialGuard = mutationGuardRef.current;
      if (history ? initialGuard.isHistoryBlocked : initialGuard.isBlocked) {
        reportError(initialGuard.message);
        return null;
      }
      if (activeMutationIdRef.current !== null) {
        reportError(
          "Une modification de structure est déjà en cours. Patientez avant de réessayer."
        );
        return null;
      }

      const requestedRouteGeneration = routeGenerationRef.current;
      if (!(await ensureGroupedActionCanProceed(actionLabel))) return null;
      if (
        !isItemsDocumentCurrent() ||
        requestedRouteGeneration !== routeGenerationRef.current ||
        routeVersionIdRef.current !== routeVersionId
      ) {
        return null;
      }

      const currentGuard = mutationGuardRef.current;
      if (history ? currentGuard.isHistoryBlocked : currentGuard.isBlocked) {
        reportError(currentGuard.message);
        return null;
      }
      if (activeMutationIdRef.current !== null) {
        reportError(
          "Une modification de structure est déjà en cours. Patientez avant de réessayer."
        );
        return null;
      }

      const versionSnapshot = getVersionSnapshot();
      if (!versionSnapshot || versionSnapshot.id !== routeVersionId) {
        reportError("Version introuvable.");
        return null;
      }

      const scope = {
        id: nextMutationIdRef.current + 1,
        routeGeneration: routeGenerationRef.current,
        version: versionSnapshot,
        documentScope,
      };
      nextMutationIdRef.current = scope.id;
      activeMutationIdRef.current = scope.id;
      reportError(null);
      return scope;
    },
    [
      ensureGroupedActionCanProceed,
      document,
      isItemsDocumentCurrent,
      getVersionSnapshot,
      reportError,
      routeVersionId,
    ]
  );

  // Insert endpoints return rows without a causal version token. Connected
  // documents accept only the complete versioned reread, never this preview.
  const applyInsertionPreview = useCallback((
    snapshot: EditorEstimateItem[], insertedItems: EstimateItem[], scope: StructureMutationScope
  ) => {
    if (!isCurrentMutation(scope) || document) return;
    setItems(applyOptimisticTemplateInsertion(snapshot, insertedItems));
  }, [document, isCurrentMutation, setItems]);

  const hasConfirmedInsertion = useCallback((insertedItems: readonly EstimateItem[]) => {
    if (!document) return true;
    const confirmedIds = new Set(document.getSnapshot().confirmedItems.map((item) => item.id));
    return resolveTopLevelItemIds([...insertedItems]).every((id) => confirmedIds.has(id));
  }, [document]);

  const beginHistoryMutation = useCallback(
    async (
      actionLabel: string,
      context?: EstimateEditorHistoryCommandContext
    ) => {
      if (context && !context.isCurrentScope()) return null;
      const scope = await beginMutation(actionLabel, true);
      if (!scope) {
        throw new Error("Modification de structure indisponible.");
      }
      if (context && !context.isCurrentScope()) {
        finishMutation(scope);
        return null;
      }
      return scope;
    },
    [beginMutation, finishMutation]
  );

  const isCurrentHistoryMutation = useCallback(
    (
      scope: StructureMutationScope,
      context?: EstimateEditorHistoryCommandContext
    ) =>
      isCurrentMutation(scope) &&
      (!context || context.isCurrentScope()),
    [isCurrentMutation]
  );

  const refreshVersionToken = useCallback(
    async (
      versionId: string,
      isCurrentScope: () => boolean,
      failureContext: string
    ) => {
      if (document) return;
      const refreshGeneration = refreshGenerationRef.current + 1;
      refreshGenerationRef.current = refreshGeneration;
      await refreshVersionTokenAfterAssemblyInsert(versionId, {
        fetchEstimateEditorData,
        onVersionToken: (updatedAt) => {
          if (
            refreshGenerationRef.current !== refreshGeneration ||
            !isCurrentScope()
          ) {
            return;
          }
          const currentToken = getVersionSnapshot()?.updated_at ?? null;
          const currentTimestamp = currentToken ? Date.parse(currentToken) : NaN;
          const nextTimestamp = Date.parse(updatedAt);
          if (
            Number.isFinite(currentTimestamp) &&
            Number.isFinite(nextTimestamp) &&
            nextTimestamp < currentTimestamp
          ) {
            return;
          }
          applyVersionToken(updatedAt);
        },
        onError: (error) => {
          console.error(failureContext, error);
        },
      });
    },
    [applyVersionToken, document, getVersionSnapshot]
  );

  const undoInsertion = useCallback(
    async (
      actionLabel: string,
      insertion: { rows: EstimateItem[] },
      context?: EstimateEditorHistoryCommandContext
    ) => {
      const historyScope = await beginHistoryMutation(actionLabel, context);
      if (!historyScope) return false;
      try {
        const snapshot = getItemsSnapshot();
        const currentId = (id: string) => {
          let current = id;
          for (let next = context?.restoredIds?.get(id); next; next = context?.restoredIds?.get(next)) current = next;
          return current;
        };
        const idsToRemove = new Set(insertion.rows.map((row) => currentId(row.id)));
        const topLevelIds = resolveTopLevelItemIds(insertion.rows);
        const parentId = insertion.rows.find((row) => row.id === topLevelIds[0])?.parent_id;
        const rootIds = topLevelIds.map(currentId).filter((id) => snapshot.some((item) => item.id === id));
        // Deleting a root takes everything under it. Both views of the rows count: a move just answered may still be in
        // the displayed rows only, a refused one in the confirmed rows only. The write then requires this very version.
        const isIntact = [snapshot, document?.getSnapshot().confirmedItems ?? []].every((rows) =>
          isInsertionIntact(rows, idsToRemove, new Set(rootIds), parentId ? currentId(parentId) : null));
        if (!isIntact || rootIds.length === 0) {
          (context?.reportError ?? reportError)(isIntact
            ? "Insertion non annulée : ses lignes ne sont plus dans le devis."
            : "Insertion non annulée : ses lignes ont été déplacées ou d'autres y ont été ajoutées.");
          return "obsolete";
        }
        if (undoV3Insertion) {
          const root = snapshot.find((item) => item.id === rootIds[0]);
          if (!root) return false;
          // The insertion moved down the items that follow it: they take their places back in the same batch.
          const orderedSiblingIds = snapshot.some((item) =>
            item.parent_id === root.parent_id && !idsToRemove.has(item.id) && item.position > root.position)
            ? orderedChildIds(snapshot, root.parent_id).filter((id) => !idsToRemove.has(id)) : undefined;
          const operation = beginItemsOperation((previous) =>
            placeInOrder(orderedSiblingIds ?? [])(previous.filter((item) => !idsToRemove.has(item.id))));
          if (!isItemsOperationCurrent(operation)) return false;
          try {
            const versionToken = await undoV3Insertion(
              historyScope.version.id, historyScope.version.updated_at, rootIds, root.parent_id, orderedSiblingIds);
            if (!isCurrentHistoryMutation(historyScope, context)) return false;
            if (!acceptItemsReceipt(operation, { version: versionToken })) return false;
            setTotalsOutOfSync(false);
          } catch (error) {
            if (!isCurrentHistoryMutation(historyScope, context)) return false;
            rollbackItems(operation);
            // The reason can be one the person settles: a line left unpriced must be classified before it is removed.
            context?.reportError?.(resolveActionError(error, "Impossible d'annuler l'insertion.", resolveErrorMessage));
            throw error;
          }
          return;
        }
        const operation = beginItemsOperation((previous) =>
          previous.filter((item) => !idsToRemove.has(item.id))
        );
        if (!isItemsOperationCurrent(operation)) return false;
        let latestReceipt: Awaited<ReturnType<typeof deleteEstimateItem>> | null = null;
        try {
          for (const rootId of rootIds) {
            if (!isCurrentHistoryMutation(historyScope, context)) return false;
            const receipt = await deleteEstimateItem(historyScope.version.id, rootId);
            if (!isCurrentHistoryMutation(historyScope, context)) return false;
            if (document && !document.confirmDeletedItems(receipt.deletedIds, historyScope.documentScope, receipt.versionToken)) {
              rollbackItems(operation);
              return false;
            }
            latestReceipt = receipt;
          }
          if (!isCurrentHistoryMutation(historyScope, context)) return false;
          if (!latestReceipt) { releaseItemsOperation(operation); return false; }
          if (!acceptItemsReceipt(operation, { version: latestReceipt.versionToken })) return false;
          setTotalsOutOfSync(false);
        } catch (error) {
          if (!isCurrentHistoryMutation(historyScope, context)) return false;
          rollbackItems(operation);
          throw error;
        }
      } finally {
        finishMutation(historyScope);
      }
    },
    [
      acceptItemsReceipt,
      beginHistoryMutation,
      beginItemsOperation,
      document,
      finishMutation,
      getItemsSnapshot,
      isCurrentHistoryMutation,
      isItemsOperationCurrent,
      releaseItemsOperation,
      reportError,
      resolveErrorMessage,
      rollbackItems,
      setTotalsOutOfSync,
      undoV3Insertion,
    ]
  );

  const insertAssembly = useCallback(
    async (assemblyId: string, afterItemId: string | null, priceChoices: KitPriceChoice[] = []): Promise<boolean> => {
      const insertionKey = routeVersionIdRef.current + ":" + assemblyId;
      if (assemblyInsertionsToReviewRef.current.has(insertionKey)) {
        reportError("Cet ouvrage a déjà été inséré. Rechargez le devis pour le vérifier avant toute nouvelle insertion.");
        return false;
      }
      const mutationScope = await beginMutation("insérer l'assemblage");
      if (!mutationScope) return false;
      const targetVersionId = mutationScope.version.id;

      try {
        const snapshot = getItemsSnapshot();
        let insertedItems: EstimateItem[];
        let insertionConfirmed = false;
        try {
          insertedItems = await insertAssemblyIntoVersion(assemblyId, {
            versionId: targetVersionId,
            afterItemId,
            priceChoices,
          });
          if (insertedItems.length === 0 || !isCurrentMutation(mutationScope)) {
            return false;
          }
          insertionConfirmed = true;

          applyInsertionPreview(snapshot, insertedItems, mutationScope);
          // Global discounts/tiers may have changed allocations of old rows.
          await reloadItems();
          if (!isCurrentMutation(mutationScope)) return false;
          if (!hasConfirmedInsertion(insertedItems)) return false;
          setTotalsOutOfSync(false);
          highlightItems(insertedItems.map((item) => item.id));
        } catch (error) {
          const persistedInsertion = isPersistedAssemblyInsertion(error, targetVersionId);
          if (persistedInsertion || insertionConfirmed) {
            assemblyInsertionsToReviewRef.current.add(targetVersionId + ":" + assemblyId);
            if (!isCurrentMutation(mutationScope)) return false;
            setTotalsOutOfSync(true);
            if (persistedInsertion) {
              try { await reloadItems(); } catch { /* Keep the review message when the reread also fails. */ }
              if (!isCurrentMutation(mutationScope)) return false;
            }
            reportError(persistedInsertion && error instanceof Error ? error.message :
              "L'ouvrage est enregistré, mais son affichage n'a pas pu être confirmé. Rechargez le devis sans le réinsérer.");
            return false;
          }
          if (!isCurrentMutation(mutationScope)) return false;
          if (!handleVersionConflict(error, { persistDraft: true })) {
            reportError(resolveActionError(error, "Impossible d'insérer l'ouvrage.", resolveErrorMessage));
          }
          return false;
        }

        await refreshVersionToken(
          targetVersionId,
          () => isCurrentMutation(mutationScope),
          "Impossible de rafraichir le jeton de version après insertion d'ouvrage."
        );
        if (!isCurrentMutation(mutationScope) || !hasConfirmedInsertion(insertedItems)) return false;

        const insertion = { rows: insertedItems };
        pushHistoryCommand({
          label: "insert-assembly",
          undo: (context) => undoInsertion("annuler l'insertion de l'assemblage", insertion, context),
          redo: async (context) => {
            const historyScope = await beginHistoryMutation(
              "retablir l'insertion de l'assemblage",
              context
            );
            if (!historyScope) return false;
            let insertionConfirmed = false;
            try {
              if (assemblyInsertionsToReviewRef.current.has(historyScope.version.id + ":" + assemblyId)) {
                const message = "Cet ouvrage est déjà présent. Rechargez le devis pour le vérifier avant de rétablir une insertion.";
                (context?.reportError ?? reportError)(message);
                throw new Error(message);
              }
              const redoSnapshot = getItemsSnapshot();
              const recreated = await insertAssemblyIntoVersion(assemblyId, {
                versionId: historyScope.version.id,
                afterItemId,
                priceChoices,
              });
              if (
                recreated.length === 0 ||
                !isCurrentHistoryMutation(historyScope, context)
              ) {
                return;
              }
              insertionConfirmed = true;
              insertion.rows = recreated;
              applyInsertionPreview(redoSnapshot, recreated, historyScope);
              await reloadItems();
              if (!isCurrentHistoryMutation(historyScope, context) || !hasConfirmedInsertion(recreated)) return false;
              setTotalsOutOfSync(false);
              await refreshVersionToken(
                historyScope.version.id,
                () => isCurrentHistoryMutation(historyScope, context),
                "Impossible de rafraichir le jeton de version après reinsertion d'ouvrage."
              );
              if (!hasConfirmedInsertion(recreated)) return false;
            } catch (error) {
              const persistedInsertion = isPersistedAssemblyInsertion(error, historyScope.version.id);
              if (persistedInsertion || insertionConfirmed) {
                assemblyInsertionsToReviewRef.current.add(historyScope.version.id + ":" + assemblyId);
                if (isCurrentHistoryMutation(historyScope, context)) {
                  setTotalsOutOfSync(true);
                  try { await reloadItems(); } catch { /* The insertion remains subject to review. */ }
                  if (isCurrentHistoryMutation(historyScope, context)) (context?.reportError ?? reportError)(persistedInsertion && error instanceof Error ? error.message :
                    "L'ouvrage est enregistré. Rechargez le devis pour vérifier son affichage sans le réinsérer.");
                }
              }
              throw error;
            } finally {
              finishMutation(historyScope);
            }
          },
        });
        return true;
      } finally {
        finishMutation(mutationScope);
      }
    },
    [
      applyInsertionPreview,
      hasConfirmedInsertion,
      undoInsertion,
      beginHistoryMutation,
      beginMutation,
      finishMutation,
      getItemsSnapshot,
      handleVersionConflict,
      isCurrentHistoryMutation,
      isCurrentMutation,
      pushHistoryCommand,
      highlightItems,
      refreshVersionToken,
      reloadItems,
      reportError,
      resolveErrorMessage,
      setTotalsOutOfSync,
    ]
  );

  const insertTemplate = useCallback(
    async (templateId: string, afterItemId: string | null) => {
      if (!isItemsDocumentCurrent()) return;
      const reviewKey = `template:${routeVersionIdRef.current}:${templateId}`;
      if (assemblyInsertionsToReviewRef.current.has(reviewKey)) {
        reportError("Ce modèle a déjà été inséré. Rechargez le devis pour vérifier son affichage sans le réinsérer.");
        return;
      }
      const mutationScope = await beginMutation("insérer le template");
      if (!mutationScope) return;
      const targetVersionId = mutationScope.version.id;

      try {
        const snapshot = getItemsSnapshot();
        let insertedItems: EstimateItem[];
        let insertionConfirmed = false;
        try {
          insertedItems = await insertTemplateIntoVersion(templateId, {
            versionId: targetVersionId,
            afterItemId,
          });
          if (insertedItems.length === 0 || !isCurrentMutation(mutationScope)) {
            return;
          }
          insertionConfirmed = true;
          applyInsertionPreview(snapshot, insertedItems, mutationScope);
          if (document) await reloadItems();
          if (!isCurrentMutation(mutationScope)) return;
          if (!hasConfirmedInsertion(insertedItems)) return;
          setTotalsOutOfSync(false);
        } catch (error) {
          if (!isCurrentMutation(mutationScope)) return;
          if (insertionConfirmed) {
            assemblyInsertionsToReviewRef.current.add(reviewKey);
            setTotalsOutOfSync(true);
            reportError("Le modèle est enregistré, mais son affichage n'a pas pu être confirmé. Rechargez le devis sans le réinsérer.");
            return;
          }
          if (!handleVersionConflict(error, { persistDraft: true })) {
            reportError(resolveActionError(error, "Impossible d'insérer le template.", resolveErrorMessage));
          }
          return;
        }

        await refreshVersionToken(
          targetVersionId,
          () => isCurrentMutation(mutationScope),
          "Impossible de rafraichir le jeton de version après insertion de template."
        );
        if (!isCurrentMutation(mutationScope) || !hasConfirmedInsertion(insertedItems)) return;

        const insertion = { rows: insertedItems };
        pushHistoryCommand({
          label: "insert-template",
          undo: (context) => undoInsertion("annuler l'insertion du template", insertion, context),
          redo: async (context) => {
            const historyScope = await beginHistoryMutation(
              "retablir l'insertion du template",
              context
            );
            if (!historyScope) return false;
            try {
              if (assemblyInsertionsToReviewRef.current.has(reviewKey)) {
                throw new Error("Ce modèle est déjà enregistré. Rechargez le devis pour vérifier son affichage sans le réinsérer.");
              }
              const redoSnapshot = getItemsSnapshot();
              const recreated = await insertTemplateIntoVersion(templateId, {
                versionId: historyScope.version.id,
                afterItemId,
              });
              if (
                recreated.length === 0 ||
                !isCurrentHistoryMutation(historyScope, context)
              ) {
                return;
              }
              insertion.rows = recreated;
              applyInsertionPreview(redoSnapshot, recreated, historyScope);
              if (document) {
                try { await reloadItems(); }
                catch {
                  assemblyInsertionsToReviewRef.current.add(reviewKey);
                  throw new Error("Le modèle est enregistré. Rechargez le devis pour vérifier son affichage sans le réinsérer.");
                }
              }
              if (!isCurrentHistoryMutation(historyScope, context) || !hasConfirmedInsertion(recreated)) return false;
              setTotalsOutOfSync(false);
              await refreshVersionToken(
                historyScope.version.id,
                () => isCurrentHistoryMutation(historyScope, context),
                "Impossible de rafraichir le jeton de version après reinsertion de template."
              );
              if (!hasConfirmedInsertion(recreated)) return false;
            } finally {
              finishMutation(historyScope);
            }
          },
        });
      } finally {
        finishMutation(mutationScope);
      }
    },
    [
      applyInsertionPreview,
      hasConfirmedInsertion,
      document,
      undoInsertion,
      beginHistoryMutation,
      beginMutation,
      finishMutation,
      getItemsSnapshot,
      handleVersionConflict,
      isCurrentHistoryMutation,
      isCurrentMutation,
      pushHistoryCommand,
      refreshVersionToken,
      reloadItems,
      isItemsDocumentCurrent,
      reportError,
      resolveErrorMessage,
      setTotalsOutOfSync,
    ]
  );

  const duplicateSection = useCallback(
    async (sectionId: string) => {
      const mutationScope = await beginMutation("dupliquer la section");
      if (!mutationScope) return;
      const targetVersionId = mutationScope.version.id;

      try {
        try {
          const result = await duplicateEstimateSection(
            targetVersionId,
            sectionId
          );
          if (!isCurrentMutation(mutationScope)) return;
          await reloadItems();
          if (!isCurrentMutation(mutationScope)) return;
          setTotalsOutOfSync(false);
          if (!document && result.versionToken?.updated_at) {
            applyVersionToken(result.versionToken.updated_at);
            return;
          }
          await refreshVersionToken(
            targetVersionId,
            () => isCurrentMutation(mutationScope),
            "Impossible de rafraichir le jeton de version après duplication de section."
          );
        } catch (error) {
          if (!isCurrentMutation(mutationScope)) return;
          if (!handleVersionConflict(error, { persistDraft: true })) {
            reportError(resolveActionError(error, "Impossible de dupliquer la section.", resolveErrorMessage));
          }
        }
      } finally {
        finishMutation(mutationScope);
      }
    },
    [
      applyVersionToken,
      document,
      beginMutation,
      finishMutation,
      handleVersionConflict,
      isCurrentMutation,
      refreshVersionToken,
      reloadItems,
      reportError,
      resolveErrorMessage,
      setTotalsOutOfSync,
    ]
  );

  // Lot 3.2, entrée 1 (D-b) : un lot de l'écrivain v3 supprime puis recrée les éléments à la même place ; la grille
  // est relue pour prendre les nouveaux identifiants. Rend `true` une fois le lot validé.
  const convertItems = useCallback(
    async (itemIds: readonly string[], target: EstimateV3ItemConversionTarget) => {
      if (!convertV3Items) return false;
      const mutationScope = await beginMutation(
        target === "section" ? "convertir en section" : "convertir en ligne"
      );
      if (!mutationScope) return false;
      const targetVersionId = mutationScope.version.id;
      const convertedIds = new Set(itemIds);
      let removedItems: EditorEstimateItem[] = [];
      let itemsOperation: ReturnType<typeof beginItemsOperation> | null = null;
      let committed = false;

      try {
        try {
          // Les déplacements encore en file doivent aboutir avant de lire la place des éléments.
          await waitForEstimateEditorMutations(targetVersionId);
          if (!isCurrentMutation(mutationScope)) return false;
          const snapshot = getItemsSnapshot();
          removedItems = snapshot.filter((item) => convertedIds.has(item.id));
          // Les éléments quittent la grille pendant le lot : aucune saisie ne vise plus leur ancien identifiant.
          itemsOperation = beginItemsOperation((previous) => previous.filter((item) => !convertedIds.has(item.id)));
          if (!isItemsOperationCurrent(itemsOperation)) return false;
          const versionToken = await convertV3Items(
            targetVersionId,
            getVersionSnapshot()?.updated_at ?? mutationScope.version.updated_at,
            snapshot,
            itemIds,
            target
          );
          committed = true;
          if (!isCurrentMutation(mutationScope)) return true;
          if (!acceptItemsReceipt(itemsOperation, { version: versionToken })) return true;
          // L'annulation viserait les anciens identifiants.
          clearHistory?.();
          await reloadItems();
          if (!isCurrentMutation(mutationScope)) return true;
          setTotalsOutOfSync(false);
          return true;
        } catch (error) {
          if (!isCurrentMutation(mutationScope)) return committed;
          if (committed) {
            setTotalsOutOfSync(true);
            reportError(
              "La conversion est enregistrée, mais la grille n'a pas pu être relue. Rechargez le devis sans reconvertir."
            );
            return true;
          }
          if (document && itemsOperation) rollbackItems(itemsOperation);
          else {
            setItems((previous) => [
              ...previous.filter((item) => !convertedIds.has(item.id)),
              ...removedItems,
            ]);
          }
          if (!handleVersionConflict(error, { persistDraft: true })) {
            reportError(resolveActionError(error, "Impossible de convertir l'élément.", resolveErrorMessage));
          }
          return false;
        }
      } finally {
        finishMutation(mutationScope);
      }
    },
    [
      acceptItemsReceipt,
      beginItemsOperation,
      document,
      isItemsOperationCurrent,
      rollbackItems,
      beginMutation,
      clearHistory,
      convertV3Items,
      finishMutation,
      getItemsSnapshot,
      getVersionSnapshot,
      handleVersionConflict,
      isCurrentMutation,
      reloadItems,
      reportError,
      resolveErrorMessage,
      setItems,
      setTotalsOutOfSync,
    ]
  );

  const resizeAssembly = useCallback(async (itemId: string, quantity: number) => {
    const scope = await beginMutation("modifier la quantité de l’ouvrage");
    if (!scope) throw new Error("Modification indisponible. Réessayez après l’enregistrement en cours.");
    const previous = getItemsSnapshot().find(item => item.id === itemId);
    const previousQuantity = previous ? ouvrageQuantity(previous) : 1;
    const commit = async (activeScope: StructureMutationScope, value: number) => {
      // Validate locally before sending; publish the complete causal reread, including every component.
      resizeOuvrage(getItemsSnapshot(), itemId, value, usesPerUnitLabor(requireEstimateEngineVersion(activeScope.version)));
      const result = await batchEstimateOperations(activeScope.version.id, activeScope.version.updated_at, [
        { op: "update", id: itemId, data: { assembly_quantity: value } },
      ], { onPrepared: onResizeConfirmed ? refreshed => {
        if (routeGenerationRef.current !== activeScope.routeGeneration || routeVersionIdRef.current !== activeScope.version.id ||
          (document && (!activeScope.documentScope || !document.isCurrent(activeScope.documentScope)))) throw new Error("L’éditeur a changé. Relecture annulée.");
        onResizeConfirmed(refreshed);
      } : undefined });
      if (!result.committed) throw new Error("La quantité de l’ouvrage n’a pas pu être enregistrée.");
      if (isCurrentMutation(activeScope)) setTotalsOutOfSync(false);
    };
    const replay = async (value: number, context?: EstimateEditorHistoryCommandContext) => {
      const historyScope = await beginHistoryMutation("modifier la quantité de l’ouvrage", context);
      if (!historyScope) return false;
      try { await commit(historyScope, value); return isCurrentHistoryMutation(historyScope, context); }
      catch (error) {
        if (isCurrentHistoryMutation(historyScope, context)) {
          (context?.reportError ?? reportError)(userErrorMessage(error, "Impossible de rétablir la quantité de l’ouvrage."));
        }
        throw error;
      } finally { finishMutation(historyScope); }
    };
    try {
      await commit(scope, quantity);
      if (!isCurrentMutation(scope)) return;
      pushHistoryCommand({ label: "resize-assembly", undo: context => replay(previousQuantity, context), redo: context => replay(quantity, context) });
    } catch (error) {
      if (isCurrentMutation(scope)) {
        if (!handleVersionConflict(error, { persistDraft: true })) reportError(userErrorMessage(error, "Quantité non enregistrée."));
      }
      throw error;
    } finally { finishMutation(scope); }
  }, [beginMutation, beginHistoryMutation, finishMutation, getItemsSnapshot, handleVersionConflict, isCurrentHistoryMutation, isCurrentMutation, pushHistoryCommand, onResizeConfirmed, document, reportError, setTotalsOutOfSync]);

  const actions = useMemo(
    () => ({ insertAssembly, resizeAssembly, insertTemplate, duplicateSection, convertItems }),
    [convertItems, duplicateSection, insertAssembly, resizeAssembly, insertTemplate]
  );

  return { actions };
}
