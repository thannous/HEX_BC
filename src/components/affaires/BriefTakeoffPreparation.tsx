"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";

import { confirmAffaireBrief, readAffaireBriefChoices, type ConfirmAffaireBriefInput } from "@/app/dashboard/affaires/_actions/intake";
import { useToast } from "@/components/feedback/toast-provider";
import { uiString } from "@/components/i18n/ui-copy";
import { LazyTakeoffPreparationPanel } from "@/components/takeoff/LazyTakeoffPreparationPanel";
import { uiTakeoffReason } from "@/components/takeoff/TakeoffReasonText";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { briefLaunchNotice, waitingPiecesNotice, type BriefLaunchHold } from "@/components/affaires/brief-launch-notice";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { BRIEF_REVIEW_SECTIONS, type AffaireIntakeBriefDraft, type BriefReviewSection } from "@/lib/affaires/intake";
import { TakeoffActionError } from "@/lib/takeoff/action-result";
import { takeoffRequestHold } from "@/lib/takeoff/operator-state";

export function BriefTakeoffPreparation({
  projectId, profileId, brief, reviewedSections, planSetId, analysisAvailable, launchHold = null, waitingPieces, pageNavigating, onRegisterSave,
  onBusyChange, onReviewBrief, onOpenDocuments, onConfirmed,
}: {
  projectId: string;
  profileId?: string | null;
  brief: AffaireIntakeBriefDraft;
  reviewedSections: BriefReviewSection[];
  planSetId: string | null;
  analysisAvailable: boolean;
  /** Why the zone opens no launch, when `analysisAvailable` is false. */
  launchHold?: BriefLaunchHold | null;
  /** Names of the dossier's pieces still « En attente de lancement »: the confirmation is refused while one waits. */
  waitingPieces?: readonly string[];
  pageNavigating: boolean;
  onRegisterSave: (save: (() => Promise<number | null>) | null) => void;
  onBusyChange: (busy: boolean) => void;
  onReviewBrief: () => void;
  onOpenDocuments?: () => void;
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
        throw new TakeoffActionError({ status: 409, code, message: uiTakeoffReason(result.message), retryable: true, reloadSettings });
      }
      wakeAnalysisProgress();
      // The reason says why and what to do; the title says once that the takeoff did not start, or waits.
      const takeoff = result?.takeoff;
      const held = takeoff ? takeoffRequestHold(takeoff.state, takeoff.reason) : null;
      // The launch opens its own status. A second success notice covers the plan list on mobile.
      if (!fields.plans.length || held || takeoff?.message) {
        toast.success({ title: held === "waiting" ? uiString("Brief confirmé, métré en attente.") : held ? uiString("Brief confirmé, métré non démarré.") : uiString("Brief confirmé."),
          ...(takeoff?.message && { description: uiTakeoffReason(takeoff.message) }) });
      }
      onConfirmed(fields.plans.length > 0);
    } finally {
      submitting.current = false;
      setConfirming(false);
    }
  }

  const confirmOnly = () => void confirm({ plans: [], payerNotice: null }).catch((cause) => {
    setError(cause instanceof TakeoffActionError ? cause.message : "Impossible de confirmer le brief. Actualisez le dossier et réessayez.");
  });

  const busy = pageNavigating || confirming || preparing;
  const launchable = analysisAvailable && Boolean(eligiblePlans) && !choicesError;
  const linkClass = "h-auto! min-h-11 sm:min-h-0";
  const waiting = waitingPiecesNotice(waitingPieces ?? []);
  return <div className="space-y-6">
    {/* The brief's own state, one quiet band above the preparation: what its confirmation waits for, and its links. */}
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-card border border-border bg-surface px-6 py-4 text-sm text-muted-foreground max-sm:px-4">
      <p className="min-w-0 flex-1 basis-56">{!canConfirm ? "Terminez la revue du brief avant de lancer le métré."
        // Not said as confirmable while the documents hold a piece that refuses it (named just below).
        : waiting ? "Le brief se confirme une fois les pièces du dossier classées ou retirées."
        : launchable ? "Le brief sera confirmé au lancement." : "Le brief peut être confirmé sans lancer le métré."}</p>
      {canConfirm && <Button type="button" variant="link" className={linkClass} loading={confirming && !preparing} disabled={busy} onClick={confirmOnly}>Confirmer le brief sans lancer</Button>}
      <Button type="button" variant="link" className={linkClass} disabled={busy} onClick={onReviewBrief}>{canConfirm ? "Retour au brief" : "Revoir le brief"}</Button>
      <details className="basis-full text-sm">
        <summary className="min-h-11 cursor-pointer py-2 sm:min-h-0 sm:py-0">Contenu du brief</summary>
        <p className="mt-1">Hypothèses ({brief.assumptions.length}), éléments manquants ({missingCount}), points de vigilance ({brief.vigilancePoints.length}).</p>
        <p>À la confirmation, le registre reprend les décisions existantes et les contrôles à effectuer.</p>
      </details>
    </div>
    {waiting && <Alert variant="warning"><AlertDescription>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1 basis-64">{waiting}</p>
        {onOpenDocuments && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onOpenDocuments}>Ouvrir les documents</Button>}
      </div>
    </AlertDescription></Alert>}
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
      itemListOrder
      disabled={pageNavigating || confirming}
      launchDisabled={!canConfirm || !eligiblePlans || Boolean(choicesError)}
      // Said above the preparation's steps, from every step: what holds the launch is no field of theirs.
      launchNotice={!canConfirm || choicesError ? null : briefLaunchNotice({ canConfirm, choicesError: false,
        hold: analysisAvailable ? null : launchHold ?? "unread", unavailable: choices?.unavailable ?? null, plans: choices?.plans })}
      onBusyChange={setPreparing}
      onRegisterSave={registerSave}
      briefConfirmation={{
        reviewedAt: canConfirm ? brief.updatedAt : null,
        // When launch itself is unavailable, keep the draft selection instead of filtering it against an empty offer.
        plans: choices?.unavailable ? undefined : choices?.plans,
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
