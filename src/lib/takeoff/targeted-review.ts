import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import type { QuantityReductionTarget } from "@/lib/takeoff/quantity-reductions";
import { AIR_DUCT_EVIDENCE_PATCH_ERROR, isAirDuctEvidence, isUnselectedVectorReading } from "@/lib/takeoff/vectors/alternatives";
import {
  checkApplyGuard,
  getTakeoffVerificationReadiness,
  MEDIUM_CONFIDENCE_CEILING,
  type ApplyGuardBlockReason,
  type ApplyGuardItem,
  type ApplyGuardResult,
  type GuardBlockedItem,
} from "@/lib/takeoff/guards";
import { blockingRules, failedRules } from "@/lib/takeoff/rules/blocking";
import { leftOutByPartners } from "@/lib/takeoff/rules/partner-exclusions";
import { readRuleInputs } from "@/lib/takeoff/rules/contracts";
import { ZONE_OVERLAP_DIFFERENCE_LABELS } from "@/lib/takeoff/rules/labels";
import type { TakeoffRuleResult, ZoneOverlapPartner } from "@/lib/takeoff/rules/types";
import { isQuantityWarning, quantitySourceComparison } from "@/lib/takeoff/quantity-review-policy";
import { isUndecidedHypothesis } from "@/lib/takeoff/hypothesis";

// TI-681: show protections, quantity uncertainties, alternative-reading gaps
// and important priced posts. Recommendations never require every run to be
// acknowledged. Optional corrections, localized evidence and prior decisions
// remain available; stale results and technical protections retain their guard.
// TI-686 H17: V is never offered on a line that has a quantity to enter, even beside an acceptable failure (the
// database refuses V while a failure V never settles is there). A quantity to enter is entered with what it rests on
// (TI-686 D12, the review's QuantityEntryDialog).
// TI-682 D11: an hypothesis arrives excluded, never preselected. It stays listed until someone decides it (enters its
// quantity with what it rests on, includes it, or excludes it with a reason of their own): left out of the list, a
// necessary quantity would leave the estimate without anyone seeing it.

export type TargetedReviewTier = "rejected" | "uncertain";

/** A line as the review reads it: the guard's fields, and the reason of its exclusion when it is loaded. */
type ReviewItem = ApplyGuardItem & { exclusion_reason?: string | null; metadata?: unknown };

export type TargetedReviewLine<T extends ApplyGuardItem> = {
  item: T;
  tier: TargetedReviewTier;
  arrival: ReturnType<typeof takeoffArrivalReview>;
  /** The guard's reasons for a rejected line; empty for an uncertain one. */
  reasons: ApplyGuardBlockReason[];
  rule_failures: NonNullable<GuardBlockedItem["rule_failures"]>;
};

/**
 * The lines to review, rejected then uncertain, each in the job's order, and the guard they come from. `openedId`: a line
 * opened from a doubt of the drawing check, listed while it can still be decided: included, or a reading nobody chose yet.
 */
