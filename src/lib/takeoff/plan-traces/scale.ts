import type { PlanTraceHandScale, PlanTraceMeasureShape } from "@/lib/takeoff/plan-traces/contracts";
import { toPagePoint, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { entersViewAside, pipeTraceScaleUsable } from "@/lib/takeoff/pipe-trace-scale";
import { activeCalibrationChecks, calibrationPerimeter, surfaceScaleUsable } from "@/lib/takeoff/vectors/calibration-check";
import { MM_PER_POINT, pointScaleZone, pointsToGeometryMetres, segmentEntersBox, segmentScaleZone, type Box } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { excludedScaleView, formatDenominator, isContradictedScale, printedScales, toLengthMetres } from "@/lib/takeoff/vectors/scale";

/**
 * Which scale a hand measure may use, and why not (TI-662's rules, applied to a tracé). The verdict on a page's reading
 * is the review's own: pipeTraceScaleUsable for a length (verified or calibrated; on a page of several scales, wholly
 * inside one verified view or one checked zone; never across a contradicted check), surfaceScaleUsable for a surface
 * (any page scale but an unverified one; never over a contradicted check). This module only feeds them a tracé —
 * its edges in page metres at the view's denominator, the view it starts in — and, when they say no, finds which of
 * their conditions failed to say it in a sentence a person can act on.
 *
 * Adapted, and why:
 * - surfaceScaleUsable knows no zoned page (its denominator is null there): a surface on a zoned page is asked of
 *   pipeTraceScaleUsable with its outline's edges, which holds it wholly inside one verified view;
 * - surfaceScaleUsable does not look at a calibration's several scales (a read room has none to cross): on such a page a
 *   surface drawn by hand must also lie in a checked zone, as a length must;
 * - a hand scale is this lot's own: it serves only where the page has no usable scale for the tracé, and never across
 *   the views of a page known to carry several scales.
 */

type PageScale = VectorPageRecord["scale"];
type Segment = [number, number, number, number];

export type PlanTraceScaleProvenance =
  | { kind: "page"; status: "verified" | "calibrated" | "format" }
  | { kind: "zone"; title: string }
  | { kind: "hand" };

export const PLAN_TRACE_SCALE_REFUSALS = {
  no_reading: "Ce plan n’a pas d’échelle lue : posez l’échelle à la main sur une cote connue.",
  no_scale: "Aucune échelle lue sur cette page : posez l’échelle à la main sur une cote connue.",
  unverified: "Échelle non vérifiée : posez-la sur une cote connue.",
  dimension_mismatch: "Une cote contredit l’échelle du cartouche : posez l’échelle à la main sur une cote connue.",
  view_scale_differs: "Le plan est dessiné à une autre échelle que celle du cartouche : posez l’échelle à la main sur une cote connue.",
  format_only: "L’échelle du cartouche n’est contrôlée par aucune cote : posez-la sur une cote connue avant de mesurer une longueur.",
  ambiguous_scale: "Cette page porte plusieurs échelles sans cadre de détail reconnu : calibrez la zone de ce tracé sur une cote connue.",
  crosses_zones: "Ce tracé traverse deux zones d’échelles différentes : mesurez chaque portion dans sa zone.",
  zone_unverified: "Cette zone n’a pas d’échelle vérifiée par une cote : posez l’échelle à la main sur une cote de cette zone.",
  excluded_view: "Cette zone est hors du métré. Vérifiez les cadres retenus pour cette page.",
  other_view: "Cette vue est dessinée à une autre échelle que le plan : donnez-lui un cadre et une échelle avant de la mesurer.",
  page_contradicted: "Une cote contrôlée contredit l’échelle de cette page : corrigez la calibration avant de mesurer.",
  contradicted_here: "Une cote contrôlée contredit l’échelle à l’endroit de ce tracé : corrigez la calibration avant de mesurer ici.",
  outside_checked_zone: "Cette page porte plusieurs échelles : tracez entièrement dans une zone dont une cote a été contrôlée.",
  hand_several_scales: "Cette page porte plusieurs échelles : une échelle posée à la main ne vaut pas pour toute la feuille. Calibrez la zone de ce tracé sur une cote connue.",
  hand_other_zone: "L’échelle posée à la main l’a été dans une autre zone que ce tracé : posez-en une sur une cote de sa zone.",
  hand_too_short: "Pointez deux extrémités plus éloignées : la cote posée doit mesurer au moins 1 cm sur la feuille.",
  hand_implausible: "L’échelle obtenue n’est pas plausible : vérifiez la longueur saisie et son unité.",
  unusable: "Échelle non utilisable à cet endroit : posez-la sur une cote connue.",
} as const;
export type PlanTraceScaleRefusal = keyof typeof PLAN_TRACE_SCALE_REFUSALS;

export type PlanTraceScale =
  | { usable: true; denominator: number; provenance: PlanTraceScaleProvenance }
  | { usable: false; reason: PlanTraceScaleRefusal; sentence: string };

const refuse = (reason: PlanTraceScaleRefusal): PlanTraceScale => ({ usable: false, reason, sentence: PLAN_TRACE_SCALE_REFUSALS[reason] });

/** A dimension shorter than this on paper (1 cm) is pointed too imprecisely to give a scale. */
export const HAND_SCALE_MIN_SPAN_PT = 10 / MM_PER_POINT;
/** Drawing scales run from 1/1 (a detail) to 1/5000 (a site plan); outside, the length or its unit was mistyped. */
const HAND_SCALE_DENOMINATORS = { min: 0.5, max: 10_000 } as const;

/** The denominator a hand scale gives: the real length of its dimension over its length on paper. */
export function handScaleDenominator(hand: PlanTraceHandScale, size: PlanPageSize):
  { denominator: number } | { reason: "hand_too_short" | "hand_implausible"; sentence: string } {
  const [from, to] = [toPagePoint(hand.from, size), toPagePoint(hand.to, size)];
  const spanPt = Math.hypot(to.x - from.x, to.y - from.y);
  if (!(spanPt >= HAND_SCALE_MIN_SPAN_PT)) return { reason: "hand_too_short", sentence: PLAN_TRACE_SCALE_REFUSALS.hand_too_short };
  const denominator = (toLengthMetres(hand.length, hand.unit) * 1000) / (spanPt * MM_PER_POINT);
  if (!(denominator >= HAND_SCALE_DENOMINATORS.min && denominator <= HAND_SCALE_DENOMINATORS.max)) {
    return { reason: "hand_implausible", sentence: PLAN_TRACE_SCALE_REFUSALS.hand_implausible };
  }
  return { denominator };
}

/**
 * Where a scale given as a ratio is posed on a page: its horizontal middle axis, from a quarter to three quarters of its
 * width (half the sheet, far above HAND_SCALE_MIN_SPAN_PT on any drawing), in page fractions, as a dimension pointed by
 * hand would be. Exact in binary and at the 9 decimals every command rounds to.
 */
export const HAND_SCALE_RATIO_AXIS = { from: { x: 0.25, y: 0.5 }, to: { x: 0.75, y: 0.5 } } as const;

/**
 * A ratio (1/denominator) as a hand scale of a page, stored as one posed by hand is: the page's middle axis
 * (HAND_SCALE_RATIO_AXIS) and the real length, in metres, that span measures at that ratio
 * (span_pt × MM_PER_POINT × denominator / 1000), unrounded (the contract takes any positive length up to 100 km with at
 * most 30 decimals; a float has 17 digits). Every value of the page is then derived from it as from a dimension pointed
 * (handScaleDenominator), by the server as by the screen: the denominator comes back within a float's rounding, which
 * its ratio's words absorb (planTraceRatio). Null where no hand scale could carry it: a page too narrow for the span,
 * or a ratio outside the plausible drawing scales.
 */
export function handScaleForDenominator(denominator: number, size: PlanPageSize): PlanTraceHandScale | null {
  if (!(Number.isFinite(denominator) && denominator > 0) || !(size.width > 0 && size.height > 0)) return null;
  const { from, to } = HAND_SCALE_RATIO_AXIS;
  const length = ((to.x - from.x) * size.width * MM_PER_POINT * denominator) / 1000;
  const hand = { from: { ...from }, to: { ...to }, length, unit: "m" as const };
  if (!(length > 0 && length <= 100_000) || !("denominator" in handScaleDenominator(hand, size))) return null;
  return hand;
}

/** A ratio this close to a whole number (relatively) is that number: a float's rounding, never a scale's decimal. */
const WHOLE_RATIO_TOLERANCE = 1e-9;

/**
 * A scale's ratio as the member reads it: « 1/50 », « 1/52,3 » (one decimal, a comma). A denominator a float's rounding
 * away from a whole number (49.99999999999999, a ratio carried by a length and a span) reads as that number.
 */
export function planTraceRatio(denominator: number) {
  const whole = Math.round(denominator);
  const shown = Math.abs(denominator - whole) <= WHOLE_RATIO_TOLERANCE * denominator ? whole : denominator;
  return `1/${formatDenominator(shown).replace(".", ",")}`;
}

/**
 * The title block's ratio offered as the page's hand scale, in one gesture, where the reading left it unchecked: its
 * denominator, its words and the hand scale that carries it (handScaleForDenominator); null where it must not be offered.
 * Never on a page known to carry several scales (zoned, ambiguous: one ratio is not the sheet's), nor where a dimension
 * or its own view contradicts it (dimension_mismatch, view_scale_differs), nor on a calibrated page at all: its calibration is the page's scale, checked
 * or to be corrected, and a ratio posed for the whole sheet would override it outside its checked zones (a calibration
 * whose several scales are not said, at another denominator, included). Nor without a cartouche ratio. Whether the
 * page needs a scale at all is the caller's (handScaleOffer « none »).
 */
export function cartoucheHandScale(scale: PageScale | null, size: PlanPageSize): RatioHandScale | null {
  const denominator = scale?.cartouche?.denominator;
  if (!scale || !denominator || severalScales(scale) || isContradictedScale(scale.reason) || scale.calibration) return null;
  return ratioHandScale(denominator, size);
}

/** A printed ratio, its words and the hand scale that carries it on the page's physical size. */
export type RatioHandScale = { denominator: number; ratio: string; hand: PlanTraceHandScale };

function ratioHandScale(denominator: number, size: PlanPageSize): RatioHandScale | null {
  const hand = handScaleForDenominator(denominator, size);
  return hand ? { denominator, ratio: planTraceRatio(denominator), hand } : null;
}

/**
 * The same offer on a page no automatic reading gave a scale to (its reading failed, or was never asked): the ratios its
 * printed text names (#1189). Several (a detail view beside the plan) are all given, none chosen for the member.
 */
export function printedHandScales(texts: readonly VectorText[], size: PlanPageSize): RatioHandScale[] {
  return printedScales(texts).flatMap((denominator) => ratioHandScale(denominator, size) ?? []);
}

/** The frames of a zoned page's detail views, in page points; the main view (zone 0) is outside all of them. */
const detailFrames = (scale: PageScale): Box[] => (scale.zones ?? []).flatMap((zone) => (zone.bounds_pt ? [zone.bounds_pt] : []));

/** The tracé's edges in page points (a surface's closing edge included). */
function edgesInPoints(shape: PlanTraceMeasureShape, size: PlanPageSize): Segment[] {
  const page = shape.points.map((point) => toPagePoint(point, size));
  const closed = shape.kind === "surface";
  const edges: Segment[] = [];
  for (let index = 1; index < page.length + (closed ? 1 : 0); index += 1) {
    const a = page[index - 1], b = page[index % page.length];
    edges.push([a.x, a.y, b.x, b.y]);
  }
  return edges;
}

/** Edges in page metres at a denominator, on the grid of persisted vector geometry (what pipeTraceScaleUsable compares). */
const inMetres = (edges: readonly Segment[], denominator: number) =>
  edges.map((edge) => edge.map((value) => pointsToGeometryMetres(value, denominator)) as Segment);

/** The one zone all edges lie in, or -1 when they cross a frame. */
function zoneOfEdges(frames: readonly Box[], edges: readonly Segment[]) {
  const zones = new Set(edges.map(([x0, y0, x1, y1]) => segmentScaleZone(frames, { x0, y0, x1, y1 })));
  return zones.size === 1 ? [...zones][0] : -1;
}

/** The view a manual dimension or a whole trace belongs to. A crossing never has a single target. */
export function planTraceView(scale: PageScale | null, size: PlanPageSize, shape: PlanTraceMeasureShape) {
  return scale?.status === "zoned" ? zoneOfEdges(detailFrames(scale), edgesInPoints(shape, size)) : -1;
}

/** Which condition of the calibration a refused tracé failed, to say it. */
function calibrationRefusal(scale: PageScale, edges: readonly Segment[], denominator: number): PlanTraceScaleRefusal {
  const calibration = scale.calibration;
  const checks = activeCalibrationChecks(calibration?.checks);
  if (checks.some((check) => !check.comparison.consistent && !check.zone)) return "page_contradicted";
  const metres = inMetres(edges, denominator);
  for (const check of checks) {
    if (check.comparison.consistent || !check.zone) continue;
    const [x0, y0, x1, y1] = calibrationPerimeter(check.zone, calibration!.denominator);
    if (metres.some(([x, y, u, v]) => segmentEntersBox(x, y, u, v, { x0, y0, x1, y1 }))) return "contradicted_here";
  }
  if (calibration && calibration.multiple_scales !== false && scale.status !== "zoned") return "outside_checked_zone";
  return "unusable";
}

/** The page's own answer for a tracé: a usable scale with its provenance, or the refusal. */
function pageScaleFor(scale: PageScale, shape: PlanTraceMeasureShape, size: PlanPageSize): PlanTraceScale {
  // Only a detail frame or calibration check can make a scale depend on the position of the moving tip.
  const edges = scale.status === "zoned" || scale.calibration ? edgesInPoints(shape, size) : [];
  if (scale.status === "zoned") {
    const frames = detailFrames(scale);
    const first = toPagePoint(shape.points[0], size);
    const zoneIndex = pointScaleZone(frames, first);
    const zone = scale.zones?.[zoneIndex];
    if (!zone) return refuse("unusable");
    if (excludedScaleView(scale.zones, zoneIndex)) return refuse("excluded_view");
    if (zoneIndex === 0 && zoneOfEdges(frames, edges) === 0 && entersViewAside(scale, edges)) return refuse("other_view");
    if (pipeTraceScaleUsable(scale, inMetres(edges, zone.denominator), zoneIndex)) {
      return { usable: true, denominator: zone.denominator, provenance: { kind: "zone", title: zone.title } };
    }
    if (zoneOfEdges(frames, edges) !== zoneIndex) return refuse("crosses_zones");
    if (zone.status !== "verified") return refuse("zone_unverified");
    return refuse(calibrationRefusal(scale, edges, zone.denominator));
  }
  if (scale.status === "unverified" || scale.denominator === null) {
    const contradicted = activeCalibrationChecks(scale.calibration?.checks).some((check) => !check.comparison.consistent && !check.zone);
    if (contradicted) return refuse("page_contradicted");
    if (scale.reason === "ambiguous_scale") return refuse("ambiguous_scale");
    if (scale.reason === "dimension_mismatch" || scale.reason === "view_scale_differs") return refuse(scale.reason);
    if (scale.reason === "no_scale") return refuse("no_scale");
    return refuse("unverified");
  }
  if (entersViewAside(scale, edgesInPoints(shape, size))) return refuse("other_view");
  const denominator = scale.denominator;
  const status = scale.status;
  if (shape.kind === "length") {
    if (status === "format") return refuse("format_only");
    if (pipeTraceScaleUsable(scale, inMetres(edges, denominator))) return { usable: true, denominator, provenance: { kind: "page", status } };
    return refuse(calibrationRefusal(scale, edges, denominator));
  }
  const outline = scale.calibration ? shape.points.flatMap((point) => {
    const at = toPagePoint(point, size);
    return [pointsToGeometryMetres(at.x, scale.calibration?.denominator ?? denominator), pointsToGeometryMetres(at.y, scale.calibration?.denominator ?? denominator)];
  }) : null;
  const severalScales = scale.calibration !== null && scale.calibration.multiple_scales !== false;
  const usable = surfaceScaleUsable(scale, { polygon_m: outline, area_m2: null }) &&
    (!severalScales || pipeTraceScaleUsable(scale, inMetres(edges, denominator)));
  if (usable) return { usable: true, denominator, provenance: { kind: "page", status } };
  return refuse(calibrationRefusal(scale, edges, denominator));
}

/** Whether a page is known to carry several scales, where one posed by hand cannot serve the whole sheet. */
const severalScales = (scale: PageScale) =>
  scale.status === "zoned" || scale.reason === "ambiguous_scale" || scale.calibration?.multiple_scales === true;

/**
 * The scale a length or a surface drawn by hand may use: the page's own where its reading allows it for this tracé;
 * else the scale posed by hand on the page, if any (on a zoned page, only when the tracé and the posed dimension lie in
 * the same view); else a refusal whose sentence says what to do.
 */
export function planTraceScale(input: { scale: PageScale | null; hand: PlanTraceHandScale | null; size: PlanPageSize;
  shape: PlanTraceMeasureShape }): PlanTraceScale {
  const { scale, hand, size, shape } = input;
  const page = scale ? pageScaleFor(scale, shape, size) : refuse("no_reading");
  if (page.usable || !hand) return page;
  // A contradicted page is not a page without a scale: its calibration is to be corrected, not bypassed.
  if (page.reason === "page_contradicted" || page.reason === "contradicted_here" || page.reason === "excluded_view" || page.reason === "other_view") return page;
  if (scale && severalScales(scale)) {
    if (scale.status !== "zoned" || page.reason !== "zone_unverified") return refuse("hand_several_scales");
    // Only a tracé wholly in one view gets here (a crossing is refused first): the dimension must lie in that view.
    const frames = detailFrames(scale);
    const [from, to] = [toPagePoint(hand.from, size), toPagePoint(hand.to, size)];
    const view = pointScaleZone(frames, toPagePoint(shape.points[0], size));
    if (segmentScaleZone(frames, { x0: from.x, y0: from.y, x1: to.x, y1: to.y }) !== view) return refuse("hand_other_zone");
  }
  const posed = handScaleDenominator(hand, size);
  return "denominator" in posed ? { usable: true, denominator: posed.denominator, provenance: { kind: "hand" } } : refuse(posed.reason);
}

/** A scale's provenance in words, for a value's chip or its line in a list: « page vérifiée · 1/50 », « posée à la main · 1/52,3 ». */
export function planTraceScaleLabel(scale: Extract<PlanTraceScale, { usable: true }>) {
  const ratio = planTraceRatio(scale.denominator);
  const { provenance } = scale;
  if (provenance.kind === "hand") return `échelle posée à la main · ${ratio}`;
  if (provenance.kind === "zone") return `zone « ${provenance.title} » vérifiée · ${ratio}`;
  const status = { verified: "page vérifiée", calibrated: "page calibrée", format: "échelle du cartouche" }[provenance.status];
  return `${status} · ${ratio}`;
}

/**
 * What a value's chip on the plan says of its scale, in a word that reads as a scale: nothing for the page's own checked
 * scale (verified or calibrated: the ordinary case, named in full in the list), « échelle posée » for a scale posed by
 * hand, « échelle du cartouche » for the title block's unchecked one, « échelle de zone » for a detail view's. Never
 * « à la main », which names how a tracé was laid.
 */
export function planTraceChipScaleNote(scale: Extract<PlanTraceScale, { usable: true }>): string | null {
  const { provenance } = scale;
  if (provenance.kind === "hand") return "échelle posée";
  if (provenance.kind === "zone") return "échelle de zone";
  return provenance.status === "format" ? "échelle du cartouche" : null;
}
