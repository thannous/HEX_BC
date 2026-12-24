"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { AutoSaveResult } from "@/hooks/useAutoSave";
import {
  fetchEstimateSendGating,
  updateEstimateStatus,
  type EstimateSendGatingFlag,
  type EstimateSendGatingResponse,
} from "@/lib/estimates/version-lifecycle-client";
import { sameEstimateVersionToken } from "@/lib/estimates/version-token";
import type { EstimateStatus } from "@/lib/estimates/status";
import type { ReleaseEstimateDraftLockOptions } from "@/lib/estimates/client-locks";
import { isEstimateApiError } from "@/lib/estimates/client-errors";
import { ESTIMATE_VERSION_CONFLICT_MESSAGE } from "@/lib/estimates/constants";
import type { EstimateEditorDocument, EstimateEditorDocumentScopeToken } from "@/lib/estimates/editor-document-state";
import type { EstimateVersionRow } from "@/lib/estimates/editor-items";

export type EstimateEditorSendWorkflowPhase =
  | "verification"
  | "pdf"
  | "sealing"
  | null;

type RouteScope = {
  versionId: string;
  scopeKey: string;
  documentScope?: EstimateEditorDocumentScopeToken;
  routeGeneration: number;
  operationGeneration: number;
};

type GatingScope = Omit<RouteScope, "operationGeneration">;

type PreloadedGatingSnapshot = {
  requestKey: string;
  value: EstimateSendGatingResponse | null;
  /** The check was refused to this member (403, 404), not merely unread (network, 5xx). */
  refused?: boolean;
};

type ScopedStatusState = {
  scopeKey: string;
  error: string | null;
  isUpdatingStatus: boolean;
  workflowSendGating: EstimateSendGatingResponse | null;
  preloadedGatingSnapshot: PreloadedGatingSnapshot | null;
  isSendGatingDialogOpen: boolean;
  sendWorkflowPhase: EstimateEditorSendWorkflowPhase;
};

export type EstimateEditorStatusControllerInput = {
  document?: EstimateEditorDocument;
  routeVersionId: string;
  activeVersion?: Pick<
    EstimateVersionRow,
    "id" | "status" | "updated_at"
  > | null;
  /** Changes when the gating must be read again (a reload, a PDF generated from the send-blocked alert). */
  gatingReloadToken?: number | string;
  getVersionSnapshot: () => EstimateVersionRow | null;
  /** Publishes the confirmed status; settles once the editor shows the issued version. */
  applyUpdatedVersion: (updatedVersion: EstimateVersionRow) => void | Promise<void>;
  isAdmin: boolean;
  isViewerReadOnly: boolean;
  isConflictLocked: boolean;
  conflictMessage?: string | null;
  /** History writes and incomplete recoveries must finish before a status transition. */
  isHistoryBlocked?: boolean;
  /** Restored settings may be dirty while the settings drawer is closed. */
  hasPendingSettingsChanges?: boolean;
  openSettings?: () => void;
  isDraftLockPending: boolean;
  draftLockPendingMessage?: string;
  isDraftLockedByOther: boolean;
  draftLockedByOtherMessage?: string;
  isDraftLockAcquiring: boolean;
  draftLockAcquiringMessage?: string;
  isForcingDraftUnlock: boolean;
  forceUnlockMessage?: string;
  viewerReadOnlyMessage?: string;
  isFlushInProgress: () => boolean;
  flushBufferedItemUpdates: () => Promise<AutoSaveResult>;
  hasPendingUpdatesNow: () => boolean;
  releaseDraftLock: (
    options?: ReleaseEstimateDraftLockOptions
  ) => Promise<boolean>;
  handleVersionConflict: (
    error: unknown,
    options?: { persistDraft?: boolean }
  ) => boolean;
  resolveErrorMessage: (message: string) => string;
  refreshTimeline: () => void | Promise<void>;
};

