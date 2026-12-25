"use client";

import type { KeyboardEvent, ReactNode, Ref } from "react";

import { quantityText } from "@/components/takeoff/review/QuantityEntryDialog";
import { SEND_CONTEXT_CHANGED_LABEL } from "@/components/takeoff/review/TakeoffSendContextNotice";
import { reviewQuantityInput, targetedLineState, type TargetedLine } from "@/components/takeoff/review/targeted-review-entry";
import { Spinner } from "@/components/ui/spinner";
import { StateSign } from "@/components/ui/state-sign";
import { APPLY_GUARD_REASON_LABELS } from "@/lib/takeoff/guards";
import { isUndecidedHypothesis } from "@/lib/takeoff/hypothesis";
import { TAKEOFF_RULE_LABELS } from "@/lib/takeoff/rules/labels";
import { TARGETED_REVIEW_CATEGORY_LABELS } from "@/lib/takeoff/targeted-review-filters";
import { cn } from "@/lib/utils";

import styles from "./targeted-review.module.css";

/** Why a line is to review: its arrival's category and reason, else its first failed rule, else its doubt (`opened`: one of the drawing check). */
function lineReasons(line: TargetedLine, detailScale: boolean, opened: boolean): string[] {
  const first = line.rule_failures[0];
  const category = line.arrival ? TARGETED_REVIEW_CATEGORY_LABELS[line.arrival.category] : "";
  // Most reasons open with their category: said once.
  const reasons = line.arrival ? line.arrival.reason.startsWith(category) ? [line.arrival.reason] : [category, line.arrival.reason]
    : first ? [TAKEOFF_RULE_LABELS[first.rule]]
      : isUndecidedHypothesis(line.item) ? ["Hypothèse non présélectionnée"]
        : line.tier === "uncertain" ? [detailScale ? "Échelle du plan de détail" : opened ? "Contrôle du dessin" : "Confiance moyenne"]
          : [line.reasons.map((entry) => APPLY_GUARD_REASON_LABELS[entry]).join(" · ")];
  return line.rule_failures.length > 1 ? [...reasons, `+ ${line.rule_failures.length - 1}`] : reasons;
}

export type TargetedReviewLinesProps = {
  lines: readonly TargetedLine[];
  selectedId: string | null;
  /** The line kept in the list outside the filters (being edited, or opened on purpose). */
  keptId: string | null;
  /** The line opened from a doubt of the drawing check. */
  openedId: string | null;
  saving: ReadonlySet<string>;
  contextChangedIds: ReadonlySet<string>;
  detailScaleIds: ReadonlySet<string>;
  /** What stands before the lines: loading, the empty list. */
  status: "job" | "pricing" | "empty" | "filtered" | null;
  listRef: Ref<HTMLUListElement>;
  /** Keys on the list the screen takes before its frame does (Escape). */
  onListKeyDown: (event: KeyboardEvent<HTMLUListElement>) => void;
  onChoose: (itemId: string) => void;
  /** The filters, pinned above the rows while they scroll. */
  filters: ReactNode;
  /** The page's surface bases, the bulk inclusion and the notes about the list, above the rows. */
  tools: ReactNode;
};

/**
 * The lines to review, as the detail's « Liste des postes » are: one row each, the designation first (it wraps rather than
 * being cut), the quantity in data type at the end, the state as its sign and its word with why, under it. The list
 * is a listbox the keys act from (↑ ↓, E, Q or F2, V, I, a digit); its active line follows the focus.
 */
export function TargetedReviewLines({ lines, selectedId, keptId, openedId, saving, contextChangedIds, detailScaleIds, status, listRef, onListKeyDown, onChoose, filters,
  tools }: Readonly<TargetedReviewLinesProps>) {
  const active = status === "pricing" ? null : lines.find((line) => line.item.id === selectedId) ?? null;
  return (
    <div className={styles.lines} data-targeted-lines="">
      {/* Unfolded, the filters scroll with the rows: pinned, they would hide them all. */}
      <div className={cn(styles.filters, "has-[[data-slot=disclosure][data-open]]:static!")} data-targeted-filters="">{filters}</div>
      {tools}
      {status === "job" || status === "pricing" ? (
        <p className="m-0 flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-label="Chargement" />{status === "job" ? "Chargement des lignes…" : "Chargement des montants…"}
        </p>
      ) : status ? (
        <p role="status" className="m-0 text-sm text-muted-foreground">
          {status === "empty" ? "Aucune recommandation. Vérifiez aussi la couverture du périmètre." : "Aucune ligne pour ces filtres."}
        </p>
      ) : null}
      <ul ref={listRef} role="listbox" aria-label="Lignes à trancher" tabIndex={0} aria-keyshortcuts="ArrowUp ArrowDown E V Q F2 I Escape"
        aria-activedescendant={active ? `targeted-line-${active.item.id}` : undefined} className={styles.list} onKeyDown={onListKeyDown}>
        {lines.map((line) => {
          const state = targetedLineState(line);
          const toEnter = reviewQuantityInput(line.item) === "";
          // The state's word, then what marks the line, then why: each its own phrase, cut at the end of the row.
          const marks = [
            ...(line.item.id === keptId ? ["Hors filtres"] : []),
            ...(contextChangedIds.has(line.item.id) ? [SEND_CONTEXT_CHANGED_LABEL] : []),
            ...lineReasons(line, detailScaleIds.has(line.item.id), line.item.id === openedId),
          ];
          return (
            <li key={line.item.id} id={`targeted-line-${line.item.id}`} role="option" aria-selected={line.item.id === selectedId}
              className={styles.row} onClick={() => onChoose(line.item.id)}>
              <span className={styles.designation} title={line.item.designation}>{line.item.designation}</span>
              <span className="typo-data text-end text-foreground">{toEnter ? "À saisir" : `${quantityText(line.item.quantity)} ${line.item.unit}`}</span>
              <span className={styles.state} title={marks.join(" · ")}>
                {saving.has(line.item.id) ? <Spinner aria-label="Enregistrement" className="size-3" /> : <StateSign kind={state.sign} />}
                <span className="shrink-0">{state.word}</span>
                {marks.map((mark) => (
                  <span key={mark} className={cn("flex items-center gap-1", mark.startsWith("+ ") ? "shrink-0" : "min-w-0")}>
                    <span>·</span><span className="truncate">{mark}</span>
                  </span>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
