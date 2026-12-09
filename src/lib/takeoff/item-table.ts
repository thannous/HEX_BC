import { aggregateItemReadings, type ItemAggregateState, type ItemAnswerOutcome, type ItemPlanReading } from "./item-answer-aggregation";
import { takeoffHypothesisCause } from "./hypothesis";
import { compareQuantityPairs } from "./quantity-policy";
import type { QuantityEntryCategory } from "./quantity-entry";
import type { TakeoffUnitState } from "./launch-request-coverage";
import { toUnitToken } from "./units";

/**
 * The table of items of an affaire's takeoff (lot 4, section 3.3 of its specification): the lines of a page, from what
 * the database's table reader gives (public.read_takeoff_item_table: the items in the scope, filtered, ordered and paged
 * in SQL, each with its state and its decision as SQL decides them, its readings per plan, their answers, decisions and
 * entries), and what each review gesture may do with them. A pure model: the server builds the lines it returns and
 * builds them again, on the items a command names, before the database writes; the screen only displays them.
 *
 * Scope: the affaire (every plan the item was asked about) or one plan (the item's answer on it). A review command acts
 * in the scope it was shown in; its targets name each current answer with its decision's revision, and the scope's entry
 * with its revision.
 */

/**
 * What keeps a measured answer out of the bulk acceptance, judged from its positive rows as they now are; the database
 * judges the same (private.takeoff_item_row_anomalies, on the vectors of supabase/tests/database/takeoff-item-review.test.sql).
 * A page decision belongs to the send to a version (a job reading a list has none before its send applies it), and an
 * answer of a list has no source to choose (its other readings never count): neither keeps a line out here.
 */
export const ITEM_ANSWER_ANOMALIES = [
  /** A contribution is an hypothesis (estimated, or a quantity the plan cannot show). */
  "hypothesis",
  /** A confidence below the tenant's threshold. */
  "low_confidence",
  /** A located proof (evidence or page) missing. */
  "missing_evidence",
  /** A control rule that fails, or rules to evaluate again. */
  "rule_failed",
  "rules_stale",
  /** A remark of the reading on a measured answer (a duplicate reading, a vector reading alone…), or a positive row excluded. */
  "alert",
  /** A positive row's unit is not the item's expected unit. */
  "unit_mismatch",
] as const;
export type ItemAnswerAnomaly = (typeof ITEM_ANSWER_ANOMALIES)[number];

export const ITEM_SET_ASIDE_REASONS = ["out_of_scope", "duplicate", "reading_error", "other"] as const;
export type ItemSetAsideReason = (typeof ITEM_SET_ASIDE_REASONS)[number];

export const ITEM_REVIEW_GESTURES = ["accept_measured", "set_aside", "reinstate", "enter_quantity", "include_entry", "remeasure"] as const;
export type ItemReviewGesture = (typeof ITEM_REVIEW_GESTURES)[number];

/** What one review command may hold: beyond it the member narrows the filter, nothing is cut silently. */
export const ITEM_REVIEW_LIMITS = { items: 1_000, answers: 20_000 } as const;

export type ItemTablePoste = {
  id: string;
  /** Its place in the list revision (document order), from 0. */
  position: number;
  label: string;
  expectedUnit: string | null;
  /** The titles of its sections, from the outermost. */
  sectionPath: readonly string[];
  referenceQuantity: number | null;
  /** The DPGF row's own reference (« 3.1.2 »), for an item of the DPGF. */
  dpgfReference: string | null;
  origin: "dpgf" | "template" | "manual" | "dossier";
};

export type ItemTablePlan = {
  /** The plan's logical identity (the launch manifest's `logical_id`): stable across copies. */
  key: string;
  name: string;
  location: { key: string; label: string } | null;
};

export type ItemObservationView = {
  observationId: string;
  /** contribution: counted in the answer's total; candidate: an indication; alternative: another reading, never added. */
  role: "contribution" | "candidate" | "alternative";
  quantity: number;
  unit: string;
  page: number | null;
  evidence: string | null;
  confidence: number | null;
  method: string | null;
  /** A contribution's row of the job (what the targeted review corrects). */
  takeoffItemId: string | null;
  vectorItemId?: string;
  measurementBasis?: string;
  /** Its confidence is below the tenant's threshold (what « low_confidence » says of a contribution). */
  lowConfidence?: true;
  /** That row as it now is, once reviewed: what an acceptance verifies and the table retains (null: not a contribution, or not readable). */
  row: ItemReviewedRow | null;
};

export type ItemReviewedRow = { quantity: number; unit: string; isVerified: boolean; isExcluded: boolean };

/** One stored answer of an item on a plan (its raw reading), with the anomalies the server found for its review. */
export type ItemAnswerView = {
  answerId: string;
  /** The digest of the raw answer, as the database gives it; a command names the answer's id, which is unique. */
  revision: string;
  jobId: string;
  outcome: ItemAnswerOutcome;
  /** A measured answer's total: the sum of its contributions. */
  quantity: { quantity: number; unit: string } | null;
  reasonCode: string | null;
  reasonText: string | null;
  searchedPages: number[];
  unreadablePages: number[];
  observations: ItemObservationView[];
  /** An uncertain answer's candidate value: never a measured quantity. */
  candidate: { quantity: number; unit: string } | null;
  uncertainty?: {
    partial: boolean;
    planUnavailable?: true;
    reasons: Array<{ code: string; by: "model" | "worker" | "member"; text: string | null; page: number | null }>;
  };
  anomalies: ItemAnswerAnomaly[];
  readAt: string;
  /** This reading replaced a member's hand count of the poste on this plan, made then: the screen says it. */
  replacesManualAt?: string;
};

