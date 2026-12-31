"use client";

import { useEffect, useState } from "react";
import { readAffaireIntakeAiOptions } from "@/app/dashboard/affaires/_actions/intake";
import { intakePersonalChoice } from "./intakePersonalChoice";
import { AiRequestSettings } from "@/components/ai/AiRequestSettings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { aiCeiling, formatAiCeiling } from "@/lib/ai/request-ceilings";
import { defaultAiRequestSettings, type AiRequestSettingsValue } from "@/lib/ai/request-settings";
import type { IntakeAiChoice, IntakeAiOptions } from "@/lib/affaires/intake-ai-settings";
import { INTAKE_TRANSCRIPTION_MODEL, INTAKE_TRANSCRIPTION_REASONING_EFFORT } from "@/lib/affaires/intake-transcription";

const batchCeiling = (ceiling: string) => `Plafond de ${ceiling} pour tout le lot, facturé sur votre compte OpenAI.`;

export function IntakeAiControls({ projectId, retry = false, mailOnly = false, driveOnly = false, briefOnly = false, quiet = false, disabled, submitLabel, onSubmit }: {
  projectId: string;
  retry?: boolean;
  mailOnly?: boolean;
  driveOnly?: boolean;
  briefOnly?: boolean;
  /** Beside a screen's own main action. */
  quiet?: boolean;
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
    : <Button type="button" variant={quiet ? "outline" : "primary"} loading>{submitLabel}</Button>;

  const reviewByRules = (mailOnly || driveOnly) && retry && !data.decisionsSelected;
  const allowRules = !retry || data.decisionsSelected || reviewByRules;
  const value = selection ?? defaultAiRequestSettings(reviewByRules ? null : data.defaultSource, data.sources);
  const { source } = value;
  const noPersonalSourceAvailable = !data.sources.chatgpt_plan?.available && !data.sources.personal_api_key?.available;
  const choice: IntakeAiChoice | null = source === null && allowRules &&
    (selection || noPersonalSourceAvailable || data.decisionsSelected || reviewByRules)
    ? { source: "rules_only" }
    : intakePersonalChoice(data, value);

  const transcriptionNotice = source && data.sources[source]?.models?.some(
    (model) => model.id === INTAKE_TRANSCRIPTION_MODEL && model.reasoningEfforts.includes(INTAKE_TRANSCRIPTION_REASONING_EFFORT),
  ) ? "Images et PDF scannés sont transcrits avec cette source."
    : "Images et PDF scannés non transcrits : il faut GPT‑6.3 Astra, effort élevé.";
  if (!retry) {
    return (
      <>
        <Button type="button" variant={quiet ? "outline" : "primary"} disabled={!choice} loading={disabled}
          onClick={() => { if (choice) onSubmit(choice); }}>{submitLabel}</Button>
        {choice?.source === "personal_api_key" && <p className="basis-full text-xs text-muted-foreground">
          {!briefOnly && transcriptionNotice} {batchCeiling(formatAiCeiling(aiCeiling("documentBatch", data.sources.personal_api_key)))}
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
      sourcePicker={{ label: "Source de l'IA", rulesOnlyLabel: mailOnly && reviewByRules ? "Lecture locale sans IA" : reviewByRules ? "Règles du dossier" : allowRules ? "Sans source personnelle" : undefined }}
      keyCeiling={{ nanoUsd: aiCeiling("documentBatch", data.sources.personal_api_key), message: batchCeiling }}
    />}
    {driveOnly && <p className="text-sm">Les fichiers Drive seront relus. Vos classements, copies de métré et lignes importées restent inchangés.</p>}
    {!choice ? <p role="status" className="text-sm text-muted-foreground">Choisissez une source IA disponible ou vérifiez vos réglages dans Mon profil.</p>
      : mailOnly ? <p className="text-sm text-muted-foreground">
        {data.decisionsSelected ? "Classement par Decisions. " : !personalAi ? "Lecture locale sans IA. " : ""}
        Seul le message est analysé. Le classement manuel est conservé. Actualisez ensuite le brief.
      </p>
      : reviewByRules && !personalAi ? <p className="text-sm text-muted-foreground">Classement par règles, sans IA. Vérifiez la catégorie proposée.</p>
      : <p className="text-sm text-muted-foreground">
      {personalAi && !data.decisionsSelected && !driveOnly ? "Le classement des pièces et la préparation du brief par ce lot utilisent ces réglages. " : <>
        {data.decisionsSelected ? "Classement des pièces par Decisions. " : personalAi ? "Le classement des pièces utilise ces réglages. " : "Le classement s'appuie sur les règles du dossier. "}
        {!driveOnly && (personalAi ? "La préparation du brief par ce lot utilise ces réglages. " : "La préparation du brief se fait sans source personnelle. ")}
      </>}
      {personalAi && transcriptionNotice}
    </p>}
    <Button type="button" disabled={disabled || !choice} onClick={() => { if (choice) onSubmit(choice); }}>{submitLabel}</Button>
  </div>;
}

export function IntakeAnalysisRetryDialog({ projectId, count, isRelaunch, firstAnalysis = false, mailOnly, driveOnly, onClose, onSubmit }: {
  projectId: string;
  count: number;
  isRelaunch: boolean;
  firstAnalysis?: boolean;
  mailOnly?: boolean;
  driveOnly?: boolean;
  onClose: () => void;
  onSubmit: (choice: IntakeAiChoice) => void;
}) {
  const title = isRelaunch ? "Relancer l'analyse" : "Analyser les pièces";
  const action = isRelaunch ? "réanalyser" : "analyser";
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{count === 1 ? `1 pièce à ${action}.` : `${count} pièces à ${action} avec les mêmes réglages.`}</DialogDescription>
      </DialogHeader>
      <IntakeAiControls projectId={projectId} mailOnly={mailOnly} retry={mailOnly || !firstAnalysis || driveOnly} driveOnly={driveOnly} submitLabel={isRelaunch ? "Démarrer la relance" : "Lancer l'analyse"} onSubmit={onSubmit} />
    </DialogContent>
  </Dialog>;
}
