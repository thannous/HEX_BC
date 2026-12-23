import { countPageGeometry } from "@/lib/takeoff/count-marks-view";
import { entryPlans } from "@/lib/takeoff/item-entry-choice";
import { pipeTraceScaleUsable } from "@/lib/takeoff/pipe-trace-scale";
import type { PlanTraceCommand, PlanTraceCommandPage, PlanTracesView } from "@/lib/takeoff/plan-traces/api-contracts";
import type { ItemTableLine } from "@/lib/takeoff/item-table";
import type { PlanTraceHandScale, PlanTracePoint, PlanTraceShape } from "@/lib/takeoff/plan-traces/contracts";
import { DRAWN_STROKES_REFUSALS } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { areaInSquarePoints, distanceToPlanTrace, lengthInPoints, planTraceShapeProblem, toPagePoint, type PlanPageSize }
  from "@/lib/takeoff/plan-traces/geometry";
import { PLAN_TRACE_SCALE_REFUSALS, planTraceScale, planTraceScaleLabel, planTraceView } from "@/lib/takeoff/plan-traces/scale";
import { toUnitToken } from "@/lib/takeoff/units";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { excludedScaleView } from "@/lib/takeoff/vectors/scale";
import { overlappedSurfaces, surfaceShares } from "@/lib/takeoff/plan-traces/trace-overlap";
import { plural } from "@/lib/text/plural";

export { HAND_FILL_OVERLAP_MIN_SHARE, HAND_FILL_OVERLAP_MIN_THICKNESS_PT } from "@/lib/takeoff/plan-traces/trace-overlap";

/**
 * The hand measures of a poste on its plan (the detail of a poste), lengths for a poste in a metric length, surfaces
 * for a poste in m²: what the tools feel on the screen, what they say, and what « retenir » writes. Pure: the screen's
 * scope (src/components/takeoff/hand-measures) holds the state.
 *
 * Nothing here, nor any value it derives, ever reaches the plan reader, the assistant, WebMCP or a model prompt: it is
 * the estimator's own measure.
 */

/** Distances felt on the screen, in CSS pixels: a vertex snaps onto a printed stroke within `snap`; a click takes the
 *  run under it within a pen's or a mouse's precision, or half a 44 px finger target on a coarse pointer. */
export const HAND_MEASURE_TOLERANCE_PX = { snap: 6, pick: { mouse: 6, pen: 8, touch: 22 } } as const;

/**
 * A tap this close to the last point laid (CSS pixels) is a tap on it: it ends the stroke (a double tap is such a tap),
 * and lays nothing; so is a tap on the first point of a surface's outline, which closes it. A finger is wide: half its
 * 44 px target; a mouse and a pen are precise.
 */
export const HAND_MEASURE_LAST_POINT_PX = { mouse: 8, pen: 10, touch: 22 } as const;

export type HandMeasurePointer = "mouse" | "pen" | "touch";

/** The tolerance of a pick for a pointer: a finger is wide, a pen and a mouse are precise. */
export function handPickTolerancePx(pointer: HandMeasurePointer) {
  return HAND_MEASURE_TOLERANCE_PX.pick[pointer];
}


