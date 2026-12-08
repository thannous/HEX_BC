import { type PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { drawnSurfaceAt, type DrawnSurfaceOptions } from "@/lib/takeoff/plan-traces/drawn-surface";
import { areaInSquarePoints, distanceToPlanTrace, perimeterInPoints, toPagePoint, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { formatPlanTraceValue, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";

/**
 * « Remplir une zone » on the detail of a poste in m²: what a tap of the tool does before anything is sent, and what the
 * tool says. Pure: the engine that finds the zone is drawn-surface.ts (its header says what it guarantees, what it
 * refuses and what it cannot do), the state is the screen's (useHandFill, HandMeasuresScope).
 *
 * A tap, in this order, in page points:
 * 1. Inside the zone shown: the zone is taken (the second tap of the gesture). A zone is a set of points: a tap is in it
 *    or not, with no tolerance, whatever the pointer; a tap on its outline counts as in. A tap that comes less than
 *    FILL_TAKE_DELAY_MS after the zone was shown takes nothing and leaves it shown: it is the second click of a double
 *    click, made before the zone and its surface could be read, and the preview is the only guard of a room that leaks.
 * 2. Inside a surface the poste already has on the page: the point is said to be in a surface already measured, that
 *    tracé shown, the engine not asked. Any surface of the poste counts, whatever laid it (a room traced by hand is
 *    measured as much as one filled), the smallest when several hold the tap. No tolerance either. The sentence speaks
 *    of the point, not of the room: a surface traced over a part of a room holds the tap without measuring the room,
 *    which a tap beside it still finds. Another poste's surfaces never count: it may take the zone.
 * 3. Else the engine is asked, once (synchronous and bounded, about 50 ms at worst: on a tap or a key, never on a hover
 *    nor on a pointer's move). Its refusal is said as it is, and nothing stays selected.
 * 4. A zone found whose outline is one of the poste's surfaces of the page (samePlanZone, within SAME_ZONE_TOLERANCE_PT)
 *    is « déjà mesurée » too: a room traced by hand a hair inside its walls, tapped in the band between.
 *
 * Beyond these two cases, surfaces that overlap are not looked for: a zone that holds a smaller surface of the poste, or
 * that a hand-traced surface covers in part, is shown and may be taken (the preview shows both).
 */

/** What the tool says, word for word; the engine's refusals are its own (DRAWN_SURFACE_REFUSALS). */
export const HAND_FILL_SENTENCES = {
  label: "Remplir une zone",
  help: "Touchez l’intérieur d’une pièce dessinée : sa zone et sa surface s’affichent avant d’être prises.",
  start: "Touchez l’intérieur d’une pièce dessinée, vérifiez la zone montrée et sa surface, puis touchez-la de nouveau pour la prendre.",
  selected: "Touchez la zone de nouveau, ou « Prendre cette zone », pour la prendre ; touchez ailleurs pour une autre zone.",
  alreadyMeasured: "Cette zone est déjà mesurée pour ce poste.",
  insideMeasured: "Ce point est dans une surface déjà mesurée pour ce poste.",
  beyondView: "Cette zone dépasse la partie visible du plan : dézoomez ou déplacez le plan pour la voir en entier avant de la prendre.",
  valueOnceTaken: "surface lue une fois la zone prise",
  noTraceRoom: "Cette page porte déjà le nombre maximal de tracés : retirez-en avant de prendre cette zone.",
  noPointRoom: "Cette page n’a plus la place pour le contour de cette zone : retirez des tracés, ou tracez la zone à la main en moins de points.",
  keys: "Flèches : déplacer le pointeur (Maj : 10 points) · Espace : chercher la zone sous le pointeur, ou la prendre quand le pointeur "
    + "est dedans · Entrée : prendre la zone montrée · Échap : désélectionner la zone, puis quitter l’outil",
} as const;

/** Why a page's printed strokes give the tool nothing to search, each sending to tracing the outline by hand. */
export const HAND_FILL_STROKES_REFUSALS = {
  none: "Cette page n’a aucun trait dessiné où chercher une zone (un plan scanné, par exemple) : utilisez « Tracer une surface ».",
  failed: "Les traits de cette page n’ont pas pu être lus : réessayez, ou utilisez « Tracer une surface ».",
  tooDense: "Ce plan est trop chargé pour y chercher une zone d’un clic : utilisez « Tracer une surface ».",
} as const;

/**
 * A zone's surface as the tool says it before the take and after: its square metres; « Sans échelle » where the page has
 * no usable scale; and, on a page the reader has not registered yet (its own scale comes with its first tracé), that
 * the surface will be read once the zone is taken.
 */
export function fillValueWords(value: PlanTraceValue | null) {
  return !value ? HAND_FILL_SENTENCES.valueOnceTaken : "refused" in value ? "Sans échelle" : formatPlanTraceValue(value);
}

/** A surface the poste already has on the page, as the rules read it. */
export type FillSurface = { id: string; points: readonly PlanTracePoint[] };
/** A zone the engine found: its outline normalised to the page, its area in square page points. */
export type FillZone = { points: PlanTracePoint[]; areaPt2: number };

/**
 * Two outlines of a page are one zone when every vertex of each lies within this of the other's outline, in page points,
 * and their areas agree within what a band that wide along the longer outline holds. 2 pt is 0.7 mm of paper, 7 cm on
 * site at 1/100. A zone found again on the same strokes is the same outline to the rounding of a command, far under it;
 * a room traced by hand with its corners caught on the printed strokes is too; traced without the catch at a working
 * zoom (2 to 3 screen pixels a point), its corners lie within a few pixels of the walls' corners, about this. It is
 * measured from vertex to outline: an outline parallel to another passes up to 1.4 pt inside or outside it (a right
 * corner then lies 2 pt from the other's corner), not at 1.5. It never joins two rooms: their far walls are a room
 * apart. What it joins besides is such a ring just inside or outside the outline (the two faces of a wall drawn thinner
 * than 1.4 pt), which holds the same floor: taking both would count it twice.
 */
export const SAME_ZONE_TOLERANCE_PT = 2;

/**
 * How long a zone is shown before a tap inside it takes it (rule 1). A double click's two presses are at most about
 * half a second apart on every system; no one reads an outline and a surface, then taps again, in less.
 */
export const FILL_TAKE_DELAY_MS = 500;

type Box = { x0: number; y0: number; x1: number; y1: number };
const boxOf = (points: readonly PlanTracePoint[], size: PlanPageSize): Box => points.reduce((box, point) => ({
  x0: Math.min(box.x0, point.x * size.width), y0: Math.min(box.y0, point.y * size.height),
  x1: Math.max(box.x1, point.x * size.width), y1: Math.max(box.y1, point.y * size.height),
}), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });

/** Whether two closed outlines of a page are the same zone (see SAME_ZONE_TOLERANCE_PT), whatever vertex each starts from. */
export function samePlanZone(a: readonly PlanTracePoint[], b: readonly PlanTracePoint[], size: PlanPageSize,
  tolerance = SAME_ZONE_TOLERANCE_PT) {
  if (a.length < 3 || b.length < 3) return false;
  // Their boxes first: most surfaces of a page are elsewhere, and the full comparison is a product of the vertices.
  const [boxA, boxB] = [boxOf(a, size), boxOf(b, size)];
  if (Math.abs(boxA.x0 - boxB.x0) > tolerance || Math.abs(boxA.y0 - boxB.y0) > tolerance || Math.abs(boxA.x1 - boxB.x1) > tolerance
    || Math.abs(boxA.y1 - boxB.y1) > tolerance) return false;
  const band = tolerance * Math.max(perimeterInPoints(a, size), perimeterInPoints(b, size));
  if (Math.abs(areaInSquarePoints(a, size) - areaInSquarePoints(b, size)) > band) return false;
  // An outline as a closed line: the distance to its edge, where a surface would read 0 anywhere inside.
  const lies = (from: readonly PlanTracePoint[], on: readonly PlanTracePoint[]) => {
    const outline = { kind: "length" as const, points: [...on, on[0]!] };
    return from.every((point) => distanceToPlanTrace(outline, toPagePoint(point, size), size) <= tolerance);
  };
  return lies(a, b) && lies(b, a);
}

/** Whether a point of the page lies in a closed outline, its edge included. */
function holds(outline: readonly PlanTracePoint[], point: PlanTracePoint, size: PlanPageSize) {
  return outline.length >= 3 && distanceToPlanTrace({ kind: "surface", points: [...outline] }, toPagePoint(point, size), size) === 0;
}

/** The surface of the poste a tap falls in (rule 2), the smallest when several hold it; null when none does. */
export function surfaceHolding(point: PlanTracePoint, surfaces: readonly FillSurface[], size: PlanPageSize): FillSurface | null {
  let best: { surface: FillSurface; area: number } | null = null;
  for (const surface of surfaces) {
    if (!holds(surface.points, point, size)) continue;
    const area = areaInSquarePoints(surface.points, size);
    if (!best || area < best.area) best = { surface, area };
  }
  return best?.surface ?? null;
}

/** The surface of the poste whose outline a zone found is (rule 4); null when it is a zone of its own. */
export function zoneAlreadyMeasured(zone: readonly PlanTracePoint[], surfaces: readonly FillSurface[], size: PlanPageSize): FillSurface | null {
  return surfaces.find((surface) => samePlanZone(zone, surface.points, size)) ?? null;
}

export type FillTap =
  /** The tap is in the zone shown: it is taken. */
  | { kind: "take" }
  /** The tap is in the zone shown, too soon after it was (a double click): the zone stays shown, nothing is taken. */
  | { kind: "kept" }
  /**
   * The tap is `inside` one of the poste's surfaces, or the zone under it has the `outline` of one: that tracé is shown,
   * nothing selected.
   */
  | { kind: "measured"; trace: FillSurface; by: "inside" | "outline" }
  /** A zone to show in place of any other. */
  | { kind: "found"; zone: FillZone }
  /** The engine's refusal, in its own sentence: nothing selected. */
  | { kind: "refused"; sentence: string };

/**
 * What a tap of « Remplir une zone » does (the rules of this module's header): `point` normalised on the page of `size`
 * points, `strokes` the page's printed segments as they were read, `shown` the zone on screen and `shownForMs` how long
 * it has been (unsaid: long enough), `surfaces` the poste's surfaces of the page.
 */
export function fillTap(input: { point: PlanTracePoint; size: PlanPageSize; strokes: DrawnStrokes; shown: FillZone | null;
  shownForMs?: number; surfaces: readonly FillSurface[]; options?: DrawnSurfaceOptions }): FillTap {
  const { point, size, surfaces } = input;
  if (input.shown && holds(input.shown.points, point, size)) {
    return (input.shownForMs ?? Infinity) < FILL_TAKE_DELAY_MS ? { kind: "kept" } : { kind: "take" };
  }
  const under = surfaceHolding(point, surfaces, size);
  if (under) return { kind: "measured", trace: under, by: "inside" };
  const found = drawnSurfaceAt(point, size, input.strokes, input.options);
  if (!found.ok) return { kind: "refused", sentence: found.reason };
  const same = zoneAlreadyMeasured(found.shape.points, surfaces, size);
  return same ? { kind: "measured", trace: same, by: "outline" } : { kind: "found", zone: { points: found.shape.points, areaPt2: found.areaPt2 } };
}

/**
 * Why a page cannot hold a zone, said before anything is sent, or null: no tracé left of PLAN_TRACE_LIMITS.tracesPerPage,
 * or fewer points left of PLAN_TRACE_LIMITS.pagePoints than its outline has. `room` is what the page can still hold at
 * most (the scope's: the view leaves out ink and notes, so the server may still refuse, in its own sentence); null on a
 * page not read yet, which holds nothing.
 */
export function fillRoomProblem(points: number, room: { traces: number; points: number } | null): string | null {
  if (!room) return null;
  if (room.traces < 1) return HAND_FILL_SENTENCES.noTraceRoom;
  return room.points < points ? HAND_FILL_SENTENCES.noPointRoom : null;
}

/**
 * Whether a zone reaches beyond the part of the page the frame shows (both normalised): the estimator is then told to
 * look at all of it before taking it. The plan is not moved to it: between the two taps of the gesture the sheet stays
 * under the hand, and centring could not show a zone larger than the frame anyway. Unknown (no region): not said.
 */
export function zoneBeyondView(zone: readonly PlanTracePoint[], visible: { x0: number; y0: number; x1: number; y1: number } | null) {
  const slack = 1e-9;
  return visible !== null && zone.some((point) => point.x < visible.x0 - slack || point.x > visible.x1 + slack
    || point.y < visible.y0 - slack || point.y > visible.y1 + slack);
}
