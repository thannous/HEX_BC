"use client";

import { MapPinPlus } from "lucide-react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { HandMeasuresStart } from "@/components/takeoff/hand-measures/HandMeasuresStart";
import { useHandMeasures } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { handRetainState } from "@/components/takeoff/hand-measures/handRetainState";
import { NO_MEASURE_SENTENCE } from "@/components/takeoff/item-detail/ItemDetailEvidencePane";
import { Button } from "@/components/ui/button";
import { workspaceContent } from "@/components/workspace";
import { entryMismatchSentence, formatHandQuantity, HAND_MEASURE_SENTENCES as SAY } from "@/lib/takeoff/plan-traces/hand-measures";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";
import { cn } from "@/lib/utils";

/**
 * How to measure a poste its plan gives no measure of, nothing retained, at the top of the poste's window, in the detail from
 * the métré table as in the review of an analysis: for a length poste, the two hand gestures and, once tracés of the
 * poste lie on this plan, their total and « Retenir » (the measures' panel's own rule, handRetainState); for a count
 * poste, « Ajouter un repère ». Every gesture is a labelled button; the plan's tools and their keys only go faster. Each
 * part shows only where its tool may be used by this member (its scope says so), and the hand part gives way while the
 * measures' panel, which says the same, is open.
 */

const touch = "pointer-coarse:h-11";

export function PosteMeasureOnPlan({ unit, className }: { unit: string | null | undefined; className?: string }) {
  return (
    <>
      <HandMeasuresStart className={className} besidePanel><HandRetainShortcut /></HandMeasuresStart>
      {isTakeoffCountUnit(unit) ? <CountOnPlanStart className={className} /> : null}
    </>
  );
}

/**
 * What the poste's window says of a plan that gives no measure to retain: where it offers to measure or count the poste
 * on the plan, that way first, then the justified entry; elsewhere, to read the plan again or enter a justified quantity.
 */
export function PosteNoMeasureSentence({ unit }: { unit: string | null | undefined }) {
  const hand = useHandMeasures();
  const marks = useCountMarks();
  const measuring = hand?.status === "ready" && hand.canEdit;
  const counting = isTakeoffCountUnit(unit) && marks?.status === "ready" && marks.canEdit;
  return (
    <p>{measuring ? "Ce plan ne donne pas de mesure à retenir : mesurez-la à la main sur le plan ou renseignez une saisie justifiée."
      : counting ? "Ce plan ne donne pas de mesure à retenir : comptez les éléments sur le plan ou renseignez une saisie justifiée."
        : NO_MEASURE_SENTENCE}</p>
  );
}

/** The poste's tracés on this plan, once there are some: their total and the one next step, or why it cannot be taken. */
function HandRetainShortcut() {
  const hand = useHandMeasures();
  if (!hand?.total || !hand.view?.pages.some((page) => page.traces.some((trace) => trace.itemId === hand.itemId))) return null;
  // Tracés of the poste, none with a value (their page has no usable scale): what the total says, as in the panel.
  const refused = hand.total && "refused" in hand.total ? hand.total.refused : null;
  const state = handRetainState(hand);
  const said = refused ?? (state.kind === "unit" || state.kind === "blocked" ? state.sentence : null);
  return (
    <div className="flex flex-col items-start gap-2" data-testid="poste-mesures-retenir">
      <h4 className={workspaceContent.sectionTitle}>Tracés de ce poste sur ce plan</h4>
      {said ? <p className="text-sm text-foreground-secondary">{said}</p> : null}
      {state.kind === "offer" ? <RetainOffer state={state} /> : null}
    </div>
  );
}

function RetainOffer({ state }: { state: Extract<ReturnType<typeof handRetainState>, { kind: "offer" }> }) {
  const { entry, agrees, shown } = state;
  return (
    <>
      <p className="text-sm">Total : <span className="typo-data">{shown}</span></p>
      {entry && agrees ? <p className="text-sm text-success">{SAY.entryMatches}</p> : null}
      {entry && !agrees ? <p role="status" className="text-sm text-warning">
        {entryMismatchSentence(formatHandQuantity(entry.quantity, entry.unit), shown)}</p> : null}
      {state.affaireEntry ? <p className="text-xs text-foreground-secondary">{SAY.affaireEntry}</p> : null}
      {state.refusal ? <p className="text-sm text-foreground-secondary">{state.refusal}</p>
        : entry && agrees ? null : (
          // Outlined: the screen keeps its one ink button (the review's send, the detail's acceptance).
          <Button size="sm" variant="outline" className={touch} disabled={state.settling} onClick={state.open}>
            {entry ? `Remplacer la saisie par ${shown}` : `Retenir ${shown}`}
          </Button>
        )}
    </>
  );
}

/** « Compter sur le plan »: a mark per element, placed by a touch; offered where the marks of the poste may be edited. */
function CountOnPlanStart({ className }: { className?: string }) {
  const marks = useCountMarks();
  if (!marks || marks.status !== "ready" || !marks.canEdit) return null;
  const adding = marks.mode.kind === "add";
  return (
    <section className={cn(workspaceContent.section, className)} aria-label="Compter sur le plan" data-testid="poste-compter-depart">
      <h3 className={workspaceContent.sectionTitle}>Compter sur le plan</h3>
      <div className="flex flex-col items-start gap-1">
        <Button size="sm" variant="outline" className={touch} aria-pressed={adding} aria-keyshortcuts="N"
          disabled={Boolean(marks.pointingBlocked) || !marks.planFrame}
          onClick={() => (adding ? marks.cancelMode() : marks.startAdd())}>
          <MapPinPlus aria-hidden="true" />Ajouter un repère
        </Button>
        <p className="text-xs text-foreground-secondary">
          {marks.pointingBlocked ?? "Touchez le plan à chaque élément à compter ; chaque repère compte une unité."}
        </p>
      </div>
    </section>
  );
}