export type EstimateEditorStatusController = {
  state: {
    error: string | null;
    isUpdatingStatus: boolean;
    sendGating: EstimateSendGatingResponse | null;
    isSendGatingDialogOpen: boolean;
    sendWorkflowPhase: EstimateEditorSendWorkflowPhase;
  };
  actions: {
    requestSend: () => Promise<void>;
    confirmSend: (force?: boolean) => Promise<void>;
    changeStatus: (nextStatus: EstimateStatus) => Promise<void>;
    closeSendGatingDialog: () => void;
    clearError: () => void;
  };
  meta: {
    allowedTransitions: EstimateStatus[];
    canSend: boolean;
    canAccept: boolean;
    canArchive: boolean;
    isStatusActionsDisabled: boolean;
    isSendBlocked: boolean;
    /** The blockers of the displayed gating, named by the send-blocked alert. */
    sendBlockingFlags: EstimateSendGatingFlag[];
    /** The assistant's « Ce qui bloque l’envoi » chip (TI-742). */
    assistantSendBlockers: { count: number | null } | null;
    /** The draft's gating is read again after a write: the send-blocked alert may still change. */
    isSendGatingRefreshing: boolean;
    /**
     * The send control's answer to the draft's current token, null while it has none: the only answer the finalisation
     * panel may call « ready » (TI-855). The alert's own keeps an earlier token's answer on screen while a write is
     * checked, and a send dialog closed without sending leaves its snapshot behind.
     */
    currentSendGating: EstimateSendGatingResponse | null;
    /** The current token's check has not answered yet. */
    isCurrentSendGatingPending: boolean;
    sendWorkflowPhaseLabel: string | null;
  };
};

const NO_SEND_BLOCKING_FLAGS: EstimateSendGatingFlag[] = [];

/**
 * The assistant's « Ce qui bloque l’envoi » chip, from the check the editor already read (TI-742): absent while the
 * page has no draft to check or once that check was refused to the member, without a count until its first answer or
 * when it could not be read (network, 5xx): its click reads the check again.
 */
export function assistantSendBlockers(input: {
  /** The check the draft's current token asks; null when there is nothing to check. */
  preloadRequestKey: string | null;
  /** The last check answered for this draft. */
  displayed: EstimateSendGatingResponse | null;
  /** The current token's check was refused to this member (403, 404); a check that failed keeps the chip, uncounted. */
  refused: boolean;
}): { count: number | null } | null {
  if (!input.preloadRequestKey) return null;
  if (input.displayed) return { count: input.displayed.blockingFlags.length };
  return input.refused ? null : { count: null };
}

const STATUS_TRANSITIONS: Readonly<
  Record<EstimateStatus, readonly EstimateStatus[]>
> = {
  draft: ["sent"],
  sending: [],
  sent: ["accepted", "archived"],
  accepted: ["archived"],
  archived: [],
};

function getAllowedTransitions(status: EstimateStatus | null) {
  return status ? [...STATUS_TRANSITIONS[status]] : [];
}

function isTransitionAllowed(
  currentStatus: EstimateStatus,
  nextStatus: EstimateStatus
) {
  return STATUS_TRANSITIONS[currentStatus].includes(nextStatus);
}

function resolveWorkflowPhaseLabel(phase: EstimateEditorSendWorkflowPhase) {
  switch (phase) {
    case "verification":
      return "Verification...";
    case "pdf":
      return "Generation PDF...";
    case "sealing":
      return "Scellement...";
    default:
      return null;
  }
}

function createEmptyStatusState(scopeKey: string): ScopedStatusState {
  return {
    scopeKey,
    error: null,
    isUpdatingStatus: false,
    workflowSendGating: null,
    preloadedGatingSnapshot: null,
    isSendGatingDialogOpen: false,
    sendWorkflowPhase: null,
  };
}

