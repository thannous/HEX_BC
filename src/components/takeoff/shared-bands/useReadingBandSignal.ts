"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { vectorReading, type VectorPlaces } from "@/components/takeoff/item-detail/ItemDetailPlanAim";
import type { ItemDetailObservation } from "@/lib/takeoff/item-detail";
import { vectorGeometrySegments } from "@/lib/takeoff/plan-bring";
import { formatHandQuantity } from "@/lib/takeoff/plan-traces/hand-measures";
import {
  EMPTY_SHARED_BANDS,
  exclusionZones,
  joinNames,
  segmentsShareInBands,
  sharedBandSheetKey,
  zonesCrossedBySegments,
  type SharedBand,
} from "@/lib/takeoff/shared-bands/bands";
import { readSharedBands, subscribeSharedBands } from "@/lib/takeoff/shared-bands/store";
import { toUnitToken } from "@/lib/takeoff/units";
import { plural } from "@/lib/text/plural";

/**
 * What the automatic reading of a poste measured inside a shared band its sheet does not count: each length of the
 * poste's answer on the plan (its vector runs), placed on its page, cut by the bands of that page. Only said, never
 * recalculated: the reading's quantity stays what it is, and the member checks it or measures by hand. « Retenir cette
 * longueur », when offered, opens its entry on the length out of the band itself (useVectorOfferBand).
 */

const LENGTH_UNITS = new Set(["m", "ml"]);

type Run = { observationId: string; vectorItemId: string; page: number; metres: number };

/** The answer's vector lengths in metres, each on its page. */
export function readingRuns(observations: readonly ItemDetailObservation[]): Run[] {
  return observations.flatMap((observation) => {
    const vectorItemId = observation.vectorItemId ?? (observation.method === "vector_reading" ? observation.takeoffItemId : null);
    if (observation.method !== "vector_reading" || observation.page === null || !vectorItemId
      || !LENGTH_UNITS.has(toUnitToken(observation.unit)) || !(observation.quantity > 0)) return [];
    return [{ observationId: observation.observationId, vectorItemId, page: observation.page, metres: observation.quantity }];
  });
}

/** How many of the runs cross a band of their page that the sheet does not count, and their metres inside. */
export function readingInBands(runs: readonly Run[], places: VectorPlaces, planFileId: string, bands: readonly SharedBand[],
  planContentSha256: string) {
  let count = 0, metres = 0;
  const countedOn: string[] = [];
  for (const run of runs) {
    const zones = exclusionZones(bands, sharedBandSheetKey(planContentSha256, run.page));
    if (!zones.length) continue;
    const place = places.find((entry) => entry.plan_file_id === planFileId && entry.source_page === run.page);
    const item = place?.located.find((entry) => entry.takeoff_item_id.toLowerCase() === run.vectorItemId.toLowerCase());
    const segments = place && item ? vectorGeometrySegments(item.geometry, place.reading) : null;
    if (!place || !segments) continue;
    const share = segmentsShareInBands(segments, zones, { width: place.reading.size_pt[0], height: place.reading.size_pt[1] });
    if (!(share > 0)) continue;
    count += 1;
    metres += run.metres * share;
    countedOn.push(...zonesCrossedBySegments(segments, zones, { width: place.reading.size_pt[0], height: place.reading.size_pt[1] })
      .map((zone) => zone.countedOn));
  }
  return count ? { count, metres, countedOn: [...new Set(countedOn)] } : null;
}

export const readingInBandsSentence = (found: { count: number; metres: number; countedOn: readonly string[] }) =>
  `Lecture automatique : ${plural(found.count, "longueur du poste passe", "longueurs du poste passent")} par la bande commune comptée sur `
  + `${joinNames(found.countedOn)} (${formatHandQuantity(found.metres, "m")} dedans). Sa quantité n’est pas recalculée : vérifiez-la ou mesurez à la main.`;

export function useReadingBandSignal(input: { projectId: string; planContentSha256: string | null; viewer: string; jobId: string | null;
  planFileId: string | null; observations: readonly ItemDetailObservation[] | null; skip: boolean }): string | null {
  const { projectId, planContentSha256, viewer, jobId, planFileId, observations, skip } = input;
  const state = useSyncExternalStore(subscribeSharedBands, () => readSharedBands(projectId), () => EMPTY_SHARED_BANDS);
  const runs = useMemo(() => {
    if (skip || !planContentSha256 || !observations) return [];
    // Only the runs on a page that leaves a band out: without one, the reading is not even read.
    return readingRuns(observations).filter((run) => exclusionZones(state.bands, sharedBandSheetKey(planContentSha256, run.page)).length > 0);
  }, [observations, planContentSha256, skip, state.bands]);
  const key = jobId && planFileId && planContentSha256 && runs.length ? `${jobId}|${planFileId}|${runs.map((run) => run.observationId).join(",")}` : null;
  const [read, setRead] = useState<{ key: string; places: VectorPlaces | null } | null>(null);
  useEffect(() => {
    if (!key || !jobId) return;
    let live = true;
    void vectorReading(viewer, jobId).then((places) => { if (live) setRead({ key, places }); });
    return () => { live = false; };
  }, [jobId, key, viewer]);
  return useMemo(() => {
    if (!key || read?.key !== key || !read.places || !planFileId || !planContentSha256) return null;
    const found = readingInBands(runs, read.places, planFileId, state.bands, planContentSha256);
    return found ? readingInBandsSentence(found) : null;
  }, [key, planContentSha256, planFileId, read, runs, state.bands]);
}