/** What the member reads, word for word. */
export const HAND_MEASURE_SENTENCES = {
  readingStrokes: "Lecture des traits du plan…",
  tapWaits: "Lecture des traits du plan : votre pointage sera pris dès qu’elle se termine.",
  tooDense: DRAWN_STROKES_REFUSALS.tooDense,
  noStrokes: "Cette page n’a aucun trait dessiné à suivre : tracez par-dessus.",
  strokesFailed: "Les traits de cette page n’ont pas pu être lus : tracez par-dessus.",
  noStrokeHere: "Aucun trait sous ce point.",
  alreadyTaken: "Ce parcours est déjà mesuré pour ce poste.",
  followHelp: "Touchez un trait du plan pour le sélectionner.",
  followSelected: "Touchez-le de nouveau pour le prendre, ou plus loin sur le réseau pour prendre le chemin entre les deux points.",
  scaleFirst: "Cette page n’a pas d’échelle utilisable : posez-la d’abord sur une cote connue.",
  scaleUnknownTool: "L’échelle de cette page se lira avec son premier tracé.",
  scaleHelp: "Pointez les deux extrémités d’une cote imprimée sur le plan.",
  scaleSecondPoint: "Pointez l’autre extrémité de la cote.",
  scaleLength: "Saisissez la longueur réelle de la cote pointée.",
  savedWithoutScale: "Tracé enregistré « Sans échelle ».",
  stale: "Les tracés de cette page ont changé : relisez-les avant de continuer.",
  network: "Le tracé n’a pas pu être enregistré : vérifiez la connexion, puis réessayez.",
  readFailed: "Les tracés de ce plan n’ont pas pu être lus.",
  pageChanged: "Ce plan ne correspond plus à la page sur laquelle ces tracés ont été posés : ils se consultent sans tracer.",
  noGeometry: "La géométrie de cette page n’a pas pu être lue : ses tracés se consultent sans tracer.",
  frozen: "Plan envoyé au devis : ces tracés ne changent plus.",
  scaleUnknown: "L’échelle de cette page se lit avec son premier tracé : tracez, ou posez l’échelle sur une cote connue.",
  /** A page with no tracé yet whose own scale could not be read (its probe failed). */
  scaleUnread: "L’échelle de cette page n’a pas pu être lue : réessayez.",
  alreadyMeasured: "Ce poste a déjà une mesure sur ce plan : les tracés la localisent, ils ne s’y ajoutent pas.",
  readingRunning: "Une lecture de ce poste est en cours sur ce plan : retenez les tracés quand elle sera finie.",
  noReading: "Ce plan n’a pas de lecture de ce poste : les tracés ne peuvent pas y être retenus comme saisie.",
  reader: "Un opérateur du métré de l’affaire peut retenir ces tracés comme quantité.",
  notOffered: "La saisie d’une quantité n’est pas offerte pour ce poste sur ce plan.",
  unitNotServed: "L’unité attendue de ce poste n’est ni une longueur ni une surface en m² : ses tracés ne se retiennent pas.",
  entryMatches: "La saisie correspond aux tracés.",
  replaceEntry: "« Saisir une quantité » remplace la saisie de ce plan par le total des tracés, après votre confirmation.",
  affaireEntry: "Ce poste a une saisie pour toute l’affaire : elle garde la priorité sur une saisie de ce plan tant qu’elle n’est pas rattachée à un plan ou retirée.",
  noTraces: "Aucun tracé de ce poste sur cette page.",
  scaleFrozen: "Un poste mesuré sur cette page est parti au devis : son échelle ne change plus.",
  alreadySaved: "Ce tracé était déjà enregistré : il n’est pas posé une seconde fois.",
  busy: "Une modification est en cours d’enregistrement : réessayez dans un instant.",
  noPage: "Le plan n’est pas affiché : l’échelle se pose sur la page dessinée.",
  scaleOtherPage: "Les extrémités pointées étaient sur une autre page : pointez la cote de cette page.",
  totalNil: "Le total des tracés est nul dans l’unité du poste : il n’y a rien à retenir.",
  clearScale: "Les valeurs de cette page qui reposent sur elle passent « Sans échelle », et une saisie retenue d’après elles ne correspondra plus aux tracés.",
  fillHelp: "Touchez l’intérieur d’une pièce fermée : sa zone s’affiche, à vérifier avant de l’enregistrer.",
  fillStart: "Touchez l’intérieur d’une pièce dessinée : sa zone s’affiche, puis « Enregistrer la zone » la garde.",
  fillFound: "Zone détectée",
  fillCheck: "Vérifiez le contour sur le plan : une porte ouverte ou un mur manquant fait déborder la zone dans la pièce voisine.",
  fillTaken: "Cette zone est déjà mesurée pour ce poste.",
  fillInside: "Ce point est dans une surface déjà mesurée pour ce poste.",
  fillOverlap: "Cette zone recouvre une surface déjà mesurée pour ce poste.",
  fillFree: "Cette zone peut maintenant être enregistrée.",
  overlapMeanwhile: "Un tracé retenu entre-temps recouvre celui-ci : rien n’est enregistré. Vérifiez, puis enregistrez de nouveau.",
  fillValueLater: "surface lue à l’enregistrement, avec l’échelle de la page",
  fillSaved: "Zone enregistrée.",
  fillTooDense: "Ce plan est trop chargé pour lire ses traits : tracez la surface à la main.",
  fillNoStrokes: "Cette page n’a aucun trait dessiné : tracez la surface à la main.",
  fillStrokesFailed: "Les traits de cette page n’ont pas pu être lus : tracez la surface à la main.",
  fillKeys: "Flèches : déplacer le pointeur (Maj : 10 points) · Espace : trouver la zone au pointeur · "
    + "Entrée : enregistrer la zone affichée · Échap : annuler la zone, puis quitter l’outil",
} as const;

/** Two decimals, French: « 20,50 ». */
const FIGURE = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
export const formatHandFigure = (value: number) => FIGURE.format(value);
/** « 20,50 m », in the poste's own unit as written. */
export const formatHandQuantity = (value: number, unit: string) => `${formatHandFigure(value)} ${unit.trim()}`;

/** What the hand measures of a poste measure: lengths, in metres, or surfaces, in square metres. */
export type HandMeasure = "length" | "surface";

/**
 * The units a hand measure is retained in, by normalised token, each with its measure and how many of that measure's
 * base (metres, square metres) one of it holds: the metric lengths (« ml », the mètre linéaire, is a metre) and the
 * square metre. Not ft nor in: « Ft » is how a forfait is often written, and normalises to « ft ». No other surface
 * unit (cm2, mm2, ha, km2, ft2). (isTakeoffLengthUnit and isTakeoffAreaUnit, units.ts, keep their own meaning for the
 * rest of the app.)
 */
const HAND_UNITS: Readonly<Record<string, { measure: HandMeasure; base: number }>> = {
  m: { measure: "length", base: 1 }, ml: { measure: "length", base: 1 }, cm: { measure: "length", base: 0.01 },
  mm: { measure: "length", base: 0.001 }, km: { measure: "length", base: 1000 }, m2: { measure: "surface", base: 1 },
};

const handUnit = (unit: string | null | undefined) => (typeof unit === "string" ? HAND_UNITS[toUnitToken(unit)] ?? null : null);

/**
 * The measure of a poste's hand measures, from its expected unit; null for a unit they do not serve. The one place that
 * reads it from the unit: the scope asks it once, the tools, the layer and the panel read the scope's.
 */
export const handMeasureOf = (unit: string | null | undefined): HandMeasure | null => handUnit(unit)?.measure ?? null;

/** Whether a poste's expected unit is one the hand measures serve: a metric length or the square metre. */
export const isHandMeasureUnit = (unit: string | null | undefined) => handMeasureOf(unit) !== null;

/** The unit a measure's values and totals are read in (values.ts derives metres and square metres). */
export const HAND_MEASURE_UNIT = { length: "m", surface: "m²" } as const satisfies Record<HandMeasure, string>;

