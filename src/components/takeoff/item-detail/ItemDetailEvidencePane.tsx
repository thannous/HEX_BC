"use client";

import type { AnalysisReviewEvidence } from "@/lib/takeoff/analysis-review";
import { ItemQuantityChoiceButtons, type ItemCountScope } from "@/components/takeoff/item-table/ItemQuantityChoice";
import { itemPlansRetained, type ItemQuantityChoice } from "@/lib/takeoff/item-table";
import { forwardRef, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";

import { uiFill, useUiLanguage } from "@/components/i18n/ui-copy";
import type { ItemDetailDocumentState } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { BimSurveyEvidenceLink } from "@/components/takeoff/item-table/BimSurveyEvidenceLink";
import { ItemDetailLocateMarks } from "@/components/takeoff/item-detail/ItemDetailLocateMarks";
import { PosteEntryCheck, PosteObtainTools, PosteRetainAction, PosteTraces, posteRetains, usePosteObtain } from "@/components/takeoff/item-detail/ItemDetailObtainQuantity";
import { ItemTableHistory } from "@/components/takeoff/item-table/ItemTableHistory";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DefinitionList } from "@/components/ui/definition-list";
import { KeyFigure } from "@/components/ui/key-figure";
import { OneLine } from "@/components/ui/one-line";
import { workspaceContent } from "@/components/workspace";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import type { ItemDetailPlanView } from "@/lib/takeoff/item-detail-contracts";
import { locatableObservations } from "@/lib/takeoff/count-mark-locate-contracts";
import { describeItemUncertainty, UNAVAILABLE_ITEM_REASON } from "@/lib/takeoff/item-uncertainty";
import {
  itemDetailPlanKeys,
  itemTotalPlanCount,
  type ItemDetailEntry,
  type ItemDetailGestureOffer,
  type ItemDetailLine,
  type ItemDetailObservation,
  ITEM_NEVER_READ_MESSAGE,
  type ItemDetailOfferedGesture,
  type ItemDetailPlanChoice,
} from "@/lib/takeoff/item-detail";
import {
  ITEM_DETAIL_GESTURE_LABELS,
  ITEM_DETAIL_OUTCOME_LABELS,
  isHandAnswer,
  itemDetailOutcomeLabel,
  formatItemDetailDate,
  formatItemDetailPages,
  itemDetailCategoryLabel,
  itemDetailIneligibilityLabel,
} from "@/lib/takeoff/item-detail-labels";
import { HAND_ANALYSIS_ITEM_STATE } from "@/lib/takeoff/hand-analysis-contracts";
import {
  ITEM_ANOMALY_LABELS,
  ITEM_DECISION_LABELS,
  ITEM_SET_ASIDE_REASON_LABELS,
  ITEM_UNIT_STATE_LABELS,
  describeItemLineState,
  formatItemQuantity,
  isHandMeasureLine,
  itemLineReasonLabel,
} from "@/lib/takeoff/item-table-labels";
import { CONFIDENCE_LEVEL_LABELS, quantityConfidence } from "@/lib/takeoff/quantity-review-policy";
import {
  describeItemGap,
  describeItemGapPercent,
  describeItemReference,
  ITEM_COMPARISON_LABELS as COMPARED,
  itemComparison,
  itemProofPage,
  type ItemListOrigin,
} from "@/lib/takeoff/item-comparison";
import { toUnitToken } from "@/lib/takeoff/units";
import { cn } from "@/lib/utils";

/**
 * The « Poste sélectionné » panel of the detail of an item, as the validated workshop board lays it (layout A,
 * 2026-12-08): the poste's meta line and name, its key figure with what it is (« 48,60 ml mesurés », « 12,40 ml
 * tracés », « — m · rien de mesuré sur ce plan »); while nothing is retained nor measured here, how to obtain it (trace,
 * follow a stroke, count, enter) and the tracés already laid, and once retained those tracés still, without the tools,
 * with whether the entry still says what they total; the terms between hairlines (measured, planned in the
 * DPGF, the gap, retained, the plan and its page, what the reading found); then folds closed at first: the proof (or why
 * the reading found nothing), the state, the source and the journal. The gestures that decide it stay pinned at the
 * panel's foot, the next one first.
 * An earlier reading (an old bookmark) shows nothing of the current one: neither its evidence, nor its decisions, nor
 * what was entered or journaled since.
 */

/** What a plan without a measure to retain says when the window offers no way to get one here. */
export const NO_MEASURE_SENTENCE = "Ce plan ne donne pas de mesure à retenir. Relisez le plan ou renseignez une saisie justifiée pour ce poste.";

