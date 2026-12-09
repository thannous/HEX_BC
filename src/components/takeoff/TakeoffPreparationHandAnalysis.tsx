"use client";

import { HandAnalysisOpenControl, useHandAnalysisPlans, type HandAnalysisOpened } from "@/components/takeoff/HandAnalysisOpenControl";
import { describeHandAnalysisPages, HAND_ANALYSIS_NO_READING } from "@/lib/takeoff/hand-analysis-contracts";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";

/** Said above the plans the member may open by hand, apart from « Lancer le métré ». */
export const PREPARATION_HAND_ANALYSIS_NOTE = "Un plan confirmé peut aussi être mesuré à la main, plan par plan, "
  + `sans attendre de lecture. ${HAND_ANALYSIS_NO_READING}`;

/**
 * « Mesurer ce plan à la main » in « Préparer le métré », beside « Lancer le métré » and distinct from it: each plan the
 * confirmed preparation names that no analysis has read yet, with its own action. Nothing when the hand analysis is not
 * offered to this member or no plan may be opened. A plan opened goes to its review, where its postes are measured.
 */
export function TakeoffPreparationHandAnalysis({ projectId }: { projectId: string }) {
  const { plans } = useHandAnalysisPlans(projectId);
  const open = plans.filter((plan) => plan.state === "open");
  if (!open.length) return null;
  const opened = ({ jobId }: HandAnalysisOpened) => {
    window.location.assign(takeoffReviewHref({ projectId, jobId, versionId: null }));
  };
  return (
    <section className="space-y-2 border-t border-border pt-4 text-sm" aria-labelledby="mesure-a-la-main-titre"
      data-testid="preparation-mesure-a-la-main">
      <h4 id="mesure-a-la-main-titre" className="font-semibold">Mesure à la main</h4>
      <p className="text-muted-foreground">{PREPARATION_HAND_ANALYSIS_NOTE}</p>
      <ul className="space-y-2">
        {open.map((plan) => (
          <li key={plan.plan_file_id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {plan.name} <span className="text-muted-foreground">· {describeHandAnalysisPages(plan.pages, plan.page_count)}</span>
            </span>
            <HandAnalysisOpenControl projectId={projectId} plan={plan} onOpened={opened} />
          </li>
        ))}
      </ul>
    </section>
  );
}