export type ItemAnswerDecision =
  | { kind: "accepted"; revision: number; actorId: string; at: string }
  | { kind: "set_aside"; revision: number; reason: ItemSetAsideReason; note: string | null; actorId: string; at: string };

/**
 * One plan's reading of one item, as the database gives it: the plan, the latest job asked and its unit's state, whether
 * the pair is answered, in flight or ended, the current answer (also while a new reading runs), its decision and the
 * revision of its decision (which goes on after a reinstatement), and the plan's entry.
 */
export type ItemQuantitySource = "measured" | "entered" | "verified_count";
export type ItemVerifiedMarks = {
  revision: number; counted: boolean; unit: string | null; quantity: number | null; pages: number[]; verified?: boolean;
};
type ItemQuantityDecision = { source: ItemQuantitySource; marksRevision: number; entryRevision: number | null };
export type ItemQuantityOptions = { verifiedQuantity: number | null; unit: string; alternativeSource: "measured" | "entered";
  alternativeQuantity: number | null; alternativeUnit: string; allowCount: boolean; allowAlternative: boolean };
export type ItemQuantityChoice = { source: ItemQuantitySource; verified_quantity: number | null; alternative_quantity: number | null };
export type ItemReadingInput = {
  itemId: string;
  planKey: string;
  planName: string;
  location: string | null;
  unit: TakeoffUnitState;
  reading: "answered" | "in_flight" | "ended";
  answer: ItemAnswerView | null;
  decision: ItemAnswerDecision | null;
  decisionRevision: number;
  /** The answer's counted marks revision (lot 5; 0 without marks): what an acceptance certifies, frozen with a selection. */
  marksRevision?: number;
  verifiedMarks?: ItemVerifiedMarks;
  quantityDecision?: ItemQuantityDecision;
  entry: ItemEntryView | null;
  /** The answer's plan was sent to an estimate (its job applied): its rows are the estimate's, no bulk gesture writes them. */
  sent: boolean;
  /**
   * A later reading asked of this plan (a new measure) that is not the current answer's: running, or ended without an
   * answer (failed or stopped) with its reason in French. The current answer stays the one shown and decided.
   */
  attempt: ItemReadingAttempt | null;
};

export type ItemReadingAttempt = { unit: "queued" | "running" | "failed" | "canceled"; reason: string | null };

/** A quantity entered by a member for the whole item (affaire) or for its answer on one plan. */
export type ItemEntryView = {
  itemId: string;
  scope: "affaire" | "plan";
  planKey: string | null;
  revision: number;
  quantity: number;
  unit: string;
  category: QuantityEntryCategory;
  note: string | null;
  /** An hypothesis counts only once a member included it by its own decision. */
  included: boolean;
  actorId: string;
  at: string;
  previous: { quantity: number; unit: string } | null;
};

export type ItemTableScope = { kind: "affaire" } | { kind: "plan"; planKey: string };

export const ITEM_LINE_DECISIONS = ["pending", "accepted", "set_aside", "entered", "none"] as const;
/** pending: an answer waits for a decision; none: nothing to decide yet (not read, or being read). SQL decides it. */
export type ItemLineDecision = (typeof ITEM_LINE_DECISIONS)[number];

export type ItemTableFilter = {
  states?: ItemAggregateState[];
  /** Section paths, as « Plomberie / Robinetterie ». */
  families?: string[];
  /** Exact titles of the root sections. */
  sections?: string[];
  gap?: "review";
  /** Plan locations (their key): the items read on a plan there. */
  locations?: string[];
  decisions?: ItemLineDecision[];
};

/** One item of a page as the database gives it: its facts, its state and its decision (SQL's), its readings, its entry. */
type ScopedQuantity = Pick<ItemEntryView, "quantity" | "unit" | "included">;

/**
 * A poste's vertical part (lot 2c): a quantity taken from the rubric « Liaisons verticales », which belongs to no plan. In
 * the affaire's scope it adds to the plans' measures in the poste's total; withdrawn, its row keeps its last content.
 */
export type ItemVerticalPartScope = { kind: "all" } | { kind: "shaft"; id: string; number: number; label: string | null }
  | { kind: "outside" };
export type ItemVerticalPartLine = { nature: string; materialKey: string; diameterKey: string; material: string | null;
  diameter: string | null };
export type ItemVerticalPart = {
  id: string;
  revision: number;
  active: boolean;
  measure: "length" | "slabs";
  quantity: number;
  unit: string;
  scope: ItemVerticalPartScope;
  lines: ItemVerticalPartLine[];
  verticals: number;
  leftOut: number;
  registerRevision: number;
  stackRevision: number;
  listRevision: number;
  setBy: string;
  setAt: string;
};
/**
 * What the line does with the part: `counted` in the total; `whole_entry`: a total typed for the whole affaire replaces
 * it; `set_aside`: every answer set aside, the line counts nothing; `unit_changed`: the part is not in the poste's unit
 * (changed since, or the poste has none): it counts nothing until it is redone or withdrawn; `unit_conflict`: no total in
 * one unit; `withdrawn`.
 */
export const ITEM_VERTICAL_PART_STATUSES = ["counted", "whole_entry", "set_aside", "unit_changed", "unit_conflict", "withdrawn"] as const;
export type ItemVerticalPartStatus = (typeof ITEM_VERTICAL_PART_STATUSES)[number];
export type ItemLineVerticalPart = ItemVerticalPart & { status: ItemVerticalPartStatus };

