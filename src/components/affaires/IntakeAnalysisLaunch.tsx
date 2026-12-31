"use client";

import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { useState, useTransition } from "react";
import { ChevronRight } from "lucide-react";
import { launchAffaireIntakeAnalysis, resumeLocalBrief } from "@/app/dashboard/affaires/_actions/intake";
import { useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import type { IntakeAiChoice } from "@/lib/affaires/intake-ai-settings";
import { ClientRequestNotice } from "./ClientRequestNotice";
import { IntakeAiControls } from "./IntakeAiControls";
import { dossierDocumentState } from "@/lib/affaires/document-triage";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";

export function IntakeAnalysisLaunch({ workspace, canManage, onReload, placement = "panel", onOpenBrief, disabled = false }: {
  workspace: AffaireIntakeWorkspace;
  canManage: boolean;
  onReload: () => Promise<unknown>;
  placement?: "panel" | "toolbar" | "classification";
  onOpenBrief?: () => void;
  disabled?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const { text: uiText } = useUiLanguage();
  const waiting = workspace.documents.filter(doc => dossierDocumentState(doc) === "awaiting_launch").length;
  const review = workspace.documents.filter(doc => dossierDocumentState(doc) === "review").length;
  const phase = waiting > 0 ? "classify" : "brief";
  const canLaunch = phase === "classify" ? placement !== "toolbar"
    : placement !== "classification" && workspace.briefPreparationDue;
  const showLaunch = canManage && !workspace.launchRunning && canLaunch;
  const openBrief = workspace.briefDraft && !workspace.briefOutdated && !showLaunch && !workspace.launchRunning ? onOpenBrief : undefined;
  const retry = canManage && workspace.launchRunning && placement !== "classification" ? workspace.briefRetry : undefined;
  const interruption = retry?.reason === "not_started" ? "La préparation du brief n’a pas démarré."
    : retry?.reason === "expired" ? "Le traitement du brief ne répond plus."
    : "Préparation interrompue par une erreur temporaire.";
  const status = retry?.exhausted ? "Le brief a atteint la limite de tentatives. Terminer ne lance aucune nouvelle lecture."
    : retry ? (retry.due
    ? `${interruption} La reprise conserve les réglages et le plafond du lancement.`
    : `${interruption} Actualisez dans quelques instants pour reprendre.`)
    : workspace.launchRunning ? "Analyse en cours…"
    : waiting > 0 ? `${waiting} pièce${waiting > 1 ? "s" : ""} à classer`
    : review > 0 ? `${review} pièce${review > 1 ? "s" : ""} à valider`
    // The button names the brief's own step: only a member without it reads the state here.
    : !showLaunch && (workspace.briefOutdated || workspace.briefPreparationDue) ? (workspace.briefDraft ? "Brief à actualiser" : "Brief à préparer")
    : null;
  const visibleStatus = placement === "panel" || (placement === "toolbar" && workspace.launchRunning) ? status : null;
  const submitLabel = phase === "classify" ? "Classer les pièces"
    : workspace.briefDraft ? "Actualiser le brief" : uiText("Préparer le brief");
  const showActions = Boolean(visibleStatus || showLaunch || openBrief);
  const showLaunchNotices = placement !== "classification";
  if (!showActions && !message && !(showLaunchNotices && (workspace.launchConnectionUnavailable || workspace.launchBudgetNotice))) return null;

  function launch(request: () => Promise<{ message: string | null }>) {
    setMessage("");
    startTransition(async () => {
      try {
        const result = await request();
        wakeAnalysisProgress();
        setMessage(result.message ?? "");
      } catch {
        setMessage("Impossible de lancer l'analyse. Actualisez le dossier et vérifiez votre accès.");
      }
      await onReload();
    });
  }

  return <section aria-label={placement === "classification" ? "Classement des pièces" : "Analyse du dossier"}
    className={placement === "panel" ? "my-4 space-y-2 rounded-card border border-border px-4 py-4 text-sm"
      : "min-w-0 max-w-md space-y-1 text-xs"}>
    {showLaunch && phase === "brief" && <ClientRequestNotice preparing projectId={workspace.projectId} documents={workspace.documents} />}
    {showActions && <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {visibleStatus && <p className="font-medium">{visibleStatus}</p>}
      {retry && !retry.due && <Button type="button" variant="outline" disabled={disabled || pending}
        onClick={() => startTransition(async () => { await onReload(); })}>Actualiser</Button>}
      {retry?.due && <Button type="button" variant="outline" disabled={disabled || pending}
        onClick={() => launch(() => resumeLocalBrief(workspace.projectId, retry.id))}>
        {retry.exhausted ? "Terminer le traitement" : "Reprendre le brief"}
      </Button>}
      {showLaunch && <IntakeAiControls projectId={workspace.projectId} briefOnly={phase === "brief"} quiet={placement !== "panel"}
        disabled={disabled || pending} submitLabel={submitLabel} onSubmit={(choice: IntakeAiChoice) => launch(() => launchAffaireIntakeAnalysis(workspace.projectId, choice, phase))} />}
      {openBrief && <Button type="button" variant="outline" className="text-xs" disabled={disabled || pending} onClick={openBrief}>
        Voir le brief <ChevronRight aria-hidden="true" />
      </Button>}
    </div>}
    {showLaunchNotices && workspace.launchConnectionUnavailable && <p>Analyse interrompue. La connexion IA choisie au lancement n&apos;est plus disponible.</p>}
    {showLaunchNotices && workspace.launchBudgetNotice && <p role="status">{workspace.launchBudgetNotice}</p>}
    {message && <p role="status">{message}</p>}
  </section>;
}
