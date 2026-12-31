"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { GeneratedOuvrageDialogProps } from "@/hooks/estimate-editor-view-props";
import { buildSectionHierarchy, type ExistingSection } from "@/lib/estimates/editor-item-tree";
import type {
  EditorEstimateItem,
  EstimateVersionRow,
} from "@/lib/estimates/editor-items";

type RouteScope = {
  scopeKey: string;
  versionId: string;
  routeGeneration: number;
};

type PostMutationScope = RouteScope & {
  mutationGeneration: number;
};

type ScopedAiDialogsState = {
  scopeKey: string;
  isGeneratedOuvrageDialogOpen: boolean;
  highlightedItemIds: Set<string>;
};

export type EstimateEditorAiDialogsControllerInput = {
  actorId: string | null;
  tenantId: string | null;
  routeVersionId: string;
  activeVersion: Pick<EstimateVersionRow, "id" | "project_id"> | null;
  items: EditorEstimateItem[];
  isMutationBlocked: boolean;
  mutationBlockedMessage: string;
  ensureMutationCanProceed?: (actionLabel: string) => Promise<boolean>;
  reportError: (message: string | null) => void;
  resolveErrorMessage: (message: string) => string;
  invalidateAfterMutation: (versionId: string) => void | Promise<void>;
  highlightDurationMs?: number;
};

export type EstimateEditorAiDialogsController = {
  state: {
    isGeneratedOuvrageDialogOpen: boolean;
    highlightedItemIds: Set<string>;
  };
  actions: {
    openGeneratedOuvrageDialog: () => boolean;
    closeGeneratedOuvrageDialog: (result?: {
      insertedCount?: number;
    }) => Promise<void>;
    dismissDialogs: () => void;
    highlightItems: (itemIds: readonly string[]) => void;
    clearHighlightedItems: () => void;
  };
  meta: {
    existingSections: ExistingSection[];
    generatedOuvrageDialogProps: GeneratedOuvrageDialogProps | null;
  };
};

const DEFAULT_HIGHLIGHT_DURATION_MS = 5_000;
const allowMutationByDefault = () => Promise.resolve(true);

function createAiDialogsScopeKey(
  routeVersionId: string,
  activeVersionId: string | null
) {
  return `${routeVersionId}\u0000${activeVersionId ?? ""}`;
}

function createEmptyAiDialogsState(scopeKey: string): ScopedAiDialogsState {
  return {
    scopeKey,
    isGeneratedOuvrageDialogOpen: false,
    highlightedItemIds: new Set(),
  };
}

