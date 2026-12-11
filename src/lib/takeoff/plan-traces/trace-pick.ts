import { foldSubNetwork, parsePipeLabel, subNetworkOfLabel } from "../vectors/vocabulary";
import type { NetworkCode } from "../trade-keys";
import type { ItemTracesSeen } from "@/lib/takeoff/item-table-contracts";
import type { PlanTracesView } from "@/lib/takeoff/plan-traces/api-contracts";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import {
  entryAgrees,
  formatHandQuantity,
  handMeasureNote,
  handMeasureOf,
  HAND_MEASURE_SENTENCES,
  quantityInUnit,
  retainBlocked,
  type HandMeasure,
} from "@/lib/takeoff/plan-traces/hand-measures";
import { sumPlanTraceValues, type PlanTraceSum, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { MANUAL_POSTE_LABEL_MAX } from "@/lib/takeoff/manual-poste-contracts";
import { clueFromLabel, hasConflictingNominalSizes, rankPostesForClue, readPosteKey, type PlanClue, type PreselectionPoste } from "@/lib/takeoff/poste-preselection";
import {
  exclusionSentence,
  flaggedSentence,
  noteWithBandSentence,
  viewBandExclusion,
  type SharedBandExclusion,
  type SharedBandExclusionZone,
} from "@/lib/takeoff/shared-bands/bands";
import { plural } from "@/lib/text/plural";

export type PickedPipe = { action: "apply" | "retain"; dn: number; network: NetworkCode; labels: string[]; constraintLabels: string[] };
export function pipePosteMatches(poste: PreselectionPoste, pipe: PickedPipe) {
  const key = readPosteKey(poste);
  if (key.networks.length !== 1 || key.networks[0] !== pipe.network || parsePipeLabel(poste.label).unlistedFluid) return false;
  if (hasConflictingNominalSizes(poste.label) || key.sizes.length !== 1 || key.sizes[0].printed.replace(/\s/g, "").toUpperCase() !== `DN${pipe.dn}`) return false;
  const posteSub = [poste.label, ...poste.sectionPath.toReversed()].map(text => subNetworkOfLabel(text, pipe.network)).find(Boolean);
  return pipe.constraintLabels.every(label => {
    const source = clueFromLabel(label, { measure: "length", places: [] });
    const sub = subNetworkOfLabel(label, pipe.network);
    return (!posteSub || !sub || foldSubNetwork(posteSub) === foldSubNetwork(sub))
      && (!key.material || !source.material || key.material === source.material);
  });
}

/**
 * « Tracer puis choisir » (#1198): a length or a surface traced on the plan for no poste yet, kept on the page until the
 * member chooses what it is: added to a poste of the list, to a poste created from it, or erased. Pure: the screen's scope
 * holds the stroke (HandMeasuresScope, tool « pick ») and the window (TracePickWindow) the choice.
 *
 * Nothing is written before the choice. The tracé, once attached, is a tracé of that poste like any other; « … et
 * retenir » writes the poste's entry on this plan through « Saisir une quantité » with the rules of « Retenir »
 * (mesure-a-la-main.md): its total on this plan, the new tracé counted, « Calcul documenté », the tool's note. The choice
 * in the window is the member's confirmation. Nothing here reaches the plan reader, the assistant, WebMCP or a prompt.
 */

/** The stroke finished, the member to choose: its page, its measure, its points and its value on the page (null: unknown). */


export type TracePicked = { pipe?: PickedPipe; page: number; kind: HandMeasure; points: PlanTracePoint[]; value: PlanTraceValue | null };

export const TRACE_PICK_SENTENCES = {
  /** The tool's name, wherever it is offered. */
  tool: "Tracer puis choisir",
  help: "Tracez sans choisir de poste : à la fin du tracé, une fenêtre propose de l’ajouter à un poste, de créer un poste ou de l’effacer.",
  valueLater: "valeur lue à l’enregistrement",
  /** A page without tracés gives its own scale with its first command: its first tracé's value is not known before. */
  unknownValue: "La valeur de ce premier tracé de la page se lit à son enregistrement : ajoutez-le, puis retenez-le depuis « Mesures à la main ».",
  noPoste: "Aucun poste de la liste ne se mesure dans l’unité de ce tracé : créez-en un.",
  /** The window's one line, before the choice. */
  nothingSaved: "Rien n’est enregistré avant votre choix.",
  noPage: "Le plan n’est pas affiché : tracez sur la page dessinée.",
  erased: "Tracé effacé.",
  restored: "Tracé rétabli : choisissez de nouveau quoi en faire.",
  /** A poste created without an answer on this plan (no analysis takes it): its tracés are kept, never retained here. */
  listOnly: "Ce plan n’a pas d’analyse publiée qui puisse lire un nouveau poste : il est créé dans la liste, ses tracés y sont gardés sans être retenus.",
  sent: "Ce poste est envoyé au devis sur ce plan : ses tracés ne changent plus.",
  /** The total read once the tracé is laid differs from the one announced: the new one is offered, never written unseen. */
  totalChanged: "Le total de ce poste sur ce plan a changé depuis l’annonce : rien n’est encore retenu.",
  /** The tracés changed between the read and the write (the server's check): nothing written, the total read again. */
  tracesChanged: "Les tracés de ce plan ont changé pendant l’enregistrement : rien n’est encore retenu.",
  /** The entry changed since it was shown, and is now gone. */
  entryGone: "La saisie de ce poste sur ce plan a été retirée entre-temps : rien n’est encore retenu.",
  answerChanged: "Une nouvelle réponse de l’analyse vise ce poste sur ce plan depuis l’annonce, peut-être sur une autre copie du plan : "
    + "rien n’est encore retenu.",
} as const;

/** Another entry found than the one shown: what it is now, and what the member is asked to replace it with. */
export function tracePickEntryChanged(now: { quantity: number; unit: string }, offered: string) {
  const was = formatHandQuantity(now.quantity, now.unit);
  return `Une saisie de ${was} a été enregistrée entre-temps sur ce plan : rien n’est encore retenu. Remplacer la saisie de ${was} par ${offered} ?`;
}

/**
 * The net « … et retenir » writes, in metres or square metres: the poste's tracés of the measure on the copy (each valued by
 * the server under the scale it chose for its page), less what the bands' zones leave out; null when there is none (a
 * value refused, a surface a band cannot cut). The window announces it; the server derives it again with the same zones
 * (item-review-commands-server.ts).
 */
export function tracePickNet(view: PlanTracesView | null, itemId: string, measure: HandMeasure,
  zonesOf: ((page: number) => readonly SharedBandExclusionZone[]) | null): number | null {
  const { sum } = tracePickSaved(view, itemId, measure);
  if ("refused" in sum || !sum.counted) return null;
  const band = viewBandExclusion(view, itemId, measure, sum, zonesOf).excluded;
  if (band?.flagged) return null;
  return Math.max(0, sum.total - (band?.excluded ?? 0));
}

/**
 * What an entry computed from the tracés saw of them (item-table-contracts.ts, itemTracesSeen), from the view read once the
 * tracé is laid and the bands' zones it was read under: every page of the copy with its revision and its readings' fingerprint,
 * the zones of those pages, and the poste's net. Null when that net is not one.
 */
export function tracePickTracesSeen(view: PlanTracesView | null, itemId: string, measure: HandMeasure,
  zonesOf: ((page: number) => readonly SharedBandExclusionZone[]) | null = null): ItemTracesSeen | null {
  const net = tracePickNet(view, itemId, measure, zonesOf);
  if (!view || net === null) return null;
  const bands = zonesOf ? view.pages.flatMap((page) => {
    const zones = zonesOf(page.page);
    return zones.length ? [{ page: page.page, zones: zones.map((zone) => ({ outline: [...zone.outline], countedOn: zone.countedOn })) }] : [];
  }) : [];
  return { plan_content_sha256: view.planContentSha256.toLowerCase(),
    pages: view.pages.filter((page) => page.revision > 0)
      .map((page) => ({ page: page.page, revision: page.revision, ...(page.readingsSha256 ? { readings_sha256: page.readingsSha256 } : {}) })),
    ...(bands.length ? { bands } : {}),
    totals: [{ item_id: itemId.toLowerCase(), measure, total: net }] };
}

/** The zones an entry names, as the bands' reader gives them (`zonesOf`). */
export const tracesSeenZones = (seen: Pick<ItemTracesSeen, "bands">) => {
  const byPage = new Map((seen.bands ?? []).map((entry) => [entry.page, entry.zones]));
  return (page: number) => byPage.get(page) ?? [];
};

/** The words of a measure: what the tracé is, the unit it is read in, the unit a new poste starts with. */
export const TRACE_PICK_MEASURE_WORDS: Record<HandMeasure, { name: string; unit: string; units: readonly string[] }> = {
  length: { name: "Longueur", unit: "m", units: ["m", "ml"] },
  surface: { name: "Surface", unit: "m²", units: ["m²"] },
};

/** A poste of the list the tracé may go to: compatible by its unit, with why it ranks first when the plan's labels say so. */
export type TracePickPoste = { itemId: string; label: string; unit: string; reasons: string | null };

/**
 * The postes a tracé may be added to: those whose unit its measure serves (a length to a poste in metres, a surface to
 * one in m²), not sent on this plan; first the ones « Postes compatibles » ranks for the labels printed along the tracé,
 * best first with their reasons, then the others in the list's order. The first is the one preselected.
 */
export function tracePickPostes(postes: readonly PreselectionPoste[], measure: HandMeasure, clue: PlanClue | null,
  sent: readonly string[] = []): TracePickPoste[] {
  const frozen = new Set(sent.map((id) => id.toLowerCase()));
  const compatible = postes.filter((poste) => handMeasureOf(poste.expectedUnit) === measure && !frozen.has(poste.itemId.toLowerCase()));
  const ranked = rankPostesForClue(clue ? { ...clue, measure } : null, compatible);
  const reasons = new Map(ranked.map((match) => [match.itemId, match.reasons]));
  const order = [...ranked.map((match) => match.itemId), ...compatible.map((poste) => poste.itemId).filter((id) => !reasons.has(id))];
  const byId = new Map(compatible.map((poste) => [poste.itemId, poste]));
  return order.map((itemId) => {
    const poste = byId.get(itemId)!;
    return { itemId, label: poste.label, unit: poste.expectedUnit ?? "", reasons: reasons.get(itemId) ?? null };
  });
}

/** The name proposed for a poste created from the tracé: the first label printed beside it, as printed; empty without one. */
export function tracePickName(clue: PlanClue | null) {
  const printed = clue?.printed?.split(" / ")[0]?.replace(/\s+/g, " ").trim() ?? "";
  return printed.slice(0, MANUAL_POSTE_LABEL_MAX);
}

/** Coordinates already stored for the same vector run, including a walk from the opposite end. */
export function samePipePoints(a: readonly PlanTracePoint[], b: readonly PlanTracePoint[]): boolean {
  const close = (p: PlanTracePoint, q: PlanTracePoint) => Math.abs(p.x - q.x) <= 1e-6 && Math.abs(p.y - q.y) <= 1e-6;
  return a.length === b.length && (a.every((p, i) => close(p, b[i])) || a.every((p, i) => close(p, b[b.length - 1 - i])));
}

export function appliedPipeTrace(view: PlanTracesView | null, itemId: string | null, page: number, points: readonly PlanTracePoint[]) {
  return view?.pages.find((p) => p.page === page)?.traces.find((t) => t.itemId === itemId
    && t.origin === "drawing" && t.kind === "length" && samePipePoints(t.points, points));
}

/**
 * A poste's tracés of the measure on this copy of the plan, the tracé picked added: their sum, and the pages that carry
 * them. A poste not yet in the list (being created) has only the tracé picked.
 */
export function tracePickSum(view: PlanTracesView | null, itemId: string | null, picked: TracePicked): { sum: PlanTraceSum; pages: number[] } {
  if (picked.pipe && itemId && appliedPipeTrace(view, itemId, picked.page, picked.points)) {
    return tracePickSaved(view, itemId, picked.kind);
  }
  const own = itemId && view ? view.pages.flatMap((page) => page.traces
    .filter((trace) => trace.itemId.toLowerCase() === itemId.toLowerCase() && trace.kind === picked.kind)
    .map((trace) => ({ page: page.page, value: trace.value as PlanTraceValue }))) : [];
  const values = [...own.map((entry) => entry.value),
    picked.value ?? { measure: picked.kind, refused: TRACE_PICK_SENTENCES.unknownValue }];
  return { sum: sumPlanTraceValues(values), pages: [...new Set([...own.map((entry) => entry.page), picked.page])] };
}

/** The poste's tracés of a measure already saved on this copy (once the tracé picked is added): their sum and pages. */
export function tracePickSaved(view: PlanTracesView | null, itemId: string, kind: HandMeasure): { sum: PlanTraceSum; pages: number[] } {
  const own = view ? view.pages.flatMap((page) => page.traces
    .filter((trace) => trace.itemId.toLowerCase() === itemId.toLowerCase() && trace.kind === kind)
    .map((trace) => ({ page: page.page, value: trace.value as PlanTraceValue }))) : [];
  return { sum: sumPlanTraceValues(own.map((entry) => entry.value)), pages: [...new Set(own.map((entry) => entry.page))] };
}

/** The copy's tracés as they would be with the tracé picked laid for the poste: what the shared bands are read on. */
export const TRACE_PICK_DRAFT_ID = "00000000-0000-4000-8000-000000000000";
export function tracePickView(view: PlanTracesView | null, itemId: string, picked: TracePicked): PlanTracesView | null {
  if (!view || !picked.value || "refused" in picked.value || (picked.pipe && appliedPipeTrace(view, itemId, picked.page, picked.points))) return view;
  const trace = { id: TRACE_PICK_DRAFT_ID, itemId, kind: picked.kind, origin: "hand" as const, points: picked.points,
    createdBy: view.viewerId, createdAt: new Date(0).toISOString(), value: picked.value };
  return { ...view, pages: view.pages.some((page) => page.page === picked.page)
    ? view.pages.map((page) => (page.page === picked.page ? { ...page, traces: [...page.traces, trace] } : page))
    : view.pages };
}

/** What « … et retenir » retains, said on its button before the gesture; or why it is not offered, « Ajouter » alone then. */
export type TracePickRetain =
  | {
    kind: "offer";
    /** The total in the poste's unit, two decimals. */
    quantity: number;
    /** « 32,40 m ». */
    shown: string;
    counted: number;
    /** The poste's entry on this plan it replaces (« Remplacer la saisie »), when it says another quantity. */
    replaces: { quantity: number; unit: string } | null;
    note: string;
    /** « Retenir 32,40 m (3 tracés sur ce plan) », « Remplacer la saisie (18,00 m) par 32,40 m (3 tracés sur ce plan) ». */
    label: string;
  }
  | { kind: "unavailable"; reason: string };

/**
 * « … et retenir », by the rules of « Retenir » (mesure-a-la-main.md, handRetainState): offered where the entry is offered
 * for the poste on this plan (`refusal`, handRetainRefusal), the unit served, every tracé valued and the total not nil.
 * A poste measured by the analysis on this plan is refused there (the tracés locate it). An entry already there that
 * says another quantity is replaced, and the button says so; one that says the same leaves nothing to retain.
 * `band`: what the shared bands of the sheets leave out of the poste's tracés (the tracé picked laid: tracePickView), said
 * after the note; a surface they could not cut blocks the total, as in « Retenir ».
 */
export function tracePickRetain(input: { unit: string; measure: HandMeasure; sum: PlanTraceSum; pages: readonly number[];
  refusal: string | null; entry: { quantity: number; unit: string } | null;
  band?: SharedBandExclusion | null; documentPipe?: boolean }): TracePickRetain {
  const unavailable = (reason: string): TracePickRetain => ({ kind: "unavailable", reason });
  if (input.refusal) return unavailable(input.refusal);
  if (handMeasureOf(input.unit) !== input.measure) return unavailable(HAND_MEASURE_SENTENCES.unitNotServed);
  if ("refused" in input.sum) return unavailable(input.sum.refused);
  // A surface whose part in a band cannot be told exactly: no total that might count the band twice (handRetainState).
  if (input.band?.flagged) return unavailable(flaggedSentence(input.band.flagged));
  const total = Math.max(0, input.sum.total - (input.band?.excluded ?? 0));
  const quantity = quantityInUnit(total, input.unit);
  if (quantity === null) return unavailable(HAND_MEASURE_SENTENCES.unitNotServed);
  const blocked = retainBlocked(input.sum, quantity);
  if (blocked) return unavailable(blocked);
  const shown = formatHandQuantity(quantity, input.unit);
  const counted = input.sum.counted;
  const where = `${plural(counted, "tracé", "tracés")} sur ce plan`;
  const entry = input.entry;
  if (entry && entryAgrees(entry, total, input.unit) && !input.documentPipe) {
    return unavailable(`La saisie de ce plan dit déjà ${shown} : il n’y a rien à retenir de plus.`);
  }
  const base = handMeasureNote({ counted, pages: input.pages, provenances: input.sum.provenances, leftOut: input.sum.leftOut });
  const note = input.band && input.band.excluded > 0 ? noteWithBandSentence(base, exclusionSentence(input.band)) : base;
  return {
    kind: "offer", quantity, shown, counted, replaces: entry ? { quantity: entry.quantity, unit: entry.unit } : null, note,
    label: entry ? `Remplacer la saisie (${formatHandQuantity(entry.quantity, entry.unit)}) par ${shown} (${where})`
      : `Retenir ${shown} (${where})`,
  };
}

/** What the poste's screen says once the choice is written: where the tracé went, and what was retained. */
export function tracePickDoneSentence(done: { label: string; created: boolean; retained: string | null; attached?: boolean }) {
  // A poste created whose tracé was then let go: the poste stays, the tracé is not on it (« Rétablir » takes it up again).
  if (done.attached === false) return `Poste « ${done.label} » créé, tracé non rattaché : « Rétablir » le reprend.`;
  const laid = done.created ? `Poste « ${done.label} » créé avec ce tracé` : `Tracé ajouté à « ${done.label} »`;
  return done.retained ? `${laid} : ${done.retained} retenus sur ce plan.` : `${laid}.`;
}

/**
 * Why « Tracer puis choisir » is greyed, in priority order, with the sentence its tooltip and its tap say; null when it
 * may be used. `outside`: why the detail offers no tracé on this plan at all (the plan neither read nor confirmed in the
 * preparation, an earlier reading, a sent revision, a plan unavailable: handMeasuresUnavailableReason without the unit,
 * which only the poste's own tools depend on). Then the tracés' read and the member's right on the plan shown: a plan
 * sent to the estimate, a role that only reads, a page whose geometry is unknown. A page without a usable scale is no
 * reason: the scale is posed first, as for « Tracer ».
 */
export function tracePickUnavailableReason(input: {
  outside: string | null;
  status: "loading" | "ready" | "error" | "refused" | null;
  readOnly: string | null;
  pointingBlocked: string | null;
  planSent: boolean;
}): string | null {
  if (input.outside) return input.outside;
  if (input.status === null) return "Ce plan ne reçoit pas de tracé pour le moment.";
  if (input.status === "loading") return "Chargement des tracés du plan…";
  if (input.status === "error") return "Les tracés n’ont pas pu être lus : rechargez le plan pour réessayer.";
  if (input.planSent) return HAND_MEASURE_SENTENCES.frozen;
  if (input.status === "refused" || input.readOnly) return input.readOnly ?? "Droits insuffisants : le tracé sur ce plan n’est pas autorisé.";
  if (input.pointingBlocked) return input.pointingBlocked;
  return null;
}