type Props = {
  projectId: string;
  line: ItemDetailLine;
  choice: ItemDetailPlanChoice;
  plan: ItemDetailPlanView | null;
  /** Whether the plan's bytes were served (and, for a reading, their digest checked by the route) or not. */
  documentState: ItemDetailDocumentState;
  names: Record<string, string>;
  outsideFilter: boolean;
  /** What the affaire's list was made from (an item absent from a DPGF list says so); null when unknown. */
  listOrigin?: ItemListOrigin | null;
  /** The line covers every plan of the item (the affaire's scope): only then is it compared with the DPGF. */
  wholeAffaire?: boolean;
  /** Moves with each change of the item the detail made: the journal is read again with it. */
  historyVersion: number;
  entryScopeActions?: ReactNode;
  measureRetention?: ReactNode;
  /** « Mesurer ce poste », under the quantities. */
  measure?: ReactNode;
  /** « Supprimer ce poste », on a poste added by hand. */
  removal?: ReactNode;
  /**
   * « Retenir cette longueur » (VectorLengthRetain), offered at the foot where the poste has nothing to retain or accept
   * yet and no hand tracés of its own here.
   */
  vectorLength?: ReactNode;
  /**
   * « Couleur du réseau » (ColorNetwork): a pen of the page said to be a network, its length shown before it is kept;
   * under the tools, where the poste has no hand tracés of its own here.
   */
  colorNetwork?: ReactNode;
  /** « Liaisons verticales » in « Obtenir la quantité », on the tool's own rule (PosteVerticalLinks). */
  verticalLinks?: (() => void) | null;
  /**
   * The poste's vertical part under its quantities (PosteVerticalPartSection), told whether « Obtenir la quantité »
   * already offers the tool.
   */
  verticalPart?: ((obtainOffers: boolean) => ReactNode) | null;
  showPosteDecision: boolean;
  /** Accepting is the screen's next step (the ink button); a review has its own, the send. */
  primaryAccept: boolean;
  countScope?: ItemCountScope;
  retainedScope?: ItemCountScope;
  /** An analysis's own record of an earlier reading of the poste on this plan, shown as that reading's proof. */
  historicalEvidence?: AnalysisReviewEvidence | null;
  onRefused: (caught: unknown) => boolean;
  /** The member and scope reading the journal (the detail's reader): a new reader reads its own. */
  historyScope?: string;
  onObservation: (observation: ItemDetailObservation) => void;
  onPage: (page: number) => void;
  /**
   * What is offered on what is shown (the detail's one rule, the keys' too): an operator of the affaire's takeoff is
   * offered the gestures the line admits on its current state, a reader none. The page confirms and sends them by the
   * table's command.
   */
  decide: ItemDetailDecide;
  /**
   * For an earlier reading: whether the server proved that this analysis answered the item on this plan (`proven`), is
   * checking it (`pending`) or could not (`unproven`). Nothing calls it an earlier reading of the item before it is proven.
   */
  proof?: "pending" | "proven" | "unproven" | null;
  /** On a plan no reading answered: « Mesurer ce plan à la main », when the member may open it (HandAnalysisOpenControl). */
  handAnalysis?: ReactNode;
  /** What a poste no reading covered and no plan is offered to says (ITEM_NEVER_READ_MESSAGE by default). */
  neverReadMessage?: string;
};

export type ItemDetailDecide = {
  offer: (gesture: ItemDetailOfferedGesture) => ItemDetailGestureOffer;
  onGesture: (gesture: ItemDetailOfferedGesture, quantityChoice?: ItemQuantityChoice) => void;
  onImportBimSurvey?: () => void;
  inlineDisabled?: boolean;
};

/** The gestures offered as buttons, in the order of the list's keys (V, E, Q, I), each with the key of the list. */
const PANE_GESTURES = [
  ["accept_measured", "V"], ["set_aside", "E"], ["enter_quantity", "Q"], ["include_entry", "I"],
] as const satisfies ReadonlyArray<readonly [ItemDetailOfferedGesture, string]>;

/**
 * The gestures that decide the item, pinned at the foot of its panel. `primaryAccept`: the next step is the screen's ink
 * button, unless the screen has its own (a review's send). `lead`: the next step the window gives itself (« Retenir » the
 * tracés), first; `accepted`: the quantity « Valider » accepts; `enterAbove`: the entry is offered above, with the tools.
 */
function ItemDetailDecisionGroup({ line, decide, countScope = "current", primaryAccept, lead = null, accepted = null, enterAbove = false }: {
  line: ItemDetailLine; decide: ItemDetailDecide; countScope?: ItemCountScope; primaryAccept: boolean; lead?: ReactNode;
  accepted?: string | null; enterAbove?: boolean;
}) {
  const offers = PANE_GESTURES.map(([gesture, key]) => ({ gesture, key, offer: decide.offer(gesture) }));
  if (offers.some(({ offer }) => !offer.offered && offer.reason === "reader")) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="poste-detail-read-only">
        Lecture seule : un opérateur du métré de l’affaire décide de ce poste.
      </p>
    );
  }
  const open = offers.filter(({ gesture, offer }) => offer.offered && !(enterAbove && gesture === "enter_quantity"));
  if (!open.length && !lead) {
    if (decide.onImportBimSurvey) return <Button type="button" size="sm" variant="outline" disabled={decide.inlineDisabled}
      onClick={decide.onImportBimSurvey}>Importer un relevé BIM</Button>;
    if (enterAbove) return null;
    const reason = line.eligibility.accept_measured.reason ?? line.eligibility.set_aside.reason;
    return <p className="text-xs text-muted-foreground">Aucune décision ne s’applique à ce poste : {itemDetailIneligibilityLabel(reason)}.</p>;
  }
  const label = (gesture: ItemDetailOfferedGesture) => (gesture === "accept_measured" ? accepted ? `Valider ${accepted}` : "Valider"
    : ITEM_DETAIL_GESTURE_LABELS[gesture]);
  return (
    <div role="group" aria-label="Décider du poste" className="flex flex-wrap items-start gap-2">
      {lead}
      {open.some(({ gesture }) => gesture === "accept_measured") && line.quantityOptions ? <ItemQuantityChoiceButtons
        options={line.quantityOptions} countScope={countScope} onChoose={(choice) => decide.onGesture("accept_measured", choice)} /> : null}
      {open.filter(({ gesture }) => gesture !== "accept_measured" || !line.quantityOptions).map(({ gesture, key }) => (
        <Button key={gesture} size="sm" variant={gesture === "accept_measured" && primaryAccept ? "primary" : "outline"}
          className={cn("pointer-coarse:h-11", gesture === "accept_measured" ? "flex-1" : undefined)}
          title={`${label(gesture)} · touche ${key} dans la liste des postes`} onClick={() => decide.onGesture(gesture)}>
          {label(gesture)}
          <kbd aria-hidden="true" className="font-mono text-micro font-normal opacity-70">{key}</kbd>
        </Button>
      ))}
    </div>
  );
}