export function targetedReviewLines<T extends ReviewItem>(items: readonly T[], threshold: number, level: string | null,
  importantIds: readonly string[] = [], openedId: string | null = null) {
  const guard: ApplyGuardResult = checkApplyGuard([...items], threshold, { level, leftOut: leftOutByPartners });
  const byId = new Map(items.map((item) => [item.id, item]));
  const lines: TargetedReviewLine<T>[] = [
    ...guard.blocked_items.map((blocked) => ({ item: byId.get(blocked.item_id) as T, tier: "rejected" as const, arrival: null,
      reasons: blocked.reasons, rule_failures: blocked.rule_failures ?? [] })),
    ...guard.medium_items.map((medium) => ({ item: byId.get(medium.item_id) as T, tier: "uncertain" as const, arrival: null, reasons: [],
      rule_failures: [] })),
  ];
  const listed = new Set(lines.map((line) => line.item.id));
  const important = new Set(importantIds);
  for (const item of items) {
    if (listed.has(item.id)) continue;
    if (item.id === openedId && (!item.is_excluded || isUnselectedVectorReading(item))) {
      lines.push({ item, tier: "uncertain", arrival: takeoffArrivalReview(item), reasons: [], rule_failures: [] });
      continue;
    }
    const arrival = takeoffArrivalReview(item);
    const undecided = arrival !== null || isUndecidedHypothesis(item);
    const alternative = isUnselectedVectorReading(item) && (item.rule_results ?? []).some(entry => entry.status === "fail" && entry.code === "ZONE_OVERLAP_DUPLICATE");
    if (item.is_excluded && !undecided && !alternative) continue;
    const warnings = (item.rule_results ?? []).filter((entry) => entry.status === "fail" && isQuantityWarning(entry.code));
    const comparison = quantitySourceComparison("metadata" in item ? item.metadata : null);
    if (!undecided && ((warnings.length === 0 && !important.has(item.id) && !comparison?.delta) || item.is_verified)) continue;
    lines.push({ item, tier: "uncertain", arrival, reasons: warnings.length ? ["rule_failed"] : [], rule_failures: warnings });
  }
  for (const line of lines) {
    const warnings = (line.item.rule_results ?? []).filter((entry) => entry.status === "fail" && isQuantityWarning(entry.code));
    if (warnings.length > 0 && !line.reasons.includes("rule_failed")) line.reasons.push("rule_failed");
    line.rule_failures = [...line.rule_failures, ...warnings.filter(warning => !line.rule_failures.some(rule => rule.code === warning.code))];
  }
  const individual = lines.flatMap(line => {
    if (!line.item.rule_results?.some(entry => entry.code === "AREA_PRINTED_BASIS_TO_DECLARE" && entry.details?.surface_basis_page_id)) return [line];
    const remaining = line.rule_failures.filter(failure => failure.code !== "AREA_PRINTED_BASIS_TO_DECLARE");
    const reasons = remaining.length ? line.reasons : line.reasons.filter(reason => reason !== "rule_failed");
    if (reasons.length || remaining.length) return [{ ...line, reasons, rule_failures: remaining }];
    const confidence = line.item.confidence;
    if (line.arrival || important.has(line.item.id) || (confidence !== null && confidence < MEDIUM_CONFIDENCE_CEILING)) {
      return [{ ...line, tier: "uncertain" as const, reasons: [], rule_failures: [] }];
    }
    return [];
  });
  return { guard, lines: individual };
}

export type Acceptance = { enabled: boolean; reason: string | null };

const STALE_REASON = "Règles à recalculer : ce qu’elles disaient peut ne plus tenir, V ne les lève pas. Utilisez « Recalculer les règles ».";
const TO_ENTER_REASON = "Une quantité à saisir ne s’accepte pas : saisissez-la (Q, puis Entrée).";
const UNLOCATED_SURFACE_REASON = "Situez la surface sur le plan, corrigez le contrôle d’échelle ou écartez la ligne.";

const UNDECIDED_HYPOTHESIS_REASON = "Hypothèse non présélectionnée : V ne l’inclut pas. Saisissez sa quantité ou incluez la ligne.";

/** Whether V settles something on this line, and why not. */
export function acceptanceOf(item: ReviewItem, level: string | null): Acceptance {
  if (isAirDuctEvidence(item)) return { enabled: false, reason: AIR_DUCT_EVIDENCE_PATCH_ERROR };
  if (isUnselectedVectorReading(item)) return { enabled: false, reason: "Lecture vectorielle non retenue : comparez les tracés, puis incluez la ligne si elle doit rejoindre le devis." };
  if (isUndecidedHypothesis(item)) return { enabled: false, reason: UNDECIDED_HYPOTHESIS_REASON };
  if (takeoffArrivalReview(item)) return { enabled: false, reason: "Accepter (V) traite les contrôles d’une ligne déjà incluse." };
  if (item.is_verified) return { enabled: false, reason: "Ligne déjà acceptée." };
  if (item.rules_stale) return { enabled: false, reason: STALE_REASON };
  const failures = blockingRules(item.rule_results, false);
  if (failures.some((failure) => failure.code === "DN_NETWORK_MATERIAL_BLOCKED")) {
    // TI-686: the admin override at apply time is the only way past it, and the forced line enters the estimate as an
    // internal provision (D10). No reserve (TI-682) or variant exists yet.
    return { enabled: false, reason: "Matériau bloqué : corrigez la ligne. Sinon, seul un administrateur peut forcer l’application, avec un motif codé et une justification écrite ; la ligne entre alors au devis comme provision interne." };
  }
  if (failures.some((failure) => failure.code === "SCALE_DIMENSION_SCOPE_UNLOCATED")) {
    return { enabled: false, reason: UNLOCATED_SURFACE_REASON };
  }
  if (failures.some(failure => failure.code === "AREA_PRINTED_BASIS_TO_DECLARE")) {
    return { enabled: false, reason: "Déclarez la base des surfaces imprimées dans l’encadré de la page." };
  }
  if (failures.some(failure => failure.code === "AREA_EQUIPPED_TO_ENTER")) {
    return { enabled: false, reason: "Saisissez et justifiez la surface réellement équipée (Q, puis Entrée)." };
  }
  // TI-686 H17: a failure V never settles (a quantity to enter) refuses V on the whole line, as the database does
  // (TAKEOFF_RULE_NOT_ACCEPTABLE), even beside failures V settles.
  if (failedRules(item.rule_results).some((failure) => !failure.acceptable)) return { enabled: false, reason: TO_ENTER_REASON };
  const settles = failures.some((failure) => failure.acceptable)
    || ((level ?? "C") === "C" && failures.length === 0 && !item.rules_stale);
  if (!settles) return { enabled: false, reason: STALE_REASON };
  if ((level ?? "C") === "C") {
    const readiness = getTakeoffVerificationReadiness(item);
    if (!readiness.canVerify) return { enabled: false, reason: readiness.message };
  }
  return { enabled: true, reason: null };
}