/**
 * A total in its measure's base (metres, square metres) in the poste's unit, to two decimals (what the entry starts
 * with); null for a unit the hand measures do not serve.
 */
export function quantityInUnit(total: number, unit: string | null | undefined): number | null {
  const served = handUnit(unit);
  if (!served || !Number.isFinite(total)) return null;
  return Math.round((total / served.base) * 100) / 100;
}

/**
 * Whether an entry and the tracés' total say the same quantity: the entry in a unit of the poste's own measure (metres
 * never agree with square metres), equal to two decimals.
 */
export function entryAgrees(entry: { quantity: number; unit: string }, total: number, unit: string) {
  const entered = handUnit(entry.unit);
  const shown = quantityInUnit(total, unit);
  if (!entered || shown === null || entered.measure !== handMeasureOf(unit)) return false;
  const entryInUnit = quantityInUnit(entry.quantity * entered.base, unit);
  return entryInUnit !== null && Math.abs(entryInUnit - shown) < 0.005;
}

/** The gestures that measure on the plan (the scale's pointing is none: it measures nothing). */
export type HandGesture = "trace" | "follow" | "fill";

/**
 * The gestures a measure is taken by, in the order the tools show them. A printed run is a length, never a surface:
 * « Suivre un trait du plan » serves lengths only; a zone closed by the drawing is a surface, never a length:
 * « Remplir une zone » serves surfaces only. A gesture added to a measure also needs its tool's parts
 * (HandMeasuresTools) and its part of the scope's pointing.
 */
export const HAND_MEASURE_GESTURES = { length: ["trace", "follow"], surface: ["trace", "fill"] } as const satisfies
  Record<HandMeasure, readonly HandGesture[]>;

/** Why the printed strokes of a page were not read: past the bound, none to read, or a reading that failed. */
export type HandStrokesRefusal = "too_dense" | "no_strokes" | "failed";

/**
 * Why « Remplir une zone » is not offered on the page shown, in the sentence the member reads, or null while it may
 * be: from the reading of the page's printed strokes, which the zone is found in (drawn-surface.ts). A page not read
 * yet, or whose reading failed and may be tried again (`retry`), offers it: turning it on reads the page.
 */
export function handFillRefusal(strokes: { status: "idle" | "reading" | "read" } | { status: "refused"; reason: HandStrokesRefusal;
  retry?: boolean }): string | null {
  if (strokes.status !== "refused" || strokes.retry) return null;
  return strokes.reason === "too_dense" ? HAND_MEASURE_SENTENCES.fillTooDense
    : strokes.reason === "no_strokes" ? HAND_MEASURE_SENTENCES.fillNoStrokes : HAND_MEASURE_SENTENCES.fillStrokesFailed;
}

/**
 * Whether two outlines of a page are the same zone: as many vertices, each within `tolerance` page points of its
 * match, from any starting vertex and in either direction. A zone filled again from the same drawing gives the same
 * outline (drawnSurfaceAt starts it at its topmost then leftmost vertex, clockwise). An outline traced by hand round
 * the same room is another outline: a tap inside it is recognised instead (handFillTaken).
 */
export function sameSurfaceOutline(a: readonly PlanTracePoint[], b: readonly PlanTracePoint[], size: PlanPageSize,
  tolerance = SAME_PATH_TOLERANCE_PT) {
  const count = a.length;
  if (count < 3 || count !== b.length) return false;
  const near = (p: PlanTracePoint, q: PlanTracePoint) =>
    Math.hypot((p.x - q.x) * size.width, (p.y - q.y) * size.height) <= tolerance;
  for (let start = 0; start < count; start += 1) {
    if (!near(a[0]!, b[start]!)) continue;
    for (const step of [1, -1]) {
      let same = true;
      for (let index = 1; index < count && same; index += 1) same = near(a[index]!, b[(start + step * index + count * count) % count]!);
      if (same) return true;
    }
  }
  return false;
}

/**
 * The surface of a page that holds a point of it, the smallest when several do (a room inside a flat), or null: even-odd
 * inside the outline, no tolerance (a point on its very edge is held only where the arithmetic is exact, so not relied
 * on: a tap on a wall finds no zone anyway). A length never holds one, even along a room's walls.
 */
export function surfaceHolding<T extends { page: number; shape: PlanTraceShape }>(traces: readonly T[], page: number,
  point: PlanTracePoint, size: PlanPageSize): T | null {
  const at = toPagePoint(point, size);
  let best: { trace: T; area: number } | null = null;
  for (const trace of traces) {
    if (trace.page !== page || trace.shape.kind !== "surface" || distanceToPlanTrace(trace.shape, at, size) !== 0) continue;
    const area = areaInSquarePoints(trace.shape.points, size);
    if (!best || area < best.area) best = { trace, area };
  }
  return best?.trace ?? null;
}

/**
 * Why « Remplir une zone » may not save the zone shown: the poste has that very outline, a surface under the tap, or a
 * surface the zone covers in part (a cupboard in the room tapped beside it, a room half traced by hand, a leak through
 * an open door over a room measured).
 */
export type HandFillTaken = "zone" | "inside" | "overlap";
export const HAND_FILL_TAKEN_SENTENCES = {
  zone: HAND_MEASURE_SENTENCES.fillTaken, inside: HAND_MEASURE_SENTENCES.fillInside, overlap: HAND_MEASURE_SENTENCES.fillOverlap,
} as const satisfies Record<HandFillTaken, string>;

