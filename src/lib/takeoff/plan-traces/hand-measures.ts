import { countPageGeometry } from "@/lib/takeoff/count-marks-view";
import { entryPlans } from "@/lib/takeoff/item-entry-choice";
import type { PlanTraceCommandPage } from "@/lib/takeoff/plan-traces/api-contracts";
import type { ItemTableLine } from "@/lib/takeoff/item-table";
import type { PlanTraceHandScale, PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { DRAWN_STROKES_REFUSALS } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { distanceToPlanTrace, lengthInPoints, toPagePoint, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { PLAN_TRACE_SCALE_REFUSALS, planTraceScale, planTraceScaleLabel } from "@/lib/takeoff/plan-traces/scale";
import { metresPerLengthUnit } from "@/lib/takeoff/units";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { plural } from "@/lib/text/plural";

/**
 * The hand measures of a length poste on its plan (the detail of a poste): what the tools feel on the screen, what they
 * say, and what « retenir » writes. Pure: the screen's scope (src/components/takeoff/hand-measures) holds the state.
 *
 * Nothing here, nor any value it derives, ever reaches the plan reader, the assistant, WebMCP or a model prompt: it is
 * the estimator's own measure.
 */

/** Distances felt on the screen, in CSS pixels: a vertex snaps onto a printed stroke within `snap`; a click takes the
 *  run under it within a pen's or a mouse's precision, or half a 44 px finger target on a coarse pointer. */
export const HAND_MEASURE_TOLERANCE_PX = { snap: 6, pick: { mouse: 6, pen: 8, touch: 22 } } as const;

/** A second tap this soon and this close to the first is a double tap (it ends the stroke; it lays no vertex). */
export const HAND_MEASURE_DOUBLE_TAP = { ms: 450, px: 12 } as const;

export type HandMeasurePointer = "mouse" | "pen" | "touch";

/** The tolerance of a pick for a pointer: a finger is wide, a pen and a mouse are precise. */
export function handPickTolerancePx(pointer: HandMeasurePointer) {
  return HAND_MEASURE_TOLERANCE_PX.pick[pointer];
}

/** Whether a tap ends a stroke: it follows the previous one within the double tap's time and distance. */
export function isSecondTap(previous: { at: number; x: number; y: number } | null, next: { at: number; x: number; y: number }) {
  return previous !== null && next.at - previous.at <= HAND_MEASURE_DOUBLE_TAP.ms
    && Math.hypot(next.x - previous.x, next.y - previous.y) <= HAND_MEASURE_DOUBLE_TAP.px;
}

/** What the member reads, word for word. */
export const HAND_MEASURE_SENTENCES = {
  readingStrokes: "Lecture des traits du plan…",
  tooDense: DRAWN_STROKES_REFUSALS.tooDense,
  noStrokes: "Cette page n’a aucun trait dessiné à suivre : tracez par-dessus.",
  strokesFailed: "Les traits de cette page n’ont pas pu être lus : tracez par-dessus.",
  noStrokeHere: "Aucun trait sous ce point.",
  alreadyTaken: "Ce parcours est déjà mesuré pour ce poste.",
  traceHelp: "Touchez le plan pour poser chaque point, puis « Terminer ».",
  followHelp: "Touchez un trait du plan pour prendre son parcours.",
  scaleHelp: "Pointez les deux extrémités d’une cote imprimée sur le plan.",
  scaleSecondPoint: "Pointez l’autre extrémité de la cote.",
  scaleLength: "Saisissez la longueur réelle de la cote pointée.",
  tooFewPoints: "Posez au moins deux points pour terminer le tracé.",
  stale: "Les tracés de cette page ont changé : relisez-les avant de continuer.",
  network: "Le tracé n’a pas pu être enregistré : vérifiez la connexion, puis réessayez.",
  readFailed: "Les tracés de ce plan n’ont pas pu être lus.",
  pageChanged: "Ce plan ne correspond plus à la page sur laquelle ces tracés ont été posés : ils se consultent sans tracer.",
  noGeometry: "La géométrie de cette page n’a pas pu être lue : ses tracés se consultent sans tracer.",
  frozen: "Plan envoyé au devis : ces tracés ne changent plus.",
  scaleUnknown: "L’échelle de cette page se lit avec son premier tracé : tracez, ou posez l’échelle sur une cote connue.",
  alreadyMeasured: "Ce poste a déjà une mesure sur ce plan : les tracés la localisent, ils ne s’y ajoutent pas.",
  readingRunning: "Une lecture de ce poste est en cours sur ce plan : retenez les tracés quand elle sera finie.",
  noReading: "Ce plan n’a pas de lecture de ce poste : les tracés ne peuvent pas y être retenus comme saisie.",
  reader: "Un opérateur du métré de l’affaire peut retenir ces tracés comme quantité.",
  notOffered: "La saisie d’une quantité n’est pas offerte pour ce poste sur ce plan.",
  unitNotLength: "L’unité attendue de ce poste n’est pas une longueur : ses tracés ne se retiennent pas.",
  entryMatches: "La saisie correspond aux tracés.",
  replaceEntry: "« Saisir une quantité » remplace la saisie de ce plan par le total des tracés, après votre confirmation.",
  affaireEntry: "Ce poste a une saisie pour toute l’affaire : elle garde la priorité sur une saisie de ce plan tant qu’elle n’est pas rattachée à un plan ou retirée.",
  noTraces: "Aucun tracé de ce poste sur cette page.",
  clearScale: "Les valeurs de cette page qui reposent sur elle passent « Sans échelle », et une saisie retenue d’après elles ne correspondra plus aux tracés.",
} as const;

/** Two decimals, French: « 20,50 ». */
const FIGURE = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
export const formatHandFigure = (value: number) => FIGURE.format(value);
/** « 20,50 m », in the poste's own unit as written. */
export const formatHandQuantity = (value: number, unit: string) => `${formatHandFigure(value)} ${unit.trim()}`;

/** A total in metres in the poste's unit, to two decimals (what the entry starts with); null for a unit that is no length. */
export function quantityInUnit(metres: number, unit: string | null | undefined): number | null {
  const factor = metresPerLengthUnit(unit);
  if (factor === null || !Number.isFinite(metres)) return null;
  return Math.round((metres / factor) * 100) / 100;
}

/** Whether an entry and the tracés' total say the same quantity: the entry in a length unit, equal to two decimals. */
export function entryAgrees(entry: { quantity: number; unit: string }, totalMetres: number, unit: string) {
  const factor = metresPerLengthUnit(entry.unit);
  const shown = quantityInUnit(totalMetres, unit);
  if (factor === null || shown === null) return false;
  const entryInUnit = quantityInUnit(entry.quantity * factor, unit);
  return entryInUnit !== null && Math.abs(entryInUnit - shown) < 0.005;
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
 * (« page vérifiée · 1/50 »); else the scale posed by hand on it, if any; else the sentence that says why a scale is to
 * be posed. A page whose own reading is contradicted is not offered a hand scale: its calibration is to be corrected.
 */
export type HandScaleOffer =
  /** A page without tracés has no state yet: the reader gives its own scale with its first command. */
  | { kind: "unknown" }
  | { kind: "own"; label: string }
  | { kind: "hand"; label: string; reason: string }
  | { kind: "none"; reason: string; canPose: boolean };

export function handScaleOffer(input: { registered: boolean; scale: PageScale | null; hand: PlanTraceHandScale | null;
  size: PlanPageSize }): HandScaleOffer {
  const { scale, hand, size } = input;
  if (!input.registered) return { kind: "unknown" };
  // A probe: 1 % of the page's width across its middle, the main view of a page.
  const probe = { kind: "length" as const, points: [{ x: 0.495, y: 0.5 }, { x: 0.505, y: 0.5 }] };
  const own = planTraceScale({ scale, hand: null, size, shape: probe });
  if (own.usable) return { kind: "own", label: planTraceScaleLabel(own) };
  const contradicted = own.reason === "page_contradicted" || own.reason === "contradicted_here";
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
  const refusal = !input.canReview ? HAND_MEASURE_SENTENCES.reader
    : !plan ? HAND_MEASURE_SENTENCES.noReading
      : plan.reason === "Plan déjà envoyé au devis" ? HAND_MEASURE_SENTENCES.frozen
        : plan.reason === "Poste déjà mesuré" ? HAND_MEASURE_SENTENCES.alreadyMeasured
          : plan.reason === "Lecture en cours" ? HAND_MEASURE_SENTENCES.readingRunning
            : plan.reason ? HAND_MEASURE_SENTENCES.noReading
              : !input.offered ? HAND_MEASURE_SENTENCES.notOffered : null;
  return { refusal, entry, affaireEntry };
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
