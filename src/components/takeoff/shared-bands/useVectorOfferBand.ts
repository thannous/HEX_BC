"use client";

import { useMemo, useSyncExternalStore } from "react";

import { formatHandQuantity } from "@/lib/takeoff/plan-traces/hand-measures";
import {
  EMPTY_SHARED_BANDS, exclusionZones, joinNames, segmentsShareInBands, sharedBandSheetKey, zonesCrossedBySegments,
} from "@/lib/takeoff/shared-bands/bands";
import { readSharedBands, subscribeSharedBands } from "@/lib/takeoff/shared-bands/store";
import type { VectorLengthOffer } from "@/lib/takeoff/vector-length-offer";

import type { VectorRun } from "../item-detail/VectorLengthRetain";

/**
 * « Retenir cette longueur » on a sheet that does not count a shared band its run crosses: the same entry, prefilled with
 * the length less the share of the run inside the band (the run's segments measured on its page), its note saying what
 * was left out. The member still confirms, changes or cancels the entry. A run outside every band, or not placed yet,
 * keeps its length.
 */
export type VectorOfferBand = {
  /** The length to prefill, in the poste's unit, rounded as the offer's. */
  quantity: number;
  /** « 4,20 m exclus : bande commune comptée sur Z1 », for the note. */
  sentence: string;
  /** What the bar over the plan says of it. */
  said: string;
};

export function useVectorOfferBand(projectId: string, planContentSha256: string | null, offer: VectorLengthOffer | null,
  run: VectorRun | null): VectorOfferBand | null {
  const state = useSyncExternalStore(subscribeSharedBands, () => readSharedBands(projectId), () => EMPTY_SHARED_BANDS);
  return useMemo(() => {
    if (!planContentSha256 || !offer || run?.status !== "located") return null;
    const zones = exclusionZones(state.bands, sharedBandSheetKey(planContentSha256, offer.page));
    const share = segmentsShareInBands(run.segments, zones, run.size);
    if (!(share > 0)) return null;
    const left = Math.round(offer.quantity * (1 - share) * 100) / 100;
    const out = Math.round((offer.quantity - left) * 100) / 100;
    // Only the bands the run passes through are named.
    const crossed = zonesCrossedBySegments(run.segments, zones, run.size);
    const sentence = `${formatHandQuantity(out, offer.unit)} exclus : bande commune comptée sur ${joinNames(crossed.map((zone) => zone.countedOn))}`;
    return { quantity: left, sentence,
      said: `Lecture automatique : la longueur proposée passe par la bande. « Retenir cette longueur » ouvrira la saisie à ${formatHandQuantity(left, offer.unit)} (${sentence}).` };
  }, [offer, planContentSha256, run, state.bands]);
}
