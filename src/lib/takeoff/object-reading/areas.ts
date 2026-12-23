import type { PlanTraceHandScale } from "@/lib/takeoff/plan-traces/contracts";
import { handScaleDenominator, planTraceView } from "@/lib/takeoff/plan-traces/scale";
import type { ZoneSheet } from "@/lib/takeoff/sheet-zones";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { excludedScaleView } from "@/lib/takeoff/vectors/scale";
import { WHOLE_PAGE, type PageSize, type ReadingArea } from "./grid";

/** What is known of a page's scale, each from its own source. */
export type PageScales = {
  /** The frames retained when the plan was prepared. */
  frames: ZoneSheet | undefined;
  /** The page's own scale, as its drawing was read. */
  read: VectorPageRecord["scale"] | null;
  /** The dimension posed by hand on the plan. */
  hand: PlanTraceHandScale | null;
  /** Confirmed when the plan was prepared. */
  prepared: number | null;
};

/**
 * What of a page is read, and at which scale: the frames retained for the takeoff, each at its own, or the whole page at
 * the surest scale known. Nothing when no scale is known. A sheet of several scales without retained frames is read
 * whole at its main view's: a detail drawn larger is read in larger pictures, and may be masked.
 */
export function readingAreas({ frames, read, hand, prepared }: PageScales, size: PageSize): ReadingArea[] {
  const kept = frames && frames.reading !== "combined" ? frames.zones.filter(({ include }) => include) : [];
  if (frames && kept.length > 0) {
    return kept.map(({ bounds: { x0, y0, x1, y1 }, ratio }) => ({
      box: [x0 / frames.width, y0 / frames.height, x1 / frames.width, y1 / frames.height], denominator: ratio }));
  }
  // What lies outside reviewed frames is no view: the 1:1 it carries is not a scale.
  const mainView = excludedScaleView(read?.zones, 0) ? undefined : read?.zones?.find(({ bounds_pt: bounds }) => bounds === null);
  const known = mainView ?? read;
  const checked = known?.status === "verified" || known?.status === "calibrated" ? known.denominator : null;
  const printed = known?.status === "format" || known?.status === "no_dimension" ? known.denominator : null;
  // Posed in a detail, it is the detail's.
  const inDetail = hand && mainView && planTraceView(read, size, { kind: "length", points: [hand.from, hand.to] }) !== 0;
  const posed = hand && !inDetail ? handScaleDenominator(hand, size) : null;
  const denominator = checked ?? (posed && "denominator" in posed ? posed.denominator : null) ?? prepared ?? printed;
  return denominator ? [{ box: WHOLE_PAGE, denominator }] : [];
}