/**
 * Whether the zone found round a tap is already measured by the poste's tracés (`traces`, any origin), on its page:
 * first as the same outline (sameSurfaceOutline), then as a tap inside one of its surfaces (surfaceHolding), which
 * catches a room traced by hand a few points off its walls, then as an overlap by D88's rule (trace-overlap.ts,
 * surfaceShares and overlappedSurfaces): of what the zone shares with a surface, a piece counts when thicker than
 * HAND_FILL_OVERLAP_MIN_THICKNESS_PT, or when it holds most of that surface (a duct in the room, thin and wholly there)
 * or most of the zone (a slot mostly measured, where any piece is thin): a band along an edge never does. The thickness
 * is the whole piece's: a band joined to a real part thins it, and may free it (a known limit, in the business doc). The
 * zone overlaps when one surface shares HAND_FILL_OVERLAP_MIN_SHARE of the smaller area, or the surfaces together that
 * share of the zone (their own overlaps counted twice). A surface whose box misses the zone's is not clipped; a clipping
 * that fails blocks nothing on its own. Another poste's tracés are not given: they are a warning the member decides
 * (checkTraceOverlaps).
 */
export function handFillTaken(fill: { page: number; points: readonly PlanTracePoint[]; at: PlanTracePoint },
  traces: ReadonlyArray<{ page: number; shape: PlanTraceShape }>, size: PlanPageSize): HandFillTaken | null {
  const surfaces = traces.flatMap((trace) => (trace.page === fill.page && trace.shape.kind === "surface"
    ? [{ page: trace.page, shape: trace.shape }] : []));
  if (surfaces.some((trace) => sameSurfaceOutline(fill.points, trace.shape.points, size))) return "zone";
  if (surfaceHolding(surfaces, fill.page, fill.at, size)) return "inside";
  return overlappedSurfaces(surfaceShares(fill.points, surfaces.map((trace) => ({ points: trace.shape.points })), size)).length
    ? "overlap" : null;
}

/** The fewest points a stroke is saved with: the two ends of a length, three corners of a surface. */
export const HAND_MEASURE_MIN_POINTS = { length: 2, surface: 3 } as const satisfies Record<HandMeasure, number>;

/** What the tools say that depends on the poste's measure, word for word. */
export const HAND_MEASURE_WORDS = {
  length: {
    trace: "Tracer une longueur",
    traceHelp: "Touchez le plan pour poser chaque point ; touchez le dernier point, ou « Terminer », pour finir.",
    start: "Touchez le plan point par point ; touchez le dernier point, ou « Terminer », pour finir.",
    tooFewPoints: "Posez au moins deux points pour terminer le tracé.",
    tracing: { one: "Tracé d’une longueur, page {page} : {count} point posé", many: "Tracé d’une longueur, page {page} : {count} points posés" },
    keys: "Flèches : déplacer le pointeur (Maj : 10 points) · Espace : poser un point ou sélectionner le trait · "
      + "Entrée : terminer ou prendre la sélection · Tab : trait suivant · Ctrl ou ⌘ + Z : annuler le dernier point · "
      + "Échap : annuler le tracé, puis quitter l’outil",
  },
  surface: {
    trace: "Tracer une surface",
    traceHelp: "Touchez le plan pour poser chaque point du contour ; touchez le premier point, ou « Terminer », pour fermer la surface.",
    start: "Touchez le plan point par point autour de la surface ; touchez le premier point, ou « Terminer », pour la fermer.",
    tooFewPoints: "Posez au moins trois points pour fermer la surface.",
    tracing: { one: "Tracé d’une surface, page {page} : {count} point posé", many: "Tracé d’une surface, page {page} : {count} points posés" },
    keys: "Flèches : déplacer le pointeur (Maj : 10 points) · Espace : poser un point · Entrée : fermer la surface · "
      + "Ctrl ou ⌘ + Z : annuler le dernier point · Échap : annuler le tracé, puis quitter l’outil",
  },
} as const satisfies Record<HandMeasure, unknown>;

/**
 * What a tap does to the stroke in progress, from how far it lands (CSS pixels) from the first and the last point laid:
 * on the last point it ends the stroke and lays nothing (a double tap is such a tap); on the first point of a surface's
 * outline it closes it. A stroke still too short is not ended: a surface says so (« short »), a length's single point
 * stays as it was (« nothing »). Anywhere else the tap lays a point.
 */
export function handTraceTap(input: { measure: HandMeasure; laid: number; toFirstPx: number; toLastPx: number; pointer: HandMeasurePointer }) {
  const { measure, laid } = input;
  if (laid === 0) return "lay" as const;
  const reach = HAND_MEASURE_LAST_POINT_PX[input.pointer];
  const onEnd = input.toLastPx <= reach || (measure === "surface" && input.toFirstPx <= reach);
  if (!onEnd) return "lay" as const;
  if (laid >= HAND_MEASURE_MIN_POINTS[measure]) return "end" as const;
  return measure === "surface" ? "short" as const : "nothing" as const;
}

/**
 * Why a stroke is not saved as it stands, in the sentence the member reads, or null: too few points for its measure, or
 * a shape the contract refuses (planTraceShapeProblem: a length that spans nothing, an outline that crosses itself or
 * encloses no area). Said before anything is sent, with the contract's own sentence; the stroke is kept.
 */
export function handTraceProblem(measure: HandMeasure, points: readonly PlanTracePoint[]): string | null {
  if (points.length < HAND_MEASURE_MIN_POINTS[measure]) return HAND_MEASURE_WORDS[measure].tooFewPoints;
  return planTraceShapeProblem({ kind: measure, points: [...points] });
}

/**
 * A poste's tracés of the other measure (laid before its unit changed in review, or through the route, which takes
 * either kind for any poste): shown with their value, removable, never added to the total. Said in one sentence.
 */
