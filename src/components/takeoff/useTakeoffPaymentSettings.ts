"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { readTakeoffPaymentOptionsAction } from "@/app/dashboard/affaires/_actions/takeoff";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { isLocalRuntimeBuild } from "@/lib/local-runtime";
import { defaultAiRequestSettings, type AiRequestSettingsValue, type AiRequestSourceOptions } from "@/lib/ai/request-settings";
import { supportsReasoningEffort, type ChatGptPreferences } from "@/lib/ai/chatgpt-model-preferences";
import { TAKEOFF_PAYMENT_SETTINGS_CHANGED, type TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";

type Result = Awaited<ReturnType<typeof readTakeoffPaymentOptionsAction>>;
type Options = Extract<Result, { ok: true }>["data"];

const READ_FAILED = "Les réglages IA du métré n’ont pas pu être lus.";
const KEY_NEEDS_SETTINGS = "Votre source IA par défaut est votre clé API OpenAI : rechargez les réglages avant de lancer. Rien n’est lancé avec votre forfait à sa place.";
const CHOICE_NEEDS_SETTINGS = "Rechargez les réglages avant de lancer.";
const DEFAULT_SOURCE_NAMES = { chatgpt_plan: "votre forfait ChatGPT", personal_api_key: "votre clé API OpenAI" } as const;

const viewerMismatches = new Map<string, string>();
const viewerMismatchListeners = new Set<() => void>();

function subscribeToViewerMismatch(listener: () => void) {
  viewerMismatchListeners.add(listener);
  return () => { viewerMismatchListeners.delete(listener); };
}

function recordViewerMismatch(key: string, message: string) {
  if (viewerMismatches.has(key)) return;
  viewerMismatches.set(key, message);
  viewerMismatchListeners.forEach((listener) => listener());
}

function paymentFor(data: Options | null, { source, preferences }: AiRequestSettingsValue, fromProfile = false, useDefault = false):
  { choice?: TakeoffPaymentChoice; error?: string } {
  if (!data || (source !== "chatgpt_plan" && source !== "personal_api_key")) return {};
  const option = data.options[source];
  const expectedConnectionId = source === "chatgpt_plan" ? data.chatGptConnectionId : option?.ok ? option.connection?.id : null;
  if (!option?.ok || !expectedConnectionId) return {
    error: "La source IA sélectionnée est indisponible. Choisissez une source disponible ou rechargez les réglages.",
  };
  const model = option.models.find((entry) => entry.id === preferences?.model);
  if (!model || !preferences) return {
    error: preferences ? `Le modèle ${preferences.model} n’est plus proposé par cette source. Choisissez un modèle disponible.`
      : "Choisissez un modèle disponible.",
  };
  if (!supportsReasoningEffort(model, preferences.reasoningEffort)) return {
    error: "Le niveau de raisonnement sélectionné n’est plus proposé pour ce modèle. Choisissez un niveau disponible.",
  };
  if (source === "personal_api_key" && (!Number.isSafeInteger(data.maxCostCents) || data.maxCostCents <= 0)) return {
    error: "Le plafond de la clé API OpenAI n’a pas pu être vérifié. Rechargez les réglages avant de lancer.",
  };
  // Omitting the source makes the server resolve Mon profil again and check the connection and cap at launch.
  return { choice: { ...(!fromProfile && { source }), ...(useDefault && { useProfile: true as const }), model: preferences.model, effort: preferences.reasoningEffort, expectedConnectionId,
    ...(source === "personal_api_key" && { expectedMaxCostCents: data.maxCostCents }) } };
}

/**
 * The sources a gesture's selector offers. An untouched plan pins the profile's setting as it is, even when the catalogue
 * the server holds no longer lists its model: that model is then added to the plan's, named as absent from the catalogue,
 * so the selector shows what the request will use (never the catalogue's default in its place). `unlisted` names it.
 */
export function shownTakeoffPaymentSources(sources: AiRequestSourceOptions, pinned: ChatGptPreferences | null):
  { sources: AiRequestSourceOptions; unlisted: string | null } {
  const plan = sources.chatgpt_plan;
  if (!pinned || !plan?.models || plan.models.some((model) => model.id === pinned.model)) return { sources, unlisted: null };
  return { unlisted: pinned.model, sources: { ...sources, chatgpt_plan: { ...plan, models: [...plan.models,
    { id: pinned.model, name: `${pinned.model} (absent du catalogue)`, defaultReasoningEffort: pinned.reasoningEffort,
      reasoningEfforts: pinned.reasoningEffort ? [pinned.reasoningEffort] : [] }] } } };
}

/** An override belongs to one opening and its verified connection, never to the next request. */
export function useTakeoffPaymentSettings(projectId: string, request: string | null, explicitRequired = false,
  sourcePolicy: "profile" | "select" = "select") {
  const user = useOptionalUserContext();
  const fromProfile = sourcePolicy === "profile";
  const tenantId = user?.tenantId;
  const userId = user?.profile?.id;
  const scope = request === null ? null : JSON.stringify([tenantId, userId, projectId, request, sourcePolicy]);
  const preferenceKey = tenantId && userId ? JSON.stringify([tenantId, userId]) : null;
  const viewerMismatch = useSyncExternalStore(subscribeToViewerMismatch,
    () => scope !== null && preferenceKey !== null ? viewerMismatches.get(preferenceKey) ?? null : null, () => null);
  const [opened, setOpened] = useState({ scope, sequence: 0 });
  if (opened.scope !== scope) setOpened({ scope, sequence: opened.sequence + 1 });
  const gestureKey = scope === null ? null : `${scope}:${opened.sequence}`;
  const [attempt, setAttempt] = useState<{ key: string; count: number; live: boolean }>();
  const currentAttempt = attempt?.key === gestureKey ? attempt : undefined;
  const readKey = gestureKey === null ? null : `${gestureKey}:${currentAttempt?.count ?? 0}`;
  const [read, setRead] = useState<{ key: string; result: Result | null }>();
  const [override, setOverride] = useState<{ key: string; value: AiRequestSettingsValue }>();
  /** `live` reads the plan's models from ChatGPT again; an opening reads the catalogue the server already holds. */
  const reload = useCallback((options?: { live?: boolean }) => {
    if (gestureKey === null) return;
    setAttempt((previous) => ({ key: gestureKey, count: (previous?.key === gestureKey ? previous.count : 0) + 1,
      live: options?.live === true }));
  }, [gestureKey]);
  const live = currentAttempt?.live === true;

  useEffect(() => {
    if (readKey === null || gestureKey === null) return;
    let current = true;
    function finish(result: Result | null) {
      if (!current) return;
      // Reload the page to align its viewer with the session. A late reply from another dialogue cannot clear this.
      if (preferenceKey !== null && result?.ok === false && result.error.code === TAKEOFF_PAYMENT_SETTINGS_CHANGED) {
        recordViewerMismatch(preferenceKey, result.error.message);
      }
      setRead({ key: readKey!, result });
    }
    async function load() {
      // React may discard and replay this effect in the same turn. Keep a discarded read out of the action queue.
      await Promise.resolve();
      if (!current) return;
      try {
        const result = await readTakeoffPaymentOptionsAction({ projectId, ...(live && { live }),
          ...(tenantId && userId && { viewer: { tenantId, userId } }) });
        finish(result);
      } catch {
        finish(null);
      }
    }
    void load();
    return () => { current = false; };
  }, [projectId, gestureKey, readKey, live, tenantId, userId, preferenceKey]);

  const current = readKey !== null && read?.key === readKey ? read : null;
  const loading = readKey !== null && !current;
  const data: Options | null = current?.result?.ok ? current.result.data : null;
  // Only a payer is offered a choice. Other roles keep the existing no-choice path.
  const notPayer = current?.result?.ok === false && current.result.error.status === 403;
  const failed = Boolean(current) && !data && !notPayer;
  const profileSource = data ? data.defaultSource : user?.aiDefaultSource;
  const sources: AiRequestSourceOptions = {};
  for (const source of ["chatgpt_plan", "personal_api_key"] as const) {
    const option = data?.options[source];
    if (!option) continue;
    const available = option.ok && Boolean(source === "chatgpt_plan" ? data?.chatGptConnectionId : option.connection?.id);
    sources[source] = available ? { available, message: option.message, models: option.models, preferences: option.preferences }
      : { available: false, message: option.ok ? "Vérifiez la connexion dans Mon profil." : option.message };
  }
  const planSetting = data?.planSetting ?? null;
  const overrideKey = readKey;
  const selection = !notPayer && overrideKey !== null && override?.key === overrideKey ? override.value : null;
  if ((selection?.source === "chatgpt_plan" || selection?.source === "personal_api_key") && data && !sources[selection.source]) {
    sources[selection.source] = { available: false, message: "La source IA sélectionnée est indisponible." };
  }
  const defaults = data ? defaultAiRequestSettings(data.defaultSource, sources) : null;
  // Without options, the labels still name the payer of Mon profil; no setting is chosen for it.
  const source = selection ? selection.source : defaults ? defaults.source
    : readKey !== null && !notPayer ? profileSource ?? null : null;
  const preferences = selection ? selection.preferences : defaults?.preferences ?? null;
  const value = useMemo<AiRequestSettingsValue>(() => ({ source, preferences }), [source, preferences]);
  const legacyPlan = data?.defaultSource === "chatgpt_plan" && !selection;
  const { choice: explicitChoice, error: validationError } = useMemo(() => viewerMismatch ? {} : paymentFor(data, value, fromProfile, !selection),
    [data, value, viewerMismatch, fromProfile, selection]);
  const choiceNeeded = Boolean(selection) || source === "personal_api_key" || explicitRequired;
  const choice = choiceNeeded ? explicitChoice : undefined;
  // Hosted requests can still be handed off to a local Mac without selecting a provider in this browser.
  const hosted = process.env.NODE_ENV === "production" && !isLocalRuntimeBuild();
  // A brief can still be confirmed while disconnected. Its signed notice records a blocked
  // request, never a fallback to an available key. Other launches need a working connection.
  const pendingBrief = request === "brief" && legacyPlan && !data.chatGptConnectionId;
  const ready = !viewerMismatch && (selection || explicitRequired ? Boolean(explicitChoice)
    : readKey === null || notPayer || Boolean(explicitChoice) || pendingBrief || (hosted && legacyPlan));
  // An untouched plan is sent without a choice and pins the profile's setting as it is: the selector shows that one, even
  // when the catalogue the server holds no longer lists its model (never that catalogue's default in its place).
  const pinned = !choice && !selection && source === "chatgpt_plan" ? planSetting : null;
  const shown: AiRequestSettingsValue = pinned ? { source, preferences: pinned } : value;
  // The page rendered with one payer of Mon profil and the options name another: the gesture's label just changed.
  const pageSource = user?.aiDefaultSource;
  const defaultChanged = data?.defaultSource && pageSource && data.defaultSource !== pageSource && !selection ? data.defaultSource : null;
  const refusal = current?.result && !current.result.ok ? current.result.error.message : null;
  const message = failed ? refusal ?? READ_FAILED : null;
  const consequence = !selection && profileSource === "personal_api_key" ? KEY_NEEDS_SETTINGS : CHOICE_NEEDS_SETTINGS;
  // The legacy, unmodified plan carries no choice for the server to resolve against Mon profil.
  // Check that it is still the default before saving a launch, even if a different tab edited it.
  async function checkProfilePlan() {
    if (choice || data?.defaultSource !== "chatgpt_plan" || hosted) return true;
    const latest = await readTakeoffPaymentOptionsAction({ projectId, ...(tenantId && userId && { viewer: { tenantId, userId } }) }).catch(() => null);
    return latest?.ok === true && latest.data.defaultSource === "chatgpt_plan" && latest.data.chatGptConnectionId === data.chatGptConnectionId
      && latest.data.planSetting?.model === planSetting?.model && latest.data.planSetting?.reasoningEffort === planSetting?.reasoningEffort;
  }
  return {
    data, sources, value, shown, pinned: Boolean(pinned), hasExplicitSelection: Boolean(selection), choice, explicitChoice, ready, loading, reload, checkProfilePlan,
    /** The profile's setting an untouched plan pins, as the request will use it (`shownTakeoffPaymentSources`). */
    pinnedSetting: pinned,
    /** The options name another payer than the page rendered with: the gesture's label changed under the member. */
    defaultSourceChanged: defaultChanged ? `Votre source par défaut a changé : c’est maintenant ${DEFAULT_SOURCE_NAMES[defaultChanged]}.` : null,
    /** The options could not be read and this gesture needs them: it stays blocked. */
    error: viewerMismatch ?? (message && !ready ? `${message} ${consequence}` : choiceNeeded ? validationError ?? null : null),
    notice: null,
    setValue: (next: AiRequestSettingsValue) => {
      if (overrideKey === null || viewerMismatch || (fromProfile && (!defaults?.source || next.source !== defaults.source))) return;
      setOverride({ key: overrideKey, value: next });
    },
  };
}

export type TakeoffPaymentSettings = ReturnType<typeof useTakeoffPaymentSettings>;
