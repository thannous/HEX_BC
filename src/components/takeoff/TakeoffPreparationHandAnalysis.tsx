"use client";

import Link from "next/link";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { measurementPages } from "@/lib/takeoff/scope-restrictions";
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
 * plans it does not confirm yet. Only the selected measurement plans belong here, including when their item list is missing.
 */
export function TakeoffPreparationHandAnalysis({ projectId, sources, confirmation, refreshKey = null }: {
  projectId: string; sources: readonly TakeoffPreparationSource[]; confirmation?: PreparationHandConfirmation;
  /** Changes with the saved preparation's revision and confirmation: the plans are read again. */
  refreshKey?: string | null;
}) {
  // The endpoint returns the whole dossier, including plans left for a later group.
  const selected = new Set(sources.filter(source => source.active && source.kind === "plan" && measurementPages(source).length)
    .map(source => source.document_id));
  const { plans } = useHandAnalysisPlans(projectId, selected.size > 0, refreshKey);
  const retained = plans.filter(plan => selected.has(plan.plan_file_id));
  const open = retained.filter(plan => plan.state === "open");
  const unavailable = retained.filter(plan => plan.state === "unavailable");
  const needsList = unavailable.some(plan => plan.reason === HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NO_LIST);
  const toConfirm = confirmation ? unavailable.filter(plan =>
    plan.reason === HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED).length : 0;
  if (!open.length && !toConfirm && !needsList) return null;
  const opened = ({ jobId }: HandAnalysisOpened) => {
    window.location.assign(takeoffReviewHref({ projectId, jobId, versionId: null }));
  };
  return (
    <section className="space-y-2 border-t border-border pt-4 text-sm" aria-labelledby="mesure-a-la-main-titre"
      data-testid="preparation-mesure-a-la-main">
      <h4 id="mesure-a-la-main-titre" className="font-semibold">Mesure à la main</h4>
      <p className="text-muted-foreground">{PREPARATION_HAND_ANALYSIS_NOTE}</p>
      {needsList && (
        <p role="status">
          La mesure à la main nécessite une liste de postes enregistrée et disponible.{" "}
          <Link className="font-semibold underline" href={`/dashboard/affaires/${projectId}?view=takeoff&postes=liste#postes-a-mesurer`}>
            Ouvrir la liste des postes
          </Link>
        </p>
      )}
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
