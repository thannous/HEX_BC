"use client";

import { BanIcon, CheckIcon, FileSearchIcon } from "lucide-react";

import { RowActionsMenu, type RowAction } from "@/components/data-table/RowActionsMenu";
import { Button } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";
import { getTakeoffVerificationReadiness } from "@/lib/takeoff/guards";
import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import { isControlPending, ITEM_CHECK_LABEL } from "@/lib/takeoff/control-hold";
import { currentControlProof, currentItemCheck } from "@/lib/takeoff/item-recheck";
import { CONFIDENCE_LEVEL_LABELS, CONFIDENCE_LEVEL_VARIANTS, lineConfidence } from "@/lib/takeoff/quantity-review-policy";

import "./takeoff-review-register.css";

/** Labels of the issues; the confidence issues are not among them, they make the line's one confidence word. */
const ISSUE_LABELS: Record<string, string> = {
  missing_evidence: "Aucune preuve liée",
  missing_source_context: "Source ou page manquante",
  zero_quantity: "Quantité nulle",
  empty_designation: "Désignation manquante",
  unverified: "Validation manuelle requise",
};

/** Issues read on the confidence: shown by the line's one confidence word (confidenceWord), never among its issues. */
const CONFIDENCE_ISSUES = new Set<string>(["low_confidence", "confidence_to_confirm"]);

export const PRIORITY_ISSUES = new Set<string>([
  "missing_evidence",
  "missing_source_context",
  "low_confidence",
  "zero_quantity",
  "empty_designation",
]);

type Tone = "success" | "warning" | "danger" | "neutral";
const SIGN_OF_TONE: Record<Tone, StateSignKind> = { success: "validated", warning: "proposed", danger: "blocking", neutral: "manual" };

/**
 * The one confidence word of a line (D18f), never a score. A line flagged on its confidence reads « Confiance faible »
 * under the low threshold, « Confiance faible · score absent » when it is to confirm without a confidence; any other
 * line without a confidence « Confiance inconnue »; every other line the level all screens show (lineConfidence).
 */
function confidenceWord(item: ReviewItem, issues: readonly string[]): { label: string; tone: Tone } {
  if (issues.includes("low_confidence")) return { label: "Confiance faible", tone: "danger" };
  if (issues.includes("confidence_to_confirm") && item.confidence === null) {
    return { label: "Confiance faible · score absent", tone: "danger" };
  }
  if (item.confidence === null) return { label: "Confiance inconnue", tone: "neutral" };
  // A line to confirm reads its own level too: a reason that says the quantity cannot be read makes it low, not medium.
  const { level } = lineConfidence(item);
  return { label: `Confiance ${CONFIDENCE_LEVEL_LABELS[level].toLowerCase()}`, tone: CONFIDENCE_LEVEL_VARIANTS[level] };
}

function proofActionLabel(item: ReviewItem, requiresLocalizedProof: boolean) {
  if (requiresLocalizedProof && !item.is_verified) {
    if (getTakeoffVerificationReadiness(item).canVerify) return "Contrôler et valider";
    return item.evidence?.trim() ? "Localiser la source" : "Compléter la preuve";
  }
  return item.evidence || item.source_file_name || item.source_page !== null ? "Ouvrir les preuves" : "Ajouter une preuve";
}

export type ValidationRow = { item: ReviewItem; issues: string[] };

/** A line's source file and page, then what it rests on, on one line that ends in an ellipsis. */
function ProofLine({ item }: { item: ReviewItem }) {
  const { source, decision } = currentControlProof(item);
  const proof = decision || source;
  return (
    <span className="review-proof-line">
      {item.source_file_name ? (
        // The page stays readable whatever the length of the file's name.
        <span className="typo-data flex max-w-[60%] shrink-0">
          <OneLine>{item.source_file_name}</OneLine>
          {item.source_page !== null ? <span className="shrink-0 whitespace-pre">{` · p. ${item.source_page}`}</span> : null}
        </span>
      ) : (
        <span className="typo-data shrink-0">{item.source_page !== null ? `p. ${item.source_page}` : "—"}</span>
      )}
      {proof
        ? <OneLine>{proof}</OneLine>
        : <span className="shrink-0 text-muted-foreground">Aucune preuve</span>}
    </span>
  );
}

/**
 * The lines of the validation review as a register table: one row each, the designation as the row's name, its
 * quantity as a figure, its confidence and issues as signs and words, and the action it waits for (its proof, « Inclure »,
 * « Réintégrer ») kept in view at the end with the others in its menu. Its source and proof are the designation's second line, so the table fits its card: its
 * texts end in an ellipsis (their whole text in their title) rather than run under the actions.
 */