export type ItemTableRow = {
  /** The poste's vertical part, active or withdrawn (absent: never set). Read in the affaire's scope only. */
  verticalPart?: ItemVerticalPart | null;
  wholeEntry?: ScopedQuantity;
  item: ItemTablePoste;
  state: ItemAggregateState;
  coverage: { expected: number; answered: number; inFlight: number; ended: number };
  decision: ItemLineDecision;
  readings: readonly ItemReadingInput[];
  /** The scope's entry: the whole item's in the affaire's scope, the plan's in a plan's scope. */
  entry: ItemEntryView | null;
};

/** Why a gesture does not apply to a line, by its code: the screen words each one. */
export const ITEM_INELIGIBILITIES = [
  "not_measured", "coverage_incomplete", "anomaly", "dpgf_gap", "unit_conflict", "already_decided", "entered", "no_answer",
  "quantity_choice", "already_set_aside", "not_set_aside", "not_entry_state", "no_entry_to_include", "reading", "no_plan", "sent",
] as const;
export type ItemIneligibility = (typeof ITEM_INELIGIBILITIES)[number];

export type ItemGestureEligibility = { eligible: boolean; reason: ItemIneligibility | null };

export type ItemReviewTarget = {
  itemId: string;
  /** The revision of the entry of the scope (0 without one). */
  entryRevision: number;
  /** Each answer with its decision's revision and, in the affaire's scope, its plan's entry's revision (0 without one). */
  answers: Array<{ answerId: string; answerRevision: string; decisionRevision: number; entryRevision: number;
    /** The answer's counted marks revision the selection saw (absent: 0). */
    marksRevision?: number }>;
  /**
   * In the affaire's scope, the revision of the poste's vertical part the selection saw (absent: never set). A selection
   * made without it (an older tab) is stale on a poste that holds one.
   */
  verticalRevision?: number;
};

export type ItemTableLine = {
  wholeEntry?: ScopedQuantity;
  quantityOptions?: ItemQuantityOptions;
  itemId: string;
  position: number;
  label: string;
  expectedUnit: string | null;
  sectionPath: string[];
  family: string | null;
  origin: ItemTablePoste["origin"];
  reference: { quantity: number; dpgfReference: string | null } | null;
  state: ItemAggregateState;
  coverage: { expected: number; answered: number; inFlight: number; ended: number };
  observed: { quantity: number; unit: string; partial: boolean } | null;
  retained: { quantity: number; unit: string; source: ItemQuantitySource | "mixed"; partial: boolean } | null;
  /** In the affaire's scope, the poste's vertical part and what the line does with it (counted as an entered part). */
  verticalPart?: ItemLineVerticalPart;
  entry: ItemEntryView | null;
  /**
   * `unit`: that of the quantity to retain, which the guard does not read; its figure is said only in a unit like the DPGF's.
   * Absent from an answer to a client that did not ask for it (`gapUnit=1`): an earlier one refuses a property it does not know.
   */
  gap: { quantity: number; unit?: string | null; percent: number | null; requiresReview: boolean } | null;
  reasons: string[];
  planCount: number;
  decision: ItemLineDecision;
  readings: Array<Omit<ItemReadingInput, "itemId" | "reading" | "decisionRevision" | "marksRevision">>;
  targets: ItemReviewTarget;
  remeasurePlans: string[];
  eligibility: Record<ItemReviewGesture, ItemGestureEligibility>;
};

export type ItemTableFacets = {
  states: Record<ItemAggregateState, number>;
  decisions: Record<ItemLineDecision, number>;
  families: Array<{ value: string; count: number }>;
  /** The root sections; in a response only when it was asked with `sectionFacet`. */
  sections?: Array<{ value: string; count: number }>;
  locations: Array<{ value: string; label: string; count: number }>;
  plans: Array<{ key: string; name: string; count: number }>;
};

const SCALE = 1e6;

/** A quantity in millionths, rounded half away from zero from its decimal value (never from a binary product). */
function toMillionths(value: number) {
  const [digits, exponent = "0"] = Math.abs(value).toString().split("e");
  return Math.sign(value) * Math.round(Number(`${digits}e${Number(exponent) + 6}`));
}

/**
 * The total a line retains, and the one an acceptance would retain, compared with the DPGF reference: one rule, SQL's
 * private.takeoff_item_total (migration …_takeoff_item_review_decisions.sql). Its parts are the positive rows of the
 * measured answers as they now are and the plans' included entries; each part is rounded to the millionth, half away
 * from zero, from its decimal value; the parts are then added exactly, in millionths, so their order changes nothing.
 */
export function itemPartsTotal(parts: readonly number[]) {
  return parts.reduce((total, part) => total + toMillionths(part), 0) / SCALE;
}
const yes: ItemGestureEligibility = { eligible: true, reason: null };
const no = (reason: ItemIneligibility): ItemGestureEligibility => ({ eligible: false, reason });

/** One plan's reading as the state rule reads it (the same as SQL's: an answer counts once its pair is answered). */
function asPlanReading(reading: ItemReadingInput): ItemPlanReading {
  if (reading.reading === "in_flight") return { reading: "in_flight" };
  if (reading.reading === "ended" || !reading.answer) return { reading: "ended" };
  return { reading: "answered", outcome: reading.answer.outcome, quantity: reading.answer.quantity?.quantity ?? null,
    unit: reading.answer.quantity?.unit ?? null };
}

type LineReading = ItemTableLine["readings"][number];

