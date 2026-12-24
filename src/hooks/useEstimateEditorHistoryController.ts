"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useUndoRedo } from "@/hooks/useUndoRedo";
import { EstimateDeletionRecoveryError } from "@/hooks/estimate-editor-deletion-history";

const HISTORY_STACK_LIMIT = 50;
/** Nothing can be edited meanwhile: past this, the page is given back rather than kept waiting. */
const GESTURE_WAIT_MS = 10_000;

export type EstimateEditorHistoryCommand = {
  label?: string;
  undo: (context?: EstimateEditorHistoryCommandContext) => Promise<void | boolean | "obsolete">;
  redo: (context?: EstimateEditorHistoryCommandContext) => Promise<void | boolean>;
};

export type EstimateEditorHistoryCommandContext = {
  isCurrentScope: () => boolean;
  reportError?: (message: string) => void;
  /** Deleted row → the row that undoing its deletion recreated: older commands know the first one only. */
  restoredIds?: Map<string, string>;
};

export type EstimateEditorHistoryRecovery = {
  message: string;
  itemId: string | null;
  canRetry: boolean;
};

export type EstimateEditorHistoryFeedback = {
  kind: "pending" | "success" | "recovery";
  message: string;
};

type EstimateEditorHistoryControllerInput = {
  scopeKey: string;
  reportError: (message: string | null) => void;
};

