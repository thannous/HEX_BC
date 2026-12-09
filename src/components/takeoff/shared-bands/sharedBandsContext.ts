"use client";

import { createContext, useContext, useMemo } from "react";

import type { PlanTracesView } from "@/lib/takeoff/plan-traces/api-contracts";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import type { HandMeasure } from "@/lib/takeoff/plan-traces/hand-measures";
import type { PlanTraceSum } from "@/lib/takeoff/plan-traces/values";
import {
  exclusionZones,
  sharedBandExclusion,
  sharedBandSheetKey,
  type SharedBand,
  type SharedBandExclusion,
  type SharedBandExclusionZone,
  type SharedBandHere,
} from "@/lib/takeoff/shared-bands/bands";

/**
 * What the shared bands' scope (SharedBandsScope) shares with its layer on the plan, its bar over the plan, the hand
 * measures' total and « Retenir cette longueur ».
 */

export type SharedBandsMode = "rectangle" | "polygon";

/** The band being drawn: its mode, the corners or vertices laid, and the band it places on this sheet, if any. */
export type SharedBandDrawing = { mode: SharedBandsMode; points: PlanTracePoint[]; placing: string | null };

/** An outline drawn, waiting for the metreur to name the sheets and say which one counts it (or to confirm a placing). */
export type SharedBandDrawn = { outline: PlanTracePoint[]; placing: string | null };

export type SharedBandsNotice = { text: string; tone: "neutral" | "warning"; restore?: SharedBand };

export type SharedBandsContextValue = {
  /** The sheet shown: one page of the exact copy of its plan. */
  sheet: { key: string; planContentSha256: string; page: number };
  /** The name this sheet carries in the bands (given before, or the plan's own). */
  sheetName: string;
  /** Names the metreur gave sheets, offered when naming the other sheet of a band. */
  knownNames: string[];
  bands: readonly SharedBand[];
  here: SharedBandHere[];
  toPlace: SharedBand[];
  /** The outlines this sheet leaves out of its totals. */
  zones: SharedBandExclusionZone[];
  /** The outlines a page of the same copy leaves out. */
  zonesOf: (page: number) => SharedBandExclusionZone[];
  size: PlanPageSize | null;
  setSize: (size: PlanPageSize | null) => void;
  canEdit: boolean;
  drawing: SharedBandDrawing | null;
  drawn: SharedBandDrawn | null;
  hover: PlanTracePoint | null;
  start: (mode: SharedBandsMode, placing?: string | null) => void;
  setMode: (mode: SharedBandsMode) => void;
  act: (point: PlanTracePoint) => void;
  hoverAt: (point: PlanTracePoint | null) => void;
  finish: () => void;
  undoPoint: () => void;
  cancel: () => void;
  /** Saves the outline drawn as a new band; returns the sentence that says why not, or null. */
  declare: (input: { here: string; other: string; countedHere: boolean }) => string | null;
  /** Saves the outline drawn as the other side of a band declared elsewhere. */
  place: () => string | null;
  setCounted: (bandId: string, counted: 0 | 1) => void;
  remove: (bandId: string) => void;
  selectedId: string | null;
  select: (bandId: string | null) => void;
  notice: SharedBandsNotice | null;
  dismissNotice: () => void;
  restore: () => void;
};

export const SharedBandsContext = createContext<SharedBandsContextValue | null>(null);

export function useSharedBands() {
  return useContext(SharedBandsContext);
}

/**
 * The poste's total of its measure on a copy of its plan once the bands of its sheets have left out what another sheet
 * counts: the same sum, less the part of each tracé inside a band of its page that the page does not count, and what was
 * left out (said beside the total and in the note « Retenir » writes). Without bands, the total as the reader gave it.
 */
export function useHandBandExclusion(view: PlanTracesView | null, itemId: string, measure: HandMeasure, total: PlanTraceSum | null) {
  const bands = useSharedBands();
  const zonesOf = bands?.zonesOf;
  return useMemo((): { total: PlanTraceSum | null; excluded: SharedBandExclusion | null } => {
    if (!view || !zonesOf || !total || "refused" in total) return { total, excluded: null };
    const pages = new Map(view.pages.map((page) => [page.page, { zones: zonesOf(page.page), size: page.size }]));
    const excluded = sharedBandExclusion({ measure, pages, traces: view.pages.flatMap((page) => page.traces
      .filter((trace) => trace.itemId === itemId)
      .map((trace) => ({ id: trace.id, page: page.page, kind: trace.kind, points: trace.points,
        value: "refused" in trace.value ? null : trace.value.measure === "length" ? trace.value.metres : trace.value.squareMetres }))) });
    if (!excluded) return { total, excluded: null };
    return { total: { ...total, total: Math.max(0, total.total - excluded.excluded) }, excluded };
  }, [itemId, measure, total, view, zonesOf]);
}

/** The outlines a page of a copy leaves out, read from the bands as they are. */
export const zonesOfPage = (bands: readonly SharedBand[], planContentSha256: string) => (page: number) =>
  exclusionZones(bands, sharedBandSheetKey(planContentSha256, page));