/** The tag of the item's panel: amber while it waits for a decision or its reading is uncertain, green once accepted. */
export function itemDetailTag(line: ItemDetailLine, { earlierOutcome, showPosteDecision }: {
  /** An earlier reading shown: its own outcome, not the item's current state. */
  earlierOutcome?: string | null; showPosteDecision: boolean;
}): { label: string; variant: "warning" | "success" | "neutral" } {
  if (earlierOutcome !== undefined) return { label: earlierOutcome ?? "Lecture antérieure", variant: "neutral" };
  const decision = showPosteDecision && line.decision !== "none" ? line.decision : null;
  const label = decision ? ITEM_DECISION_LABELS[decision] : describeItemLineState(line);
  const variant = decision === "accepted" ? "success"
    : decision === "pending" || (line.state === "uncertain" && !isHandMeasureLine(line)) ? "warning" : "neutral";
  return { label, variant };
}

const metaWords = (fact: string) => fact.split("/").map((word) => word.trim().toLocaleLowerCase("fr"));

/**
 * The meta line above the item's name, each fact said once: of its family and its section, one whose words the other
 * already holds is left out (« Plomberie / Réseaux » says « Plomberie »); its unit only when the figure under its name
 * shows another one.
 */
export function itemDetailMeta(line: Pick<ItemDetailLine, "family" | "sectionPath" | "expectedUnit">, figureUnit: string | null) {
  const facts = [line.family, line.sectionPath[0]].filter((fact): fact is string => Boolean(fact?.trim()));
  const covers = (wider: string, fact: string) => metaWords(fact).every((word) => metaWords(wider).includes(word));
  const said = facts.filter((fact, index) => !facts.some((other, at) => at !== index && covers(other, fact)
    && (other.length > fact.length || at < index)));
  return [...said, line.expectedUnit && line.expectedUnit !== figureUnit ? line.expectedUnit : null].filter(Boolean).join(" · ");
}

const who = (names: Record<string, string>, actorId: string) => names[actorId] ?? "un membre";
const ROLE_LABELS = { contribution: "Comptée", candidate: "Indice, non compté", alternative: "Autre lecture, non comptée" } as const;

const READING_STATUS: Record<string, string> = {
  pending: "lecture en attente", processing: "lecture en cours", completed: "lecture terminée", applied: "lecture terminée",
  failed: "lecture en échec", canceled: "lecture arrêtée",
};
const readCompleted = (status: string) => status === "completed" || status === "applied";

/**
 * What is known of the bytes shown: « verified » only once the attested route served them (it checks their digest), and
 * « read by this analysis » only for a reading that ran; the rest is said as it is.
 */
function sourceText(plan: ItemDetailPlanView, state: ItemDetailDocumentState) {
  const reading = plan.reading;
  const status = reading ? READING_STATUS[reading.status] ?? "lecture dans un état inconnu" : null;
  const pages = plan.plan.pagesRead.length ? ` Pages demandées : ${formatItemDetailPages(plan.plan.pagesRead)}.` : "";
  const finished = reading?.finishedAt && readCompleted(reading.status) ? ` Lecture terminée le ${formatItemDetailDate(reading.finishedAt)}.` : "";
  switch (plan.document.kind) {
    case "attested": {
      const what = reading && readCompleted(reading.status) ? "Octets lus par cette analyse" : `Copie scellée pour cette analyse (${status})`;
      const served = state === "served" ? `${what}, servis et vérifiés (empreinte conforme).`
        : state === "failed" ? "La copie scellée n’a pas pu être servie." : `${what} : ouverture en cours.`;
      return `${served}${finished}${pages}`;
    }
    case "dossier":
      return state === "failed" ? "La copie actuelle du dossier n’a pas pu être ouverte."
        : "Copie actuelle du dossier au moment de l’ouverture, signée pour vous.";
    default:
      return `Plan non affichable.${reading ? ` Analyse : ${status}.` : ""}`;
  }
}

function EntryText({ entry, names, projectId }: { entry: ItemDetailEntry; names: Record<string, string>; projectId: string }) {
  return (
    <>
      {formatItemQuantity(entry.quantity, entry.unit)} · {itemDetailCategoryLabel(entry.category)}
      {entry.note ? <> — <BimSurveyEvidenceLink projectId={projectId} note={entry.note} /></> : null} · {who(names, entry.actorId)}, le {formatItemDetailDate(entry.at)}
      {entry.previous ? ` · valeur antérieure ${formatItemQuantity(entry.previous.quantity, entry.previous.unit)}` : ""}
      {entry.category === "hypothesis" && !entry.included ? " · hypothèse non incluse" : ""}
    </>
  );
}

/**
 * A quiet disclosure of the panel. `lazy`: its content is mounted once opened (the journal is read then); otherwise it
 * stays in the page, closed.
 */
function Fold({ title, children, lazy = false, testId }: { title: string; children: ReactNode; lazy?: boolean; testId?: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details className="group text-sm" data-testid={testId} onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-control px-2 -mx-2 font-medium text-foreground-secondary
        transition-colors duration-[120ms] hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform duration-[180ms] group-open:rotate-90
          motion-reduce:transition-none" />
        {title}
      </summary>
      {!lazy || expanded ? <div className="space-y-2 pb-2 pt-1">{children}</div> : null}
    </details>
  );
}

/**
 * What the figure is, in a word agreeing with its unit and its quantity: « mesuré » under 2, « mesurés » from 2, and
 * the feminine for the units (« u », « pce ») that stand for « unités » and « pièces ».
 */
