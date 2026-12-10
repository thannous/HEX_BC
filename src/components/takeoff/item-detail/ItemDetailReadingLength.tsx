"use client";

import { useMemo, useRef } from "react";
import type { HandMeasurePrefill } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import { useColorNetwork } from "@/components/takeoff/item-detail/ColorNetwork";
import { useVectorRun, VectorLengthRetainAction, VectorRunLayer } from "@/components/takeoff/item-detail/VectorLengthRetain";
import { useVectorOfferBand } from "@/components/takeoff/shared-bands/useVectorOfferBand";
import type { ItemAnswerView } from "@/lib/takeoff/item-table";
import { formatHandFigure, handMeasureOf } from "@/lib/takeoff/plan-traces/hand-measures";
import { noteWithBandSentence } from "@/lib/takeoff/shared-bands/bands";
import { vectorLengthNote, vectorLengthOffer, type VectorLengthOffer } from "@/lib/takeoff/vector-length-offer";
import type { ItemDetailPageFrame } from "./ItemDetailPlanPane";

/**
 * The lengths the plan's vector reading offers a poste in « Poste sélectionné »: « Retenir cette longueur » (its one
 * vector length, vector-length-offer.ts) and « Couleur du réseau » (ColorNetwork, where the reading measured none, or
 * to withdraw the pens the plan page keeps). Both
 * open the poste's entry through `retain`; nothing reaches the estimate without the member's confirmation.
 */
export type ReadingLengthInput = {
  /** The answer of the current reading shown, where the poste may retain a length on this plan; null otherwise. */
  answer: ItemAnswerView | null;
  itemId: string; projectId: string; viewer: string; version: number;
  plan: { key: string; planFileId: string | null; contentSha256: string | null } | null;
  line: { expectedUnit: string | null; label: string } | null;
  /** Whether the one-tap action is the panel's primary one (no review action beside it). */
  primary: boolean;
  /** Brings the offer's run into view on the plan. */
  show: (offer: VectorLengthOffer) => void;
  retain: (prefill: HandMeasurePrefill) => void;
};

export function useReadingLength({ answer, itemId, projectId, viewer, version, plan, line, primary, show, retain }: ReadingLengthInput) {
  const planFileId = plan?.planFileId ?? null;
  const vectorOffer = answer && planFileId ? vectorLengthOffer(answer, line?.expectedUnit) : null;
  const { run: vectorRun, recheck: recheckVectorRun } = useVectorRun(vectorOffer && answer && planFileId
    ? { viewer, jobId: answer.jobId, planFileId, offer: vectorOffer, version } : null);
  // What the offer shown is of: the poste, its answer (its reading), the plan and the vector observation.
  const vectorOfferShown = vectorOffer ? `${itemId}|${answer?.answerId ?? ""}|${plan?.key ?? ""}|${vectorOffer.observationId}` : null;
  // A shared band this sheet does not count leaves the part of the run inside it out of the entry it opens.
  const vectorBand = useVectorOfferBand(projectId, plan?.contentSha256 ?? null, vectorOffer, vectorRun);
  const latestVectorOffer = useRef<string | null>(null);
  latestVectorOffer.current = vectorOfferShown;
  const vectorLength = vectorOffer ? <VectorLengthRetainAction offer={vectorOffer} run={vectorRun} primary={primary}
    onShow={() => show(vectorOffer)}
    onRetain={() => {
      show(vectorOffer);
      // The line read again first: one excluded or corrected in the review meanwhile is never prefilled. The offer is the
      // one of the poste, reading and plan shown at the tap: once the member turned to another, the read opens nothing.
      const tapped = vectorOfferShown;
      void recheckVectorRun().then((still) => {
        if (!still || latestVectorOffer.current !== tapped) return;
        const note = vectorLengthNote(vectorOffer, vectorRun?.status === "located" ? vectorRun.label : null);
        retain({ quantity: formatHandFigure(vectorBand?.quantity ?? vectorOffer.quantity), unit: vectorOffer.unit,
          note: vectorBand ? noteWithBandSentence(note, vectorBand.sentence) : note,
          origin: "Longueur du tracé vectoriel de ce plan, surlignée sur le plan." });
      });
    }} /> : null;
  // « Couleur du réseau »: a poste in a metric length whose vector reading measured no length (nothing on the plan named
  // its network): the member says which network a pen draws and sees its length before retaining it. Where the reading
  // measured the poste, the panel shows only while the plan page shown keeps correspondences: a pen a member kept that
  // a later reading took (its line excluded until reviewed) can still be withdrawn.
  const colorJobId = answer && handMeasureOf(line?.expectedUnit) === "length" ? answer.jobId : null;
  const keptOnly = Boolean(answer?.observations.some((seen) => seen.method === "vector_reading"));
  const unit = line?.expectedUnit ?? null, designation = line?.label ?? "";
  const planContentSha256 = plan?.contentSha256 ?? null;
  const colorTarget = useMemo(() => colorJobId && planFileId && unit
    ? { viewer, itemId, projectId, jobId: colorJobId, planFileId, planContentSha256, keptOnly, unit, designation } : null,
  [colorJobId, designation, itemId, keptOnly, planContentSha256, planFileId, projectId, unit, viewer]);
  const colorNetwork = useColorNetwork(colorTarget, retain);
  return {
    vectorLength, vectorBand, colorPanel: colorNetwork.panel,
    layer: (frame: ItemDetailPageFrame) => <>
      {vectorOffer ? <VectorRunLayer frame={frame} page={vectorOffer.page} run={vectorRun} /> : null}
      {colorNetwork.layer(frame)}
    </>,
  };
}