export function offMeasureSentence(count: number, measure: HandMeasure) {
  return measure === "surface"
    ? `${plural(count, "longueur tracée pour ce poste n’est pas comptée", "longueurs tracées pour ce poste ne sont pas comptées")} : son unité attend une surface.`
    : `${plural(count, "surface tracée pour ce poste n’est pas comptée", "surfaces tracées pour ce poste ne sont pas comptées")} : son unité attend une longueur.`;
}

/**
 * What the panel reads of a poste on a copy of its plan: the total of its measure (the reader sums lengths and surfaces
 * apart), the pages that carry a tracé of that measure (the note of « retenir » names them), the other pages that carry
 * any of its tracés, and how many of its tracés are of the other measure.
 */
export function handMeasureSummary(view: PlanTracesView | null, itemId: string, measure: HandMeasure, page: number) {
  const pages = (view?.pages ?? []).map((entry) => ({ page: entry.page, traces: entry.traces.filter((trace) => trace.itemId === itemId) }));
  return {
    total: view?.totals.find((entry) => entry.itemId === itemId)?.[measure] ?? null,
    measuredPages: pages.filter((entry) => entry.traces.some((trace) => trace.kind === measure)).map((entry) => entry.page),
    otherPages: pages.flatMap((entry) => (entry.page !== page && entry.traces.length ? [{ page: entry.page, count: entry.traces.length }] : [])),
    offMeasure: pages.reduce((count, entry) => count + entry.traces.filter((trace) => trace.kind !== measure).length, 0),
  };
}

/** « 18,00 m » ne correspond plus à « 20,50 m ». */
export const entryMismatchSentence = (entry: string, traces: string) =>
  `La saisie (${entry}) ne correspond plus aux tracés (${traces}).`;

/** « page 1 », « pages 1 et 3 », « pages 1, 2 et 5 ». */
function pagesPhrase(pages: readonly number[]) {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  if (sorted.length === 1) return `page ${sorted[0]}`;
  return `pages ${sorted.slice(0, -1).join(", ")} et ${sorted.at(-1)}`;
}

/** A scale's provenance in a sentence: « échelle posée à la main (1/50) », « page vérifiée (1/50) ». */
const provenancePhrase = (label: string) => (label.includes(" · ") ? `${label.replace(" · ", " (")})` : label);

/** The entry's note's bound (QUANTITY_ENTRY_NOTE_MAX): a longer list of pages or scales is said in short. */
const NOTE_MAX = 500;

/**
 * The note « retenir » writes with the entry, said by the tool: what was measured, where, at which scale, and what was
 * left out. « Mesuré à la main sur le plan : 3 tracés, page 1, échelle posée à la main (1/50). »
 */
export function handMeasureNote(input: { counted: number; pages: readonly number[]; provenances: readonly string[]; leftOut: number }) {
  const scales = input.provenances.map(provenancePhrase);
  const left = input.leftOut > 0 ? ` ${plural(input.leftOut, "tracé sans échelle n’est pas compté", "tracés sans échelle ne sont pas comptés")}.` : "";
  const full = `Mesuré à la main sur le plan : ${plural(input.counted, "tracé", "tracés")}, ${pagesPhrase(input.pages)}, ${scales.join(" ; ")}.${left}`;
  if (full.length <= NOTE_MAX) return full;
  const pages = new Set(input.pages).size;
  return `Mesuré à la main sur le plan : ${plural(input.counted, "tracé", "tracés")} sur ${plural(pages, "page", "pages")}, `
    + `${plural(scales.length, "échelle", "échelles")} différentes.${left}`;
}

type PageScale = VectorPageRecord["scale"];

/**
 * What a page offers for the scale of its hand measures: its own scale, usable for a length laid across its middle
 * (« page vérifiée · 1/50 ») or, for a poste in m², for a small surface there (the title block's unchecked scale serves
 * a surface, never a length: scale.ts); else the scale posed by hand on it, if any; else the sentence that says why a
 * scale is to be posed. A page whose own reading is contradicted is not offered a hand scale: its calibration is to be
 * corrected.
 */
export type HandScaleView = { index: number; title: string };
export type HandScaleOffer = {
  /** The centre guides the first gesture. It says nothing about other views on the same page. */
  views?: { missing: HandScaleView[]; posed: HandScaleView | null };
} & (
  /** A page without tracés has no state yet: the reader gives its own scale with its first command. */
  | { kind: "unknown" }
  | { kind: "own"; label: string }
  | { kind: "hand"; label: string; reason: string }
  | { kind: "none"; reason: string; canPose: boolean });

export function handScaleOffer(input: { registered: boolean; scale: PageScale | null; hand: PlanTraceHandScale | null;
  size: PlanPageSize; measure: HandMeasure }): HandScaleOffer {
  const { scale, hand, size } = input;
  if (!input.registered) return { kind: "unknown" };
  let offer = centreScaleOffer(input);
  if (scale?.status !== "zoned" || !scale.zones) return offer;
  const zones = scale.zones;
  const targets = zones.flatMap((zone, index) => zone.status === "verified" || excludedScaleView(zones, index)
    ? [] : [{ index, title: zone.title }]);
  const posedIndex = hand ? planTraceView(scale, size, { kind: "length", points: [hand.from, hand.to] }) : -1;
  const posed = targets.find((view) => view.index === posedIndex) ?? null;
  if (offer.kind === "none") {
    // The paper at the centre may be outside all reviewed frames. Keep the tools available in a named
    // verified view or on a dimension already posed. planTraceScale still checks the entire actual shape.
    const verified = zones.find((zone, index) => zone.status === "verified" && !excludedScaleView(zones, index));
    if (verified && pipeTraceScaleUsable(scale)) {
      offer = { kind: "own", label: planTraceScaleLabel({ usable: true, denominator: verified.denominator,
        provenance: { kind: "zone", title: verified.title } }) };
    } else if (posed && hand) {
      const onDimension = planTraceScale({ scale, hand, size, shape: { kind: "length", points: [hand.from, hand.to] } });
      if (onDimension.usable) offer = { kind: "hand", label: planTraceScaleLabel(onDimension), reason: offer.reason };
    }
  }
  return { ...offer, views: {
    missing: targets.filter((view) => view.index !== posedIndex),
    posed,
  } };
}

