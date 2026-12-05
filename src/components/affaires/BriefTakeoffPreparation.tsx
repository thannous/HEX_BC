"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";

import { confirmAffaireBrief, readAffaireBriefChoices, type ConfirmAffaireBriefInput } from "@/app/dashboard/affaires/_actions/intake";
import { useToast } from "@/components/feedback/toast-provider";
import { LazyTakeoffPreparationPanel } from "@/components/takeoff/LazyTakeoffPreparationPanel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { BRIEF_REVIEW_SECTIONS, type AffaireIntakeBriefDraft, type BriefReviewSection } from "@/lib/affaires/intake";
import { TakeoffActionError } from "@/lib/takeoff/action-result";

export function BriefTakeoffPreparation({
  projectId, profileId, brief, reviewedSections, planSetId, analysisAvailable, pageNavigating, onRegisterSave, onBusyChange, onReviewBrief, onConfirmed,
}: {
  projectId: string;
  profileId?: string | null;
  brief: AffaireIntakeBriefDraft;
  reviewedSections: BriefReviewSection[];
  planSetId: string | null;
  analysisAvailable: boolean;
  pageNavigating: boolean;
  onRegisterSave: (save: (() => Promise<number | null>) | null) => void;
  onBusyChange: (busy: boolean) => void;
  onReviewBrief: () => void;
  onConfirmed: (withAnalysis: boolean) => void;
}) {
  const toast = useToast();
  const canConfirm = Boolean(brief.updatedAt) && reviewedSections.length === BRIEF_REVIEW_SECTIONS.length;
  const submitting = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const savePreparation = useRef<(() => Promise<number | null>) | null>(null);
  const registerSave = useCallback((save: (() => Promise<number | null>) | null) => {
    savePreparation.current = save;
    onRegisterSave(save);
  }, [onRegisterSave]);
  useEffect(() => { onBusyChange(confirming || preparing); }, [confirming, preparing, onBusyChange]);
  const [error, setError] = useState<string | null>(null);
  const { data: choices, error: choicesError, mutate } = useSWR(
    analysisAvailable ? ["brief-takeoff-choices", profileId, projectId, brief.updatedAt] : null,
    async () => {
      const result = await readAffaireBriefChoices({ projectId });
      if ("plans" in result) return result;
      throw new Error(result.message);
    },
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const dossierPlanSetId = choices?.plans[0]?.planSetId ?? planSetId;
  const eligiblePlans = choices?.plans.some(({ state }) => state === "not_analysed" || state === "unverified");
  const missingCount = brief.missingElements.filter((item, index) =>
    !(dossierPlanSetId && item === "Plans manquants" && brief.resolvedPlanGapIndexes?.includes(index))).length;

  async function confirm(fields: Pick<ConfirmAffaireBriefInput, "plans" | "payerNotice" | "framing" | "paymentChoice">) {
    if (!canConfirm || !brief.updatedAt || submitting.current || pageNavigating) return;
    submitting.current = true;
    setConfirming(true);
    setError(null);
    try {
      if (!fields.plans.length) await savePreparation.current?.();
      const result = await confirmAffaireBrief({ projectId, reviewedSections, expectedUpdatedAt: brief.updatedAt, ...fields });
      if (result?.ok === false) {
        const code = "code" in result && typeof result.code === "string" ? result.code : "TAKEOFF_BRIEF_CONFIRMATION";
        const reloadSettings = "reloadSettings" in result && result.reloadSettings ? true : undefined;
        if (code === "TAKEOFF_BRIEF_PLAN_CHANGED") void mutate();
        throw new TakeoffActionError({ status: 409, code, message: result.message, retryable: true, reloadSettings });
      }
      wakeAnalysisProgress();
      toast.success({ title: "Brief confirmé.", ...(result?.takeoff?.message && { description: result.takeoff.message }) });
      onConfirmed(fields.plans.length > 0);
    } finally {
      submitting.current = false;
      setConfirming(false);
    }
  }

  const confirmOnly = () => void confirm({ plans: [], payerNotice: null }).catch((cause) => {
    setError(cause instanceof TakeoffActionError ? cause.message : "Impossible de confirmer le brief. Actualisez le dossier et réessayez.");
  });

  return <div className="space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-card border border-border bg-surface-subtle p-4">
      <div>
        <p className="text-sm font-semibold">Brief à confirmer</p>
        <p className="text-sm text-muted-foreground">{canConfirm
          ? "Vous pouvez confirmer le brief seul ou le confirmer en lançant le métré ci-dessous."
          : "Validez les quatre rubriques du brief avant de lancer le métré."}</p>
        <details className="mt-2 text-sm text-muted-foreground">
          <summary className="cursor-pointer">Points ouverts du brief</summary>
          <p className="mt-1">Hypothèses ouvertes ({brief.assumptions.length}), éléments manquants ({missingCount}), points de vigilance ({brief.vigilancePoints.length}).</p>
          <p>Ces points restent à traiter après confirmation.</p>
        </details>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant={canConfirm ? "ghost" : "outline"} disabled={pageNavigating || confirming || preparing} onClick={onReviewBrief}>
          {canConfirm ? "Retour au brief" : "Revoir le brief"}
        </Button>
        {canConfirm && <Button type="button" variant="outline" loading={confirming && !preparing} disabled={pageNavigating || confirming || preparing} onClick={confirmOnly}>Confirmer le brief seul</Button>}
      </div>
    </div>
    {error && <Alert variant="danger"><AlertDescription>{error}</AlertDescription></Alert>}
    {choicesError && <Alert variant="warning"><AlertDescription>
      Impossible de relire les plans et la mention de paiement.
      <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void mutate()}>Réessayer</Button>
    </AlertDescription></Alert>}
    {analysisAvailable && !choices && !choicesError ? <p role="status" className="text-sm text-muted-foreground">Lecture des plans du dossier…</p>
      : dossierPlanSetId ? <LazyTakeoffPreparationPanel
      key={dossierPlanSetId}
      projectId={projectId}
      planSetId={dossierPlanSetId}
      estimateVersionId={null}
      analysisOnly
      asPage
      disabled={pageNavigating || confirming}
      launchDisabled={!canConfirm || !eligiblePlans || Boolean(choicesError)}
      launchNotice={canConfirm && !choicesError && !eligiblePlans ? "Aucun plan n’est actuellement disponible pour un lancement avec le brief." : null}
      onBusyChange={setPreparing}
      onRegisterSave={registerSave}
      briefConfirmation={{
        plans: choices?.plans,
        notice: choices?.notice ?? null,
        onReload: () => { void mutate(); },
        onLaunch: (preparationRevision, objective, plans, payerNotice, paymentChoice) => confirm({
          plans, payerNotice, paymentChoice,
          framing: { choice: { objective, useSavedPreparation: true }, preparationRevision },
        }),
      }}
    /> : <p className="text-sm text-muted-foreground">Ajoutez des plans au dossier pour préparer le métré.</p>}
  </div>;
}
