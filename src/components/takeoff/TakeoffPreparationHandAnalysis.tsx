"use client";

import { HandAnalysisOpenControl, useHandAnalysisPlans, type HandAnalysisOpened } from "@/components/takeoff/HandAnalysisOpenControl";
import { Button } from "@/components/ui/button";
import { describeHandAnalysisPages, HAND_ANALYSIS_NO_READING, HAND_ANALYSIS_REFUSALS } from "@/lib/takeoff/hand-analysis-contracts";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";

/** Said above the plans the member may open by hand, apart from « Lancer le métré ». */
export const PREPARATION_HAND_ANALYSIS_NOTE = "Un plan confirmé peut aussi être mesuré à la main, plan par plan, "
  + `sans attendre de lecture. ${HAND_ANALYSIS_NO_READING}`;

/** Said beside « Confirmer sans lancer », for plans the preparation does not confirm yet. */
export function preparationHandConfirmNote(count: number) {
  return `${count > 1 ? `${count} plans ne sont` : "Un plan n’est"} pas encore confirmé${count > 1 ? "s" : ""}. « Confirmer sans `
    + "lancer » vérifie et scelle les plans retenus pour les mesurer à la main, sans lancer le métré. "
    + HAND_ANALYSIS_NO_READING;
}

/** « Confirmer sans lancer »: the panel's confirmation without a subscription, a payment or a launch. */
export type PreparationHandConfirmation = { disabled: boolean; busy: boolean; run: () => Promise<void> };

/**
 * « Mesurer ce plan à la main » in « Préparer le métré », beside « Lancer le métré » and distinct from it: each plan the
 * confirmed preparation names that no analysis has read yet, with its own action, and « Confirmer sans lancer » for the
 * plans it does not confirm yet. Nothing when the hand analysis is not offered to this member or no plan may be opened. A plan opened goes to its review, where its postes are measured.
 */
export function TakeoffPreparationHandAnalysis({ projectId, confirmation, refreshKey = null }: {
  projectId: string; confirmation?: PreparationHandConfirmation;
  /** Changes with the saved preparation's revision and confirmation: the plans are read again. */
  refreshKey?: string | null;
}) {
  const { plans } = useHandAnalysisPlans(projectId, true, refreshKey);
  const open = plans.filter((plan) => plan.state === "open");
  // A plan the preparation does not confirm yet is confirmed here first, without launching anything.
  const toConfirm = confirmation ? plans.filter((plan) => plan.state === "unavailable"
    && plan.reason === HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED).length : 0;
  if (!open.length && !toConfirm) return null;
  const opened = ({ jobId }: HandAnalysisOpened) => {
    window.location.assign(takeoffReviewHref({ projectId, jobId, versionId: null }));
  };
  return (
    <section className="space-y-2 border-t border-border pt-4 text-sm" aria-labelledby="mesure-a-la-main-titre"
      data-testid="preparation-mesure-a-la-main">
      <h4 id="mesure-a-la-main-titre" className="font-semibold">Mesure à la main</h4>
      <p className="text-muted-foreground">{PREPARATION_HAND_ANALYSIS_NOTE}</p>
      {confirmation && toConfirm ? (
        <div className="space-y-1" data-testid="mesure-a-la-main-a-confirmer">
          <p className="text-muted-foreground">{preparationHandConfirmNote(toConfirm)}</p>
          <Button type="button" variant="outline" size="sm" disabled={confirmation.disabled || confirmation.busy}
            onClick={() => void confirmation.run()} data-testid="mesure-a-la-main-confirmer">
            Confirmer sans lancer
          </Button>
        </div>
      ) : null}
      {open.length ? <ul className="space-y-2">
        {open.map((plan) => (
          <li key={plan.plan_file_id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {plan.name} <span className="text-muted-foreground">· {describeHandAnalysisPages(plan.pages, plan.page_count)}</span>
            </span>
            <HandAnalysisOpenControl projectId={projectId} plan={plan} onOpened={opened} />
          </li>
        ))}
      </ul> : null}
    </section>
  );
}