function centreScaleOffer(input: { scale: PageScale | null; hand: PlanTraceHandScale | null;
  size: PlanPageSize; measure: HandMeasure }): HandScaleOffer {
  const { scale, hand, size } = input;
  // A probe at the page's middle, its main view: 1 % of its width across, or a square of 1 % of each side.
  const probe = input.measure === "surface"
    ? { kind: "surface" as const, points: [{ x: 0.495, y: 0.495 }, { x: 0.505, y: 0.495 }, { x: 0.505, y: 0.505 }, { x: 0.495, y: 0.505 }] }
    : { kind: "length" as const, points: [{ x: 0.495, y: 0.5 }, { x: 0.505, y: 0.5 }] };
  const own = planTraceScale({ scale, hand: null, size, shape: probe });
  if (own.usable) return { kind: "own", label: planTraceScaleLabel(own) };
  // The middle of the page lies in a view at another scale: the plan around it keeps the page's own.
  if (own.reason === "other_view" && scale?.denominator && (scale.status === "verified" || (scale.status === "format" && input.measure === "surface"))) {
    return { kind: "own", label: planTraceScaleLabel({ usable: true, denominator: scale.denominator, provenance: { kind: "page", status: scale.status } }) };
  }
  const contradicted = own.reason === "page_contradicted" || own.reason === "contradicted_here" || own.reason === "excluded_view";
  if (hand && !contradicted) {
    const posed = planTraceScale({ scale, hand, size, shape: probe });
    if (posed.usable) return { kind: "hand", label: planTraceScaleLabel(posed), reason: own.sentence };
    return { kind: "none", reason: posed.sentence, canPose: true };
  }
  return { kind: "none", reason: own.sentence, canPose: !contradicted };
}

/** The scale refusal a typed dimension gets before it is sent (the server says the same). */
export const HAND_SCALE_TYPED_REFUSALS = {
  length: "Saisissez une longueur réelle positive.",
  short: PLAN_TRACE_SCALE_REFUSALS.hand_too_short,
  implausible: PLAN_TRACE_SCALE_REFUSALS.hand_implausible,
} as const;

/** A length typed in French (« 2,50 »), or null. */
export function parseTypedLength(text: string) {
  const value = Number(text.trim().replace(/\s/g, "").replace(",", "."));
  return text.trim() && Number.isFinite(value) && value > 0 && value <= 100_000 ? value : null;
}

/**
 * Whether the tracés of a poste may be retained on the plan shown through « Saisir une quantité », the entry it already
 * carries there, and why not otherwise, in one sentence: the item table's rule of an entry's plans (entryPlans) — a
 * plan sent, a poste measured there, a reading under way or none — and the member's right.
 */
export function handMeasureRetain(input: { line: ItemTableLine; planKey: string; canReview: boolean; offered: boolean }) {
  const plan = entryPlans(input.line).find((entry) => entry.key === input.planKey) ?? null;
  const entry = plan?.entry ? { quantity: plan.entry.quantity, unit: plan.entry.unit } : null;
  const affaireEntry = input.line.entry?.scope === "affaire" || Boolean(input.line.wholeEntry);
  return { refusal: handRetainRefusal(plan, input), entry, affaireEntry };
}

/**
 * Why tracés may not be retained as an entry on a plan, from that plan's entry eligibility as the item table gives it
 * (entryPlans, or the selection's `entryPlans` read again), and the member's right; null when they may. One rule for
 * the measures' panel and « Tracer puis choisir ».
 */
export function handRetainRefusal(plan: { reason?: string } | null, input: { canReview: boolean; offered: boolean }) {
  return !input.canReview ? HAND_MEASURE_SENTENCES.reader
    : !plan ? HAND_MEASURE_SENTENCES.noReading
      : plan.reason === "Plan déjà envoyé au devis" ? HAND_MEASURE_SENTENCES.frozen
        : plan.reason === "Poste déjà mesuré" ? HAND_MEASURE_SENTENCES.alreadyMeasured
          : plan.reason === "Lecture en cours" ? HAND_MEASURE_SENTENCES.readingRunning
            : plan.reason ? HAND_MEASURE_SENTENCES.noReading
              : !input.offered ? HAND_MEASURE_SENTENCES.notOffered : null;
}

/**
 * The page a command of the tracés names: the copy of the plan, the page and its descriptor. A page already registered
 * keeps the descriptor it was registered with; a new one gets exactly the counted marks' descriptor of the same page
 * frame (countPageGeometry, what CountMarksScope sends): the page row is shared with the marks and never changes, and a
 * descriptor a float digit away would be refused for ever or would block the marks of that page.
 */
