"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { z } from "zod";

import { readTakeoffPaymentOptionsAction } from "@/app/dashboard/affaires/_actions/takeoff";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { defaultAiRequestSettings, type AiRequestSettingsValue, type AiRequestSourceOptions } from "@/lib/ai/request-settings";
import { chatGptPreferencesSchema, supportsReasoningEffort, type ChatGptPreferences } from "@/lib/ai/chatgpt-model-preferences";
import { TAKEOFF_PAYMENT_SETTINGS_CHANGED, type TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";

type Result = Awaited<ReturnType<typeof readTakeoffPaymentOptionsAction>>;
type Options = Extract<Result, { ok: true }>["data"];

const READ_FAILED = "Les réglages IA du métré n’ont pas pu être lus.";
const PLAN_STILL_LAUNCHES = "Vous pouvez lancer avec votre forfait ChatGPT et le réglage de Mon profil, ou recharger les réglages pour en changer.";
const KEY_NEEDS_SETTINGS = "Votre source IA par défaut est votre clé API OpenAI : rechargez les réglages avant de lancer. Rien n’est lancé avec votre forfait à sa place.";
const CHOICE_NEEDS_SETTINGS = "Rechargez les réglages avant de lancer.";
const DEFAULT_SOURCE_NAMES = { chatgpt_plan: "votre forfait ChatGPT", personal_api_key: "votre clé API OpenAI" } as const;

const rememberedSchema = z.object({
  source: z.enum(["chatgpt_plan", "personal_api_key"]),
  preferences: chatGptPreferencesSchema,
}).strict();
type RememberedSettings = z.infer<typeof rememberedSchema>;
// If the browser disallows storing preferences, an explicit choice still lasts across dialogs in this document.
const memoryOnly = new Map<string, RememberedSettings>();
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

function readRemembered(key: string) {
  const unsaved = memoryOnly.get(key);
  if (unsaved) return unsaved;
  try {
    const saved = rememberedSchema.safeParse(JSON.parse(window.localStorage.getItem(key) ?? "null"));
    return saved.success ? saved.data : null;
  } catch {
    return null;
  }
}

function remember(key: string, value: AiRequestSettingsValue) {
  const parsed = rememberedSchema.safeParse(value);
  if (!parsed.success) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(parsed.data));
    memoryOnly.delete(key);
  } catch {
    memoryOnly.set(key, parsed.data);
  }
}