/** A measured answer's positive rows as they now are (an excluded row counts nothing): what an acceptance verifies. */
function reviewedParts(answer: ItemAnswerView) {
  return answer.observations.flatMap(({ role, row }) => role === "contribution" && row && !row.isExcluded
    ? [{ quantity: row.quantity, unit: row.unit }] : []);
}

const setAsideAll = (readings: readonly LineReading[]) => {
  const answered = readings.filter(({ answer }) => answer);
  return answered.length > 0 && answered.every(({ decision }) => decision?.kind === "set_aside");
};

type Part = { quantity: number; unit: string; source: ItemQuantitySource };

/**
 * What the line counts, plan by plan: an answer set aside counts nothing (a plan's entry on it neither), a plan's included
 * entry stands for its answer, a measured answer counts its positive rows as they now are; `undecided` measured answers
 * count only in the prospect (what an acceptance would retain), never in what is retained.
 */
function partsOf(readings: readonly LineReading[], prospect: boolean) {
  const parts: Part[] = [];
  let undecided = false;
  for (const reading of readings) {
    if (!reading.answer || reading.decision?.kind === "set_aside") continue;
    if (reading.quantityDecision?.source === "verified_count") {
      const marks = reading.verifiedMarks;
      if (reading.decision?.kind === "accepted" && marks?.quantity != null && marks.unit) {
        parts.push({ quantity: marks.quantity, unit: marks.unit, source: "verified_count" });
      } else undecided = true;
      continue;
    }
    if (reading.entry) {
      if (reading.entry.included) parts.push({ quantity: reading.entry.quantity, unit: reading.entry.unit, source: "entered" });
      continue;
    }
    const accepted = reading.decision?.kind === "accepted";
    if (!accepted) undecided = true;
    if (reading.answer.outcome === "measured" && (accepted || prospect)) {
      parts.push(...reviewedParts(reading.answer).map((part) => ({ ...part, source: "measured" as const })));
    }
  }
  return { parts, undecided };
}

const oneUnit = (parts: readonly Part[]) => parts.every(({ unit }) => toUnitToken(unit) === toUnitToken(parts[0].unit));

/**
 * The poste's own parts besides its plans': its active vertical part, in the affaire's scope and in the poste's unit.
 * SQL's twin is the branch of the acceptance's gap check on public.takeoff_item_vertical_parts
 * (…_takeoff_item_vertical_parts.sql). `partial`: tronçons of its lines were left out of its figure.
 */
type OwnParts = ReadonlyArray<Part & { partial: boolean }>;

/**
 * Whether a vertical part is in the poste's unit, the only one it counts in: the same unit token, not empty (a poste
 * without a unit counts no part). SQL's twin compares private.takeoff_unit_token the same way.
 */
export function verticalPartInPosteUnit(partUnit: string, posteUnit: string | null | undefined) {
  const token = toUnitToken(partUnit);
  return token !== "" && token === toUnitToken(posteUnit ?? "");
}

function retainedOf(readings: readonly LineReading[], entry: ScopedQuantity | null, complete: boolean,
  own: OwnParts = []): ItemTableLine["retained"] {
  // A line every answer of which is set aside counts nothing: its entry is kept for the history and a reinstatement.
  if (setAsideAll(readings)) return null;
  if (entry) {
    return entry.included ? { quantity: entry.quantity, unit: entry.unit, source: "entered", partial: false } : null;
  }
  const measured = partsOf(readings, false);
  const parts = [...measured.parts, ...own];
  const { undecided } = measured;
  if (!parts.length || !oneUnit(parts)) return null;
  const sources = new Set(parts.map(({ source }) => source));
  // « partiel » is what the screens say of the figure (nothing decides on it): a part counted without some tronçons too.
  return { quantity: itemPartsTotal(parts.map(({ quantity }) => quantity)), unit: parts[0].unit,
    source: sources.size > 1 ? "mixed" : parts[0].source, partial: undecided || !complete || own.some(({ partial }) => partial) };
}

/**
 * What a line retains, plan by plan: the parts retainedOf adds, unchanged, added here per plan (the comparison with a BIM
 * model reads it per level). Empty when the line retains nothing. Null when no plan holds the retained quantity on its own
 * (an entry for the whole affaire) or when the plans' sums would not give the line's retained total: nothing is then split.
 */
export function itemRetainedByPlan(line: Pick<ItemTableLine, "readings" | "retained" | "entry" | "wholeEntry">) {
  const { retained } = line;
  if (!retained) return [];
  if (line.wholeEntry || line.entry) return null;
  const plans = line.readings.flatMap((reading) => {
    const { parts } = partsOf([reading], false);
    return parts.length ? [{ planKey: reading.planKey, location: reading.location, unit: parts[0].unit,
      quantity: itemPartsTotal(parts.map(({ quantity }) => quantity)) }] : [];
  });
  const sameUnit = plans.every(({ unit }) => toUnitToken(unit) === toUnitToken(retained.unit));
  return sameUnit && itemPartsTotal(plans.map(({ quantity }) => quantity)) === retained.quantity ? plans : null;
}

/** What an acceptance of the line's measured answers would retain: the basis of the DPGF gap and of the unit conflict. */
function prospectOf(readings: readonly LineReading[], entry: ScopedQuantity | null, own: OwnParts = []) {
  if (setAsideAll(readings)) return { total: null, unitConflict: false };
  if (entry) return { total: entry.included ? { quantity: entry.quantity, unit: entry.unit } : null, unitConflict: false };
  const parts = [...partsOf(readings, true).parts, ...own];
  if (!parts.length) return { total: null, unitConflict: false };
  if (!oneUnit(parts)) return { total: null, unitConflict: true };
  return { total: { quantity: itemPartsTotal(parts.map(({ quantity }) => quantity)), unit: parts[0].unit }, unitConflict: false };
}