/** A quantity as the database stores it (numeric(12,3)). */
function thousandths(value: number) {
  return Math.round(value * 1000) / 1000;
}

/** The rules' settling tolerance: 1 cm per reduced line (quantities rounded to the centimetre). */
const SETTLE_M = 0.01;

export type ZoneOverlapGuidance = {
  kind: "pair" | "group" | "unregistered" | "resolved" | "candidate";
  /** The results are to compute again: shown, never acted on. */
  stale: boolean;
  /** A pair: the length still counted twice. A group: what the other lines draw of this line. */
  overlap_m: number | null;
  group_size: number | null;
  partners: ZoneOverlapPartner[];
  /** The quantity that settles a pair (this line less the length counted twice); null when none does. */
  reduce_to: number | null;
  reduction_target?: QuantityReductionTarget;
  /** The others draw all of this line: excluding it (« Retirer la ligne ») settles its part of the duplicate. */
  remove_line: boolean;
  reduction_uncertain?: boolean;
  /** A group: the length of this line no other line draws (excluding the line would lose it). */
  own_m: number | null;
};

/** What the zone overlap rule says of a line and what settles it; null when the rule does not read it or passes alone. */
export function zoneOverlapGuidance(item: ApplyGuardItem & { quantity: number; metadata?: unknown; quantity_reductions?: readonly unknown[] }): ZoneOverlapGuidance | null {
  const result: TakeoffRuleResult | undefined = (item.rule_results ?? []).find((entry) => entry.rule === "zone_overlap");
  if (!result) return null;
  const partners = result.details?.partners ?? [];
  const stale = item.rules_stale === true;
  const base = { stale, overlap_m: null, group_size: null, partners, reduce_to: null, remove_line: false, own_m: null };
  if (result.code === "ZONE_OVERLAP_RESOLVED") return { kind: "resolved", ...base };
  if (result.code === "ZONE_OVERLAP_UNREGISTERED") return { kind: "unregistered", ...base };
  if (result.code !== "ZONE_OVERLAP_DUPLICATE") return null;
  const overlap = result.details?.overlap_m ?? 0;
  const uncertain = result.details?.duplicate_reduction_uncertain === true;
  const target = result.details?.reduction_target;
  const canRemove = !stale && !uncertain && (result.details?.duplicate_reduction_uncertain === false
    || target?.reason === "duplicate" || item.quantity_reductions === undefined);
  const duplicate = { ...base, overlap_m: overlap, ...(uncertain ? { reduction_uncertain: true } : {}) };
  if (isUnselectedVectorReading(item)) return { ...base, kind: "candidate", overlap_m: overlap };
  const groupSize = result.details?.group_size ?? null;
  // The line as measured: the rules read a reduction against it (zone-overlap-rule.ts), never against a quantity raised above.
  const measured = readRuleInputs(item.metadata)?.model_quantity ?? item.quantity;
  if (groupSize !== null && groupSize >= 3) {
    // What the others draw of the line (a quantity reduced by hand settles no group).
    const own = Math.max(0, thousandths(measured - overlap));
    return { ...duplicate, kind: "group", group_size: groupSize, remove_line: canRemove && own <= SETTLE_M, own_m: own };
  }
  // Enlarged plans (TI-684, D14): a line whose open copies are all on an overview that yields to it prevails. The
  // length is the overview's line to remove: nothing is offered on this one.
  if (uncertain || (partners.length > 0 && partners.every((partner) => partner.plan === "overview"))) return { ...duplicate, kind: "pair" };
  const reduced = thousandths(target ? item.quantity - thousandths(overlap) : Math.min(item.quantity, measured) - overlap);
  const entire = reduced <= SETTLE_M;
  return { ...base, kind: "pair", overlap_m: overlap,
    reduce_to: entire || stale || (!target && item.quantity_reductions !== undefined) ? null : reduced,
    remove_line: entire && canRemove && (Boolean(target) || measured - overlap <= SETTLE_M),
    ...(target?.reason === "duplicate" ? { reduction_target: target } : {}) };
}

