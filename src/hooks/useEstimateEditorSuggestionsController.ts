"use client";

import type { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import { useEstimateEditorItemsOperation } from "@/hooks/useEstimateEditorItemsOperation";

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import type {
  SuggestionCorrectionPayload,
  SuggestionLearningState,
  SuggestionRuleCreatePayload,
} from "@/lib/estimates/editor-table-types";
import {
  buildBulkSuggestPreview,
  createBulkSuggestionRanker,
  type BulkSuggestPreviewItem,
} from "@/lib/estimates/bulk-suggest";
import { bulkUpdateEstimateItems } from "@/lib/estimates/items-client";
import {
  createEstimateSuggestionRule,
  sendEstimateSuggestionRuleFeedback,
  updateEstimateSuggestionRule,
} from "@/lib/estimates/reference-data-client";
import {
  fetchEstimateSuggestionLearnings,
  trackEstimateSuggestionCorrections,
  type SuggestionLearningState as SuggestionLearningClientState,
  type TrackEstimateSuggestionCorrection,
} from "@/lib/estimates/suggestion-learning-client";
import {
  buildEstimateItemUpdatePayload,
  type EditorEstimateItem,
  type EstimateItem,
  type EstimateItemUpdatePayload,
  type EstimateVersionRow,
  type EstimateVersionTotalsPatch,
} from "@/lib/estimates/editor-items";
import { resolveEstimateV3RuleUnit } from "@/lib/estimates/v3-editor";
import type { EstimateV3EditorWriter } from "@/lib/estimates/v3-editor-writer";
import type { Database } from "@/types/database";

type EstimateCategory =
  Database["public"]["Tables"]["estimate_categories"]["Row"];
type SuggestionRule =
  Database["public"]["Tables"]["estimate_suggestion_rules"]["Row"];

export type EstimateEditorBulkSuggestProgress = {
  processed: number;
  total: number;
  percentage: number;
};

export type EstimateEditorBulkSuggestUndoState = {
  versionId: string;
  previousItems: EstimateItem[];
  appliedItemIds: string[];
};

type EstimateEditorSuggestionsHydration = {
  versionId: string;
  rules: SuggestionRule[];
  learning?: SuggestionLearningClientState | null;
};

export type EstimateEditorSuggestionsControllerInput = {
  document?: EstimateEditorDocument;
  routeVersionId: string;
  currentUserId: string | null;
  previewItems: EditorEstimateItem[];
  categories: EstimateCategory[];
  isMutationBlocked: boolean;
  mutationBlockedMessage: string;
  getItemsSnapshot: () => EditorEstimateItem[];
  getVersionSnapshot: () => EstimateVersionRow | null;
  setItems: Dispatch<SetStateAction<EditorEstimateItem[]>>;
  normalizeLine: (item: EditorEstimateItem) => EditorEstimateItem;
  setTotalsOutOfSync: (value: boolean) => void;
  reportError: (message: string | null) => void;
  resolveErrorMessage: (message: string) => string;
  ensureGroupedActionCanProceed: (actionLabel: string) => Promise<boolean>;
  /**
   * Version totals of these rows, from the editor's persisted-totals calculation (v1/v2). A v3
   * sends none: its writer recalculates and checks them (D12).
   */
  computeVersionTotalsPatch: (
    items: EditorEstimateItem[]
  ) => EstimateVersionTotalsPatch | undefined;
  applyVersionToken: (
    updatedAt: string,
    totals?: EstimateVersionTotalsPatch
  ) => void;
  markItemsSynced: (
    entries: ReadonlyArray<{ id: string; updates: EstimateItemUpdatePayload }>
  ) => void;
  handleVersionConflict: (
    error: unknown,
    options?: { persistDraft?: boolean }
  ) => boolean;
  /**
   * Lot 2, sous-lot 2.6 (revue, F26-32) : sur une v3, appliquer et annuler les suggestions en lot passe par
   * l'écrivain de lot (saisies seulement, recalcul et vérification D12) ; absent en v1/v2 (chemins historiques).
   */
  v3Writer?: EstimateV3EditorWriter;
};

export type EstimateEditorSuggestionsController = {
  state: {
    rules: SuggestionRule[];
    learningState: SuggestionLearningState;
    isSavingRules: boolean;
    rulesError: string | null;
    isDialogOpen: boolean;
    selectedItemIds: string[];
    dialogError: string | null;
    isApplying: boolean;
    progress: EstimateEditorBulkSuggestProgress | null;
    undoState: EstimateEditorBulkSuggestUndoState | null;
    isUndoing: boolean;
  };
  actions: {
    hydrate: (input: EstimateEditorSuggestionsHydration) => boolean;
    loadLearning: (versionId?: string) => Promise<SuggestionLearningState>;
    createRule: (payload: SuggestionRuleCreatePayload) => Promise<void>;
    updateRule: (
      id: string,
      updates: Partial<SuggestionRule>
    ) => Promise<void>;
    trackCorrections: (
      corrections: SuggestionCorrectionPayload[]
    ) => Promise<void>;
    openDialog: () => void;
    closeDialog: () => void;
    toggleItem: (itemId: string, checked: boolean) => void;
    toggleAll: (checked: boolean) => void;
    applySelected: () => Promise<void>;
    undoLastApply: () => Promise<void>;
    /** Drops the undo of the last apply, once a settings save has repriced its lines. */
    discardUndo: () => void;
    resetScope: (versionId?: string) => boolean;
  };
  meta: {
    preview: BulkSuggestPreviewItem[];
    eligibleCount: number;
    selectedPreview: BulkSuggestPreviewItem[];
    showProgress: boolean;
    appliedCount: number | null;
  };
};

const BULK_SUGGEST_PROGRESS_THRESHOLD = 50;
const SUGGESTION_LEARNING_FIELDS = new Set<
  TrackEstimateSuggestionCorrection["field_name"]
>([
  "description",
  "category_id",
  "k_fo",
  "k_mo",
  "labor_role_id",
  "supply_type_id",
]);

const EMPTY_SUGGESTION_LEARNING_STATE: SuggestionLearningState = {
  enabled: false,
  by_rule_id: {},
};
const EMPTY_SUGGESTION_RULES: SuggestionRule[] = [];
const EMPTY_SELECTED_ITEM_IDS: string[] = [];

type SuggestionRulesState = {
  routeVersionId: string;
  rules: SuggestionRule[];
  learningState: SuggestionLearningState;
  isSavingRules: boolean;
  rulesError: string | null;
};

type SuggestionInteractiveState = {
  routeVersionId: string;
  previewItemIds: string[];
  lineItemIds: string[];
  isDialogOpen: boolean;
  selectedItemIds: string[];
  dialogError: string | null;
  isApplying: boolean;
  progress: EstimateEditorBulkSuggestProgress | null;
  undoState: EstimateEditorBulkSuggestUndoState | null;
  isUndoing: boolean;
};

function createEmptyRulesState(routeVersionId: string): SuggestionRulesState {
  return {
    routeVersionId,
    rules: EMPTY_SUGGESTION_RULES,
    learningState: EMPTY_SUGGESTION_LEARNING_STATE,
    isSavingRules: false,
    rulesError: null,
  };
}

function createEmptyInteractiveState(
  routeVersionId: string
): SuggestionInteractiveState {
  return {
    routeVersionId,
    previewItemIds: EMPTY_SELECTED_ITEM_IDS,
    lineItemIds: EMPTY_SELECTED_ITEM_IDS,
    isDialogOpen: false,
    selectedItemIds: EMPTY_SELECTED_ITEM_IDS,
    dialogError: null,
    isApplying: false,
    progress: null,
    undoState: null,
    isUndoing: false,
  };
}

function haveSameItemIds(previous: string[], current: string[]) {
  if (previous.length !== current.length) return false;
  const currentIds = new Set(current);
  return previous.every((itemId) => currentIds.has(itemId));
}

function reconcileInteractiveItems(
  state: SuggestionInteractiveState,
  previewItemIds: string[],
  lineItemIds: string[]
) {
  const hasPreviewChanged = !haveSameItemIds(
    state.previewItemIds,
    previewItemIds
  );
  const haveLinesChanged = !haveSameItemIds(
    state.lineItemIds,
    lineItemIds
  );
  const hasInvalidUndoScope =
    state.undoState !== null &&
    state.undoState.versionId !== state.routeVersionId;

  if (!hasPreviewChanged && !haveLinesChanged && !hasInvalidUndoScope) {
    return state;
  }

  const eligibleIds = new Set(previewItemIds);
  const selectedItemIds = hasPreviewChanged
    ? state.selectedItemIds.filter((itemId) => eligibleIds.has(itemId))
    : state.selectedItemIds;
  const currentLineIds = new Set(lineItemIds);
  const previousItems =
    state.undoState?.previousItems.filter((item) =>
      currentLineIds.has(item.id)
    ) ?? [];
  const undoState =
    !state.undoState || hasInvalidUndoScope || previousItems.length === 0
      ? null
      : previousItems.length === state.undoState.previousItems.length
        ? state.undoState
        : {
            ...state.undoState,
            previousItems,
            appliedItemIds: previousItems.map((item) => item.id),
          };

  return {
    ...state,
    previewItemIds,
    lineItemIds,
    selectedItemIds,
    undoState,
  };
}

function sortSuggestionRules(rules: SuggestionRule[]) {
  return [...rules].sort((left, right) => left.position - right.position);
}

function toEditorLearningState(
  learning: SuggestionLearningClientState | null | undefined
): SuggestionLearningState {
  if (!learning) return EMPTY_SUGGESTION_LEARNING_STATE;

  const byRuleId: SuggestionLearningState["by_rule_id"] = {};
  Object.entries(learning.by_rule_id).forEach(([ruleId, value]) => {
    byRuleId[ruleId] = {
      rule_id: value.rule_id,
      learning_boost: Math.max(value.learning_boost, 0),
      overrides: value.overrides,
    };
  });

  return {
    enabled: learning.config.enabled,
    by_rule_id: byRuleId,
  };
}

function toTrackableCorrections(
  corrections: SuggestionCorrectionPayload[]
): TrackEstimateSuggestionCorrection[] {
  return corrections.flatMap((correction) => {
    const fieldName =
      correction.field_name as TrackEstimateSuggestionCorrection["field_name"];
    if (!SUGGESTION_LEARNING_FIELDS.has(fieldName)) return [];

    return [
      {
        rule_id: correction.rule_id,
        field_name: fieldName,
        original_value: correction.original_value,
        corrected_value: correction.corrected_value,
        item_title: correction.item_title,
      },
    ];
  });
}

function resolveActionError(
  error: unknown,
  fallback: string,
  resolveErrorMessage: (message: string) => string
) {
  return resolveErrorMessage(error instanceof Error ? error.message : fallback);
}

export function useEstimateEditorSuggestionsController({
  document,
  routeVersionId,
  currentUserId,
  previewItems,
  categories,
  isMutationBlocked,
  mutationBlockedMessage,
  getItemsSnapshot,
  getVersionSnapshot,
  setItems,
  normalizeLine,
  setTotalsOutOfSync,
  reportError,
  resolveErrorMessage,
  ensureGroupedActionCanProceed,
  computeVersionTotalsPatch,
  applyVersionToken,
  markItemsSynced,
  handleVersionConflict,
  v3Writer,
}: EstimateEditorSuggestionsControllerInput): EstimateEditorSuggestionsController {
  const { beginItemsOperation, isItemsOperationCurrent, isItemsDocumentCurrent, rollbackItems, acceptItemsReceipt } = useEstimateEditorItemsOperation({
    document, getItemsSnapshot, setItems,
    applyVersionToken: (updatedAt, totals) => applyVersionToken(updatedAt, totals),
    markItemsSynced,
  });
  const buildLineUpdate = v3Writer?.buildUpdatePayload ?? buildEstimateItemUpdatePayload;
  const [rulesState, setRulesState] = useState<SuggestionRulesState>(() =>
    createEmptyRulesState(routeVersionId)
  );
  const [interactiveState, setInteractiveState] =
    useState<SuggestionInteractiveState>(() =>
      createEmptyInteractiveState(routeVersionId)
    );

  const isRulesScopeCurrent = rulesState.routeVersionId === routeVersionId;
  const rules = isRulesScopeCurrent
    ? rulesState.rules
    : EMPTY_SUGGESTION_RULES;
  const learningState = isRulesScopeCurrent
    ? rulesState.learningState
    : EMPTY_SUGGESTION_LEARNING_STATE;
  const isSavingRules =
    isRulesScopeCurrent && rulesState.isSavingRules;
  const rulesError = isRulesScopeCurrent ? rulesState.rulesError : null;

  const routeVersionIdRef = useRef(routeVersionId);
  const scopeGenerationRef = useRef(0);
  const learningRequestGenerationRef = useRef(0);
  const ruleOperationGenerationRef = useRef(0);
  const bulkOperationGenerationRef = useRef(0);
  const isSavingRulesRef = useRef(false);
  const isApplyingRef = useRef(false);
  const isUndoingRef = useRef(false);

  const rankBulkSuggestions = useMemo(() => createBulkSuggestionRanker(rules, Boolean(v3Writer)), [rules, v3Writer]);
  const preview = useMemo(
    () =>
      buildBulkSuggestPreview({
        items: previewItems,
        suggestionRules: rules,
        categories,
        ranker: rankBulkSuggestions,
        // Sous-lot 2.6b (A15) : sur une v3, l'unité d'une règle va dans unit_code, jamais dans description.
        unitTarget: v3Writer ? "unit_code" : "description",
      }),
    [categories, previewItems, rankBulkSuggestions, rules, v3Writer]
  );

  const previewItemIds = useMemo(
    () => preview.map((entry) => entry.itemId),
    [preview]
  );
  const lineItemIds = useMemo(
    () =>
      previewItems
        .filter((item) => item.item_type === "line")
        .map((item) => item.id),
    [previewItems]
  );
  const isInteractiveScopeCurrent =
    interactiveState.routeVersionId === routeVersionId;
  const currentInteractiveState = isInteractiveScopeCurrent
    ? reconcileInteractiveItems(
        interactiveState,
        previewItemIds,
        lineItemIds
      )
    : null;
  if (
    currentInteractiveState &&
    currentInteractiveState !== interactiveState
  ) {
    setInteractiveState(currentInteractiveState);
  }

  const isDialogOpen = currentInteractiveState?.isDialogOpen ?? false;
  const selectedItemIds =
    currentInteractiveState?.selectedItemIds ?? EMPTY_SELECTED_ITEM_IDS;
  const dialogError = currentInteractiveState?.dialogError ?? null;
  const isApplying = currentInteractiveState?.isApplying ?? false;
  const progress = currentInteractiveState?.progress ?? null;
  const undoState = currentInteractiveState?.undoState ?? null;
  const isUndoing = currentInteractiveState?.isUndoing ?? false;

  const selectedPreview = useMemo(() => {
    if (selectedItemIds.length === 0) return [];
    const selectedIds = new Set(selectedItemIds);
    return preview.filter((entry) => selectedIds.has(entry.itemId));
  }, [preview, selectedItemIds]);

  const showProgress =
    (progress?.total ?? selectedPreview.length) >
    BULK_SUGGEST_PROGRESS_THRESHOLD;

  const rulesRef = useRef(rules);
  const selectedItemIdsRef = useRef(selectedItemIds);
  const undoStateRef = useRef(undoState);
  const previewRef = useRef<BulkSuggestPreviewItem[]>(preview);

  useLayoutEffect(() => {
    rulesRef.current = rules;
  }, [rules]);

  useLayoutEffect(() => {
    selectedItemIdsRef.current = selectedItemIds;
  }, [selectedItemIds]);

  useLayoutEffect(() => {
    undoStateRef.current = undoState;
  }, [undoState]);

  useLayoutEffect(() => {
    previewRef.current = preview;
  }, [preview]);

  const invalidateRequestGenerations = useCallback(() => {
    scopeGenerationRef.current += 1;
    learningRequestGenerationRef.current += 1;
    ruleOperationGenerationRef.current += 1;
    bulkOperationGenerationRef.current += 1;
    isSavingRulesRef.current = false;
    isApplyingRef.current = false;
    isUndoingRef.current = false;
  }, []);

  useLayoutEffect(() => {
    routeVersionIdRef.current = routeVersionId;
    invalidateRequestGenerations();
  }, [invalidateRequestGenerations, routeVersionId]);

  const isScopeCurrent = useCallback(
    (versionId: string, generation: number) =>
      routeVersionIdRef.current === versionId &&
      scopeGenerationRef.current === generation,
    []
  );

  const resetScope = useCallback(
    (versionId = routeVersionIdRef.current) => {
      if (!versionId || routeVersionIdRef.current !== versionId) return false;
      invalidateRequestGenerations();
      setRulesState(createEmptyRulesState(versionId));
      setInteractiveState(createEmptyInteractiveState(versionId));
      return true;
    },
    [invalidateRequestGenerations]
  );

  const hydrate = useCallback(
    (input: EstimateEditorSuggestionsHydration) => {
      if (
        !input.versionId ||
        routeVersionIdRef.current !== input.versionId
      ) {
        return false;
      }

      invalidateRequestGenerations();
      setRulesState((previous) => ({
        routeVersionId: input.versionId,
        rules: sortSuggestionRules(input.rules),
        learningState:
          input.learning === undefined &&
          previous.routeVersionId === input.versionId
            ? previous.learningState
            : toEditorLearningState(input.learning),
        isSavingRules: false,
        rulesError: null,
      }));
      setInteractiveState(createEmptyInteractiveState(input.versionId));
      return true;
    },
    [invalidateRequestGenerations]
  );

  const loadLearning = useCallback(
    async (versionId = routeVersionIdRef.current) => {
      if (!versionId || routeVersionIdRef.current !== versionId) {
        return EMPTY_SUGGESTION_LEARNING_STATE;
      }

      const scopeGeneration = scopeGenerationRef.current;
      const requestGeneration = ++learningRequestGenerationRef.current;

      try {
        const learning = await fetchEstimateSuggestionLearnings(versionId);
        const nextLearningState = toEditorLearningState(learning);
        if (
          isScopeCurrent(versionId, scopeGeneration) &&
          learningRequestGenerationRef.current === requestGeneration
        ) {
          setRulesState((previous) => ({
            ...(previous.routeVersionId === versionId
              ? previous
              : createEmptyRulesState(versionId)),
            learningState: nextLearningState,
          }));
        }
        return nextLearningState;
      } catch {
        if (
          isScopeCurrent(versionId, scopeGeneration) &&
          learningRequestGenerationRef.current === requestGeneration
        ) {
          setRulesState((previous) => ({
            ...(previous.routeVersionId === versionId
              ? previous
              : createEmptyRulesState(versionId)),
            learningState: EMPTY_SUGGESTION_LEARNING_STATE,
          }));
        }
        return EMPTY_SUGGESTION_LEARNING_STATE;
      }
    },
    [isScopeCurrent]
  );

  const guardRuleMutation = useCallback(() => {
    const targetVersionId = routeVersionIdRef.current;
    let nextRulesError: string | null = null;
    if (isMutationBlocked) {
      nextRulesError = mutationBlockedMessage;
    } else if (!currentUserId) {
      nextRulesError = "Impossible de charger votre profil.";
    } else {
      const versionSnapshot = getVersionSnapshot();
      if (
        !targetVersionId ||
        !versionSnapshot ||
        versionSnapshot.id !== targetVersionId
      ) {
        nextRulesError = "Version introuvable.";
      }
    }

    setRulesState((previous) => ({
      ...(previous.routeVersionId === targetVersionId
        ? previous
        : createEmptyRulesState(targetVersionId)),
      rulesError: nextRulesError,
    }));
    if (nextRulesError || isSavingRulesRef.current) return null;

    return {
      targetVersionId,
      scopeGeneration: scopeGenerationRef.current,
    };
  }, [
    currentUserId,
    getVersionSnapshot,
    isMutationBlocked,
    mutationBlockedMessage,
  ]);

  const createRule = useCallback(
    async (payload: SuggestionRuleCreatePayload) => {
      const scope = guardRuleMutation();
      if (!scope) return;

      const operationGeneration = ++ruleOperationGenerationRef.current;
      isSavingRulesRef.current = true;
      setRulesState((previous) =>
        previous.routeVersionId === scope.targetVersionId
          ? { ...previous, isSavingRules: true }
          : previous
      );

      const nextPosition =
        rulesRef.current.reduce(
          (maximum, rule) => Math.max(maximum, rule.position),
          0
        ) + 1;
      const position =
        payload.position && payload.position > 0
          ? payload.position
          : nextPosition;

      try {
        const createdRule = await createEstimateSuggestionRule(
          scope.targetVersionId,
          {
            name: payload.name,
            match_type: "keyword",
            match_value: payload.match_value,
            unit: payload.unit,
            category_id: payload.category_id,
            k_fo: payload.k_fo,
            apply_kfo_manually: payload.apply_kfo_manually,
            k_mo: payload.k_mo,
            labor_role_id: payload.labor_role_id,
            position,
            is_active: payload.is_active,
          }
        );

        if (
          !isScopeCurrent(
            scope.targetVersionId,
            scope.scopeGeneration
          ) ||
          ruleOperationGenerationRef.current !== operationGeneration
        ) {
          return;
        }

        setRulesState((previous) =>
          previous.routeVersionId === scope.targetVersionId
            ? {
                ...previous,
                rules: sortSuggestionRules([
                  ...previous.rules,
                  createdRule,
                ]),
              }
            : previous
        );
      } catch (error) {
        if (
          isScopeCurrent(scope.targetVersionId, scope.scopeGeneration) &&
          ruleOperationGenerationRef.current === operationGeneration
        ) {
          const message = resolveActionError(
            error,
            "Impossible de créer la règle.",
            resolveErrorMessage
          );
          setRulesState((previous) =>
            previous.routeVersionId === scope.targetVersionId
              ? { ...previous, rulesError: message }
              : previous
          );
        }
      } finally {
        if (
          isScopeCurrent(scope.targetVersionId, scope.scopeGeneration) &&
          ruleOperationGenerationRef.current === operationGeneration
        ) {
          isSavingRulesRef.current = false;
          setRulesState((previous) =>
            previous.routeVersionId === scope.targetVersionId
              ? { ...previous, isSavingRules: false }
              : previous
          );
        }
      }
    },
    [guardRuleMutation, isScopeCurrent, resolveErrorMessage]
  );

  const updateRule = useCallback(
    async (id: string, updates: Partial<SuggestionRule>) => {
      const scope = guardRuleMutation();
      if (!scope) return;

      const operationGeneration = ++ruleOperationGenerationRef.current;
      isSavingRulesRef.current = true;
      setRulesState((previous) =>
        previous.routeVersionId === scope.targetVersionId
          ? { ...previous, isSavingRules: true }
          : previous
      );

      try {
        const updatedRule = await updateEstimateSuggestionRule(
          scope.targetVersionId,
          id,
          updates
        );

        if (
          !isScopeCurrent(
            scope.targetVersionId,
            scope.scopeGeneration
          ) ||
          ruleOperationGenerationRef.current !== operationGeneration
        ) {
          return;
        }

        setRulesState((previous) =>
          previous.routeVersionId === scope.targetVersionId
            ? {
                ...previous,
                rules: sortSuggestionRules(
                  previous.rules.map((rule) =>
                    rule.id === id
                      ? (updatedRule ?? { ...rule, ...updates })
                      : rule
                  )
                ),
              }
            : previous
        );
      } catch (error) {
        if (
          isScopeCurrent(scope.targetVersionId, scope.scopeGeneration) &&
          ruleOperationGenerationRef.current === operationGeneration
        ) {
          const message = resolveActionError(
            error,
            "Impossible de mettre à jour la règle.",
            resolveErrorMessage
          );
          setRulesState((previous) =>
            previous.routeVersionId === scope.targetVersionId
              ? { ...previous, rulesError: message }
              : previous
          );
        }
      } finally {
        if (
          isScopeCurrent(scope.targetVersionId, scope.scopeGeneration) &&
          ruleOperationGenerationRef.current === operationGeneration
        ) {
          isSavingRulesRef.current = false;
          setRulesState((previous) =>
            previous.routeVersionId === scope.targetVersionId
              ? { ...previous, isSavingRules: false }
              : previous
          );
        }
      }
    },
    [guardRuleMutation, isScopeCurrent, resolveErrorMessage]
  );

  const trackCorrections = useCallback(
    async (corrections: SuggestionCorrectionPayload[]) => {
      const trackableCorrections = toTrackableCorrections(corrections);
      if (trackableCorrections.length === 0) return;

      const targetVersionId = routeVersionIdRef.current;
      const versionSnapshot = getVersionSnapshot();
      if (
        !targetVersionId ||
        !versionSnapshot ||
        versionSnapshot.id !== targetVersionId
      ) {
        return;
      }

      const scopeGeneration = scopeGenerationRef.current;
      const requestGeneration = ++learningRequestGenerationRef.current;
      const result = await trackEstimateSuggestionCorrections(
        targetVersionId,
        {
          corrections: trackableCorrections,
        }
      );

      if (
        isScopeCurrent(targetVersionId, scopeGeneration) &&
        learningRequestGenerationRef.current === requestGeneration
      ) {
        setRulesState((previous) => ({
          ...(previous.routeVersionId === targetVersionId
            ? previous
            : createEmptyRulesState(targetVersionId)),
          learningState: toEditorLearningState(result),
        }));
      }
    },
    [getVersionSnapshot, isScopeCurrent]
  );

  const openDialog = useCallback(() => {
    if (isMutationBlocked) {
      reportError(mutationBlockedMessage);
      return;
    }

    const targetVersionId = routeVersionIdRef.current;
    if (
      !targetVersionId ||
      getVersionSnapshot()?.id !== targetVersionId
    ) {
      reportError("Version introuvable.");
      return;
    }

    const currentPreview = previewRef.current;
    if (currentPreview.length === 0) return;

    reportError(null);
    setInteractiveState((previous) => ({
      ...(previous.routeVersionId === targetVersionId
        ? previous
        : createEmptyInteractiveState(targetVersionId)),
      isDialogOpen: true,
      selectedItemIds: currentPreview.map((entry) => entry.itemId),
      dialogError: null,
      progress: null,
    }));
  }, [
    getVersionSnapshot,
    isMutationBlocked,
    mutationBlockedMessage,
    reportError,
  ]);

  const closeDialog = useCallback(() => {
    if (isApplyingRef.current) return;
    const targetVersionId = routeVersionIdRef.current;
    setInteractiveState((previous) =>
      previous.routeVersionId === targetVersionId
        ? {
            ...previous,
            isDialogOpen: false,
            dialogError: null,
            progress: null,
          }
        : previous
    );
  }, []);

  const toggleItem = useCallback((itemId: string, checked: boolean) => {
    const targetVersionId = routeVersionIdRef.current;
    setInteractiveState((previous) => {
      const current =
        previous.routeVersionId === targetVersionId
          ? previous
          : createEmptyInteractiveState(targetVersionId);
      if (checked) {
        if (
          current.selectedItemIds.includes(itemId) ||
          !previewRef.current.some((entry) => entry.itemId === itemId)
        ) {
          return current;
        }
        return {
          ...current,
          selectedItemIds: [...current.selectedItemIds, itemId],
        };
      }
      return current.selectedItemIds.includes(itemId)
        ? {
            ...current,
            selectedItemIds: current.selectedItemIds.filter(
              (id) => id !== itemId
            ),
          }
        : current;
    });
  }, []);

  const toggleAll = useCallback((checked: boolean) => {
    const targetVersionId = routeVersionIdRef.current;
    setInteractiveState((previous) => ({
      ...(previous.routeVersionId === targetVersionId
        ? previous
        : createEmptyInteractiveState(targetVersionId)),
      selectedItemIds: checked
        ? previewRef.current.map((entry) => entry.itemId)
        : EMPTY_SELECTED_ITEM_IDS,
    }));
  }, []);

  const applySelected = useCallback(async () => {
    if (!isItemsDocumentCurrent()) return;
    if (isApplyingRef.current || isUndoingRef.current) return;
    const documentScope = document?.captureScope();

    const targetVersionId = routeVersionIdRef.current;
    const scopeGeneration = scopeGenerationRef.current;
    const operationGeneration = ++bulkOperationGenerationRef.current;
    isApplyingRef.current = true;

    try {
      if (isMutationBlocked) {
        setInteractiveState((previous) =>
          previous.routeVersionId === targetVersionId
            ? { ...previous, dialogError: mutationBlockedMessage }
            : previous
        );
        return;
      }

      if (
        !(await ensureGroupedActionCanProceed(
          "appliquer les suggestions en lot"
        ))
      ) {
        return;
      }
      if ((document && documentScope && !document.isCurrent(documentScope)) || !isScopeCurrent(targetVersionId, scopeGeneration)) return;

      const versionSnapshot = getVersionSnapshot();
      if (
        !versionSnapshot ||
        versionSnapshot.id !== targetVersionId
      ) {
        setInteractiveState((previous) =>
          previous.routeVersionId === targetVersionId
            ? { ...previous, dialogError: "Version introuvable." }
            : previous
        );
        return;
      }

      const selectedIds = new Set(selectedItemIdsRef.current);
      const previewByItemId = new Map(
        previewRef.current
          .filter((entry) => selectedIds.has(entry.itemId))
          .map((entry) => [entry.itemId, entry])
      );
      if (previewByItemId.size === 0) {
        setInteractiveState((previous) =>
          previous.routeVersionId === targetVersionId
            ? {
                ...previous,
                dialogError: "Sélectionnez au moins une suggestion.",
              }
            : previous
        );
        return;
      }

      const snapshot = getItemsSnapshot();
      const selectedLines = snapshot.filter(
        (item): item is EstimateItem =>
          item.item_type === "line" && previewByItemId.has(item.id)
      );
      if (selectedLines.length === 0) {
        setInteractiveState((previous) =>
          previous.routeVersionId === targetVersionId
            ? {
                ...previous,
                dialogError: "Aucune ligne eligible sélectionnée.",
              }
            : previous
        );
        return;
      }

      // Sous-lot 2.6b (A15) : sur une v3, l'unité de la règle est résolue dans le référentiel ; une unité inconnue
      // est refusée par son nom et rien n'est écrit (aucune ligne de la sélection).
      const unitRefusals: string[] = [];
      const resolvedPatchById = new Map(selectedLines.map((item) => {
        const proposed = previewByItemId.get(item.id)?.patch ?? {};
        const patch = v3Writer && "k_fo" in proposed ? { ...proposed, k_fo_manual: true } : proposed;
        if (!v3Writer || !("unit_code" in patch)) return [item.id, patch] as const;
        const unit = resolveEstimateV3RuleUnit(patch.unit_code ?? "");
        if (!unit.ok && !unitRefusals.includes(unit.message)) unitRefusals.push(unit.message);
        return [item.id, unit.ok ? { ...patch, unit_code: unit.unitCode } : patch] as const;
      }));
      if (unitRefusals.length > 0) {
        setInteractiveState((previous) =>
          previous.routeVersionId === targetVersionId
            ? { ...previous, dialogError: unitRefusals.join(" ") }
            : previous
        );
        return;
      }
      const updatedLines = selectedLines.map((item) =>
        normalizeLine({
          ...item,
          ...(resolvedPatchById.get(item.id) ?? {}),
        })
      );
      const updatesPayload = updatedLines.map((item) => ({
        id: item.id,
        updates: buildLineUpdate(item),
      }));
      const updatedById = new Map(
        updatedLines.map((item) => [item.id, item])
      );
      // The lines and the version totals they imply are written by one RPC: the
      // stored totals feed the affaires list, approvals and documents. A v3
      // sends no client total: its writer recalculates and checks them (D12).
      const versionTotalsPatch = v3Writer
        ? undefined
        : computeVersionTotalsPatch(
            snapshot.map((item) => updatedById.get(item.id) ?? item)
          );
      if (!v3Writer && !versionTotalsPatch) {
        setInteractiveState((previous) =>
          previous.routeVersionId === targetVersionId
            ? {
                ...previous,
                dialogError: "Impossible de calculer les totaux du devis.",
              }
            : previous
        );
        return;
      }
      const previousItems = selectedLines.map((item) => ({ ...item }));
      const shouldTrackProgress =
        updatesPayload.length > BULK_SUGGEST_PROGRESS_THRESHOLD;

      setInteractiveState((previous) =>
        previous.routeVersionId === targetVersionId
          ? {
              ...previous,
              dialogError: null,
              isApplying: true,
              progress: shouldTrackProgress
                ? {
                    processed: 0,
                    total: updatesPayload.length,
                    percentage: 0,
                  }
                : null,
            }
          : previous
      );
      const operation = beginItemsOperation((previous) =>
        previous.map((item) => updatedById.get(item.id) ?? item)
      );
      if (!isItemsOperationCurrent(operation)) return;

      try {
        const bulkResult = v3Writer
          ? { versionToken: await v3Writer.updateItems(targetVersionId, versionSnapshot.updated_at, updatesPayload), totals: undefined }
          : await bulkUpdateEstimateItems(
              targetVersionId,
              versionSnapshot.updated_at,
              updatesPayload,
              versionTotalsPatch
            );
        if (
          !isScopeCurrent(targetVersionId, scopeGeneration) ||
          bulkOperationGenerationRef.current !== operationGeneration ||
          getVersionSnapshot()?.id !== targetVersionId || !isItemsOperationCurrent(operation)
        ) {
          return;
        }

        if (!acceptItemsReceipt(operation, {
          version: bulkResult.versionToken,
          totals: bulkResult.totals ?? versionTotalsPatch,
          updates: updatesPayload,
        })) return;
        if (shouldTrackProgress) {
          setInteractiveState((previous) =>
            previous.routeVersionId === targetVersionId
              ? {
                  ...previous,
                  progress: {
                    processed: updatesPayload.length,
                    total: updatesPayload.length,
                    percentage: 100,
                  },
                }
              : previous
          );
        }
        setTotalsOutOfSync(false);
        setInteractiveState((previous) =>
          previous.routeVersionId === targetVersionId
            ? {
                ...previous,
                undoState: {
                  versionId: targetVersionId,
                  previousItems,
                  appliedItemIds: previousItems.map((item) => item.id),
                },
                isDialogOpen: false,
                selectedItemIds: EMPTY_SELECTED_ITEM_IDS,
                dialogError: null,
              }
            : previous
        );

        const feedbackCountByRuleId = selectedLines.reduce<
          Record<string, number>
        >((counts, item) => {
          const ruleId = previewByItemId.get(item.id)?.ruleId;
          if (ruleId) counts[ruleId] = (counts[ruleId] ?? 0) + 1;
          return counts;
        }, {});
        const feedbackEntries = Object.entries(feedbackCountByRuleId);
        if (feedbackEntries.length > 0) {
          const feedbackResults = await Promise.allSettled(
            feedbackEntries.map(([ruleId, count]) =>
              sendEstimateSuggestionRuleFeedback(
                targetVersionId,
                ruleId,
                "accept",
                count
              )
            )
          );
          if (
            isScopeCurrent(targetVersionId, scopeGeneration) &&
            bulkOperationGenerationRef.current === operationGeneration
          ) {
            const failedFeedbackCount = feedbackResults.filter(
              (result) => result.status === "rejected"
            ).length;
            if (failedFeedbackCount > 0) {
              reportError(
                String(failedFeedbackCount) +
                  " compteur(s) de suggestions n'ont pas pu être mis à jour."
              );
            }
          }
        }
      } catch (error) {
        if (
          !isScopeCurrent(targetVersionId, scopeGeneration) ||
          bulkOperationGenerationRef.current !== operationGeneration || !isItemsOperationCurrent(operation)
        ) {
          return;
        }

        rollbackItems(operation);
        if (handleVersionConflict(error, { persistDraft: true })) {
          setInteractiveState((previous) =>
            previous.routeVersionId === targetVersionId
              ? { ...previous, isDialogOpen: false }
              : previous
          );
        } else {
          const message = resolveActionError(
            error,
            "Impossible d'appliquer les suggestions en lot.",
            resolveErrorMessage
          );
          setInteractiveState((previous) =>
            previous.routeVersionId === targetVersionId
              ? { ...previous, dialogError: message }
              : previous
          );
        }
      }
    } finally {
      if (
        isScopeCurrent(targetVersionId, scopeGeneration) &&
        bulkOperationGenerationRef.current === operationGeneration
      ) {
        isApplyingRef.current = false;
        setInteractiveState((previous) =>
          previous.routeVersionId === targetVersionId
            ? { ...previous, isApplying: false, progress: null }
            : previous
        );
      }
    }
  }, [
    isItemsDocumentCurrent,
    acceptItemsReceipt,
    document,
    beginItemsOperation,
    isItemsOperationCurrent,
    rollbackItems,
    buildLineUpdate,
    computeVersionTotalsPatch,
    ensureGroupedActionCanProceed,
    getItemsSnapshot,
    getVersionSnapshot,
    handleVersionConflict,
    isMutationBlocked,
    isScopeCurrent,
    mutationBlockedMessage,
    normalizeLine,
    reportError,
    resolveErrorMessage,
    setTotalsOutOfSync,
    v3Writer,
  ]);

  const undoLastApply = useCallback(async () => {
    if (!isItemsDocumentCurrent()) return;
    if (isUndoingRef.current || isApplyingRef.current) return;

    const targetVersionId = routeVersionIdRef.current;
    const scopeGeneration = scopeGenerationRef.current;
    const operationGeneration = ++bulkOperationGenerationRef.current;
    isUndoingRef.current = true;

    try {
      if (isMutationBlocked) {
        reportError(mutationBlockedMessage);
        return;
      }
      if (
        !(await ensureGroupedActionCanProceed(
          "annuler les suggestions en lot"
        ))
      ) {
        return;
      }
      if (!isItemsDocumentCurrent() || !isScopeCurrent(targetVersionId, scopeGeneration)) return;

      const currentUndoState = undoStateRef.current;
      const versionSnapshot = getVersionSnapshot();
      if (
        !currentUndoState ||
        currentUndoState.versionId !== targetVersionId ||
        !versionSnapshot ||
        versionSnapshot.id !== targetVersionId
      ) {
        return;
      }

      const currentItemsSnapshot = getItemsSnapshot();
      const currentLineIds = new Set(
        currentItemsSnapshot
          .filter((item) => item.item_type === "line")
          .map((item) => item.id)
      );
      const previousItems = currentUndoState.previousItems.filter((item) =>
        currentLineIds.has(item.id)
      );
      if (previousItems.length === 0) {
        setInteractiveState((previous) =>
          previous.routeVersionId === targetVersionId
            ? { ...previous, undoState: null }
            : previous
        );
        return;
      }

      // TI-534: on a v3, going back to the previous supply type re-derives its FO
      // provision, as the writer does.
      const previousById = new Map(
        previousItems.map((item) => [item.id, v3Writer ? normalizeLine(item) : item])
      );
      // A v3 sends no client total: its writer recalculates and checks them (D12).
      const versionTotalsPatch = v3Writer
        ? undefined
        : computeVersionTotalsPatch(
            currentItemsSnapshot.map((item) => previousById.get(item.id) ?? item)
          );
      if (!v3Writer && !versionTotalsPatch) {
        reportError("Impossible de calculer les totaux du devis.");
        return;
      }
      setInteractiveState((previous) =>
        previous.routeVersionId === targetVersionId
          ? { ...previous, isUndoing: true }
          : previous
      );
      reportError(null);
      const operation = beginItemsOperation((previous) =>
        previous.map((item) => previousById.get(item.id) ?? item)
      );
      if (!isItemsOperationCurrent(operation)) return;

      const undoPayload = previousItems.map((item) => ({
        id: item.id,
        updates: buildLineUpdate(item),
      }));
      try {
        const bulkResult = v3Writer
          ? { versionToken: await v3Writer.updateItems(targetVersionId, versionSnapshot.updated_at, undoPayload), totals: undefined }
          : await bulkUpdateEstimateItems(
              targetVersionId,
              versionSnapshot.updated_at,
              undoPayload,
              versionTotalsPatch
            );
        if (
          !isItemsOperationCurrent(operation) || !isScopeCurrent(targetVersionId, scopeGeneration) ||
          bulkOperationGenerationRef.current !== operationGeneration ||
          getVersionSnapshot()?.id !== targetVersionId
        ) {
          return;
        }

        if (!acceptItemsReceipt(operation, {
          version: bulkResult.versionToken,
          totals: bulkResult.totals ?? versionTotalsPatch,
          updates: undoPayload,
        })) return;
        setTotalsOutOfSync(false);
        setInteractiveState((previous) =>
          previous.routeVersionId === targetVersionId
            ? { ...previous, undoState: null }
            : previous
        );
      } catch (error) {
        if (
          !isItemsOperationCurrent(operation) || !isScopeCurrent(targetVersionId, scopeGeneration) ||
          bulkOperationGenerationRef.current !== operationGeneration
        ) {
          return;
        }

        rollbackItems(operation);
        if (handleVersionConflict(error, { persistDraft: true })) {
          setInteractiveState((previous) =>
            previous.routeVersionId === targetVersionId
              ? { ...previous, undoState: null }
              : previous
          );
        } else {
          reportError(
            resolveActionError(
              error,
              "Impossible d'annuler les suggestions.",
              resolveErrorMessage
            )
          );
        }
      }
    } finally {
      if (
        isScopeCurrent(targetVersionId, scopeGeneration) &&
        bulkOperationGenerationRef.current === operationGeneration
      ) {
        isUndoingRef.current = false;
        setInteractiveState((previous) =>
          previous.routeVersionId === targetVersionId
            ? { ...previous, isUndoing: false }
            : previous
        );
      }
    }
  }, [
    beginItemsOperation,
    isItemsOperationCurrent,
    acceptItemsReceipt,
    rollbackItems,
    isItemsDocumentCurrent,
    buildLineUpdate,
    computeVersionTotalsPatch,
    ensureGroupedActionCanProceed,
    getItemsSnapshot,
    getVersionSnapshot,
    handleVersionConflict,
    isMutationBlocked,
    isScopeCurrent,
    mutationBlockedMessage,
    normalizeLine,
    reportError,
    resolveErrorMessage,
    setTotalsOutOfSync,
    v3Writer,
  ]);

  // A settings save reprices every line on the server. The lines kept for the undo carry the
  // amounts of the previous settings, which a v1 draft would store as sent.
  const discardUndo = useCallback(() => {
    setInteractiveState((previous) =>
      previous.undoState ? { ...previous, undoState: null } : previous
    );
  }, []);

  return {
    state: {
      rules,
      learningState,
      isSavingRules,
      rulesError,
      isDialogOpen,
      selectedItemIds,
      dialogError,
      isApplying,
      progress,
      undoState,
      isUndoing,
    },
    actions: {
      hydrate,
      loadLearning,
      createRule,
      updateRule,
      trackCorrections,
      openDialog,
      closeDialog,
      toggleItem,
      toggleAll,
      applySelected,
      undoLastApply,
      discardUndo,
      resetScope,
    },
    meta: {
      preview,
      eligibleCount: preview.length,
      selectedPreview,
      showProgress,
      appliedCount: undoState?.appliedItemIds.length ?? null,
    },
  };
}