function paymentFor(data: Options | null, { source, preferences }: AiRequestSettingsValue):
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
  return { choice: { source, model: preferences.model, effort: preferences.reasoningEffort, expectedConnectionId,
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

/**
 * Keep each gesture's overrides with the options and connection the member saw. A new gesture reads the member's
 * last explicit choice once. Reloading options validates that choice against the new read without replacing it.
 *
 * A member whose profile pays with the ChatGPT plan launches without waiting for these options, and still launches when
 * they cannot be read: the request then carries no choice, as before the settings existed. The profile's payer comes
 * with the page; the options, once read, are the current value. A profile on the key waits for its options and stays
 * blocked without them: nothing falls back to the plan. `explicitRequired`: the server asked for a choice on this
 * gesture, so even an untouched plan is sent as one.
 */
export function useTakeoffPaymentSettings(projectId: string, request: string | null, explicitRequired = false) {
  const user = useOptionalUserContext();
  const tenantId = user?.tenantId;
  const userId = user?.profile?.id;
  const scope = request === null ? null : JSON.stringify([tenantId, userId, projectId, request]);
  const preferenceKey = tenantId && userId ? `mergeone:takeoff:ai-request-settings:v1:${JSON.stringify([tenantId, userId])}` : null;
  const viewerMismatch = useSyncExternalStore(subscribeToViewerMismatch,
    () => scope !== null && preferenceKey !== null ? viewerMismatches.get(preferenceKey) ?? null : null, () => null);
  const [opened, setOpened] = useState({ scope, sequence: 0 });
  if (opened.scope !== scope) setOpened({ scope, sequence: opened.sequence + 1 });
  const gestureKey = scope === null ? null : `${scope}:${opened.sequence}`;
  const [preference, setPreference] = useState<{ key: string; value: RememberedSettings | null }>();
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
    if (gestureKey !== null && preferenceKey !== null) setPreference({ key: gestureKey, value: readRemembered(preferenceKey) });
  }, [gestureKey, preferenceKey]);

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
  const readingPreference = gestureKey !== null && preferenceKey !== null && preference?.key !== gestureKey;
  const loading = readKey !== null && (!current || readingPreference);
  const data: Options | null = current?.result?.ok ? current.result.data : null;
  // Only a payer is offered a choice. Other roles keep the existing no-choice path.
  const notPayer = current?.result?.ok === false && current.result.error.status === 403;
  const failed = Boolean(current) && !data && !notPayer;
  const profileSource = data ? data.defaultSource : user?.aiDefaultSource;
  const planByDefault = profileSource === "chatgpt_plan";
  const sources: AiRequestSourceOptions = {};
  for (const source of ["chatgpt_plan", "personal_api_key"] as const) {
    const option = data?.options[source];
    if (!option) continue;
    const available = option.ok && Boolean(source === "chatgpt_plan" ? data?.chatGptConnectionId : option.connection?.id);
    sources[source] = available ? { available, message: option.message, models: option.models, preferences: option.preferences }
      : { available: false, message: option.ok ? "Vérifiez la connexion dans Mon profil." : option.message };
  }
  const planSetting = data?.planSetting ?? null;
  const changed = gestureKey !== null && override?.key === gestureKey;
  const remembered = gestureKey !== null && preference?.key === gestureKey ? preference.value : null;
  const selection = notPayer ? null : changed ? override.value : remembered;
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
  const { choice: explicitChoice, error: validationError } = useMemo(() => viewerMismatch ? {} : paymentFor(data, value), [data, value, viewerMismatch]);
  const choiceNeeded = Boolean(selection) || source === "personal_api_key" || explicitRequired;
  const choice = choiceNeeded ? explicitChoice : undefined;
  const ready = !viewerMismatch && !readingPreference && (selection || explicitRequired ? Boolean(explicitChoice)
    : data ? Boolean(explicitChoice) || legacyPlan
      : readKey === null || notPayer || planByDefault);
  // An untouched plan is sent without a choice and pins the profile's setting as it is: the selector shows that one, even
  // when the catalogue the server holds no longer lists its model (never that catalogue's default in its place).
  const pinned = !choice && !selection && source === "chatgpt_plan" ? planSetting : null;
  const shown: AiRequestSettingsValue = pinned ? { source, preferences: pinned } : value;
  // The page rendered with one payer of Mon profil and the options name another: the gesture's label just changed.
  const pageSource = user?.aiDefaultSource;
  const defaultChanged = data?.defaultSource && pageSource && data.defaultSource !== pageSource && !selection ? data.defaultSource : null;
  const refusal = current?.result && !current.result.ok ? current.result.error.message : null;
  const message = failed ? refusal ?? READ_FAILED : null;
  const consequence = ready ? PLAN_STILL_LAUNCHES : !selection && profileSource === "personal_api_key" ? KEY_NEEDS_SETTINGS : CHOICE_NEEDS_SETTINGS;
  return {
    data, sources, value, shown, pinned: Boolean(pinned), hasExplicitSelection: Boolean(selection), choice, explicitChoice, ready, loading, reload,
    /** The profile's setting an untouched plan pins, as the request will use it (`shownTakeoffPaymentSources`). */
    pinnedSetting: pinned,
    /** The options name another payer than the page rendered with: the gesture's label changed under the member. */
    defaultSourceChanged: defaultChanged ? `Votre source par défaut a changé : c’est maintenant ${DEFAULT_SOURCE_NAMES[defaultChanged]}.` : null,
    /** The options could not be read and this gesture needs them: it stays blocked. */
    error: viewerMismatch ?? (message && !ready ? `${message} ${consequence}` : choiceNeeded ? validationError ?? null : null),
    /** The options could not be read; the gesture goes on with the plan, as it does without a choice. */
    notice: message && ready ? `${message} ${consequence}` : null,
    setValue: (next: AiRequestSettingsValue) => {
      if (gestureKey === null || viewerMismatch) return;
      setOverride({ key: gestureKey, value: next });
      if (preferenceKey !== null && paymentFor(data, next).choice) remember(preferenceKey, next);
    },
  };
}

export type TakeoffPaymentSettings = ReturnType<typeof useTakeoffPaymentSettings>;