function gapOf(item: ItemTablePoste, basis: { quantity: number; unit?: string | null } | null, complete: boolean): ItemTableLine["gap"] {
  if (item.referenceQuantity === null || item.referenceQuantity < 0 || !basis || !complete) return null;
  const pair = compareQuantityPairs([{ reference: item.referenceQuantity, measured: basis.quantity }])!;
  const quantity = (Math.round(basis.quantity * SCALE) - Math.round(item.referenceQuantity * SCALE)) / SCALE;
  return { quantity, unit: basis.unit ?? null,
    percent: item.referenceQuantity > 0 ? Math.round(quantity / item.referenceQuantity * 100 * 100) / 100 : null,
    requiresReview: pair.requiresReview };
}

function quantityOptions(item: ItemTablePoste, reading: ItemReadingInput, entry: ItemEntryView | null): ItemQuantityOptions | undefined {
  const { answer, verifiedMarks: marks } = reading;
  if (reading.reading !== "answered" || !answer || reading.sent || reading.decision?.kind === "set_aside") return;
  if (marks?.quantity == null) {
    if (reading.quantityDecision?.source !== "verified_count" || !entry?.included) return;
    return { verifiedQuantity: null, unit: entry.unit, alternativeSource: "entered", alternativeQuantity: entry.quantity,
      alternativeUnit: entry.unit, allowCount: false, allowAlternative: (answer.outcome !== "measured" || !answer.anomalies.length)
        && !gapOf(item, { quantity: entry.quantity }, true)?.requiresReview };
  }
  if (!marks.counted || !marks.unit) return;
  if (entry && (!entry.included || toUnitToken(entry.unit) !== toUnitToken(marks.unit))) return;
  const measured = reviewedParts(answer);
  const alternativeQuantity = entry?.quantity ?? (measured.length ? itemPartsTotal(measured.map((part) => part.quantity)) : null);
  if (!entry && marks.quantity === alternativeQuantity) return;
  const goodRows = answer.outcome !== "measured" || !answer.anomalies.length;
  return { verifiedQuantity: marks.quantity, unit: marks.unit, alternativeSource: entry ? "entered" : "measured",
    alternativeQuantity, alternativeUnit: entry?.unit ?? marks.unit,
    allowCount: goodRows && !gapOf(item, { quantity: marks.quantity }, true)?.requiresReview,
    allowAlternative: goodRows && alternativeQuantity !== null && !gapOf(item, { quantity: alternativeQuantity }, true)?.requiresReview };
}

function eligibility(line: Omit<ItemTableLine, "eligibility" | "remeasurePlans">, plans: readonly ItemTablePlan[], scope: ItemTableScope) {
  const answered = line.readings.filter(({ answer }) => answer);
  const undecided = answered.filter(({ decision, entry }) => !decision && !entry);
  const complete = line.coverage.expected > 0 && line.coverage.answered === line.coverage.expected;
  // A plan sent to an estimate: its rows and its entries are the estimate's; no bulk gesture writes them.
  const sent = answered.some((reading) => reading.sent);

  const accept = (() => {
    if (sent) return no("sent");
    if (line.state === "reading" || line.state === "incomplete" || line.state === "failed") return no("coverage_incomplete");
    if (line.quantityOptions || line.reasons.includes("quantity_choice")) return no("quantity_choice");
    if (line.state !== "measured") return no("not_measured");
    if (line.wholeEntry || line.entry) return no("entered");
    if (!undecided.length) return no("already_decided");
    if (undecided.some(({ answer }) => answer!.anomalies.length > 0)) return no("anomaly");
    if (line.gap?.requiresReview) return no("dpgf_gap");
    if (line.reasons.includes("unit_conflict")) return no("unit_conflict");
    return yes;
  })();
  const setAside = !answered.length ? no("no_answer") : sent ? no("sent")
    : answered.some(({ decision }) => decision?.kind !== "set_aside") ? yes : no("already_set_aside");
  const reinstate = sent && answered.some(({ decision }) => decision?.kind === "set_aside") ? no("sent")
    : answered.some(({ decision }) => decision?.kind === "set_aside") ? yes : no("not_set_aside");
  // A plan sent is closed to every bulk gesture, its entries included: a change after a send revises the send's part.
  const enter = sent ? no("sent")
    : complete && (line.state === "not_found" || line.state === "uncertain") ? yes : no("not_entry_state");
  const includeEntry = sent ? no("sent") : line.entry && !line.entry.included ? yes : no("no_entry_to_include");

  const remeasurePlans = scope.kind === "plan"
    ? plans.some(({ key }) => key === scope.planKey) || line.readings.length ? [scope.planKey] : []
    : line.readings.length ? line.readings.map(({ planKey }) => planKey) : plans.map(({ key }) => key);
  const remeasure = line.coverage.inFlight > 0 ? no("reading") : remeasurePlans.length ? yes : no("no_plan");

  return {
    remeasurePlans,
    eligibility: { accept_measured: accept, set_aside: setAside, reinstate, enter_quantity: enter, include_entry: includeEntry,
      remeasure },
  };
}

/**
 * An answer's decision as the rows read with it say it, SQL's rule (private.takeoff_item_table_pairs): an acceptance one
 * of whose positive rows is no longer verified is no decision. The page and the rows are two reads; a targeted save
 * committed between them leaves an acceptance read before over a row read after: that row is never retained.
 */
