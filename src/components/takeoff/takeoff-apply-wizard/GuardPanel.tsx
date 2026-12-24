"use client";

import Link from "next/link";
import { useId, useState } from "react";

import {
  APPLY_GUARD_REASON_LABELS,
  type ApplyGuardResult,
  type GuardBlockedItem,
  type GuardMediumItem,
} from "@/lib/takeoff/guards";
import { FORCE_REASON_CODES, type ForceReason } from "@/lib/takeoff/force-reason-codes";
import { FORCE_REASONS } from "@/lib/takeoff/force-reason-labels";
import { forceReasonsFor, forceRulesOf, needsEquippedSurfaceBeforeSend } from "@/lib/takeoff/force-reasons";
import { TAKEOFF_RULE_LABELS } from "@/lib/takeoff/rules/labels";
import { ACCEPTANCE_NOTE, noteLength, validNote } from "@/lib/takeoff/rules/acceptance-note";

import {
  falsePositiveRules,
  forcedDraftOf,
  forcedEntryOf,
  forcedOverrideOf,
  type ForcedDraft,
  type ForcedDrafts,
} from "./forced-drafts";
import { RecommendedControl } from "./RecommendedControl";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { NativeSelect } from "@/components/ui/native-select";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { StateSign } from "@/components/ui/state-sign";
import { CONFIDENCE_LEVEL_LABELS, CONFIDENCE_LEVEL_VARIANTS, quantityConfidence } from "@/lib/takeoff/quantity-review-policy";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";
import { Textarea } from "@/components/ui/textarea";

/** A line's confidence as the review says it: a level, never a percentage. */
function ConfidenceBadge({ line }: Readonly<{ line: GuardMediumItem }>) {
  const level = quantityConfidence(line.confidence, (line.rule_failures ?? []).map((failure) => failure.reason));
  return <Badge size="sm" variant={CONFIDENCE_LEVEL_VARIANTS[level]}>{CONFIDENCE_LEVEL_LABELS[level]}</Badge>;
}

/** A justification counted as the server counts it (code points, without the blanks at its ends). */
function JustificationCount({ id, value }: Readonly<{ id: string; value: string }>) {
  const length = noteLength(value);
  const valid = validNote(value);
  return (
    <p id={id} className={cn("mt-1 text-right text-xs tabular-nums", valid || value === "" ? "text-muted-foreground" : "text-danger")}>
      {length}/{ACCEPTANCE_NOTE.max} caractères (au moins {ACCEPTANCE_NOTE.min})
    </p>
  );
}

/**
 * A way out of the review shown as a link; while sending, a disabled lookalike instead: leaving the review then would let
 * the landing in the estimate table follow the estimator to another screen (Link has no disabled state).
 */
function ReviewLink({ href, disabled, className, children }: Readonly<{ href: string; disabled: boolean; className: string;
  children: string }>) {
  if (disabled) {
    return <span aria-disabled="true" className={cn(className, "pointer-events-none opacity-50")}>{children}</span>;
  }
  return <Link href={href} className={className}>{children}</Link>;
}

/** TI-686 D10: one blocked line's coded reason, rules at fault and justification. */
function ForcedLine({ line, draft, onChange }: Readonly<{
  line: GuardBlockedItem; draft: ForcedDraft; onChange: (next: ForcedDraft) => void;
}>) {
  const id = useId();
  const reasons = forceReasonsFor(line);
  const rules = forceRulesOf(line);
  const chosenRules = falsePositiveRules(line, draft);
  const result = forcedEntryOf(line, draft);
  const complete = "entry" in result;
  return (
    <li className="space-y-2 border-t border-border py-4 first:border-t-0">
      <div className="flex items-center gap-2">
        <input id={`${id}-selected`} type="checkbox" checked={draft.selected}
          onChange={(event) => onChange({ ...draft, selected: event.target.checked })} />
        <label htmlFor={`${id}-selected`} className="text-sm font-medium text-foreground">{line.designation}</label>
        <span className={cn("ml-auto text-xs", complete ? "text-success" : "text-muted-foreground")} role="status">
          {complete ? "Complète" : "À compléter"}
        </span>
      </div>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
        <div>
          <label htmlFor={`${id}-reason`} className="block text-xs font-medium text-foreground-secondary">Motif</label>
          <NativeSelect id={`${id}-reason`} size="sm" aria-label={`Motif : ${line.designation}`} value={draft.reason}
            onChange={(event) => onChange({ ...draft, reason: event.target.value as ForceReason | "", rules: [] })}>
            <option value="">Choisir un motif</option>
            {reasons.map((code) => <option key={code} value={code}>{FORCE_REASONS[code]}</option>)}
          </NativeSelect>
          {draft.reason === "rule_false_positive" && rules.length > 1 ? (
            <fieldset className="mt-2">
              <legend className="text-xs font-medium text-foreground-secondary">Règle fautive</legend>
              {rules.map((rule) => (
                <label key={rule} className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={draft.rules.includes(rule)} aria-label={`Règle fautive : ${TAKEOFF_RULE_LABELS[rule]}`}
                    onChange={(event) => onChange({ ...draft, rules: event.target.checked
                      ? [...draft.rules, rule] : draft.rules.filter((other) => other !== rule) })} />
                  {TAKEOFF_RULE_LABELS[rule]}
                </label>
              ))}
            </fieldset>
          ) : draft.reason === "rule_false_positive" && chosenRules.length === 1 ? (
            <p className="mt-2 text-xs text-muted-foreground">Règle fautive : {TAKEOFF_RULE_LABELS[chosenRules[0]]}</p>
          ) : null}
        </div>
        <div>
          <label htmlFor={`${id}-justification`} className="block text-xs font-medium text-foreground-secondary">Justification</label>
          <Textarea id={`${id}-justification`} aria-label={`Justification : ${line.designation}`} rows={2} className="w-full text-sm"
            value={draft.justification} aria-describedby={`${id}-count`} autoComplete="off"
            onChange={(event) => onChange({ ...draft, justification: event.target.value })} />
          <JustificationCount id={`${id}-count`} value={draft.justification} />
        </div>
      </div>
      {"error" in result && result.error ? <p className="text-xs text-danger">{result.error}</p> : null}
    </li>
  );
}

