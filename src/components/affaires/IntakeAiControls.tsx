"use client";

import { useEffect, useState } from "react";
import { readAffaireIntakeAiOptions } from "@/app/dashboard/affaires/_actions/intake";
import { AiRequestSettings } from "@/components/ai/AiRequestSettings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatUsdCeiling } from "@/lib/ai/access/openai-pricing";
import { AI_REQUEST_CEILINGS_NANO_USD } from "@/lib/ai/request-ceilings";
import { defaultAiRequestSettings, type AiRequestSettingsValue } from "@/lib/ai/request-settings";
import type { IntakeAiChoice, IntakeAiOptions } from "@/lib/affaires/intake-ai-settings";
import { INTAKE_TRANSCRIPTION_MODEL, INTAKE_TRANSCRIPTION_REASONING_EFFORT } from "@/lib/affaires/intake-transcription";

const batchCeiling = (ceiling: string) => `Plafond de ${ceiling} pour tout le lot, facturé sur votre compte OpenAI.`;

export function IntakeAiControls({ projectId, retry = false, driveOnly = false, briefOnly = false, disabled, submitLabel, onSubmit }: {
  projectId: string;
  retry?: boolean;
  driveOnly?: boolean;
  briefOnly?: boolean;
  disabled?: boolean;
  submitLabel: string;
  onSubmit: (choice: IntakeAiChoice) => void;
}) {
  const [selection, setSelection] = useState<AiRequestSettingsValue>();
  const [retryLoad, setRetryLoad] = useState(0);
  const [read, setRead] = useState<{ projectId: string; attempt: number; data: IntakeAiOptions | null }>();
  useEffect(() => {
    let cancelled = false;
    void readAffaireIntakeAiOptions(projectId).then(data => {
      if (!cancelled) setRead({ projectId, attempt: retryLoad, data });
    }, () => {
      if (!cancelled) setRead({ projectId, attempt: retryLoad, data: null });
    });
    return () => { cancelled = true; };
  }, [projectId, retryLoad]);
  const current = read?.projectId === projectId && read.attempt === retryLoad ? read : null;
  const data = current?.data;
  const error = current && !data;
  if (error) return <p role="status">Impossible de lire les réglages IA.{" "}
    <Button type="button" variant="link" onClick={() => setRetryLoad(value => value + 1)}>Réessayer</Button>
  </p>;
  if (!data) return retry ? <p role="status">Chargement des réglages IA…</p>
    : <Button type="button" loading>{submitLabel}</Button>;

  const reviewByRules = driveOnly && retry && !data.decisionsSelected;
  const allowRules = !retry || data.decisionsSelected || reviewByRules;
  const value = selection ?? defaultAiRequestSettings(reviewByRules ? null : data.defaultSource, data.sources);
  const { source, preferences } = value;
  const noPersonalSourceAvailable = !data.sources.chatgpt_plan?.available && !data.sources.personal_api_key?.available;
  const choice: IntakeAiChoice | null = source === "chatgpt_plan" && preferences && data.sources[source]?.available && data.planConnectionId
    ? { source, model: preferences.model, effort: preferences.reasoningEffort, expectedConnectionId: data.planConnectionId }
    : source === "personal_api_key" && preferences && data.sources[source]?.available && data.keyConnectionId
      ? { source, model: preferences.model, effort: preferences.reasoningEffort, expectedConnectionId: data.keyConnectionId }
      : source === null && allowRules && (selection || noPersonalSourceAvailable || data.decisionsSelected || reviewByRules) ? { source: "rules_only" } : null;

  const transcriptionNotice = source && data.sources[source]?.models?.some(
    (model) => model.id === INTAKE_TRANSCRIPTION_MODEL && model.reasoningEfforts.includes(INTAKE_TRANSCRIPTION_REASONING_EFFORT),
  ) ? "Les images et les PDF scannés sont transcrits avec cette source, sur GPT‑6.3 Astra avec un effort élevé."
    : "La transcription des images et des PDF scannés nécessite GPT‑6.3 Astra avec un effort élevé sur cette source.";
  if (!retry) {
    return (
      <>
        <Button type="button" disabled={!choice} loading={disabled}
          onClick={() => { if (choice) onSubmit(choice); }}>{submitLabel}</Button>
        {!briefOnly && choice?.source === "personal_api_key" && <p className="basis-full text-xs text-muted-foreground">
          {transcriptionNotice} {batchCeiling(formatUsdCeiling(AI_REQUEST_CEILINGS_NANO_USD.documentBatch))}
        </p>}
        {!choice && <p role="status" className="text-xs text-muted-foreground">Source IA par défaut indisponible. Vérifiez vos réglages dans Mon profil.</p>}
      </>
    );
  }

  const personalAi = choice && choice.source !== "rules_only";
  return <div className="space-y-2">
    {!(reviewByRules && noPersonalSourceAvailable) && <AiRequestSettings
      sources={data.sources}
      defaultSource={data.defaultSource}
      value={value}
      onChange={setSelection}
      locked={disabled}
      sourcePicker={{ label: "Source de l’IA", rulesOnlyLabel: reviewByRules ? "Règles du dossier" : allowRules ? "Sans source personnelle" : undefined }}
      keyCeiling={{ nanoUsd: AI_REQUEST_CEILINGS_NANO_USD.documentBatch, message: batchCeiling }}
    />}
    {driveOnly && <p className="text-sm">MergeOne relira les fichiers actuels dans Drive et conservera les classements manuels.
      {" "}Les copies de métré et les lignes de chiffrage déjà importées resteront inchangées.</p>}
    {!choice ? <p role="status" className="text-sm text-muted-foreground">Choisissez une source IA disponible ou vérifiez vos réglages dans Mon profil.</p>
      : reviewByRules && !personalAi ? <p className="text-sm text-muted-foreground">Le classement utilise les règles du dossier, sans IA ni nouvelle transcription. Vérifiez la catégorie proposée après la relecture.</p>
      : <p className="text-sm text-muted-foreground">
      {data.decisionsSelected ? "Le classement des pièces utilise l’API Decisions du serveur. " : personalAi ? "Le classement des pièces utilise ces réglages. " : "Le classement s’appuie sur les règles du dossier. "}
      {!driveOnly && (personalAi ? "La préparation du brief par ce lot utilise ces réglages. " : "La préparation du brief se fait sans source personnelle. ")}
      {personalAi && transcriptionNotice}
    </p>}
    <Button type="button" disabled={disabled || !choice} onClick={() => { if (choice) onSubmit(choice); }}>{submitLabel}</Button>
  </div>;
}

export function IntakeAnalysisRetryDialog({ projectId, count, isRelaunch, firstAnalysis = false, driveOnly, onClose, onSubmit }: {
  projectId: string;
  count: number;
  isRelaunch: boolean;
  firstAnalysis?: boolean;
  driveOnly?: boolean;
  onClose: () => void;
  onSubmit: (choice: IntakeAiChoice) => void;
}) {
  const title = isRelaunch ? "Relancer l’analyse" : "Analyser les pièces";
  const action = isRelaunch ? "réanalyser" : "analyser";
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{count === 1 ? `1 pièce à ${action}.` : `${count} pièces à ${action} avec les mêmes réglages.`}</DialogDescription>
      </DialogHeader>
      {firstAnalysis && <p>Les catégories proposées resteront à vérifier avant validation.</p>}
      <IntakeAiControls projectId={projectId} retry={!firstAnalysis || driveOnly} driveOnly={driveOnly} submitLabel={isRelaunch ? "Démarrer la relance" : "Lancer l’analyse"} onSubmit={onSubmit} />
    </DialogContent>
  </Dialog>;
}