function effectiveDecision(reading: ItemReadingInput, entry: ItemEntryView | null) {
  const chosen = reading.quantityDecision;
  if (chosen?.source === "verified_count" && (chosen.marksRevision !== reading.marksRevision
    || chosen.entryRevision !== (entry?.revision ?? null) || reading.verifiedMarks?.quantity == null)) return null;
  const withdrawn = reading.decision?.kind === "accepted" && reading.answer?.observations.some(({ role, row }) =>
    role === "contribution" && row !== null && !row.isVerified);
  return withdrawn ? null : reading.decision;
}

/** The line's decision once its answers' decisions are read against their rows: SQL's order of the same counts. */
function lineDecision(row: ItemTableRow, withdrawn: boolean): ItemLineDecision {
  if (!withdrawn || row.entry || row.decision === "set_aside" || row.decision === "none") return row.decision;
  return "pending";
}

function buildLine(row: ItemTableRow, plans: readonly ItemTablePlan[], scope: ItemTableScope): ItemTableLine {
  const { item } = row;
  let withdrawn = false;
  const lineReadings: LineReading[] = row.readings.map((reading) => {
    const decision = effectiveDecision(reading, scope.kind === "plan" ? row.entry : reading.entry);
    if (decision !== reading.decision) withdrawn = true;
    return {
      planKey: reading.planKey,
      planName: reading.planName,
      location: reading.location,
      unit: reading.unit,
      answer: reading.answer,
      decision,
      ...(reading.verifiedMarks ? { verifiedMarks: reading.verifiedMarks } : {}),
      ...(reading.quantityDecision ? { quantityDecision: reading.quantityDecision } : {}),
      // In a plan's scope the entry of the plan is the line's own: it is not also a part of a reading.
      entry: scope.kind === "plan" ? null : reading.entry,
      sent: reading.sent,
      attempt: reading.attempt,
    };
  });
  const aggregate = aggregateItemReadings(row.readings.map(asPlanReading));
  // The raw reading stays observed; what is retained, and judged against the DPGF, is the reviewed rows as they now are.
  const planReading = scope.kind === "plan" ? row.readings[0] : undefined;
  const effectiveEntry = row.wholeEntry ?? (planReading?.quantityDecision?.source === "verified_count" ? null : row.entry);
  // The vertical part belongs to no plan: it adds to the plans' measures in the affaire's scope only, and only in the
  // poste's unit (a poste whose unit changed since, or without one, counts no part: SQL's branch compares the same tokens).
  const vertical = scope.kind === "affaire" ? row.verticalPart ?? null : null;
  const inPosteUnit = vertical ? verticalPartInPosteUnit(vertical.unit, item.expectedUnit) : false;
  const own: OwnParts = vertical?.active && inPosteUnit
    ? [{ quantity: vertical.quantity, unit: vertical.unit, source: "entered", partial: vertical.leftOut > 0 }] : [];
  // A poste no plan was asked for is complete with its vertical part alone.
  const complete = row.coverage.expected > 0 ? row.coverage.answered === row.coverage.expected : own.length > 0;
  const options = planReading && !row.wholeEntry ? quantityOptions(item, planReading, row.entry) : undefined;
  const retained = retainedOf(lineReadings, effectiveEntry, complete, own);
  const prospect = prospectOf(lineReadings, effectiveEntry, own);
  const gap = gapOf(item, prospect.total, complete);
  const verticalPart: ItemLineVerticalPart | undefined = vertical ? { ...vertical, status: !vertical.active ? "withdrawn"
    : setAsideAll(lineReadings) ? "set_aside" : effectiveEntry ? "whole_entry" : !inPosteUnit ? "unit_changed"
      : prospect.unitConflict ? "unit_conflict" : "counted" } : undefined;

  const reasons = new Set<string>();
  for (const reading of row.readings) {
    const { answer } = reading;
    if (!answer) {
      if (reading.reading === "ended") reasons.add("reading_ended");
      continue;
    }
    if (answer.reasonCode && answer.outcome !== "measured") reasons.add(`answer_reason:${answer.reasonCode}`);
    for (const anomaly of answer.anomalies) reasons.add(`anomaly:${anomaly}`);
    if (answer.unreadablePages.length) reasons.add("unreadable_pages");
  }
  if (scope.kind === "affaire" && !row.entry && row.readings.some((reading) => quantityOptions(item, reading, reading.entry))) {
    reasons.add("quantity_choice");
  }
  if (prospect.unitConflict) reasons.add("unit_conflict");
  if (row.readings.some(({ answer, sent }) => answer && sent)) reasons.add("sent");
  if (gap?.requiresReview) reasons.add("dpgf_gap");
  if (row.entry && !row.entry.included) reasons.add("hypothesis_to_include");

  const base = {
    itemId: item.id,
    ...(row.wholeEntry ? { wholeEntry: row.wholeEntry } : {}),
    ...(options ? { quantityOptions: options } : {}),
    position: item.position,
    label: item.label,
    expectedUnit: item.expectedUnit,
    sectionPath: [...item.sectionPath],
    family: item.sectionPath.length ? item.sectionPath.join(" / ") : null,
    origin: item.origin,
    reference: item.referenceQuantity === null ? null : { quantity: item.referenceQuantity, dpgfReference: item.dpgfReference },
    state: row.state,
    coverage: row.coverage,
    observed: aggregate.observed,
    retained,
    ...(verticalPart ? { verticalPart } : {}),
    entry: row.entry,
    gap,
    reasons: [...reasons],
    planCount: new Set(row.readings.map(({ planKey }) => planKey)).size,
    decision: lineDecision(row, withdrawn),
    readings: lineReadings,
    targets: {
      itemId: item.id,
      entryRevision: row.entry?.revision ?? 0,
      // Every entry that enters the total is frozen with the selection: in the affaire's scope, each plan's entry.
      answers: row.readings.flatMap(({ answer, decisionRevision, marksRevision, entry }) => answer
        ? [{ answerId: answer.answerId, answerRevision: answer.revision, decisionRevision,
          entryRevision: scope.kind === "plan" ? 0 : entry?.revision ?? 0, marksRevision: marksRevision ?? 0 }] : []),
      ...(vertical ? { verticalRevision: vertical.revision } : {}),
    },
  };
  return { ...base, ...eligibility(base, plans, scope) };
}