function stateWord(base: "mesuré" | "retenu" | "tracé", unit: string | null | undefined, quantity: number) {
  const feminine = ["u", "pce", "pc"].includes(toUnitToken(unit ?? ""));
  return `${base}${feminine ? "e" : ""}${Math.abs(quantity) >= 2 ? "s" : ""}`;
}

/** The first sentence of a reading's words: what the window's « Lecture » row says on one line. */
function firstSentence(text: string | null | undefined) {
  const trimmed = text?.trim();
  if (!trimmed) return null;
  return trimmed.split(/(?<=[.!?…])\s+/)[0] ?? trimmed;
}

export const ItemDetailEvidencePane = forwardRef<HTMLHeadingElement, Props>(function ItemDetailEvidencePane(
  { projectId, line, choice, plan, documentState, names, outsideFilter, listOrigin = null, wholeAffaire = true, historyVersion, onRefused, historyScope, onObservation, onPage,
    decide, entryScopeActions, measureRetention, measure, removal = null, vectorLength = null, colorNetwork = null, verticalLinks = null, verticalPart = null, showPosteDecision, primaryAccept, countScope = "current", retainedScope = "current", historicalEvidence = null, proof = null, handAnalysis = null, neverReadMessage = ITEM_NEVER_READ_MESSAGE }, heading) {
  // An earlier reading (an old bookmark) shows nothing of the current one: its answer, decision and entry are not its own.
  const earlier = choice.kind === "reading" && !choice.current;
  const reading = !earlier && (choice.kind === "reading" || choice.kind === "dossier") ? choice.reading : null;
  const currentAnswer = choice.kind === "reading" && choice.current ? reading?.answer ?? null : null;
  const unavailable = currentAnswer?.outcome === "uncertain" && (currentAnswer.uncertainty?.planUnavailable
    || (plan?.document.kind === "unavailable" && plan.document.reason === "not_available_to_you"));
  const answer = unavailable ? null : currentAnswer;
  // A plan opened by hand: its answer is a poste to measure, never a reading that found nothing.
  const hand = isHandAnswer(answer);
  const toVerify = hand ? HAND_ANALYSIS_ITEM_STATE : COMPARED.toVerify;
  const historical = historicalEvidence;
  const comparison = itemComparison(line, { listOrigin, wholeAffaire });
  // The item's totals add up every plan it was read on, not only the plan shown: from two plans on, each says how many,
  // and the plan shown's own figure is said apart (« Mesuré sur ce plan »). An earlier reading shows that plan's own figure.
  const { text: uiText } = useUiLanguage();
  const observedPlans = earlier || comparison.measured.kind !== "value" ? 0 : itemTotalPlanCount(line);
  const retainedPlans = earlier || !showPosteDecision || !line.retained || retainedScope === "unconfirmed" ? 0 : itemTotalPlanCount(line, "retained");
  const overPlans = (label: string, plans: number) => plans <= 1 ? label : label === COMPARED.measured
    ? uiFill(uiText("Mesuré sur {count} plans"), { count: plans })
    : `${uiText(label)} · ${uiFill(uiText("{count} plans"), { count: plans })}`;
  // A poste of several plans says what the plan shown holds: while its total is still to verify, and on a plan still to
  // measure beside a total read elsewhere.
  const severalPlans = observedPlans > 1 || retainedPlans > 1 || (!earlier && itemDetailPlanKeys(line).size > 1);
  const measuredText = comparison.measured.kind === "value"
    ? `${formatItemQuantity(comparison.measured.quantity, comparison.measured.unit)}${comparison.measured.partial ? " (partiel)" : ""}`
    : comparison.measured.kind === "to_verify" ? toVerify : "—";
  const referenceText = comparison.reference.kind === "value"
    ? `${describeItemReference(comparison.reference)}${comparison.reference.dpgfReference ? ` (réf. ${comparison.reference.dpgfReference})` : ""}`
    : describeItemReference(comparison.reference);
  const gapPercent = comparison.gap ? describeItemGapPercent(comparison.gap) : null;
  const gapText = comparison.gap ? `${describeItemGap(comparison.gap)}${gapPercent ? ` (${gapPercent})` : ""}` : "—";
  // The page of the reading's proof on the plan shown, chosen as the table chooses it (itemProofPage): it opens the
  // observation there, or the page of the verified count.
  const proofPage = comparison.measured.kind === "value" && reading && answer
    ? itemProofPage([{ answer, decision: reading.decision, verifiedMarks: reading.verifiedMarks }]) : null;
  const proofObservation = proofPage?.observation ?? null;

  const wholeEntry = line.wholeEntry ?? (line.entry?.scope === "affaire" ? line.entry : null);
  const canEnter = decide.offer("enter_quantity");
  const rawMeasuredText = unavailable ? "Indisponible" : answer?.outcome === "uncertain" ? toVerify
    : answer?.outcome === "measured" && answer.quantity ? formatItemQuantity(answer.quantity.quantity, answer.quantity.unit)
      : answer?.outcome === "not_found" ? ITEM_DETAIL_OUTCOME_LABELS.not_found : "—";
  const uncertainty = answer?.outcome === "uncertain" ? describeItemUncertainty(answer, line.expectedUnit,
    !reading?.sent && reading?.decision?.kind !== "set_aside" && (canEnter.offered || canEnter.reason !== "reader")) : null;
  const selectedObservation = choice.kind === "reading" ? choice.observationId : null;

  // Nothing retained from the plans and nothing this plan measures: the window offers to get the quantity (measure, count
  // or enter it), and once tracés of the poste lie here, their total is its figure and « Retenir » its next step. A
  // vertical part counted in the total is no plan quantity: the tools stay beside it.
  const obtain = usePosteObtain(line.expectedUnit);
  const measuredHere = answer?.outcome === "measured" || Boolean(reading?.verifiedMarks?.verified);
  const toObtain = !earlier && !itemPlansRetained(line) && !measuredHere && !reading?.sent && reading?.decision?.kind !== "set_aside"
    && choice.kind !== "none" && choice.kind !== "mismatch";
  const enterHere = toObtain && canEnter.offered ? () => decide.onGesture("enter_quantity") : null;
  const showTools = toObtain && Boolean(obtain.hand || obtain.marks || enterHere || verticalLinks);
  const traced = toObtain ? obtain.traced : null;
  const retainHere = toObtain && posteRetains(obtain);
  // Once retained (or measured here), the poste's tracés of this plan stay listed, read-only, under the retained figure:
  // the estimator who comes back sees where the quantity comes from, and a gap when they changed since. Not on a plan
  // sent or set aside, nor on an earlier reading: their tracés are no longer this decision's.
  const tracesKept = !toObtain && !earlier && !reading?.sent && reading?.decision?.kind !== "set_aside"
    && choice.kind !== "none" && choice.kind !== "mismatch" && Boolean(obtain.traced);

  // The figure being decided, its unit and in a word what it is: the quantity retained, else the one measured, else the
  // tracés' total, else a dash and why; an earlier reading shows its own.
  const retainedShown = !earlier && showPosteDecision && retainedScope !== "unconfirmed" ? line.retained : null;
  // The poste's vertical part counted in the retained total (the affaire's scope): the label says the total is not the
  // plans' alone, and drops « au devis », the part not being sent yet (lot 2d); the plans are still counted as plans
  // (itemTotalPlanCount), the part has its own block with the sum.
  const partCounted = !earlier && line.verticalPart?.status === "counted";
  const retainedLabel = retainedScope === "historical" ? "Retenu pour l’ancien périmètre" : partCounted ? "Retenu" : COMPARED.retained;
  const withPart = (label: string) => (partCounted ? `${label} + liaisons verticales` : label);
  const shown: { value: number | string | null; unit: string | null; state: string; label?: string; partial?: boolean } = earlier
    ? historical?.quantity ? { value: historical.quantity.value, unit: historical.quantity.unit,
      state: stateWord("mesuré", historical.quantity.unit, historical.quantity.value) }
      : { value: null, unit: line.expectedUnit, state: (historical ? ITEM_DETAIL_OUTCOME_LABELS[historical.outcome] : "Lecture antérieure").toLocaleLowerCase("fr") }
    : retainedShown ? { value: retainedShown.quantity, unit: retainedShown.unit, partial: retainedShown.partial,
      state: `${stateWord("retenu", retainedShown.unit, retainedShown.quantity)}${retainedScope === "historical" ? " pour l’ancien périmètre" : ""}`,
      label: retainedPlans > 1 || partCounted ? withPart(retainedPlans > 1 ? overPlans(retainedLabel, retainedPlans) : retainedLabel) : undefined }
      : comparison.measured.kind === "value" ? { value: comparison.measured.quantity, unit: comparison.measured.unit, partial: comparison.measured.partial,
        state: stateWord("mesuré", comparison.measured.unit, comparison.measured.quantity), label: observedPlans > 1 ? overPlans(COMPARED.measured, observedPlans) : undefined }
        : traced ? { value: traced.value, unit: traced.unit, state: stateWord("tracé", traced.unit, Number(traced.value.replace(",", "."))) }
          : { value: null, unit: line.expectedUnit, state: comparison.measured.kind === "to_verify" ? toVerify.toLocaleLowerCase("fr")
            : answer || unavailable ? "rien de mesuré sur ce plan" : describeItemLineState(line).toLocaleLowerCase("fr") };
  const figureValue = shown.value === null ? null : typeof shown.value === "number" ? QUANTITY_FORMAT.format(shown.value) : shown.value;
  const figureUnit = [shown.unit, shown.value === null ? "·" : null, shown.state].filter(Boolean).join(" ");
  const reference = earlier ? historical?.reference ?? null
    : comparison.reference.kind === "value" ? { value: comparison.reference.quantity, unit: comparison.reference.unit } : null;
  const retainedText = retainedScope === "unconfirmed" ? "Périmètre du comptage à confirmer"
    : line.retained ? `${formatItemQuantity(line.retained.quantity, line.retained.unit)}${line.retained.partial ? " (partiel)" : ""}`
      : retainedScope === "current" && line.decision === "pending" ? COMPARED.toDecide : "—";
  const sourcePage = proofObservation?.page ?? proofPage?.page ?? null;
  const shownPlanName = plan?.plan.name ?? (choice.kind === "reading" || choice.kind === "dossier" ? choice.planName : null);
  const meta = itemDetailMeta(line, shown.unit);
  // What the reading found, on one line: its own words, else its first clue, else its outcome.
  const lecture = earlier ? historical ? firstSentence(historical.reason)
    : proof === "pending" ? "Vérification de cette lecture pour ce poste…" : proof !== "proven" ? "Cette lecture n’a pas pu être vérifiée pour ce poste." : null
    : unavailable ? UNAVAILABLE_ITEM_REASON
      : answer ? firstSentence(answer.reasonText) ?? firstSentence(answer.observations.find(({ evidence }) => evidence)?.evidence)
        ?? firstSentence(uncertainty?.reasons[0] ?? uncertainty?.obstacle) ?? ITEM_DETAIL_OUTCOME_LABELS[answer.outcome]
        : reading ? ITEM_UNIT_STATE_LABELS[reading.unit] : null;
  // The fold of the proof: why nothing was found where the reading answered without a quantity, the whole proof otherwise.
  const proofTitle = measuredHere || (earlier && historical?.quantity) ? "Preuve complète"
    : (answer && !hand) || unavailable ? "Pourquoi la lecture n’a rien trouvé" : "Preuve";
  // « Valider » accepts every answer of the poste in the table's scope (its targets, maybe several plans): it names a
  // quantity only when it accepts the answer shown alone, never this plan's figure for a command over several.
  const acceptsShown = Boolean(answer && line.targets.answers.length === 1
    && line.targets.answers[0]!.answerId.toLowerCase() === answer.answerId.toLowerCase());
  const acceptedText = acceptsShown && answer?.outcome === "measured" && answer.quantity
    ? formatItemQuantity(answer.quantity.quantity, answer.quantity.unit) : null;
  const deadEnd = answer && answer.outcome !== "measured" && !reading?.sent && !reading?.decision && !reading?.entry && !line.entry
    && !line.wholeEntry && !showTools;

  return (
    <aside aria-label="Preuve et décisions du poste" className="flex min-h-0 flex-1 flex-col">
      <div className={cn(workspaceContent.body, "min-h-0 flex-1 overflow-y-auto overscroll-contain")}>
      <header className="space-y-1">
        {meta ? <p className="typo-meta">{meta}</p> : null}
        <h2 ref={heading} tabIndex={-1} className="text-sm font-semibold text-foreground focus:outline-none focus-visible:outline-2 focus-visible:outline-ring">
          {line.label}
        </h2>
        {outsideFilter ? <Badge size="sm" variant="outline">Hors du filtre</Badge> : null}
        <KeyFigure size="atelier" className="pt-1" label={shown.label} value={figureValue} unit={figureUnit || undefined}
          note={shown.partial ? "Quantité partielle" : retainedScope === "unconfirmed" && !earlier ? "Périmètre du comptage à confirmer" : undefined} />
      </header>

      {reading?.sent ? (
        <p role="status" className="rounded-control bg-surface-subtle px-2 py-2 text-xs" data-testid="poste-detail-sent">
          Ce plan est envoyé au devis : sa lecture se consulte ici, aucune décision ne s’y prend plus.
        </p>
      ) : null}
      {answer?.replacesManualAt && !earlier ? (
        <p role="note" className="rounded-control bg-surface-subtle px-2 py-2 text-xs" data-testid="poste-detail-comptage-remplace">
          Comptage à la main du {formatItemDetailDate(answer.replacesManualAt)} remplacé par la lecture du {formatItemDetailDate(answer.readAt)}.
        </p>
      ) : null}
      {showTools ? <PosteObtainTools obtain={obtain} onEnter={enterHere} onVerticalLinks={verticalLinks} /> : null}
      {traced ? <PosteTraces obtain={obtain} />
        : tracesKept ? <PosteTraces obtain={obtain}><PosteEntryCheck obtain={obtain} /></PosteTraces> : null}
      {toObtain && !obtain.traces.length ? colorNetwork : null}

      <div className="space-y-2">
        <DefinitionList className="border-y border-border-subtle py-4" items={[
          { term: overPlans(COMPARED.measured, observedPlans), value: earlier ? historical?.quantity
            ? formatItemQuantity(historical.quantity.value, historical.quantity.unit) : "—" : measuredText,
          mono: true, tone: !earlier && comparison.measured.kind === "to_verify" ? "warning" as const : "default" as const },
          ...(earlier ? reference ? [{ term: COMPARED.reference, value: formatItemQuantity(reference.value, reference.unit), mono: true }] : []
            : referenceText ? [{ term: COMPARED.reference, value: referenceText, mono: true }] : []),
          ...(!earlier && comparison.reference.kind === "value"
            ? [{ term: COMPARED.gap, value: gapText, mono: true, tone: line.gap?.requiresReview ? "warning" as const : "default" as const }] : []),
          ...(!earlier && showPosteDecision ? [{ term: withPart(overPlans(retainedLabel, retainedPlans)), value: retainedText, mono: true }] : []),
          // The plan shown's own figure, when the totals above add up several plans.
          ...(severalPlans && (choice.kind === "reading" || choice.kind === "dossier")
            ? [{ term: uiText("Mesuré sur ce plan"), value: rawMeasuredText, mono: true }] : []),
          { term: "Plan", value: shownPlanName ? sourcePage !== null ? (
            <Button variant="link" size="xs" className="inline-flex h-auto max-w-36 gap-1 p-0 font-mono text-xs"
              title={`Montrer ${shownPlanName}, page ${sourcePage}, sur le plan`}
              aria-pressed={proofObservation ? proofObservation.observationId === selectedObservation : undefined}
              onClick={() => (proofObservation ? onObservation(proofObservation) : onPage(sourcePage))}>
              <span className="min-w-0 truncate">{shownPlanName}</span><span className="shrink-0">· p. {sourcePage}</span>
            </Button>
          ) : <OneLine className="max-w-36">{shownPlanName}</OneLine> : "—", mono: true },
          ...(lecture ? [{ term: "Lecture", value: <OneLine className="max-w-48 text-start">{lecture}</OneLine>, mono: false }] : []),
        ]} />
        {reading?.verifiedMarks?.verified ? <p className="text-xs">{countScope === "unconfirmed" ? "Périmètre du comptage à confirmer"
          : reading.verifiedMarks.quantity === null ? "Repères vérifiés, sans quantité" :
          `${countScope === "historical" ? "Comptage de l’ancien périmètre" : "Comptage vérifié"}${showPosteDecision && reading.quantityDecision?.source === "verified_count" && reading.decision?.kind === "accepted" ? " retenu" : ""} · ${formatItemQuantity(reading.verifiedMarks.quantity, reading.verifiedMarks.unit)}`}</p> : null}
        {wholeEntry ? <p className="text-xs text-muted-foreground">Total saisi pour toute l’affaire · {formatItemQuantity(wholeEntry.quantity, wholeEntry.unit)}.
          Ce total ne part avec aucun plan. Vous pouvez le rattacher à un plan ou retirer la saisie de l’affaire.</p> : null}
      </div>

      {/* What was entered, and what the member may do with it or with the measure, stays in view. */}
      {!earlier && (reading?.entry || line.entry || entryScopeActions || measureRetention) ? (
        <div className="space-y-2 text-sm">
          {reading?.entry ? <p>Saisi sur ce plan : <EntryText entry={reading.entry} names={names} projectId={projectId} /></p> : null}
          {line.entry ? <p>Saisi pour le poste : <EntryText entry={line.entry} names={names} projectId={projectId} /></p> : null}
          {entryScopeActions}
          {measureRetention}
        </div>
      ) : null}
      {!earlier && verticalPart ? verticalPart(showTools && Boolean(verticalLinks)) : null}
      {measure}
      {!earlier && removal ? <div>{removal}</div> : null}

      <div className="flex flex-col">
        <Fold title={proofTitle} testId="poste-detail-preuve">
          {earlier && historical ? (
            <div className="space-y-2">
              {historical.reason ? <p>{historical.reason}</p> : null}
              {historical.observations.slice(0, 3).map((observation) => (
                <div key={observation.id}>
                  <Button variant="link" size="xs" className="h-auto p-0" onClick={() => onPage(observation.page)}>Page {observation.page}</Button>
                  <p className="text-xs">{observation.evidence}</p>
                </div>
              ))}
              {historical.pages.length ? <p className="text-xs text-muted-foreground">Pages cherchées : {formatItemDetailPages(historical.pages)}</p> : null}
            </div>
          ) : earlier && proof === "pending" ? (
            <p className="text-muted-foreground" role="status">Vérification de cette lecture pour ce poste…</p>
          ) : earlier && proof !== "proven" ? (
            <p className="text-muted-foreground">Cette lecture n’a pas pu être vérifiée pour ce poste.</p>
          ) : earlier ? (
            <p>Lecture antérieure du poste sur ce plan : sa preuve n’est pas celle de la lecture actuelle, qui est montrée
              depuis les autres plans du poste.</p>
          ) : choice.kind === "dossier" || choice.kind === "source" ? (
            <>
              <p>À mesurer : aucune analyse n’a encore lu ce poste sur ce plan. Le plan affiché est celui du dossier.</p>
              {choice.kind === "dossier" ? handAnalysis : null}
            </>
          ) : choice.kind === "none" ? (
            <p>{neverReadMessage}</p>
          ) : choice.kind === "mismatch" ? (
            <p>Aucun plan n’est associé à ce poste pour le moment.</p>
          ) : unavailable ? (
            <p>{UNAVAILABLE_ITEM_REASON}</p>
          ) : !answer ? (
            <p>{reading ? ITEM_UNIT_STATE_LABELS[reading.unit] : "Pas de lecture"} : aucune réponse de ce plan pour ce poste.</p>
          ) : answer.outcome === "not_found" ? (
            <p data-testid="poste-detail-not-found">
              Non trouvé sur les pages cherchées : {formatItemDetailPages(answer.searchedPages)}. Aucun repère n’est proposé.
            </p>
          ) : (
            <>
              {uncertainty ? (
                <div className="space-y-1">
                  {uncertainty.candidate ? <p className="font-medium">{uncertainty.candidate}</p> : null}
                  <p>{uncertainty.reasons.length ? uncertainty.reasons.join(" · ") : uncertainty.obstacle}</p>
                  {uncertainty.action === "enter" && canEnter.offered ? (
                    <Button size="xs" variant="outline" onClick={() => decide.onGesture("enter_quantity")}>{uncertainty.label}</Button>
                  ) : uncertainty.page !== null ? (
                    <Button size="xs" variant="link" className="p-0" onClick={() => onPage(uncertainty.page!)}>
                      {uncertainty.action === "count" ? `Ouvrir la page ${uncertainty.page} pour compter les repères` : uncertainty.label}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <p>{itemDetailOutcomeLabel(answer)}{answer.quantity ? ` · ${formatItemQuantity(answer.quantity.quantity,
                  answer.quantity.unit)}` : ""}{answer.reasonText ? ` — ${answer.reasonText}` : ""}</p>
              )}
              {!hand && !reading?.verifiedMarks?.pages.length && !answer.observations.some(({ page }) => page !== null) &&
                <p>La lecture n’indique aucun emplacement pour ce poste.</p>}
              <ItemDetailLocateMarks key={answer.answerId} projectId={projectId} answerId={answer.answerId}
                locatable={locatableObservations(answer, line.expectedUnit).length > 0} />
            </>
          )}
          {answer && answer.outcome !== "not_found" ? <p className="text-xs text-muted-foreground">Pages cherchées : {formatItemDetailPages(answer.searchedPages)}</p> : null}
          {answer?.unreadablePages.length ? <p className="text-xs text-warning">Pages illisibles : {formatItemDetailPages(answer.unreadablePages)}</p> : null}
          {answer?.anomalies.length ? <p className="text-xs">À vérifier : {answer.anomalies.map((anomaly) => ITEM_ANOMALY_LABELS[anomaly]).join(" · ")}</p> : null}
          <h4 className="pt-1 typo-meta">Décisions</h4>
          {earlier ? <p className="text-muted-foreground">Les décisions portent sur la lecture actuelle de ce plan.</p> : (
            <>
              {showPosteDecision && (reading?.decision ? (
                <p>{reading.decision.kind === "accepted" ? "Accepté"
                  : `Écarté (${ITEM_SET_ASIDE_REASON_LABELS[reading.decision.reason]}${reading.decision.note ? ` — ${reading.decision.note}` : ""})`}
                {" "}par {who(names, reading.decision.actorId)}, le {formatItemDetailDate(reading.decision.at)}</p>
              ) : <p className="text-muted-foreground">Aucune décision sur ce plan.</p>)}
              {deadEnd ? <p>{NO_MEASURE_SENTENCE}</p> : null}
            </>
          )}
          {!earlier && answer?.observations.length ? <ObservationsTable observations={answer.observations} selected={selectedObservation}
            onObservation={onObservation} /> : null}
        </Fold>

        <Fold title="État">
          <p>{describeItemLineState(line)}{showPosteDecision && line.decision !== "none" ? ` · ${ITEM_DECISION_LABELS[line.decision]}` : ""}</p>
          <p>{line.coverage.expected === 0 ? "Aucun plan lu" : `${line.coverage.answered} plan${line.coverage.answered > 1 ? "s" : ""} sur ${line.coverage.expected} ont répondu`}
            {line.coverage.inFlight ? ` · ${line.coverage.inFlight} en lecture` : ""}</p>
          {proofObservation ? (
            <Button variant="link" size="xs" className="h-auto p-0" aria-pressed={proofObservation.observationId === selectedObservation}
              onClick={() => onObservation(proofObservation)}>Voir page {proofObservation.page}</Button>
          ) : proofPage ? (
            <Button variant="link" size="xs" className="h-auto p-0" onClick={() => onPage(proofPage.page)}>Voir page {proofPage.page}</Button>
          ) : null}
          {line.reasons.length ? <p className="text-xs">{[...new Set(line.reasons.map((reason) => itemLineReasonLabel(reason, line)))].join(" · ")}</p> : null}
          <p className="text-xs text-muted-foreground">
            Couverture : {line.coverage.answered}/{line.coverage.expected} plan{line.coverage.expected > 1 ? "s" : ""}
          </p>
        </Fold>

        <Fold title="Source">
          {plan ? (
            <>
              <p>{plan.plan.name}{plan.plan.generation ? ` · génération ${plan.plan.generation}` : ""}</p>
              <p className="text-xs text-muted-foreground">{sourceText(plan, documentState)}</p>
            </>
          ) : <p className="text-muted-foreground">—</p>}
        </Fold>

        <Fold title="Historique">
          {earlier ? <p className="text-xs text-muted-foreground">L’historique porte sur la lecture actuelle du poste.</p> : (
            <ItemTableHistory key={`${line.itemId}:${historyVersion}`} projectId={projectId} itemId={line.itemId} version={historyVersion}
              onRefused={onRefused} scope={historyScope}
              plans={Object.fromEntries(line.readings.map(({ planKey, planName }) => [planKey, planName]))} />
          )}
        </Fold>
      </div>
      </div>

      {/* Pinned at the foot of the panel under what scrolls, inside the evidence: the decision stays in view of what it
          decides, and Échap from it comes back to the table like the rest of the evidence. */}
      {!earlier ? (
        <div className="flex shrink-0 flex-col gap-2 border-t border-border-subtle px-4 py-2">
          <ItemDetailDecisionGroup line={line} decide={decide} countScope={countScope} primaryAccept={primaryAccept}
            accepted={acceptedText}
            lead={retainHere ? <PosteRetainAction obtain={obtain} primary={primaryAccept} />
              : toObtain && !obtain.traces.length ? vectorLength : null}
            enterAbove={Boolean(enterHere && showTools)} />
        </div>
      ) : null}
    </aside>
  );
});

/** The reading's observations: quantity, page (a touch shows it on the plan), role, source and confidence. */
function ObservationsTable({ observations, selected, onObservation }: { observations: readonly ItemDetailObservation[];
  selected: string | null; onObservation: (observation: ItemDetailObservation) => void }) {
  return (
    <div className="space-y-1 pt-1">
      <h4 className="typo-meta">Observations ({observations.length})</h4>
      <div className="overflow-x-auto">
        <table aria-label="Observations" data-register="atelier" className="register-table w-full text-left text-xs">
          <thead>
            <tr>
              <th scope="col">Quantité</th>
              <th scope="col">Page</th>
              <th scope="col">Rôle</th>
              <th scope="col">Source</th>
              <th scope="col">Confiance</th>
            </tr>
          </thead>
          <tbody>
            {observations.map((observation) => (
              <tr key={observation.observationId} aria-current={observation.observationId === selected ? "true" : undefined}
                className={observation.observationId === selected ? "bg-secondary" : undefined}>
                <td data-figure="" className="whitespace-nowrap">
                  {formatItemQuantity(observation.quantity, observation.unit)}
                  {observation.row && (observation.row.quantity !== observation.quantity || observation.row.unit !== observation.unit)
                    ? <span className="block text-muted-foreground">revue : {formatItemQuantity(observation.row.quantity, observation.row.unit)}</span>
                    : null}
                </td>
                <td>
                  {observation.page === null ? "—" : (
                    <Button variant="link" size="xs" className="h-auto p-0 font-mono" aria-pressed={observation.observationId === selected}
                      aria-label={`Page ${observation.page} : ${observation.evidence ?? "observation"}`} onClick={() => onObservation(observation)}>
                      {observation.page}
                    </Button>
                  )}
                </td>
                <td>{ROLE_LABELS[observation.role]}{observation.row?.isExcluded ? " · ligne exclue" : ""}</td>
                <td className="whitespace-normal">{observation.evidence ?? "—"}</td>
                <td>{observation.confidence === null ? "—" : CONFIDENCE_LEVEL_LABELS[quantityConfidence(observation.confidence, [])]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