export function handMeasureCommandPage(input: {
  plan: { logicalId: string; planFileId: string; generation: string | null; contentSha256: string };
  page: number;
  registered: PlanTraceCommandPage["geometry"] | null;
  frameGeometry: Parameters<typeof countPageGeometry>[0] | null;
}): PlanTraceCommandPage | null {
  const marks = input.frameGeometry ? countPageGeometry(input.frameGeometry) : null;
  // The marks' own numbers, copied as they are (the tuple only loses its readonly mark).
  const geometry = input.registered ?? (marks ? { ...marks, view_box: [...marks.view_box] as [number, number, number, number] } : null);
  if (!geometry) return null;
  return { plan_logical_id: input.plan.logicalId, plan_file_id: input.plan.planFileId, plan_generation: input.plan.generation,
    plan_content_sha256: input.plan.contentSha256, page: input.page, geometry };
}

/**
 * Two followed runs are one path when every vertex of each lies within this of the other, in page points, and their
 * lengths agree within twice it. A run taken again from the same strokes gives the same vertices up to the rounding of
 * their normalised coordinates (far under 0.01 pt), whichever end it was walked from; the run index itself joins ends
 * within 0.25 pt (DRAWN_RUN_RULES.vertexSnapPt), so twice that covers an end joined on either side. It stays well under
 * the 1.7 pt between a pipe and the edge of its insulation drawn beside it, and a part of a run (a branch, a stretch
 * past a tee) is no match: the longer one has vertices far from the shorter.
 */
export const SAME_PATH_TOLERANCE_PT = 0.5;

/** Whether two polylines of a page are the same path, in either direction of travel. */
export function samePlanPath(a: readonly PlanTracePoint[], b: readonly PlanTracePoint[], size: PlanPageSize,
  tolerance = SAME_PATH_TOLERANCE_PT) {
  if (a.length < 2 || b.length < 2) return false;
  if (Math.abs(lengthInPoints(a, size) - lengthInPoints(b, size)) > 2 * tolerance) return false;
  const lies = (from: readonly PlanTracePoint[], on: readonly PlanTracePoint[]) => from.every((point) =>
    distanceToPlanTrace({ kind: "length", points: [...on] }, toPagePoint(point, size), size) <= tolerance);
  return lies(a, b) && lies(b, a);
}

/**
 * Whether a run lies entirely on tracés already laid, in page points within SAME_PATH_TOLERANCE_PT, whatever the
 * direction they were drawn in and however many of them it takes: a run that a path across several runs already
 * covers, or a stretch of a longer run already taken, is measured. It is checked along the run, a point every
 * tolerance at most (so a gap between two tracés wider than twice it is found), only against the tracés whose box
 * meets the run's. A run only partly covered is not: its uncovered part would go unmeasured.
 */