/**
 * What the line retains from its plans alone: its retained quantity less its vertical part when that part is counted
 * (in millionths, as the total adds its parts); null when no plan quantity is retained. The plan's tools (measure, count,
 * enter, retain) are offered on it, not on a total the vertical part alone makes.
 */
export function itemPlansRetained(line: Pick<ItemTableLine, "retained" | "verticalPart">): ItemTableLine["retained"] {
  if (!line.retained || line.verticalPart?.status !== "counted") return line.retained;
  const plans = (Math.round(line.retained.quantity * SCALE) - Math.round(line.verticalPart.quantity * SCALE)) / SCALE;
  return plans > 0 ? { ...line.retained, quantity: plans } : null;
}

/** The lines of a page, in the order the database gave its rows. */
export function buildItemLines(rows: readonly ItemTableRow[], context: { plans: readonly ItemTablePlan[]; scope: ItemTableScope }) {
  return rows.map((row) => buildLine(row, context.plans, context.scope));
}

/** A positive row of a measured answer, as its anomalies read it (takeoff_items, the row the targeted review corrects). */
export type ItemContributionRow = {
  id: string;
  quantity: number;
  unit: string;
  isVerified: boolean;
  isExcluded: boolean;
  rulesStale: boolean;
  ruleResults: unknown;
  confidence: number | null;
  evidence: string | null;
  sourcePage: number | null;
  metadata: unknown;
  quantityEntryCategory: string | null;
};

/**
 * What keeps an answer out of the bulk acceptance, from its own facts and its positive rows: an hypothesis, rules to
 * evaluate again or failing, a confidence below the tenant's threshold, a located proof missing, a positive row
 * excluded or a remark of the reading on a measured answer, a unit other than the item's.
 */
export function itemAnswerAnomalies(answer: Pick<ItemAnswerView, "outcome" | "quantity" | "reasonCode" | "observations">,
  rows: ReadonlyMap<string, ItemContributionRow>, context: { expectedUnit: string | null; lowConfidenceThreshold: number }) {
  const anomalies = new Set<ItemAnswerAnomaly>();
  if (answer.outcome === "measured" && answer.reasonCode) anomalies.add("alert");
  for (const observation of answer.observations) {
    if (observation.role !== "contribution" || !observation.takeoffItemId) continue;
    const row = rows.get(observation.takeoffItemId);
    if (!row) {
      anomalies.add("missing_evidence");
      continue;
    }
    if (takeoffHypothesisCause({ metadata: row.metadata, quantity_entry_category: row.quantityEntryCategory })) anomalies.add("hypothesis");
    if (row.rulesStale) anomalies.add("rules_stale");
    if (Array.isArray(row.ruleResults) && row.ruleResults.some((result) =>
      result && typeof result === "object" && (result as { status?: unknown }).status === "fail")) anomalies.add("rule_failed");
    if (row.confidence !== null && row.confidence < context.lowConfidenceThreshold) anomalies.add("low_confidence");
    if (!row.evidence?.trim() || row.sourcePage === null || row.sourcePage < 1) anomalies.add("missing_evidence");
    if (row.isExcluded) anomalies.add("alert");
    if (answer.outcome === "measured" && context.expectedUnit && toUnitToken(row.unit) !== toUnitToken(context.expectedUnit)) {
      anomalies.add("unit_mismatch");
    }
  }
  return ITEM_ANSWER_ANOMALIES.filter((anomaly) => anomalies.has(anomaly));
}

export type ItemSelectionCounts = Record<ItemReviewGesture, number>;

/** What a selection above its bound is told. */
export const ITEM_SELECTION_TOO_LARGE = "Une sélection tient en 1\u202f000 postes au plus : affinez le filtre.";

const eligibleGestures = (line: ItemTableLine) => ITEM_REVIEW_GESTURES.filter((gesture) => line.eligibility[gesture].eligible);

/**
 * A frozen selection of lines (every result of a filter, or the items a member ticked), each with the revisions a command
 * will name and the gestures that apply to it. Above its bound the selection is refused, never cut.
 */
export function freezeItemSelection(lines: readonly ItemTableLine[], requested: readonly string[] | null = null) {
  if (lines.length > ITEM_REVIEW_LIMITS.items
    || lines.reduce((total, line) => total + line.targets.answers.length, 0) > ITEM_REVIEW_LIMITS.answers) {
    throw new RangeError(ITEM_SELECTION_TOO_LARGE);
  }
  const found = new Set(lines.map(({ itemId }) => itemId));
  const items = lines.map((line) => ({ itemId: line.itemId, label: line.label, target: line.targets,
    eligible: eligibleGestures(line) }));
  const eligible = Object.fromEntries(ITEM_REVIEW_GESTURES.map((gesture) =>
    [gesture, items.filter((item) => item.eligible.includes(gesture)).length])) as ItemSelectionCounts;
  return { count: items.length, items, eligible, missing: requested ? [...new Set(requested)].filter((id) => !found.has(id)) : [] };
}

