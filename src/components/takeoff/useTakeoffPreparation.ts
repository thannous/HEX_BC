"use client";

import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  confirmTakeoffPreparationAction,
  confirmTakeoffPreparationForHandMeasureAction,
  loadTakeoffExecutionPreviewAction,
  loadTakeoffPreparationPanelAction,
  saveTakeoffPreparationAction,
} from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import type { TakeoffPreparation, TakeoffPreparationProfile } from "@/lib/takeoff/preparation";
import type { TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";
import { TAKEOFF_READ_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";

/** How long a first load may take before the panel offers its retry: the limit of the takeoff screens' reads. */
export const PREPARATION_LOAD_TIMEOUT_MS = TAKEOFF_READ_REQUEST_TIMEOUT_MS;
export const PREPARATION_LOAD_TIMEOUT_MESSAGE = "Le chargement de la préparation prend trop de temps. Vos réponses enregistrées sont conservées.";

type PanelLoad = Awaited<ReturnType<typeof loadTakeoffPreparationPanelAction>>;
type ConfirmedPreparation = Extract<Awaited<ReturnType<typeof confirmTakeoffPreparationAction>>, { ok: true }>["data"];
type PreparationRecord = Extract<PanelLoad["preparation"], { ok: true }>["data"];
export type TakeoffPageTriageAvailability = Extract<PanelLoad["pageTriage"], { ok: true }>["data"];

/**
 * What the steps show besides the draft, read with it when the panel opens: a step sends no request when it
 * appears, so nothing waits in front of the person's save (TI-720). `pageTriage` is null when it could not be checked.
 */
export type TakeoffPreparationSupport = {
  profiles: TakeoffPreparationProfile[];
  profilesError: string | null;
  pageTriage: TakeoffPageTriageAvailability | null;
  chatGpt: PanelLoad["chatGpt"];
};

function toSupport(loaded: PanelLoad): TakeoffPreparationSupport {
  return {
    profiles: loaded.profiles.ok ? loaded.profiles.data : [],
    profilesError: loaded.profiles.ok ? null : loaded.profiles.error.message,
    pageTriage: loaded.pageTriage.ok ? loaded.pageTriage.data : null,
    chatGpt: loaded.chatGpt,
  };
}

export function useTakeoffPreparation(projectId: string, planSetId?: string | null) {
  const [record, setRecord] = useState<PreparationRecord | null>(null);
  const [support, setSupport] = useState<TakeoffPreparationSupport | null>(null);
  const [draft, setDraft] = useState<TakeoffPreparation | null>(null);
  const [saveState, setSaveState] = useState<"loading" | "saved" | "pending" | "saving" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const currentDraft = useRef<TakeoffPreparation | null>(null);
  const savedJson = useRef("");
  const revision = useRef<number | null>(null);
  const needsSave = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const mounted = useRef(true);
  const loadSequence = useRef(0);

  // A first load that passed its bound and is still on its way: the retry waits for it, as a new action would only
  // leave after it (server actions go one at a time, #723).
  const overdueFirstLoad = useRef<{ key: string; request: Promise<PanelLoad> } | null>(null);

  const reload = useCallback(async (mode: "replace" | "if-saved" = "replace") => {
    if (mode === "if-saved") {
      await queue.current.catch(() => undefined);
      if (!mounted.current || JSON.stringify(currentDraft.current) !== savedJson.current) return;
    }
    const sequence = ++loadSequence.current;
    const draftAtStart = currentDraft.current;
    setSaveState("loading");
    setError(null);
    // Before a first draft the panel shows only its loading status, and the browser sends server actions one at a
    // time: a load held behind another request would leave it there with no way out. After the takeoff reads' limit,
    // its retry appears; an answer that arrives later still fills the panel (#723).
    const key = `${projectId}:${planSetId ?? ""}`;
    const overdue = draftAtStart ? null : overdueFirstLoad.current;
    const request = overdue?.key === key ? overdue.request : loadTakeoffPreparationPanelAction(projectId, planSetId ?? undefined);
    const timer = draftAtStart ? undefined : window.setTimeout(() => {
      if (!mounted.current || sequence !== loadSequence.current) return;
      const entry = { key, request };
      overdueFirstLoad.current = entry;
      void request.catch(() => undefined).finally(() => { if (overdueFirstLoad.current === entry) overdueFirstLoad.current = null; });
      setError(PREPARATION_LOAD_TIMEOUT_MESSAGE);
      setSaveState("error");
    }, PREPARATION_LOAD_TIMEOUT_MS);
    try {
      const loaded = await request;
      if (!mounted.current || sequence !== loadSequence.current) return;
      setError(null);
      setSupport(toSupport(loaded));
      const result = unwrapTakeoffActionResult(loaded.preparation);
      if (currentDraft.current !== draftAtStart) {
        setError("La préparation a été modifiée pendant le chargement. Vos réponses sont conservées ; reprenez la dernière version si nécessaire.");
        setSaveState("error");
        return;
      }
      revision.current = result.revision;
      needsSave.current = result.needsSave;
      savedJson.current = JSON.stringify(result.draft);
      currentDraft.current = result.draft;
      setRecord(result);
      setDraft(result.draft);
      setSaveState("saved");
    } catch (cause) {
      if (!mounted.current || sequence !== loadSequence.current) return;
      setError(cause instanceof TakeoffActionError ? cause.message : "Impossible de retrouver la préparation.");
      setSaveState("error");
    } finally {
      window.clearTimeout(timer);
    }
  }, [projectId, planSetId]);

  useEffect(() => {
    const sequence = loadSequence;
    mounted.current = true;
    void reload();
    return () => { mounted.current = false; sequence.current++; };
  }, [reload]);

  /**
   * A function is applied to the latest draft, which may hold an edit made since the last render: an effect
   * that completes the draft must not rebuild it from its render's copy. Returning that draft changes nothing.
   * The function is called once, synchronously, and not before a draft is loaded: it may update refs.
   */
  const updateDraft = useCallback((update: TakeoffPreparation | ((latest: TakeoffPreparation) => TakeoffPreparation)) => {
    let next: TakeoffPreparation;
    if (typeof update === "function") {
      const latest = currentDraft.current;
      if (!latest) return;
      next = update(latest);
      if (next === latest) return;
    } else {
      next = update;
    }
    currentDraft.current = next;
    setDraft(next);
    setSaveState("pending");
    setError(null);
  }, []);

  const persist = useCallback(async (mode: "changes" | "ensure" | "renew") => {
    const operation = queue.current.catch(() => undefined).then(async () => {
      const snapshot = currentDraft.current;
      if (!snapshot) throw new Error("La préparation n'est pas encore chargée.");
      const force = mode === "renew" || (mode === "ensure" && (needsSave.current || revision.current === null));
      if (!force && JSON.stringify(snapshot) === savedJson.current) {
        // The user may have undone an edit during the debounce interval.
        if (mounted.current) setSaveState(previous => previous === "pending" ? "saved" : previous);
        return revision.current;
      }
      if (mounted.current) setSaveState("saving");
      try {
        const result = unwrapTakeoffActionResult(await saveTakeoffPreparationAction({
          projectId,
          draft: snapshot,
          expectedRevision: revision.current,
        }));
        revision.current = result.revision;
        needsSave.current = result.needsSave;
        const unchangedSinceRequest = JSON.stringify(currentDraft.current) === JSON.stringify(snapshot);
        savedJson.current = JSON.stringify(result.draft);
        if (unchangedSinceRequest) currentDraft.current = result.draft;
        if (mounted.current) {
          if (unchangedSinceRequest) setDraft(result.draft);
          setRecord((previous) => previous ? { ...previous, ...result } : result);
          setSaveState(JSON.stringify(currentDraft.current) === savedJson.current ? "saved" : "pending");
        }
        return result.revision;
      } catch (cause) {
        if (mounted.current) {
          setSaveState("error");
          setError(cause instanceof TakeoffActionError ? cause.message : "L'enregistrement a échoué. Vos réponses restent affichées.");
        }
        throw cause;
      }
    });
    queue.current = operation;
    return operation;
  }, [projectId]);

  const save = useCallback(() => persist("changes"), [persist]);
  const saveOptions = useCallback(() => persist("ensure"), [persist]);
  const renew = useCallback(() => persist("renew"), [persist]);

  useEffect(() => {
    if (!draft || saveState !== "pending") return;
    const timer = window.setTimeout(() => { void save().catch(() => undefined); }, 600);
    return () => window.clearTimeout(timer);
  }, [draft, save, saveState]);

  useEffect(() => () => {
    if (currentDraft.current && JSON.stringify(currentDraft.current) !== savedJson.current) {
      void save().catch(() => undefined);
    }
  }, [save]);

  /** Adopts what a confirmation answers as the saved draft: its revision and the plans it retains, or null if not confirmed. */
  const adoptConfirmation = useCallback((confirmed: ConfirmedPreparation) => {
    revision.current = confirmed.revision;
    needsSave.current = confirmed.needsSave;
    savedJson.current = JSON.stringify(confirmed.draft);
    currentDraft.current = confirmed.draft;
    setDraft(confirmed.draft);
    setRecord((previous) => previous ? { ...previous, ...confirmed } : confirmed);
    if (!confirmed.confirmedAt || confirmed.revision === null) return null;
    return {
      revision: confirmed.revision,
      planFileCount: confirmed.retainedPlanFileIds.length, planFileIds: confirmed.retainedPlanFileIds,
    };
  }, []);

  const refreshExecution = useCallback(async () => {
    const sequence = loadSequence.current;
    const latest = await loadTakeoffExecutionPreviewAction().catch(() => null);
    if (mounted.current && sequence === loadSequence.current) {
      setSupport(previous => previous ? { ...previous, chatGpt: latest?.ok ? latest.data : null } : previous);
    }
  }, []);

  const confirm = useCallback(async (planFileIds: string[] | undefined, paymentChoice: TakeoffPaymentChoice | undefined, { combineIdenticalPlans }: { combineIdenticalPlans: boolean }) => {
    const execution = paymentChoice
      ? unwrapTakeoffActionResult(await loadTakeoffExecutionPreviewAction({ projectId, paymentChoice })) : support?.chatGpt;
    const newPayment = paymentChoice && record?.confirmedAt && record.confirmedExecutionFingerprint !== execution?.fingerprint;
    const savedRevision = await (newPayment ? renew() : saveOptions());
    if (savedRevision === null) throw new Error("Enregistrez la préparation avant de confirmer.");
    const result = await confirmTakeoffPreparationAction({
      projectId, expectedRevision: savedRevision, expectedExecutionFingerprint: execution?.fingerprint,
      ...(planFileIds ? { planFileIds } : {}),
      ...(combineIdenticalPlans && { combineIdenticalPlans: true as const }),
      ...(paymentChoice && { paymentChoice }),
    });
    if (!result.ok && result.error.code === "TAKEOFF_CHATGPT_SELECTION_CHANGED") {
      await refreshExecution();
    }
    return adoptConfirmation(unwrapTakeoffActionResult(result));
  }, [adoptConfirmation, projectId, record, refreshExecution, renew, saveOptions, support?.chatGpt]);

  /**
   * « Confirmer sans lancer », to measure plans by hand: the same confirmation without any subscription or payment, and no
   * launch after it.
   */
  const confirmForHand = useCallback(async (planFileIds: string[] | undefined, { combineIdenticalPlans }: { combineIdenticalPlans: boolean }) => {
    const savedRevision = await saveOptions();
    if (savedRevision === null) throw new Error("Enregistrez la préparation avant de confirmer.");
    return adoptConfirmation(unwrapTakeoffActionResult(await confirmTakeoffPreparationForHandMeasureAction({
      projectId, expectedRevision: savedRevision, ...(planFileIds ? { planFileIds } : {}),
      ...(combineIdenticalPlans && { combineIdenticalPlans: true as const }),
    })));
  }, [adoptConfirmation, projectId, saveOptions]);

  /** Adopts a state returned by a server mutation (page triage) as the saved draft. */
  const adopt = useCallback((state: PreparationRecord) => {
    revision.current = state.revision;
    needsSave.current = state.needsSave;
    savedJson.current = JSON.stringify(state.draft);
    currentDraft.current = state.draft;
    setDraft(state.draft);
    setRecord((previous) => previous ? { ...previous, ...state } : state);
    setSaveState("saved");
    setError(null);
  }, []);

  /** Lists a profile saved from the panel, which the steps read from here rather than reloading the list. */
  const addProfile = useCallback((profile: TakeoffPreparationProfile) => {
    setSupport((previous) => previous ? { ...previous, profiles: [...previous.profiles, profile] } : previous);
  }, []);

  return { record, support, draft, updateDraft, saveState, error, save, saveOptions, renew, reload, refreshExecution, confirm, confirmForHand, adopt,
    addProfile };
}