export function ValidationItemsTable({
  label,
  rows,
  requiresLocalizedProof,
  onOpenEvidencePanel,
  onVerifyItem,
  onExcludeItem,
  onIncludeItem,
}: {
  label: string;
  rows: ValidationRow[];
  requiresLocalizedProof: boolean;
  onOpenEvidencePanel?: (itemId: string) => void;
  onVerifyItem?: (itemId: string) => void;
  onExcludeItem?: (itemId: string) => void;
  onIncludeItem?: (itemId: string) => void;
}) {
  return (
    <div className="review-table-scroll">
      <table className="register-table review-validation-table" data-register="synthese" aria-label={label}>
        <thead>
          <tr>
            <th scope="col">Désignation et preuve</th>
            <th scope="col" data-figure>Qté</th>
            <th scope="col">Confiance et signaux</th>
            <th scope="col" data-sticky="end"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody aria-live="polite">
          {rows.map(({ item, issues }) => {
            const designationId = `validation-item-${item.id}`;
            const confidence = confidenceWord(item, issues);
            const signals = issues.filter((issue) => !CONFIDENCE_ISSUES.has(issue)).map((issue) => ISSUE_LABELS[issue] ?? issue);
            const pending = isControlPending(item);
            const arrival = !pending && takeoffArrivalReview(item);
            const check = pending && currentItemCheck(item);
            if (pending) signals.unshift(check ? ITEM_CHECK_LABEL[check.state] : "Contrôle à reprendre");
            else if (arrival) signals.unshift(arrival.reason);
            else if (item.is_excluded) signals.unshift(item.exclusion_reason ? `Exclue : ${item.exclusion_reason}` : "Exclue");
            const excluded = !pending && !arrival && item.is_excluded;
            const include = onIncludeItem && (arrival || excluded) ? () => onIncludeItem(item.id) : null;
            const proof = pending ? "Voir la preuve" : proofActionLabel(item, requiresLocalizedProof);
            const menu: Array<RowAction | false> = [
              include && onOpenEvidencePanel ? { label: proof, icon: <FileSearchIcon />, onSelect: () => onOpenEvidencePanel(item.id) } : false,
              !pending && !item.is_verified && onVerifyItem && !requiresLocalizedProof
                ? { label: "Valider cette ligne", icon: <CheckIcon />, onSelect: () => onVerifyItem(item.id) } : false,
              !pending && !excluded && onExcludeItem
                ? { label: arrival ? "Écarter" : "Exclure", icon: <BanIcon />, onSelect: () => onExcludeItem(item.id) } : false,
            ];
            const blocking = issues.some((issue) => PRIORITY_ISSUES.has(issue) && !CONFIDENCE_ISSUES.has(issue));
            return (
              <tr key={item.id} aria-labelledby={designationId}>
                {/* The row is named by its designation alone. */}
                <th scope="row" className="review-cell-name">
                  <span id={designationId} className="block min-w-0">
                    <OneLine className={item.is_excluded && !pending && !arrival ? "text-muted-foreground line-through" : "font-medium"}>
                      {item.designation || "(sans désignation)"}
                    </OneLine>
                  </span>
                  {/* Its source file and page, then what it rests on: the designation's second line. */}
                  <span className="text-xs text-muted-foreground"><ProofLine item={item} /></span>
                </th>
                <td data-figure>{String(item.quantity).replace(".", ",")} {item.unit}</td>
                <td className="review-cell-signals">
                  {/* The confidence word first, alone in its element; the line's other signals after it. A save's state
                      is said under them: the row keeps saying why it needs validation while it is saved. */}
                  <span className="review-state">
                    <StateSign kind={blocking ? "blocking" : SIGN_OF_TONE[confidence.tone]} />
                    <span>{confidence.label}</span>
                    {signals.length > 0 ? <OneLine className="text-muted-foreground">{`· ${signals.join(" · ")}`}</OneLine> : null}
                  </span>
                  {/* A refused save and what to do about it are read whole, wrapping in the cell at every width. */}
                  {item._saving || item._error ? (
                    <span role="status" className={`block text-xs whitespace-normal wrap-anywhere ${item._error ? "text-danger" : "text-muted-foreground"}`}>
                      {item._error ? item._error : "Enregistrement en cours…"}
                    </span>
                  ) : null}
                </td>
                <td data-sticky="end">
                  <span className="review-row-actions">
                    {include ? (
                      <Button variant="outline" size="sm" onClick={include}>{arrival ? "Inclure" : "Réintégrer"}</Button>
                    ) : (
                      <Button variant="outline" size="sm" onClick={() => onOpenEvidencePanel?.(item.id)} disabled={!onOpenEvidencePanel}>
                        {proof}
                      </Button>
                    )}
                    <RowActionsMenu name={item.designation || "la ligne sans désignation"} actions={menu} />
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
