"use client";

import { AiRequestSettings } from "@/components/ai/AiRequestSettings";
import { Button } from "@/components/ui/button";
import type { AiRequestSettingsValue } from "@/lib/ai/request-settings";
import { TAKEOFF_NANO_USD_PER_CENT } from "@/lib/takeoff/payment-choice";
import { shownTakeoffPaymentSources, type TakeoffPaymentSettings } from "./useTakeoffPaymentSettings";

export function TakeoffPaymentFields({ settings, offerKey, disabled, stale, onReload, onChange, ceilingScope = "cette demande" }: {
  settings: TakeoffPaymentSettings;
  offerKey?: boolean;
  disabled?: boolean;
  stale?: boolean;
  onReload?: () => void;
  onChange?: () => void;
  ceilingScope?: string;
}) {
  if (settings.loading) return <p role="status" className="text-sm text-muted-foreground">Lecture des réglages du métré…</p>;
  const { sources, unlisted } = shownTakeoffPaymentSources(settings.sources, settings.pinnedSetting);
  return <>
    {settings.data && (settings.hasExplicitSelection || settings.data.defaultSource !== "chatgpt_plan"
      || Object.values(settings.sources).some((source) => source?.available)) && (
      <AiRequestSettings
        sources={offerKey ? { ...sources, chatgpt_plan: { available: false,
          message: "Choisissez votre clé API pour ce métré ou vérifiez votre forfait dans Mon profil." } } : sources}
        defaultSource={settings.data.defaultSource}
        value={settings.shown}
        keepUnofferedEffort={settings.pinned || settings.hasExplicitSelection}
        keepUnofferedModel={settings.hasExplicitSelection}
        onChange={(value: AiRequestSettingsValue) => { settings.setValue(value); onChange?.(); }}
        sourcePicker={{ label: "Source IA" }}
        fieldsClassName="grid grid-cols-1 gap-4 sm:grid-cols-2"
        locked={disabled || stale}
        keyCeiling={{ nanoUsd: settings.data.maxCostCents * TAKEOFF_NANO_USD_PER_CENT,
          message: (amount) => `Plafond pour ${ceilingScope} avec votre clé API OpenAI : ${amount}.` }}
      />
    )}
    {settings.defaultSourceChanged && <p role="status" className="text-sm text-muted-foreground">{settings.defaultSourceChanged}</p>}
    {unlisted && (
      <p role="status" className="text-sm text-muted-foreground">
        Le modèle de Mon profil ({unlisted}) n’est plus dans le catalogue de votre forfait ChatGPT. La demande l’utilise tel quel tant que
        vous n’en choisissez pas un autre.
      </p>
    )}
    {settings.error && <p role="alert" className="text-sm text-danger">{settings.error}</p>}
    {settings.notice && <p role="status" className="text-sm text-muted-foreground">{settings.notice}</p>}
    {/* The plan's catalogue may be stale: the member can read it from ChatGPT again. */}
    {(stale || settings.error || settings.notice || unlisted) && (
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onReload ?? (() => settings.reload({ live: true }))}>
        Recharger les réglages
      </Button>
    )}
  </>;
}
