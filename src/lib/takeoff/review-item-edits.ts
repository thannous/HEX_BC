import { getTakeoffVerificationReadiness } from "@/lib/takeoff/guards";
import { requiresEquippedSurface } from "@/lib/takeoff/quantity-policy";
import { validNote } from "@/lib/takeoff/rules/acceptance-note";
import { ruleFailuresAppear, ruleFailuresReopen } from "@/lib/takeoff/rules/failure-keys";
import { verificationError } from "@/lib/takeoff/rules/verification";
import type { TakeoffItemPatchField, TakeoffJobItem } from "@/lib/takeoff/types";
import { includedDesignation } from "@/lib/takeoff/vectors/alternatives";

export type ReviewItem = TakeoffJobItem & {
  _dirty: boolean;
  _saving: boolean;
  _error: string | null;
  _original?: TakeoffJobItem;
  _verification?: { value: boolean };
};

const CONTENT = ["designation", "quantity", "unit", "source_page", "is_excluded", "exclusion_reason", "evidence"] as const;
type ContentKey = typeof CONTENT[number];

function difference(before: TakeoffJobItem, after: TakeoffJobItem): TakeoffItemPatchField {
  const fields: TakeoffItemPatchField = {};
  for (const key of CONTENT) {
    if (before[key] !== after[key]) Object.assign(fields, { [key]: after[key] });
  }
  return fields;
}

/**
 * A line validated while it was excluded is included first, in a request of its own: on a line the rules read, the
 * inclusion leaves them stale and the same request's V is refused (TAKEOFF_RULES_STALE). The V follows the saved
 * inclusion (afterReviewSave).
 */
function verifiesAfterInclusion(item: ReviewItem): boolean {
  return item._verification?.value === true && (item._original ?? item).is_excluded && !item.is_excluded;
}

/** Shown on a line its validation included, when the rules read after the inclusion leave the validation to give again. */
export const VALIDATION_AFTER_INCLUSION_HELD =
  "Ligne réintégrée, validation non enregistrée : ses contrôles ont changé avec l’inclusion. Relisez la ligne, puis validez-la.";

/**
 * A plain V the server would take as the line stands (prepareTakeoffItemPatch): rules read, no failure that refuses it
 * or asks for a reason, an equipped surface entered and justified. The localized proof of a level C job depends on the
 * evidence and the page only, which an inclusion leaves as they are: it is checked before the inclusion.
 */
function acceptsPlainVerification(item: TakeoffJobItem): boolean {
  if (requiresEquippedSurface({ designation: item.designation, unit: item.unit, rule_results: item.rule_results })
    && (item.quantity_entry_category == null || !validNote(item.quantity_entry_note ?? ""))) return false;
  return verificationError(item.rule_results, item.rules_stale, undefined, item.quantity) === null;
}

/**
 * The validation given with an inclusion is sent once the inclusion is saved as the member saw it, when the rules read
 * with the line included accept it and show no failure, or partner of one, the member had not seen. The rules of an
 * included line read another context than those of an excluded one (area_printed): while that rule passes, its context
 * withholds nothing; when it fails, its context is part of the failure's key.
 */
function replaysAfterInclusion(saved: TakeoffJobItem, submitted: ReviewItem): boolean {
  return !Object.keys(difference(submitted, saved)).length && acceptsPlainVerification(saved)
    && !ruleFailuresAppear(submitted.rule_results, saved.rule_results);
}

export function reviewPatch(item: ReviewItem): TakeoffItemPatchField {
  const fields = difference(item._original ?? item, item);
  if (fields.is_excluded === true) fields.exclusion_reason = item.exclusion_reason;
  if (item._verification !== undefined && !verifiesAfterInclusion(item)) fields.is_verified = item._verification.value;
  return fields;
}

/** Only an explicit verification control can send a signature. Reverting the whole edit before autosave restores the stored state. */
export function editReviewItem(item: ReviewItem, changes: Partial<Pick<TakeoffJobItem, ContentKey | "is_verified">>): ReviewItem {
  const original = item._original ?? item;
  // As the server names a line it includes (prepareTakeoffItemPatch): a name it changed alone would hold the V back.
  const next = { ...item, ...(changes.is_excluded === false && { designation: includedDesignation(item.designation) }), ...changes };
  const contentEdited = CONTENT.some((key) => item[key] !== next[key]);
  if (!contentEdited && (changes.is_verified === undefined || changes.is_verified === item.is_verified)) return item;
  const contentDirty = CONTENT.some((key) => original[key] !== next[key]);
  // A content edit cancels a positive V, never a withdrawal. Each explicit V gets its own
  // identity so a second V on changed content survives the response to the first.
  const intent = changes.is_verified !== undefined ? { value: changes.is_verified }
    : item._verification?.value === false ? item._verification : undefined;
  const verified = intent?.value ?? (!contentDirty && original.is_verified);
  const dirty = contentDirty || (intent !== undefined && intent.value !== original.is_verified);
  const verification = dirty || item._saving ? intent : undefined;
  return { ...next, is_verified: verified, verified_at: verified ? original.verified_at : null,
    verified_by: verified ? original.verified_by : null, _original: dirty ? original : undefined,
    _verification: verification, _dirty: dirty, _error: null };
}

/**
 * A validation includes an excluded line: nothing counts the validation of a line left excluded. A validation the
 * server would refuse (rules, equipped surface, or the localized proof a level C job requires) leaves the line
 * excluded: it is sent as it is, and answered with its reason.
 */
export function validateReviewItem(item: ReviewItem, requiresLocalizedProof = false): ReviewItem {
  const accepted = acceptsPlainVerification(item) && (!requiresLocalizedProof || getTakeoffVerificationReadiness(item).canVerify);
  return editReviewItem(item, item.is_excluded && accepted
    ? { is_excluded: false, exclusion_reason: null, is_verified: true } : { is_verified: true });
}

/**
 * TI-682 lot D: the save of this line changed its stored source page (the page the warning « Pages déjà au devis »
 * compares). Read against the stored value the edit started from, not the edit: a refused or unchanged save is not one.
 */
export function sourcePageSaved(saved: TakeoffJobItem, submitted: ReviewItem | undefined): boolean {
  return submitted !== undefined && (submitted._original ?? submitted).source_page !== saved.source_page;
}

/** An edit made during an earlier save is still pending, based on the server's new revision. */
export function afterReviewSave(saved: TakeoffJobItem, submitted: ReviewItem | undefined, current: ReviewItem): ReviewItem {
  const clean = { ...saved, _dirty: false, _saving: false, _error: null };
  if (!submitted) return clean;
  const later = difference(submitted, current);
  // The validation given with the inclusion still stands: not withdrawn, and no content edited since.
  const deferred = verifiesAfterInclusion(submitted) && current._verification?.value === true && !Object.keys(later).length;
  if (deferred) {
    if (!replaysAfterInclusion(saved, submitted)) return { ...clean, _error: VALIDATION_AFTER_INCLUSION_HELD };
    later.is_verified = true;
  } else if (current._verification && current._verification !== submitted._verification) {
    // The user can withdraw a verification at any time. A positive decision only covers
    // the content and failures they saw, not an unseen cherry-pick or a newly blocked partner.
    if (!current._verification.value || (!saved.rules_stale && !Object.keys(difference(submitted, saved)).length
      && !ruleFailuresReopen(submitted.rule_results, saved.rule_results))) later.is_verified = current._verification.value;
  }
  return editReviewItem(clean, later);
}