export type ZoneCoverageGuidance = {
  /** The results are to compute again: shown, never acted on. */
  stale: boolean;
  /** The length the line still counts inside the perimeter of enlarged plans that do not draw it (what is left to remove). */
  uncovered_m: number;
  /** A duplicate of the line is still open: the rule spends a reduction on duplicates first, so none is offered here. */
  duplicate_open: boolean;
  /** The quantity that removes the uncovered length; null when none is offered (or nothing of the line would be left). */
  reduce_to: number | null;
  reduction_target?: QuantityReductionTarget;
  /** Nothing of the line would be left: it is excluded, not reduced. */
  whole: boolean;
};

/**
 * What the coverage rule says of an overview's line (TI-684, D14) and what settles it; null when it does not fail it.
 * The enlarged plan prevails in its perimeter: the length is removed when the run does not exist, the line accepted
 * (V) when it exists and the enlarged plan misses it.
 */
export function zoneCoverageGuidance(item: ApplyGuardItem & { quantity: number; metadata?: unknown; quantity_reductions?: readonly unknown[] }): ZoneCoverageGuidance | null {
  const results: readonly TakeoffRuleResult[] = item.rule_results ?? [];
  const result = results.find((entry) => entry.rule === "zone_coverage");
  if (!result || result.status !== "fail") return null;
  const stale = item.rules_stale === true;
  const uncovered = result.details?.uncovered_m ?? 0;
  // A duplicate of the line is open and the rule still takes some of a reduction for it. An open duplicate that is
  // another line's to remove (a copy on an overview that yields to this line) takes nothing: the reduction is offered.
  const duplicateOpen = (result.details?.owed_m ?? 0) > 0 && results.some((entry) => entry.rule === "zone_overlap" && entry.status === "fail");
  // The line as measured, as for a pair: the rules read a reduction against it, never against a quantity raised above.
  const measured = readRuleInputs(item.metadata)?.model_quantity ?? item.quantity;
  const target = result.details?.reduction_target;
  const reduced = thousandths(target ? item.quantity - thousandths(uncovered) : Math.min(item.quantity, measured) - uncovered);
  const guided = !stale && uncovered > 0 && (target?.reason === "coverage" || (!duplicateOpen && item.quantity_reductions === undefined));
  return { stale, uncovered_m: uncovered, duplicate_open: duplicateOpen,
    reduce_to: guided && reduced > SETTLE_M ? reduced : null, whole: guided && reduced <= SETTLE_M,
    ...(target?.reason === "coverage" ? { reduction_target: target } : {}) };
}

/**
 * The exclusion reason a guided « Retirer la ligne » proposes: the lines that draw it too, the user may edit it. A copy
 * read differently (TI-684) is no plain duplicate: the reason says which reading the exclusion sets aside.
 */
export function duplicateExclusionReason(guidance: ZoneOverlapGuidance) {
  const others = guidance.partners.map((partner) => `« ${partner.designation} »${partner.zone ? ` (${partner.zone})` : ""}${
    partner.differs ? `, lu autrement (${partner.differs.map((difference) => ZONE_OVERLAP_DIFFERENCE_LABELS[difference]).join(", ")})` : ""}`);
  // An overview's line that yields to enlarged plans (TI-684, D14): the reason names the plan that prevails.
  const by = `${guidance.partners.length > 0 && guidance.partners.every((partner) => partner.plan === "enlarged") ? "le plan agrandi, " : ""}${others.join(", ")}`;
  if (guidance.partners.some((partner) => partner.differs)) {
    return `Tronçon déjà compté par ${by} : la lecture de cette ligne est écartée.`.slice(0, 500);
  }
  return `Entièrement en double : tronçon déjà compté par ${by || "une autre zone"}.`.slice(0, 500);
}
