"use client";

import { HandAnalysisOpenControl, type HandAnalysisOpened } from "@/components/takeoff/HandAnalysisOpenControl";
import type { HandAnalysisPlan } from "@/lib/takeoff/hand-analysis-contracts";

/** What a plan opened by hand brings, said beside the action on a plan no reading answered. */
export const ITEM_DETAIL_HAND_ANALYSIS_NOTE = "Sans lecture automatique, ouvrez ce plan à la mesure à la main : "
  + "repères, tracés, « Retenir », revue et envoi au devis y deviennent possibles pour chaque poste.";

/**
 * « Mesurer ce plan à la main » in the evidence of a poste shown on the dossier's copy of a plan no reading answered: the
 * action when the member may open it, else why not (the plan to confirm in « Paramètres du métré », a reading running…).
 * Nothing when the hand analysis is not offered to this member, or when the plan already has an analysis.
 */
export function ItemDetailHandAnalysis({ projectId, plan, onOpened }: {
  projectId: string;
  plan: HandAnalysisPlan | null;
  onOpened: (opened: HandAnalysisOpened) => void;
}) {
  if (!plan || plan.state === "analysed") return null;
  if (plan.state === "unavailable") {
    return plan.reason ? <p className="text-xs text-muted-foreground" data-testid="mesure-a-la-main-indisponible">{plan.reason}</p> : null;
  }
  return (
    <div className="flex flex-col gap-2" data-testid="mesure-a-la-main">
      <p className="text-sm text-muted-foreground">{ITEM_DETAIL_HAND_ANALYSIS_NOTE}</p>
      <HandAnalysisOpenControl projectId={projectId} plan={plan} onOpened={onOpened} />
    </div>
  );
}