export function useEstimateEditorAiDialogsController({
  actorId,
  tenantId,
  routeVersionId,
  activeVersion,
  items,
  isMutationBlocked,
  mutationBlockedMessage,
  ensureMutationCanProceed = allowMutationByDefault,
  reportError,
  resolveErrorMessage,
  invalidateAfterMutation,
  highlightDurationMs = DEFAULT_HIGHLIGHT_DURATION_MS,
}: EstimateEditorAiDialogsControllerInput): EstimateEditorAiDialogsController {
  const activeVersionId = activeVersion?.id ?? null;
  const scopeKey = `${actorId ?? ""}\u0000${tenantId ?? ""}\u0000${createAiDialogsScopeKey(routeVersionId, activeVersionId)}`;
  const [scopedState, setScopedState] = useState<ScopedAiDialogsState>(() =>
    createEmptyAiDialogsState(scopeKey)
  );
  // One empty state per scope: a new one on every render would hand the table new highlighted ids each time.
  const emptyScopedState = useMemo(() => createEmptyAiDialogsState(scopeKey), [scopeKey]);
  const projectedState =
    scopedState.scopeKey === scopeKey
      ? scopedState
      : emptyScopedState;
  const {
    isGeneratedOuvrageDialogOpen,
    highlightedItemIds,
  } = projectedState;

  const activeRouteVersionIdRef = useRef(routeVersionId);
  const activeVersionIdRef = useRef(activeVersionId);
  const activeScopeKeyRef = useRef(scopeKey);
  const previousScopeKeyRef = useRef(scopeKey);
  const routeGenerationRef = useRef(0);
  const mutationGenerationRef = useRef(0);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updateStateForScope = useCallback(
    (
      targetScopeKey: string,
      update: (current: ScopedAiDialogsState) => ScopedAiDialogsState
    ) => {
      setScopedState((current) =>
        update(
          current.scopeKey === targetScopeKey
            ? current
            : createEmptyAiDialogsState(targetScopeKey)
        )
      );
    },
    []
  );

  const clearHighlightTimer = useCallback(() => {
    if (highlightTimerRef.current === null) return;
    clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = null;
  }, []);

  useLayoutEffect(() => {
    if (previousScopeKeyRef.current === scopeKey) return;

    previousScopeKeyRef.current = scopeKey;
    activeRouteVersionIdRef.current = routeVersionId;
    activeVersionIdRef.current = activeVersionId;
    activeScopeKeyRef.current = scopeKey;
    routeGenerationRef.current += 1;
    mutationGenerationRef.current += 1;
    clearHighlightTimer();
  }, [activeVersionId, clearHighlightTimer, routeVersionId, scopeKey]);

  useEffect(
    () => () => {
      routeGenerationRef.current += 1;
      mutationGenerationRef.current += 1;
      clearHighlightTimer();
    },
    [clearHighlightTimer]
  );

  const isRouteScopeCurrent = useCallback((scope: RouteScope) => {
    return (
      activeScopeKeyRef.current === scope.scopeKey &&
      activeRouteVersionIdRef.current === scope.versionId &&
      activeVersionIdRef.current === scope.versionId &&
      routeGenerationRef.current === scope.routeGeneration
    );
  }, []);

  const isPostMutationScopeCurrent = useCallback(
    (scope: PostMutationScope) =>
      isRouteScopeCurrent(scope) &&
      mutationGenerationRef.current === scope.mutationGeneration,
    [isRouteScopeCurrent]
  );

  const captureRouteScope = useCallback(
    (expectedScopeKey: string, expectedVersionId: string): RouteScope | null => {
      if (
        activeScopeKeyRef.current !== expectedScopeKey ||
        activeRouteVersionIdRef.current !== expectedVersionId ||
        activeVersionIdRef.current !== expectedVersionId
      ) {
        return null;
      }
      return {
        scopeKey: expectedScopeKey,
        versionId: expectedVersionId,
        routeGeneration: routeGenerationRef.current,
      };
    },
    []
  );

  const captureCurrentRouteScope = useCallback((): RouteScope | null => {
    if (activeVersionId !== routeVersionId) {
      return null;
    }
    return captureRouteScope(scopeKey, routeVersionId);
  }, [activeVersionId, captureRouteScope, routeVersionId, scopeKey]);

  const beginPostMutation = useCallback(
    (routeScope: RouteScope): PostMutationScope | null => {
      if (!isRouteScopeCurrent(routeScope)) return null;
      mutationGenerationRef.current += 1;
      return {
        ...routeScope,
        mutationGeneration: mutationGenerationRef.current,
      };
    },
    [isRouteScopeCurrent]
  );

  const reportScopedError = useCallback(
    (scope: PostMutationScope, error: unknown, fallback: string) => {
      if (!isPostMutationScopeCurrent(scope)) return;
      reportError(
        resolveErrorMessage(
          error instanceof Error ? error.message : fallback
        )
      );
    },
    [isPostMutationScopeCurrent, reportError, resolveErrorMessage]
  );

  const guardOpen = useCallback(() => {
    if (isMutationBlocked) {
      reportError(mutationBlockedMessage);
      return null;
    }
    const scope = captureCurrentRouteScope();
    if (!scope) {
      reportError("Version introuvable.");
      return null;
    }
    reportError(null);
    return scope;
  }, [
    captureCurrentRouteScope,
    isMutationBlocked,
    mutationBlockedMessage,
    reportError,
  ]);

  const openGeneratedOuvrageDialog = useCallback(() => {
    const routeScope = guardOpen();
    if (!routeScope) return false;
    updateStateForScope(routeScope.scopeKey, (current) => ({
      ...current,
      isGeneratedOuvrageDialogOpen: true,
    }));
    return true;
  }, [guardOpen, updateStateForScope]);

  const dismissDialogs = useCallback(() => {
    const routeScope = captureCurrentRouteScope();
    if (!routeScope) return;
    updateStateForScope(routeScope.scopeKey, (current) => ({
      ...current,
      isGeneratedOuvrageDialogOpen: false,
    }));
  }, [captureCurrentRouteScope, updateStateForScope]);

  const closeGeneratedForScope = useCallback(
    async (
      routeScope: RouteScope,
      result?: { insertedCount?: number }
    ) => {
      if (!isRouteScopeCurrent(routeScope)) return;
      updateStateForScope(routeScope.scopeKey, (current) => ({
        ...current,
        isGeneratedOuvrageDialogOpen: false,
      }));
      if (!result?.insertedCount || result.insertedCount <= 0) return;

      const mutationScope = beginPostMutation(routeScope);
      if (!mutationScope) return;
      try {
        await invalidateAfterMutation(mutationScope.versionId);
      } catch (error) {
        reportScopedError(
          mutationScope,
          error,
          "Impossible de rafraichir le devis après insertion."
        );
      }
    },
    [
      beginPostMutation,
      invalidateAfterMutation,
      isRouteScopeCurrent,
      reportScopedError,
      updateStateForScope,
    ]
  );

  const closeGeneratedOuvrageDialog = useCallback(
    async (result?: { insertedCount?: number }) => {
      const routeScope = captureCurrentRouteScope();
      if (!routeScope) return;
      await closeGeneratedForScope(routeScope, result);
    },
    [captureCurrentRouteScope, closeGeneratedForScope]
  );

  const clearHighlightedItems = useCallback(() => {
    const routeScope = captureCurrentRouteScope();
    if (!routeScope) return;
    clearHighlightTimer();
    updateStateForScope(routeScope.scopeKey, (current) => ({
      ...current,
      highlightedItemIds: new Set(),
    }));
  }, [captureCurrentRouteScope, clearHighlightTimer, updateStateForScope]);

  const highlightItems = useCallback(
    (itemIds: readonly string[]) => {
      const routeScope = captureCurrentRouteScope();
      if (!routeScope) return;
      const nextIds = new Set(itemIds.filter((itemId) => itemId.length > 0));
      clearHighlightTimer();
      updateStateForScope(routeScope.scopeKey, (current) => ({
        ...current,
        highlightedItemIds: nextIds,
      }));
      if (nextIds.size === 0 || highlightDurationMs <= 0) return;

      highlightTimerRef.current = setTimeout(() => {
        highlightTimerRef.current = null;
        if (isRouteScopeCurrent(routeScope)) {
          updateStateForScope(routeScope.scopeKey, (current) => ({
            ...current,
            highlightedItemIds: new Set(),
          }));
        }
      }, highlightDurationMs);
    },
    [
      captureCurrentRouteScope,
      clearHighlightTimer,
      highlightDurationMs,
      isRouteScopeCurrent,
      updateStateForScope,
    ]
  );

  const existingSections = useMemo(
    () =>
      activeVersionId === routeVersionId
        ? buildSectionHierarchy(items, routeVersionId)
        : [],
    [activeVersionId, items, routeVersionId]
  );

  const generatedOuvrageDialogProps =
    useMemo<GeneratedOuvrageDialogProps | null>(() => {
      if (
        activeVersionId !== routeVersionId ||
        !isGeneratedOuvrageDialogOpen ||
        !activeVersion
      ) {
        return null;
      }
      return {
        isOpen: true,
        scopeKey,
        targetVersionId: routeVersionId,
        projectId: activeVersion.project_id ?? "",
        existingSections,
        isMutationBlocked,
        mutationBlockedMessage,
        ensureMutationCanProceed,
        onClose: (result) => {
          const routeScope = captureRouteScope(scopeKey, routeVersionId);
          if (routeScope) {
            void closeGeneratedForScope(routeScope, result);
          }
        },
      };
    }, [
      activeVersion,
      activeVersionId,
      captureRouteScope,
      closeGeneratedForScope,
      ensureMutationCanProceed,
      existingSections,
      isGeneratedOuvrageDialogOpen,
      isMutationBlocked,
      mutationBlockedMessage,
      routeVersionId,
      scopeKey,
    ]);

  const state = useMemo(
    () => ({
      isGeneratedOuvrageDialogOpen,
      highlightedItemIds,
    }),
    [highlightedItemIds, isGeneratedOuvrageDialogOpen]
  );

  const actions = useMemo(
    () => ({
      openGeneratedOuvrageDialog,
      closeGeneratedOuvrageDialog,
      dismissDialogs,
      highlightItems,
      clearHighlightedItems,
    }),
    [
      clearHighlightedItems,
      closeGeneratedOuvrageDialog,
      dismissDialogs,
      highlightItems,
      openGeneratedOuvrageDialog,
    ]
  );

  const meta = useMemo(
    () => ({
      existingSections,
      generatedOuvrageDialogProps,
    }),
    [existingSections, generatedOuvrageDialogProps]
  );

  return { state, actions, meta };
}