export function useEstimateEditorStatusController({
  document,
  routeVersionId,
  activeVersion = null,
  gatingReloadToken = 0,
  getVersionSnapshot,
  applyUpdatedVersion,
  isAdmin,
  isViewerReadOnly,
  isConflictLocked,
  conflictMessage,
  isHistoryBlocked = false,
  hasPendingSettingsChanges = false,
  openSettings,
  isDraftLockPending,
  draftLockPendingMessage = "Acquisition du verrou de brouillon en cours.",
  isDraftLockedByOther,
  draftLockedByOtherMessage = "Verrouillé par un autre utilisateur.",
  isDraftLockAcquiring,
  draftLockAcquiringMessage = "Acquisition du verrou de brouillon en cours.",
  isForcingDraftUnlock,
  forceUnlockMessage = "Déverrouillage forcé en cours.",
  viewerReadOnlyMessage = "Mode consultation activé.",
  isFlushInProgress,
  flushBufferedItemUpdates,
  hasPendingUpdatesNow,
  releaseDraftLock,
  handleVersionConflict,
  resolveErrorMessage,
  refreshTimeline,
}: EstimateEditorStatusControllerInput): EstimateEditorStatusController {
  const documentGeneration = document?.getSnapshot().generation;
  const documentScope = useMemo(() => document && documentGeneration !== undefined
    ? { ...document.captureScope(), generation: documentGeneration } : undefined, [document, documentGeneration]);
  const controllerScopeKey = documentScope
    ? JSON.stringify([routeVersionId, documentScope.actorId, documentScope.tenantId, documentScope.generation])
    : routeVersionId;
  const isDocumentScopeCurrent = useCallback(() => !documentScope || Boolean(document?.isCurrent(documentScope)), [document, documentScope]);
  const [scopedState, setScopedState] = useState<ScopedStatusState>(() =>
    createEmptyStatusState(controllerScopeKey)
  );
  const [previousHistoryBlocked, setPreviousHistoryBlocked] = useState(isHistoryBlocked);
  // Clear the previous confirmation before rendering children, including after recovery ends.
  if (previousHistoryBlocked !== isHistoryBlocked) {
    setPreviousHistoryBlocked(isHistoryBlocked);
    if (isHistoryBlocked) {
      setScopedState((current) => ({
        ...current,
        workflowSendGating: null,
        isSendGatingDialogOpen: false,
        isUpdatingStatus: false,
        sendWorkflowPhase: null,
      }));
    }
  }
  const projectedState =
    scopedState.scopeKey === controllerScopeKey
      ? scopedState
      : createEmptyStatusState(controllerScopeKey);
  const {
    error,
    isUpdatingStatus,
    workflowSendGating,
    preloadedGatingSnapshot,
    isSendGatingDialogOpen,
    sendWorkflowPhase,
  } = projectedState;
  const activeVersionId = activeVersion?.id ?? null;
  const activeVersionStatus = activeVersion?.status ?? null;
  const activeVersionUpdatedAt = activeVersion?.updated_at ?? null;
  const preloadRequestKey =
    activeVersionId === routeVersionId && activeVersionStatus === "draft"
      ? `${controllerScopeKey}:${activeVersionUpdatedAt ?? ""}:${gatingReloadToken}`
      : null;
  const preloadedSendGating =
    preloadRequestKey &&
    preloadedGatingSnapshot?.requestKey === preloadRequestKey
      ? preloadedGatingSnapshot.value
      : null;
  const sendGating = workflowSendGating ?? preloadedSendGating;
  // L'alerte « envoi bloqué » lit le dernier contrôle abouti de ce brouillon pendant qu'un jeton plus récent est
  // contrôlé : `sendGating` reste masqué (rien n'agit sur un contrôle périmé), mais l'alerte ne disparaît plus le temps
  // de chaque contrôle, ce qui déplaçait la grille après chaque écriture (V3E05, estimate-engine-v3-2.7.md §13.13).
  const displayedSendGating =
    sendGating ?? (preloadRequestKey ? preloadedGatingSnapshot?.value ?? null : null);
  // Until the current token's check answers, that alert may still appear or disappear and move the
  // controls below it (« Annuler les suggestions », docs/testing/bulk-edit-sync-baseline.md).
  const isSendGatingRefreshing =
    preloadRequestKey !== null &&
    workflowSendGating === null &&
    preloadedGatingSnapshot?.requestKey !== preloadRequestKey;
  // The send dialog's answer stands for the current token only while the draft has not been written since.
  const isWorkflowSendGatingCurrent = workflowSendGating?.versionUpdatedAt !== undefined &&
    activeVersionUpdatedAt !== null && sameEstimateVersionToken(workflowSendGating.versionUpdatedAt, activeVersionUpdatedAt);
  const currentSendGating = preloadRequestKey === null ? null
    : isWorkflowSendGatingCurrent ? workflowSendGating : preloadedSendGating;
  const isCurrentSendGatingPending = preloadRequestKey !== null && currentSendGating === null &&
    preloadedGatingSnapshot?.requestKey !== preloadRequestKey;

  const activeRouteVersionIdRef = useRef(routeVersionId);
  const previousControllerScopeKeyRef = useRef(controllerScopeKey);
  const routeGenerationRef = useRef(0);
  const operationGenerationRef = useRef(0);
  const isOperationInProgressRef = useRef(false);
  const gatingScopeRef = useRef<GatingScope | null>(null);
  const preloadGenerationRef = useRef(0);
  const historyBlockedRef = useRef(isHistoryBlocked);
  const pendingSettingsRef = useRef(hasPendingSettingsChanges);
  useLayoutEffect(() => {
    pendingSettingsRef.current = hasPendingSettingsChanges;
  }, [hasPendingSettingsChanges]);

  const updateStateForScope = useCallback(
    (
      targetScopeKey: string,
      update: (current: ScopedStatusState) => ScopedStatusState
    ) => {
      setScopedState((current) =>
        update(
          current.scopeKey === targetScopeKey
            ? current
            : createEmptyStatusState(targetScopeKey)
        )
      );
    },
    []
  );

  // A reload of the gating (a PDF generated from the send-blocked alert, TI-691) makes the snapshot a send dialog left
  // behind stale: it is dropped once that dialog is closed and no send is running, so the fresh read is the one shown.
  const previousGatingReloadTokenRef = useRef(gatingReloadToken);
  useLayoutEffect(() => {
    if (previousGatingReloadTokenRef.current === gatingReloadToken) return;
    previousGatingReloadTokenRef.current = gatingReloadToken;
    if (isOperationInProgressRef.current) return;
    updateStateForScope(controllerScopeKey, (current) =>
      current.isSendGatingDialogOpen || current.workflowSendGating === null
        ? current
        : { ...current, workflowSendGating: null });
  }, [controllerScopeKey, gatingReloadToken, updateStateForScope]);

  useLayoutEffect(() => {
    if (previousControllerScopeKeyRef.current === controllerScopeKey) return;

    previousControllerScopeKeyRef.current = controllerScopeKey;
    activeRouteVersionIdRef.current = routeVersionId;
    routeGenerationRef.current += 1;
    operationGenerationRef.current += 1;
    preloadGenerationRef.current += 1;
    isOperationInProgressRef.current = false;
    gatingScopeRef.current = null;
  }, [controllerScopeKey, routeVersionId]);

  useLayoutEffect(() => {
    historyBlockedRef.current = isHistoryBlocked;
    if (!isHistoryBlocked) return;

    // A confirmation obtained before an undo/recovery cannot authorize sending
    // the restored draft, even if its earlier gating read answers afterwards.
    operationGenerationRef.current += 1;
    isOperationInProgressRef.current = false;
    gatingScopeRef.current = null;
  }, [isHistoryBlocked, routeVersionId]);

  useEffect(
    () => () => {
      routeGenerationRef.current += 1;
      operationGenerationRef.current += 1;
      preloadGenerationRef.current += 1;
      isOperationInProgressRef.current = false;
      gatingScopeRef.current = null;
    },
    []
  );

  const isRouteScopeCurrent = useCallback(
    (scope: Pick<RouteScope, "versionId" | "routeGeneration" | "documentScope">) =>
      activeRouteVersionIdRef.current === scope.versionId &&
      routeGenerationRef.current === scope.routeGeneration &&
      (!scope.documentScope || Boolean(document?.isCurrent(scope.documentScope))),
    [document]
  );

  const isOperationScopeCurrent = useCallback(
    (scope: RouteScope) =>
      isRouteScopeCurrent(scope) &&
      operationGenerationRef.current === scope.operationGeneration &&
      !historyBlockedRef.current,
    [isRouteScopeCurrent]
  );

  const beginOperation = useCallback((): RouteScope | null => {
    if (
      !routeVersionId || !isDocumentScopeCurrent() ||
      activeRouteVersionIdRef.current !== routeVersionId ||
      historyBlockedRef.current ||
      isOperationInProgressRef.current
    ) {
      return null;
    }

    operationGenerationRef.current += 1;
    // The gating read in flight is kept: its answer is still checked against the version and its
    // token, and dropping it left the current token unchecked (gating masked, undo held) until the
    // next write.
    isOperationInProgressRef.current = true;
    const scope = {
      versionId: routeVersionId,
      scopeKey: controllerScopeKey,
      documentScope,
      routeGeneration: routeGenerationRef.current,
      operationGeneration: operationGenerationRef.current,
    };
    updateStateForScope(scope.scopeKey, (current) => ({
      ...current,
      error: null,
      isUpdatingStatus: true,
    }));
    return scope;
  }, [controllerScopeKey, documentScope, isDocumentScopeCurrent, routeVersionId, updateStateForScope]);

  useEffect(() => {
    const generation = ++preloadGenerationRef.current;
    if (!activeVersionId || !preloadRequestKey) return;

    let active = true;
    const read = document
      ? fetchEstimateSendGating(activeVersionId, undefined, document.getSnapshot().confirmedItems)
      : fetchEstimateSendGating(activeVersionId);
    void read
      .then((result) => {
        const currentVersion = getVersionSnapshot();
        if (
          !active || !isDocumentScopeCurrent() ||
          preloadGenerationRef.current !== generation ||
          activeRouteVersionIdRef.current !== activeVersionId ||
          currentVersion?.id !== activeVersionId ||
          currentVersion.status !== "draft" ||
          currentVersion.updated_at !== activeVersionUpdatedAt
        ) {
          return;
        }
        // Even with the same line ids, another writer can have changed amounts
        // or sent the draft before the first server read. Older servers omit these fields.
        const currentDraft = result.draft !== false && (result.versionUpdatedAt === undefined ||
          sameEstimateVersionToken(result.versionUpdatedAt, currentVersion.updated_at));
        updateStateForScope(controllerScopeKey, (current) => ({
          ...current,
          preloadedGatingSnapshot: {
            requestKey: preloadRequestKey,
            value: currentDraft ? result : null,
          },
        }));
      })
      .catch((error: unknown) => {
        if (
          active && isDocumentScopeCurrent() &&
          preloadGenerationRef.current === generation &&
          activeRouteVersionIdRef.current === activeVersionId
        ) {
          updateStateForScope(controllerScopeKey, (current) => ({
            ...current,
            preloadedGatingSnapshot: {
              requestKey: preloadRequestKey,
              value: null,
              refused: isEstimateApiError(error) && (error.status === 403 || error.status === 404),
            },
          }));
        }
      });

    return () => {
      active = false;
    };
  }, [
    activeVersionId,
    activeVersionStatus,
    activeVersionUpdatedAt,
    controllerScopeKey,
    document,
    getVersionSnapshot,
    isDocumentScopeCurrent,
    preloadRequestKey,
    updateStateForScope,
  ]);

  const finishOperation = useCallback(
    (scope: RouteScope) => {
      if (!isOperationScopeCurrent(scope)) return;
      isOperationInProgressRef.current = false;
      updateStateForScope(scope.scopeKey, (current) => ({
        ...current,
        isUpdatingStatus: false,
        sendWorkflowPhase: null,
      }));
    },
    [isOperationScopeCurrent, updateStateForScope]
  );

  const reportScopedError = useCallback(
    (scope: RouteScope, message: string) => {
      if (isOperationScopeCurrent(scope)) {
        updateStateForScope(scope.scopeKey, (current) => ({
          ...current,
          error: message,
        }));
      }
    },
    [isOperationScopeCurrent, updateStateForScope]
  );

  const handleScopedError = useCallback(
    (scope: RouteScope, requestError: unknown, fallbackMessage: string) => {
      if (!isOperationScopeCurrent(scope)) return;
      if (handleVersionConflict(requestError, { persistDraft: true })) {
        gatingScopeRef.current = null;
        updateStateForScope(scope.scopeKey, (current) => ({
          ...current,
          workflowSendGating: null,
          isSendGatingDialogOpen: false,
        }));
        return;
      }
      updateStateForScope(scope.scopeKey, (current) => ({
        ...current,
        error: resolveErrorMessage(
          requestError instanceof Error
            ? requestError.message
            : fallbackMessage
        ),
      }));
    },
    [
      handleVersionConflict,
      isOperationScopeCurrent,
      resolveErrorMessage,
      updateStateForScope,
    ]
  );

  const requireSavedSettings = useCallback((scope: RouteScope, nextStatus: EstimateStatus) => {
    if (nextStatus !== "sent" || !pendingSettingsRef.current) return true;
    if (!isOperationScopeCurrent(scope)) return false;
    gatingScopeRef.current = null;
    updateStateForScope(scope.scopeKey, (current) => ({
      ...current,
      workflowSendGating: null,
      isSendGatingDialogOpen: false,
      error: "Le paramétrage contient des modifications non enregistrées. Enregistrez-les ou abandonnez-les avant d’envoyer le devis.",
    }));
    openSettings?.();
    return false;
  }, [isOperationScopeCurrent, openSettings, updateStateForScope]);

  const prepareTransition = useCallback(
    async (
      scope: RouteScope,
      nextStatus: EstimateStatus
    ): Promise<EstimateVersionRow | null> => {
      if (!isOperationScopeCurrent(scope)) return null;
      if (isViewerReadOnly) {
        reportScopedError(scope, viewerReadOnlyMessage);
        return null;
      }
      if (isConflictLocked) {
        reportScopedError(
          scope,
          conflictMessage ?? ESTIMATE_VERSION_CONFLICT_MESSAGE
        );
        return null;
      }
      if (isForcingDraftUnlock) {
        reportScopedError(scope, forceUnlockMessage);
        return null;
      }
      if (isDraftLockAcquiring) {
        reportScopedError(scope, draftLockAcquiringMessage);
        return null;
      }
      if (isDraftLockPending) {
        reportScopedError(scope, draftLockPendingMessage);
        return null;
      }
      if (isDraftLockedByOther) {
        reportScopedError(scope, draftLockedByOtherMessage);
        return null;
      }

      if (!requireSavedSettings(scope, nextStatus)) return null;
      const initialVersion = getVersionSnapshot();
      if (!initialVersion || initialVersion.id !== scope.versionId) {
        reportScopedError(scope, "Version introuvable.");
        return null;
      }
      if (!isTransitionAllowed(initialVersion.status, nextStatus)) {
        reportScopedError(scope, "Transition de statut non autorisee.");
        return null;
      }
      if (isFlushInProgress()) {
        reportScopedError(
          scope,
          "Synchronisation des modifications en cours. Réessayez dans quelques secondes."
        );
        return null;
      }

      const flushResult = await flushBufferedItemUpdates();
      if (!isOperationScopeCurrent(scope) || !requireSavedSettings(scope, nextStatus)) return null;
      if (flushResult === "blocked" || flushResult === "error") {
        reportScopedError(
          scope,
          flushResult === "blocked"
            ? "Impossible de changer le statut tant que les modifications locales ne sont pas synchronisées."
            : "Impossible de synchroniser les modifications avant changement de statut."
        );
        return null;
      }
      if (flushResult === "noop" && hasPendingUpdatesNow()) {
        reportScopedError(
          scope,
          "Synchronisation des modifications en cours. Réessayez dans quelques secondes."
        );
        return null;
      }

      const currentVersion = getVersionSnapshot();
      if (!currentVersion || currentVersion.id !== scope.versionId) {
        reportScopedError(scope, "Version introuvable.");
        return null;
      }
      if (!isTransitionAllowed(currentVersion.status, nextStatus)) {
        reportScopedError(scope, "Transition de statut non autorisee.");
        return null;
      }
      return currentVersion;
    },
    [
      conflictMessage,
      draftLockAcquiringMessage,
      draftLockPendingMessage,
      draftLockedByOtherMessage,
      flushBufferedItemUpdates,
      forceUnlockMessage,
      getVersionSnapshot,
      hasPendingUpdatesNow,
      isConflictLocked,
      isDraftLockAcquiring,
      isDraftLockPending,
      isDraftLockedByOther,
      isFlushInProgress,
      isForcingDraftUnlock,
      isOperationScopeCurrent,
      isViewerReadOnly,
      reportScopedError,
      requireSavedSettings,
      viewerReadOnlyMessage,
    ]
  );

  const applyStatusUpdate = useCallback(
    async (
      scope: RouteScope,
      sourceVersion: EstimateVersionRow,
      nextStatus: EstimateStatus,
      force?: boolean
    ) => {
      let sealingTimer: ReturnType<typeof setTimeout> | null = null;
      try {
        if (!isOperationScopeCurrent(scope) || !requireSavedSettings(scope, nextStatus)) return false;
        if (nextStatus === "sent") {
          updateStateForScope(scope.scopeKey, (current) => ({
            ...current,
            sendWorkflowPhase: "pdf",
          }));
          sealingTimer = setTimeout(() => {
            if (isOperationScopeCurrent(scope)) {
              updateStateForScope(scope.scopeKey, (current) => ({
                ...current,
                sendWorkflowPhase: "sealing",
              }));
            }
          }, 250);
        }

        if (!isOperationScopeCurrent(scope) || !requireSavedSettings(scope, nextStatus)) return false;
        const updatedVersion = await updateEstimateStatus(
          sourceVersion.id,
          nextStatus,
          sourceVersion.updated_at,
          force === undefined ? undefined : { force }
        );
        // The write has committed. Later local edits cannot turn its receipt
        // into an unperformed transition; publish the confirmed server status.
        if (!isOperationScopeCurrent(scope)) return false;
        if (
          updatedVersion.id !== scope.versionId ||
          updatedVersion.status !== nextStatus
        ) {
          reportScopedError(scope, "Réponse de statut incoherente.");
          return false;
        }
        const currentVersion = getVersionSnapshot();
        if (!currentVersion || currentVersion.id !== scope.versionId) {
          return false;
        }

        await applyUpdatedVersion(updatedVersion);
        if (
          sourceVersion.status === "draft" &&
          updatedVersion.status !== "draft"
        ) {
          try {
            await releaseDraftLock({ keepalive: true });
          } catch {
            // Non bloquant: le verrou expirera naturellement.
          }
        }
        if (isOperationScopeCurrent(scope)) {
          // The journal decides itself whether this member reads it.
          void Promise.resolve(refreshTimeline()).catch(() => undefined);
        }
        return true;
      } catch (requestError) {
        handleScopedError(
          scope,
          requestError,
          "Impossible de mettre à jour le statut."
        );
        return false;
      } finally {
        if (sealingTimer !== null) {
          clearTimeout(sealingTimer);
        }
      }
    },
    [
      applyUpdatedVersion,
      getVersionSnapshot,
      handleScopedError,
      isOperationScopeCurrent,
      refreshTimeline,
      releaseDraftLock,
      reportScopedError,
      requireSavedSettings,
      updateStateForScope,
    ]
  );

  const requestSend = useCallback(async () => {
    const scope = beginOperation();
    if (!scope) return;
    updateStateForScope(scope.scopeKey, (current) => ({
      ...current,
      sendWorkflowPhase: "verification",
    }));

    try {
      const versionSnapshot = await prepareTransition(scope, "sent");
      if (!versionSnapshot || !isOperationScopeCurrent(scope)) return;

      try {
        const gatingResult = await fetchEstimateSendGating(versionSnapshot.id);
        if (!isOperationScopeCurrent(scope)) return;
        const latestVersion = getVersionSnapshot();
        if (!latestVersion || latestVersion.id !== scope.versionId) return;

        gatingScopeRef.current = {
          versionId: scope.versionId,
          scopeKey: scope.scopeKey,
          documentScope: scope.documentScope,
          routeGeneration: scope.routeGeneration,
        };
        updateStateForScope(scope.scopeKey, (current) => ({
          ...current,
          workflowSendGating: gatingResult,
          isSendGatingDialogOpen: true,
        }));
      } catch (requestError) {
        handleScopedError(
          scope,
          requestError,
          "Impossible de vérifier les préconditions d'envoi."
        );
      }
    } finally {
      finishOperation(scope);
    }
  }, [
    beginOperation,
    finishOperation,
    getVersionSnapshot,
    handleScopedError,
    isOperationScopeCurrent,
    prepareTransition,
    updateStateForScope,
  ]);

  const confirmSend = useCallback(
    async (force = false) => {
      if (historyBlockedRef.current || !isDocumentScopeCurrent()) return;
      const gatingScope = gatingScopeRef.current;
      if (
        !gatingScope ||
        !isRouteScopeCurrent(gatingScope) ||
        gatingScope.versionId !== routeVersionId
      ) {
        if (activeRouteVersionIdRef.current === routeVersionId) {
          updateStateForScope(controllerScopeKey, (current) => ({
            ...current,
            error: "Veuillez vérifier les préconditions d'envoi.",
          }));
        }
        return;
      }
      if (force && !isAdmin) {
        updateStateForScope(controllerScopeKey, (current) => ({
          ...current,
          error: "Seul un administrateur peut forcer l'envoi.",
        }));
        return;
      }

      const scope = beginOperation();
      if (!scope) return;
      updateStateForScope(scope.scopeKey, (current) => ({
        ...current,
        sendWorkflowPhase: "verification",
      }));

      try {
        const versionSnapshot = await prepareTransition(scope, "sent");
        if (!versionSnapshot || !isOperationScopeCurrent(scope)) return;
        if (
          gatingScope.versionId !== versionSnapshot.id ||
          gatingScope.routeGeneration !== scope.routeGeneration
        ) {
          reportScopedError(
            scope,
            "Veuillez vérifier les préconditions d'envoi."
          );
          return;
        }

        let latestGating: EstimateSendGatingResponse;
        try {
          latestGating = await fetchEstimateSendGating(versionSnapshot.id);
        } catch (requestError) {
          handleScopedError(
            scope,
            requestError,
            "Impossible de vérifier les préconditions d'envoi."
          );
          return;
        }
        if (!isOperationScopeCurrent(scope)) return;
        updateStateForScope(scope.scopeKey, (current) => ({
          ...current,
          workflowSendGating: latestGating,
        }));

        if (!latestGating.canSend && !(force && isAdmin)) {
          reportScopedError(
            scope,
            "Les préconditions d'envoi ne sont plus remplies."
          );
          return;
        }

        const latestVersion = getVersionSnapshot();
        if (
          !latestVersion ||
          latestVersion.id !== scope.versionId ||
          latestVersion.status !== "draft"
        ) {
          reportScopedError(scope, "Version introuvable.");
          return;
        }

        const didUpdate = await applyStatusUpdate(
          scope,
          latestVersion,
          "sent",
          force
        );
        if (!didUpdate || !isOperationScopeCurrent(scope)) return;
        gatingScopeRef.current = null;
        updateStateForScope(scope.scopeKey, (current) => ({
          ...current,
          workflowSendGating: null,
          isSendGatingDialogOpen: false,
        }));
      } finally {
        finishOperation(scope);
      }
    },
    [
      applyStatusUpdate,
      beginOperation,
      finishOperation,
      controllerScopeKey,
      getVersionSnapshot,
      isDocumentScopeCurrent,
      handleScopedError,
      isAdmin,
      isOperationScopeCurrent,
      isRouteScopeCurrent,
      prepareTransition,
      reportScopedError,
      routeVersionId,
      updateStateForScope,
    ]
  );

  const changeStatus = useCallback(
    async (nextStatus: EstimateStatus) => {
      if (nextStatus === "sent") {
        await requestSend();
        return;
      }

      const scope = beginOperation();
      if (!scope) return;
      try {
        const versionSnapshot = await prepareTransition(scope, nextStatus);
        if (!versionSnapshot || !isOperationScopeCurrent(scope)) return;
        await applyStatusUpdate(scope, versionSnapshot, nextStatus);
      } finally {
        finishOperation(scope);
      }
    },
    [
      applyStatusUpdate,
      beginOperation,
      finishOperation,
      isOperationScopeCurrent,
      prepareTransition,
      requestSend,
    ]
  );

  const closeSendGatingDialog = useCallback(() => {
    if (
      !isDocumentScopeCurrent() || isOperationInProgressRef.current ||
      activeRouteVersionIdRef.current !== routeVersionId
    ) {
      return;
    }
    updateStateForScope(controllerScopeKey, (current) => ({
      ...current,
      // Its answer stood for the dialog only: the alert follows the check read after each write (#1544).
      workflowSendGating: null,
      isSendGatingDialogOpen: false,
    }));
  }, [controllerScopeKey, isDocumentScopeCurrent, routeVersionId, updateStateForScope]);

  const clearError = useCallback(() => {
    if (!isDocumentScopeCurrent() || activeRouteVersionIdRef.current !== routeVersionId) return;
    updateStateForScope(controllerScopeKey, (current) => ({
      ...current,
      error: null,
    }));
  }, [controllerScopeKey, isDocumentScopeCurrent, routeVersionId, updateStateForScope]);

  const currentVersion = getVersionSnapshot();
  const currentStatus =
    currentVersion?.id === routeVersionId ? currentVersion.status : null;
  const allowedTransitions = getAllowedTransitions(currentStatus);
  const hasKnownBlockingSendFlags =
    (displayedSendGating?.blockingFlags.length ?? 0) > 0;
  const isStatusActionsDisabled =
    isUpdatingStatus ||
    isHistoryBlocked ||
    isViewerReadOnly ||
    isConflictLocked ||
    isDraftLockPending ||
    isDraftLockedByOther ||
    isDraftLockAcquiring ||
    isForcingDraftUnlock;

  const state = useMemo(
    () => ({
      error,
      isUpdatingStatus,
      sendGating,
      isSendGatingDialogOpen,
      sendWorkflowPhase,
    }),
    [
      error,
      isSendGatingDialogOpen,
      isUpdatingStatus,
      sendGating,
      sendWorkflowPhase,
    ]
  );

  const actions = useMemo(
    () => ({
      requestSend,
      confirmSend,
      changeStatus,
      closeSendGatingDialog,
      clearError,
    }),
    [
      changeStatus,
      clearError,
      closeSendGatingDialog,
      confirmSend,
      requestSend,
    ]
  );

  const meta = useMemo(
    () => ({
      allowedTransitions,
      canSend: currentStatus === "draft",
      canAccept: currentStatus === "sent",
      canArchive:
        currentStatus === "sent" || currentStatus === "accepted",
      isStatusActionsDisabled,
      isSendBlocked:
        displayedSendGating !== null &&
        !displayedSendGating.canSend &&
        hasKnownBlockingSendFlags,
      sendBlockingFlags: displayedSendGating?.blockingFlags ?? NO_SEND_BLOCKING_FLAGS,
      assistantSendBlockers: assistantSendBlockers({
        preloadRequestKey,
        displayed: displayedSendGating,
        refused: workflowSendGating === null && preloadedGatingSnapshot?.requestKey === preloadRequestKey &&
          preloadedGatingSnapshot.refused === true,
      }),
      isSendGatingRefreshing,
      currentSendGating,
      isCurrentSendGatingPending,
      sendWorkflowPhaseLabel: resolveWorkflowPhaseLabel(sendWorkflowPhase),
    }),
    [
      allowedTransitions,
      currentStatus,
      currentSendGating,
      displayedSendGating,
      hasKnownBlockingSendFlags,
      isCurrentSendGatingPending,
      isSendGatingRefreshing,
      isStatusActionsDisabled,
      preloadRequestKey,
      preloadedGatingSnapshot,
      sendWorkflowPhase,
      workflowSendGating,
    ]
  );

  return { state, actions, meta };
}