export function coveredByPlanPaths(run: readonly PlanTracePoint[], paths: ReadonlyArray<readonly PlanTracePoint[]>, size: PlanPageSize,
  tolerance = SAME_PATH_TOLERANCE_PT) {
  if (run.length < 2 || !paths.length) return false;
  const page = run.map((point) => toPagePoint(point, size));
  const box = (points: readonly { x: number; y: number }[]) => points.reduce((b, p) => ({ x0: Math.min(b.x0, p.x), y0: Math.min(b.y0, p.y),
    x1: Math.max(b.x1, p.x), y1: Math.max(b.y1, p.y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  const own = box(page);
  const near = paths.filter((path) => {
    if (path.length < 2) return false;
    const other = box(path.map((point) => toPagePoint(point, size)));
    return other.x0 <= own.x1 + tolerance && other.x1 >= own.x0 - tolerance && other.y0 <= own.y1 + tolerance && other.y1 >= own.y0 - tolerance;
  });
  if (!near.length) return false;
  const onSome = (point: { x: number; y: number }) => near.some((path) =>
    distanceToPlanTrace({ kind: "length", points: [...path] }, point, size) <= tolerance);
  for (let index = 1; index < page.length; index += 1) {
    const from = page[index - 1]!, to = page[index]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / tolerance));
    for (let step = 0; step <= steps; step += 1) {
      if (!onSome({ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps })) return false;
    }
  }
  return true;
}

/**
 * The decimals of a normalised coordinate a command carries: 9, a billionth of the page, under a nanometre of an A0
 * sheet's paper (1189 mm × 10⁻⁹), far below any drawing's precision. Without it, a run clipped at a page edge can give
 * 7.45e-19, which the database refuses (more than 30 decimals).
 */
export const HAND_COORDINATE_DECIMALS = 9;
const SCALE = 10 ** HAND_COORDINATE_DECIMALS;
const round = (value: number) => {
  const rounded = Math.round(value * SCALE) / SCALE;
  return Object.is(rounded, -0) ? 0 : rounded;
};
/** A normalised point rounded to HAND_COORDINATE_DECIMALS, -0 written 0. */
export const roundPlanTracePoint = (point: PlanTracePoint): PlanTracePoint => ({ x: round(point.x), y: round(point.y) });

/** A command with every coordinate it carries (a tracé's points, a hand scale's two ends) rounded to 9 decimals. */
export function roundPlanTraceCommand(command: PlanTraceCommand): PlanTraceCommand {
  return { ...command, gestures: command.gestures.map((gesture) => {
    if (gesture.type === "add") return { ...gesture, points: gesture.points.map(roundPlanTracePoint) };
    if (gesture.type === "set_scale") return { ...gesture, from: roundPlanTracePoint(gesture.from), to: roundPlanTracePoint(gesture.to) };
    return gesture;
  }) };
}

/**
 * Whether the hand scale of a page is frozen: a poste with a live tracé on it was sent to the estimate (the database then
 * refuses to pose, replace or clear it, for every poste, since it would change that poste's values).
 */
export function pageScaleFrozen(page: { traces: ReadonlyArray<{ itemId: string }> } | null, sentItemIds: readonly string[]) {
  return Boolean(page?.traces.some((trace) => sentItemIds.includes(trace.itemId)));
}

/**
 * Why a total may not be retained yet, or null: a tracé of the poste on this plan without a value (its page has no usable
 * scale) would leave the entry short; a total that rounds to nothing in the poste's unit retains nothing.
 */
export function retainBlocked(sum: { leftOut: number }, quantity: number | null) {
  if (sum.leftOut > 0) {
    return sum.leftOut === 1 ? "1 tracé sans échelle : posez l’échelle de sa page avant de retenir."
      : `${sum.leftOut} tracés sans échelle : posez l’échelle de leur page avant de retenir.`;
  }
  return quantity !== null && quantity <= 0 ? HAND_MEASURE_SENTENCES.totalNil : null;
}

/**
 * Whether the detail of a poste offers the hand measures: a poste in a metric length or in m², on the exact copy a
 * reading sealed or, on a plan no reading answered, the dossier's copy the affaire's confirmed preparation names (its
 * digest and copy known, its bytes served), from the métré table as in the review of an analysis
 * (the same plan, the same right, checked again by the database's command), never on an earlier reading, on a sent
 * revision's proof, nor while the poste is withdrawn or hidden.
 */
export function handMeasuresOffered(input: { earlierReading: boolean; sentRevision: boolean; blocked: boolean;
  hidden: boolean; unit: string | null | undefined; documentUnavailable: boolean; contentSha256: string | null | undefined;
  planFileId: string | null | undefined; dossier?: boolean; pageCount?: number | null }) {
  return !input.earlierReading && !input.sentRevision && !input.blocked && !input.hidden
    && isHandMeasureUnit(input.unit) && !input.documentUnavailable && Boolean(input.contentSha256 && input.planFileId)
    && !dossierWithoutBound(input);
}

/**
 * A dossier's copy whose last page no source records (the confirmed source carries the dossier's count, which a launch
 * requires, and no launch's manifest counted it): the database writer refuses a tracé on it at every page. A launch of
 * its analysis records its count.
 */
function dossierWithoutBound(input: { dossier?: boolean; pageCount?: number | null }) {
  return input.dossier === true && !input.pageCount;
}

/**
 * Why the detail of a poste cannot offer hand measures on the plan right now, in priority order; returns `null` when
 * `handMeasuresOffered(input)` is true. `dossier`: the plan shown is the dossier's current copy (no reading of the poste
 * on it), whose digest is known only when the affaire's confirmed preparation names that copy, and whose `pageCount` is its
 * last page as the database writer resolves it (none: no source counted it, until a launch of its analysis does).
 */
export function handMeasuresUnavailableReason(input: { earlierReading: boolean; sentRevision: boolean; blocked: boolean;
  hidden: boolean; unit: string | null | undefined; documentUnavailable: boolean; contentSha256: string | null | undefined;
  planFileId: string | null | undefined; dossier?: boolean; pageCount?: number | null;
  /** The poste has no reading on the plan shown (« plan »), or on any plan (« any »): no copy is sealed to trace on. */
  unread?: "plan" | "any" | null }): string | null {
  if (input.sentRevision) {
    return "Ce métré a été envoyé en devis : le tracé sur le plan est verrouillé.";
  }
  if (input.earlierReading) {
    return "Une lecture plus récente remplace celle-ci : le tracé est désactivé sur une lecture antérieure.";
  }
  if (input.hidden) {
    return "Ce poste est masqué : affichez-le pour tracer sur le plan.";
  }
  if (input.blocked) {
    // Blocked covers a poste whose state is unknown, gone from the list, a list not read, or an address that names no
    // reading of the poste: none of them says the poste was withdrawn.
    return "Ce poste ne peut pas être lu sur ce plan pour le moment : le tracé est désactivé.";
  }
  // A poste nobody read has no sealed copy: saying its plan « is not available » would blame the plan. On a plan no reading
  // of the poste answered, the dossier's copy is traced on once the confirmed preparation names it (its digest known). A
  // poste the tracé never serves keeps its unit as the reason: neither a reading nor a confirmation would bring it the tool.
  const handUnit = isHandMeasureUnit(input.unit);
  if (input.unread === "any" && handUnit) return HAND_MEASURES_NEVER_READ_REASON;
  const copyless = input.documentUnavailable || !input.contentSha256 || !input.planFileId;
  if (copyless && handUnit && (input.unread === "plan" || input.dossier) && !input.documentUnavailable) {
    return HAND_MEASURES_PLAN_UNREAD_REASON;
  }
  if (copyless && (handUnit || !input.unread)) {
    return "Le plan source de ce poste n’est pas disponible pour le tracé.";
  }
  if (dossierWithoutBound(input)) {
    return "Le nombre de pages de ce plan n’est pas connu : lancez son analyse depuis « Préparer le métré », puis tracez dessus.";
  }
  if (!isHandMeasureUnit(input.unit)) {
    const unit = input.unit?.trim();
    return unit
      ? `Unité « ${unit} » : le tracé s’applique aux postes en longueur (m, cm, mm) ou en surface (m²).`
      : "Le tracé s’applique aux postes mesurés en longueur (m, cm, mm) ou en surface (m²).";
  }
  return null;
}

/** Why no hand tool serves a poste that no reading of the métré has covered yet: the tracé is laid on a reading's plan. */
export const HAND_MEASURES_NEVER_READ_REASON =
  "Ce poste n’a encore été lu sur aucun plan : le tracé à la main se fait sur le plan d’une lecture du métré.";
export const HAND_MEASURES_PLAN_UNREAD_REASON =
  "Ce poste n’a pas encore été lu sur ce plan : confirmez le plan dans « Paramètres du métré » pour tracer dessus.";
