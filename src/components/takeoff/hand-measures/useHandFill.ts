"use client";

import { useCallback, useState } from "react";

import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import type { PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { fillTap, type FillSurface, type FillTap, type FillZone } from "@/lib/takeoff/plan-traces/hand-fill";
import { HAND_MEASURE_SENTENCES as SAY } from "@/lib/takeoff/plan-traces/hand-measures";

/**
 * What « Remplir une zone » shows before it is taken: the zone the drawing closes round the last tap, found by the pure
 * engine (drawn-surface.ts) on the page's printed strokes as they were read for every selection tool (the index's own
 * `strokes`: the page is not read twice). The rules of a tap are hand-fill.ts's (fillTap); this holds the zone shown.
 *
 * The engine is asked on a tap only (`tap`), never while the pointer moves: it is synchronous and takes up to about
 * 50 ms on a dense page, two to three times more on a tablet.
 */

/** The clock a zone's age is read on (hand-fill.ts, FILL_TAKE_DELAY_MS): an object, for a test to set the time. */
export const fillClock = { now: () => performance.now() };

/** Two outlines alike within the rounding of a command (9 decimals): the zone a command wrote is found in what is shown. */
const sameOutline = (left: readonly PlanTracePoint[], right: readonly PlanTracePoint[]) => left.length === right.length
  && left.every((point, index) => Math.abs(point.x - right[index]!.x) < 1e-9 && Math.abs(point.y - right[index]!.y) < 1e-9);

export function useHandFill({ strokes, size, page, active, surfaces }: {
  /** The printed strokes of the page shown, once read; null before, and on a page without any. */
  strokes: DrawnStrokes | null;
  size: PlanPageSize | null;
  page: number;
  active: boolean;
  /** The surfaces the poste already has on the page: a zone among them is not shown again. */
  surfaces: readonly FillSurface[];
}) {
  // A zone belongs to its tool, its page and the strokes it was found on: kept with them and read through them, so a
  // zone of another page or of strokes read anew is never shown, and none outlives its tool.
  // `since`: when the zone was shown, for a double click not to take it unread.
  const [held, setHeld] = useState<{ strokes: DrawnStrokes | null; page: number; zone: FillZone | null; since: number }>(
    { strokes: null, page, zone: null, since: 0 });
  if (!active && held.zone) setHeld({ ...held, zone: null });
  const shown = active && held.strokes === strokes && held.page === page ? held.zone : null;

  /** A tap of the tool at a point of the page (normalised): what it does, the zone shown changed with it. */
  const tap = useCallback((point: PlanTracePoint): FillTap => {
    if (!strokes || !size) return { kind: "refused", sentence: SAY.readingStrokes };
    const outcome = fillTap({ point, size, strokes, shown, shownForMs: fillClock.now() - held.since, surfaces });
    // A zone found takes the place of any other, shown from now (the engine's own time is not time to read it); a
    // refusal or a zone already measured leaves nothing selected.
    if (outcome.kind !== "take" && outcome.kind !== "kept") {
      setHeld({ strokes, page, zone: outcome.kind === "found" ? outcome.zone : null, since: fillClock.now() });
    }
    return outcome;
  }, [held.since, page, shown, size, strokes, surfaces]);

  const clear = useCallback(() => setHeld((current) => (current.zone ? { ...current, zone: null } : current)), []);

  /** Lets go of the zone a command wrote, found by value: a zone chosen since stays shown. */
  const letGo = useCallback((taken: readonly PlanTracePoint[]) => {
    setHeld((current) => (current.zone && sameOutline(current.zone.points, taken) ? { ...current, zone: null } : current));
  }, []);

  return { shown, tap, clear, letGo };
}