/**
 * An answer as a command compares it: its decision's and its entry's revisions and, for an acceptance only, its counted
 * marks' (lot 5): an acceptance certifies the count of its marks, a set aside, a reinstatement, a quantity entered or an
 * entry included certify none. SQL's predicate (public.review_takeoff_items), on the vectors of
 * takeoff-item-acceptance-marks.test.sql.
 */
const answerKey = (gesture: ItemReviewGesture) => (answer: ItemReviewTarget["answers"][number]) =>
  `${answer.answerId.toLowerCase()}#${answer.decisionRevision}#${answer.entryRevision}`
    + (gesture === "accept_measured" ? `#${answer.marksRevision ?? 0}` : "");

/**
 * The targets of a command that no longer describe what the table holds: an item gone from the scope, an answer read
 * again or arrived, a decision or an entry written since, the marks of an answer to accept corrected since. The
 * database is the judge (it compares again under its lock, on the same predicate); the server uses this to word what it
 * sends. Identifiers are compared in any case, as the database compares them.
 */
export function checkItemReviewTargets(lines: readonly ItemTableLine[], targets: readonly ItemReviewTarget[],
  gesture: ItemReviewGesture) {
  const byId = new Map(lines.map((line) => [line.itemId.toLowerCase(), line]));
  const key = answerKey(gesture);
  const stale = targets.flatMap((target) => {
    const line = byId.get(target.itemId.toLowerCase());
    if (!line) return [{ itemId: target.itemId, label: null as string | null }];
    const current = line.targets;
    // A vertical part set, changed or withdrawn since changes the total any gesture judges (absent: never set).
    const same = current.entryRevision === target.entryRevision
      && (current.verticalRevision ?? 0) === (target.verticalRevision ?? 0)
      && current.answers.length === target.answers.length
      && current.answers.map(key).sort().join() === target.answers.map(key).sort().join();
    return same ? [] : [{ itemId: line.itemId, label: line.label as string | null }];
  });
  return { stale };
}

/**
 * The targets that did not see the poste's vertical part as it is now (lot 2c): set, changed or withdrawn since, or never
 * named by an older tab. The database does not compare the part's revision: the server refuses these before asking it.
 */
export function staleVerticalTargets(lines: readonly ItemTableLine[], targets: readonly ItemReviewTarget[]) {
  const byId = new Map(lines.map((line) => [line.itemId.toLowerCase(), line]));
  return targets.flatMap((target) => {
    const line = byId.get(target.itemId.toLowerCase());
    return line && (line.targets.verticalRevision ?? 0) !== (target.verticalRevision ?? 0)
      ? [{ itemId: line.itemId, label: line.label as string | null }] : [];
  });
}

export type ItemReviewPlan =
  | { kind: "stale"; stale: Array<{ itemId: string; label: string | null }> }
  | { kind: "planned"; apply: Array<{ itemId: string; label: string }>;
    skipped: Array<{ itemId: string; label: string; reason: ItemIneligibility }> };

/**
 * What a review command applies to, decided on the lines built again: nothing on a stale selection; otherwise the
 * eligible lines, and the others named with their reason.
 */
export function planItemReviewCommand(lines: readonly ItemTableLine[], command: { gesture: Exclude<ItemReviewGesture, "remeasure">;
  targets: readonly ItemReviewTarget[]; quantity_choice?: ItemQuantityChoice }, allowUnmeasuredSurvey = false): ItemReviewPlan {
  const { stale } = checkItemReviewTargets(lines, command.targets, command.gesture);
  if (stale.length) return { kind: "stale", stale };
  const byId = new Map(lines.map((line) => [line.itemId.toLowerCase(), line]));
  const apply: Extract<ItemReviewPlan, { kind: "planned" }>["apply"] = [];
  const skipped: Extract<ItemReviewPlan, { kind: "planned" }>["skipped"] = [];
  for (const target of command.targets) {
    const line = byId.get(target.itemId.toLowerCase())!;
    const choice = command.quantity_choice;
    const options = line.quantityOptions;
    if (choice && command.gesture === "accept_measured") {
      if (command.targets.length !== 1 || !options || options.verifiedQuantity !== choice.verified_quantity
        || options.alternativeQuantity !== choice.alternative_quantity
        || !(choice.source === "verified_count" ? options.allowCount : choice.source === options.alternativeSource && options.allowAlternative)) {
        return { kind: "stale", stale: [{ itemId: line.itemId, label: line.label }] };
      }
      apply.push({ itemId: line.itemId, label: line.label });
      continue;
    }
    const verdict = line.eligibility[command.gesture];
    if (verdict.eligible || (allowUnmeasuredSurvey && command.gesture === "enter_quantity" && canEnterUnmeasuredBimSurvey(line))) {
      apply.push({ itemId: line.itemId, label: line.label });
    }
    else skipped.push({ itemId: line.itemId, label: line.label, reason: verdict.reason! });
  }
  return { kind: "planned", apply, skipped };
}

/** Before any plan reading, an external BIM survey can establish an affaire-wide quantity. */
export function canEnterUnmeasuredBimSurvey(line: Pick<ItemTableLine, "state" | "eligibility">) {
  return line.state === "to_measure" && line.eligibility.enter_quantity.reason === "not_entry_state";
}