export function useEstimateEditorHistoryController({
  scopeKey,
  reportError,
}: EstimateEditorHistoryControllerInput) {
  const {
    push,
    undo: executeUndo,
    redo: executeRedo,
    clear,
    canUndo,
    canRedo,
    isExecuting,
  } = useUndoRedo<EstimateEditorHistoryCommand>({
    maxStackSize: HISTORY_STACK_LIMIT,
  });
  const scopeToken = useMemo(() => ({ scopeKey }), [scopeKey]);
  const isExecutingRef = useRef(isExecuting);
  const activeScopeTokenRef = useRef(scopeToken);
  const hasPendingScopeClearRef = useRef(false);
  const hasReportedCommandErrorRef = useRef(false);
  /** From the request to its end, the wait included; the history itself is only held while it executes. */
  const isRequestedRef = useRef(false);
  /** Each gesture still running, with the number of commands there were when it began. */
  const gesturesRef = useRef(new Map<Promise<unknown>, number>());
  const commandCountRef = useRef(0);
  const [restoredIds] = useState(() => new Map<string, string>());
  const [recovery, setRecovery] = useState<EstimateEditorHistoryRecovery | null>(null);
  const recoveryRef = useRef<EstimateEditorHistoryRecovery | null>(null);
  const [operation, setOperation] = useState<"undo" | "redo" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useLayoutEffect(() => {
    isExecutingRef.current = isExecuting;
  }, [isExecuting]);

  useLayoutEffect(() => {
    if (activeScopeTokenRef.current !== scopeToken) {
      activeScopeTokenRef.current = scopeToken;
      hasPendingScopeClearRef.current = true;
      gesturesRef.current.clear();
      recoveryRef.current = null;
      setRecovery(null);
      setOperation(null);
      setNotice(null);
    }
    if (!isExecuting && hasPendingScopeClearRef.current) {
      clear();
      hasPendingScopeClearRef.current = false;
    }
  }, [clear, isExecuting, scopeToken]);

  const pushScopedCommand = useCallback(
    (command: EstimateEditorHistoryCommand) => {
      if (activeScopeTokenRef.current !== scopeToken || recoveryRef.current) return;
      const commandScopeToken = scopeToken;
      const context: EstimateEditorHistoryCommandContext = {
        isCurrentScope: () =>
          activeScopeTokenRef.current === commandScopeToken,
        reportError: (message) => {
          if (activeScopeTokenRef.current !== commandScopeToken) return;
          hasReportedCommandErrorRef.current = true;
          reportError(message);
        },
        restoredIds,
      };
      const run = async (direction: "undo" | "redo") => {
        try {
          const applied = await command[direction](context);
          if (applied === false || !context.isCurrentScope()) return false;
          if (applied === "obsolete") return applied;
          recoveryRef.current = null;
          setRecovery(null);
          const isDeletion = command.label === "delete-item" || command.label === "bulk-delete-lines";
          setNotice(isDeletion
            ? direction === "undo" ? "Suppression annulée." : "Suppression rétablie."
            : null);
        } catch (error) {
          if (context.isCurrentScope() && error instanceof EstimateDeletionRecoveryError) {
            const next = { message: error.message, itemId: error.itemId, canRetry: error.canRetry };
            recoveryRef.current = next;
            setRecovery(next);
            hasReportedCommandErrorRef.current = true;
          }
          throw error;
        }
      };
      setNotice(null);
      commandCountRef.current += 1;
      push({ ...command, undo: () => run("undo"), redo: async () => (await run("redo")) !== false });
    },
    [push, reportError, restoredIds, scopeToken]
  );

  const trackGesture = useCallback(<T,>(run: () => T): T => {
    const commandCount = commandCountRef.current;
    const gesture = run();
    if (gesture instanceof Promise) {
      const settle = () => { gesturesRef.current.delete(gesture); };
      gesturesRef.current.set(gesture, commandCount);
      gesture.then(settle, settle);
    }
    return gesture;
  }, []);

  /**
   * A gesture gives its command once the server has answered: only then is the last one known. False when there is
   * nothing to undo or redo: the gesture was refused, gives no command, or is still unanswered.
   */
  const waitForGestures = useCallback(async () => {
    if (gesturesRef.current.size === 0) return true;
    const commandCount = Math.min(...gesturesRef.current.values());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), GESTURE_WAIT_MS); });
    try {
      while (gesturesRef.current.size > 0) {
        if (await Promise.race([Promise.allSettled(gesturesRef.current.keys()), tooLong]) !== "late") continue;
        if (activeScopeTokenRef.current === scopeToken) {
          reportError("La dernière modification n'est pas encore enregistrée. Réessayez dans un instant.");
        }
        return false;
      }
    } finally {
      clearTimeout(timer);
    }
    return commandCountRef.current !== commandCount;
  }, [reportError, scopeToken]);

  const runHistory = useCallback(async (direction: "undo" | "redo") => {
    if (activeScopeTokenRef.current !== scopeToken || isRequestedRef.current) return;
    isRequestedRef.current = true;
    hasReportedCommandErrorRef.current = false;
    setOperation(direction);
    setNotice(null);
    try {
      if (!(await waitForGestures()) || activeScopeTokenRef.current !== scopeToken) return;
      isExecutingRef.current = true;
      const applied = await (direction === "undo" ? executeUndo() : executeRedo());
      if (!applied && activeScopeTokenRef.current === scopeToken && !hasReportedCommandErrorRef.current) {
        reportError(direction === "undo"
          ? "Impossible d'annuler la dernière action." : "Impossible de retablir la dernière action.");
      }
    } finally {
      isRequestedRef.current = false;
      isExecutingRef.current = false;
      if (activeScopeTokenRef.current === scopeToken) setOperation(null);
    }
  }, [executeRedo, executeUndo, reportError, scopeToken, waitForGestures]);

  const undo = useCallback(async () => {
    if (!canUndo || (recoveryRef.current && !recoveryRef.current.canRetry)) return;
    await runHistory("undo");
  }, [canUndo, runHistory]);

  const redo = useCallback(async () => {
    if (!canRedo || recoveryRef.current) return;
    await runHistory("redo");
  }, [canRedo, runHistory]);

  const clearHistory = useCallback(() => {
    // A save acknowledgement confirms its values, not the remaining order.
    // Keep the recovery command and its acknowledged UUIDs until undo completes.
    if (isExecutingRef.current || recoveryRef.current) return;
    clear();
    recoveryRef.current = null;
    setRecovery(null);
    setNotice(null);
  }, [clear]);

  const dismissNotice = useCallback(() => setNotice(null), []);

  const state = useMemo(
    () => ({
      canUndo: canUndo && !recovery,
      canRedo: canRedo && !recovery,
      isExecuting: isExecuting || operation !== null,
      recovery,
      feedback: operation
        ? { kind: "pending", message: operation === "undo" ? "Annulation…" : "Rétablissement…" } satisfies EstimateEditorHistoryFeedback
        : recovery
          ? { kind: "recovery", message: recovery.message } satisfies EstimateEditorHistoryFeedback
          : notice
            ? { kind: "success", message: notice } satisfies EstimateEditorHistoryFeedback
            : null,
    }),
    [canRedo, canUndo, isExecuting, notice, operation, recovery]
  );

  const actions = useMemo(
    () => ({
      push: pushScopedCommand,
      trackGesture,
      clear: clearHistory,
      undo,
      redo,
      dismissNotice,
    }),
    [clearHistory, dismissNotice, pushScopedCommand, redo, trackGesture, undo]
  );

  return { state, actions };
}

/** The same actions, known to the history from the click to the command they give it. */
export function useTrackedGestures<T extends object>(actions: T, trackGesture: <R>(run: () => R) => R): T {
  return useMemo(() => Object.fromEntries(Object.entries(actions).map(([name, action]) =>
    [name, (...args: unknown[]) => trackGesture(() => action(...args))])) as T, [actions, trackGesture]);
}

export type EstimateEditorHistoryController = ReturnType<
  typeof useEstimateEditorHistoryController
>;
