"use client";

import Link from "next/link";
import { Sparkles } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { AiRequestSettings } from "@/components/ai/AiRequestSettings";
import { Button } from "@/components/ui/button";
import { CHATGPT_REASONING_EFFORT_LABELS } from "@/lib/ai/chatgpt-model-preferences";
import { formatAiCeiling, NANO_USD_PER_CENT } from "@/lib/ai/request-ceilings";
import { AI_REQUEST_PROFILE_UNREADABLE, AI_REQUEST_SOURCE_LABELS } from "@/lib/ai/request-settings";
import type { RecapRows } from "./TakeoffPreparationRecap";
import type { usePreparationCeiling } from "./TakeoffPreparationCeiling";
import { shownTakeoffPaymentSources, type TakeoffPaymentSettings } from "./useTakeoffPaymentSettings";

type SettingsProps = {
  settings: TakeoffPaymentSettings;
  ceiling: ReturnType<typeof usePreparationCeiling>["field"];
  notice: ReactNode;
  disabled: boolean;
  stale: boolean;
  onReload: (live?: boolean) => void;
  onChange?: () => void;
};

function summary({ settings, stale, ceiling }: SettingsProps) {
  const { data, shown, loading, sources, error } = settings;
  if (loading) return "Lecture des réglages du profil…";
  if (stale) return "Réglages à recharger";
  if (error) return "Réglages à vérifier";
  if (!data) return "Prise en charge du métré";
  const source = data.defaultSource;
  if (!source || !sources[source]?.available) return "Source IA à vérifier dans Mon profil";
  const { preferences } = shown;
  const effort = preferences?.reasoningEffort
    ? CHATGPT_REASONING_EFFORT_LABELS[preferences.reasoningEffort].toLocaleLowerCase("fr") : "par défaut";
  const limit = ceiling?.cost && !ceiling.error
    ? `Plafond de ${formatAiCeiling(ceiling.cost * NANO_USD_PER_CENT)}` : "Plafond à vérifier";
  return [AI_REQUEST_SOURCE_LABELS[source], preferences?.model ?? "Modèle du profil",
    `Effort ${effort}`, source === "personal_api_key" && limit].filter(Boolean).join(" · ");
}

export function preparationAiRow(props: SettingsProps): RecapRows["ai"] {
  const { data, error, loading } = props.settings;
  if (!data && !error && !loading && !props.stale && !props.notice) return null;
  return { term: "Réglages IA", icon: Sparkles, value: summary(props), editor: <TakeoffPreparationAiSettings {...props} /> };
}

/** The source belongs to Mon profil. The model, effort and ceiling may be adjusted for this reading. */
function TakeoffPreparationAiSettings({ settings, disabled, stale, onReload, onChange, notice, ceiling }: SettingsProps) {
  const { data, shown, error, loading } = settings;
  const visitingProfile = useRef(false);
  useEffect(() => {
    const refresh = () => {
      if (!visitingProfile.current || document.hidden) return;
      visitingProfile.current = false;
      onReload(false);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [onReload]);
  if (!data && !error && !loading && !stale) return notice;
  const source = data?.defaultSource;
  const { sources, unlisted } = shownTakeoffPaymentSources(settings.sources, settings.pinnedSetting);
  const option = source && sources[source];
  const preferences = option?.available ? shown.preferences : null;
  const unavailable = data && !option?.available;
  const profileSection = !unavailable ? "reglages-ia-par-defaut"
    : source === "personal_api_key" ? "cle-api" : source === "chatgpt_plan" ? "abonnement-chatgpt" : "acces-ia";
  return <section aria-label="Réglages IA" className="min-w-0 space-y-4 text-sm">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <p className="font-medium">{settings.hasExplicitSelection || ceiling?.custom ? "Réglages personnalisés pour ce métré" : "Réglages par défaut du profil"}</p>
      <Link href={`/dashboard/profile#section-${profileSection}`} target="_blank" rel="noopener noreferrer"
        onClick={() => { visitingProfile.current = true; }}
        className="font-medium text-primary underline-offset-2 hover:underline">Mon profil<span className="sr-only"> (nouvel onglet)</span></Link>
    </div>
    {loading ? <p role="status">Lecture des réglages du profil…</p> : <>
      {preferences && source && <AiRequestSettings sources={sources} defaultSource={source} value={shown} fields="model"
        fieldsClassName="grid grid-cols-1 gap-4 sm:grid-cols-2" locked={disabled || stale}
        keepUnofferedEffort={settings.pinned || settings.hasExplicitSelection}
        onChange={(value) => { settings.setValue(value); onChange?.(); }} />}
      {unavailable && <p role="status" className="text-muted-foreground">{option?.message ?? AI_REQUEST_PROFILE_UNREADABLE}</p>}
      {notice}
      {unlisted && <p role="status">Le modèle du profil ne figure plus dans le catalogue du forfait.</p>}
      {settings.defaultSourceChanged && <p role="status">{settings.defaultSourceChanged}</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {(stale || error || unavailable || unlisted || settings.hasExplicitSelection) &&
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onReload()}>Recharger les réglages</Button>}
    </>}
  </section>;
}