export function GuardPanel({
  guardResult,
  isAdmin,
  canOverride,
  forcedDrafts,
  onReturnToReview,
  targetedReviewHref,
  onForcedDraftsChange,
  onOverrideConfirm,
  disabled = false,
}: {
  guardResult: ApplyGuardResult;
  isAdmin: boolean;
  canOverride: boolean;
  /** TI-686 D10: what the administrator wrote for each blocked line, kept by the wizard. */
  forcedDrafts: ForcedDrafts;
  onReturnToReview?: () => void;
  /** The targeted review of the job (TI-664 L5c), where each blocked line is settled. */
  targetedReviewHref?: string;
  onForcedDraftsChange: (next: ForcedDrafts) => void;
  onOverrideConfirm: () => void;
  /** While sending: the ways out of the review are closed. */
  disabled?: boolean;
}) {
  const bulkId = useId();
  const [bulk, setBulk] = useState<{ reason: ForceReason | ""; justification: string }>({ reason: "", justification: "" });
  const blocked = guardResult.blocked_items;
  const selected = blocked.filter((line) => forcedDraftOf(forcedDrafts, line.item_id).selected);
  // The reasons every selected line accepts (the unconditional ones at least).
  const bulkReasons = FORCE_REASON_CODES
    .filter((code) => selected.every((line) => forceReasonsFor(line).includes(code)));
  const complete = forcedOverrideOf(blocked, forcedDrafts) !== null;
  const setDraft = (itemId: string, next: ForcedDraft) => onForcedDraftsChange({ ...forcedDrafts, [itemId]: next });
  // One reason and one text copied to the selected lines; the request stores the text once.
  const applyToSelection = () => onForcedDraftsChange(Object.fromEntries(blocked.map((line) => {
    const draft = forcedDraftOf(forcedDrafts, line.item_id);
    return [line.item_id, draft.selected && bulk.reason !== ""
      ? { ...draft, reason: bulk.reason, rules: draft.reason === bulk.reason ? draft.rules : [], justification: bulk.justification }
      : draft];
  })));

  return (
    <div className="space-y-4">
      {/* Said in words with its sign, like the other points of the send: no tinted box around a decision. */}
      <div>
        <p className="m-0 flex items-center gap-2 text-sm font-semibold text-foreground">
          <StateSign kind="blocking" /> Lignes à trancher
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {plural(guardResult.blocked_items.length, "ligne bloquée", "lignes bloquées")} : preuve absente, page introuvable,
          restriction technique ou règles à recalculer.
        </p>
        {onReturnToReview || targetedReviewHref ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {onReturnToReview ? (
              <Button type="button" variant="outline" size="sm" onClick={onReturnToReview} disabled={disabled}>Retour à la revue</Button>
            ) : null}
            {targetedReviewHref ? (
              <ReviewLink href={targetedReviewHref} disabled={disabled} className={buttonVariants({ variant: "outline", size: "sm" })}>
                Trancher dans la revue ciblée
              </ReviewLink>
            ) : null}
          </div>
        ) : null}
      </div>

      <RegisterTableScroll label="Lignes à trancher" className="max-h-64 overflow-y-auto">
        <table className="register-table" data-register="atelier">
          <thead>
            <tr>
              <th scope="col">Désignation</th>
              <th scope="col">Blocage</th>
              <th scope="col">Confiance</th>
            </tr>
          </thead>
          <tbody>
            {guardResult.blocked_items.map((blocked) => (
              <tr key={blocked.item_id}>
                <td>{blocked.designation}</td>
                <td className="text-xs text-muted-foreground">
                  {blocked.reasons
                    .map((reason) => APPLY_GUARD_REASON_LABELS[reason])
                    .join(" · ")}
                  {/* TI-664 L5c: each failed rule with its reason (the Z1/Z2 length and the other zone's line). */}
                  {blocked.rule_failures?.length ? (
                    <ul className="mt-1 space-y-1">
                      {blocked.rule_failures.map((failure) => (
                        <li key={failure.rule}>
                          <span className="font-medium text-foreground-secondary">{TAKEOFF_RULE_LABELS[failure.rule]}</span>
                          {" : "}{failure.reason}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </td>
                <td><ConfidenceBadge line={blocked} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </RegisterTableScroll>

      {guardResult.medium_items.length > 0 && (
        <div className="border-t border-border-subtle pt-4">
          <RecommendedControl items={guardResult.medium_items}>
            <Disclosure label="Voir les lignes" contentClassName="pt-2">
              <ul className="space-y-1 text-xs text-muted-foreground">
                {guardResult.medium_items.map((medium) => (
                  <li key={medium.item_id} className="flex items-center justify-between gap-2">
                    <span className="min-w-0">{medium.designation}</span>
                    <ConfidenceBadge line={medium} />
                  </li>
                ))}
              </ul>
            </Disclosure>
          </RecommendedControl>
        </div>
      )}

      {isAdmin && !blocked.some(needsEquippedSurfaceBeforeSend) && (
        <div className="border-t border-border-subtle pt-4">
          <p className="m-0 text-xs font-semibold text-danger">
            Forcer l&apos;application
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Chaque ligne forcée demande un motif et une justification ({ACCEPTANCE_NOTE.min} à {ACCEPTANCE_NOTE.max}{" "}
            caractères), gardés au journal. Elle entre au devis comme provision interne ; le client ne voit pas le forçage.
          </p>

          <fieldset className="mt-4 space-y-2 rounded-control border border-border bg-surface p-4">
            <legend className="px-1 text-xs font-medium text-foreground-secondary">
              Sélection ({selected.length}/{blocked.length})
            </legend>
            <label htmlFor={`${bulkId}-reason`} className="block text-xs font-medium text-foreground-secondary">
              Motif de la sélection
            </label>
            <NativeSelect id={`${bulkId}-reason`} size="sm" value={bulk.reason}
              onChange={(event) => setBulk({ ...bulk, reason: event.target.value as ForceReason | "" })}>
              <option value="">Choisir un motif</option>
              {bulkReasons.map((code) => <option key={code} value={code}>{FORCE_REASONS[code]}</option>)}
            </NativeSelect>
            <label htmlFor={`${bulkId}-justification`} className="block text-xs font-medium text-foreground-secondary">
              Justification de la sélection
            </label>
            <Textarea id={`${bulkId}-justification`} name="takeoff-apply-forced-justification" className="w-full text-sm" rows={2}
              placeholder="Dites ce qui a été contrôlé et le risque accepté…" value={bulk.justification}
              aria-describedby={`${bulkId}-count`} autoComplete="off"
              onChange={(event) => setBulk({ ...bulk, justification: event.target.value })} />
            <JustificationCount id={`${bulkId}-count`} value={bulk.justification} />
            <button type="button" className={buttonVariants({ variant: "outline" })} onClick={applyToSelection}
              disabled={selected.length === 0 || bulk.reason === "" || !bulkReasons.includes(bulk.reason)
                || !validNote(bulk.justification)}>
              Appliquer à la sélection
            </button>
          </fieldset>

          <ul className="mt-4 max-h-[320px] overflow-auto rounded-control border border-border bg-surface px-4">
            {blocked.map((line) => (
              <ForcedLine key={line.item_id} line={line} draft={forcedDraftOf(forcedDrafts, line.item_id)}
                onChange={(next) => setDraft(line.item_id, next)} />
            ))}
          </ul>

          <button
            type="button"
            className={cn(buttonVariants({ variant: "danger-solid" }), "mt-4")}
            onClick={onOverrideConfirm}
            disabled={!canOverride || !complete}
          >
            Forcer l&apos;application ({blocked.length} ligne{blocked.length > 1 ? "s" : ""})
          </button>
          {!canOverride ? (
            <p className="mt-2 text-xs text-danger" role="status">
              Un aperçu d’impact à jour est requis avant tout forçage.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
