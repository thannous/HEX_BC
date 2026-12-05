"use client";

import { BanIcon, CheckIcon, Undo2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { OneLine } from "@/components/ui/one-line";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";
import { getTakeoffVerificationReadiness } from "@/lib/takeoff/guards";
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

/**
 * The lines of the validation review as a register table: one line each, the designation as the row's name, its
 * quantity as a figure, its confidence and issues as signs and words, then its source and proof on one line (the column
 * that scrolls under the actions first on a narrow page), and three quiet actions kept in view at the end.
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
      <table className="register-table" data-register="synthese" aria-label={label}>
        <thead>
          <tr>
            <th scope="col">Désignation</th>
            <th scope="col" data-figure>Qté</th>
            <th scope="col">Confiance et signaux</th>
            <th scope="col">Preuve</th>
            <th scope="col" data-sticky="end"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody aria-live="polite">
          {rows.map(({ item, issues }) => {
            const designationId = `validation-item-${item.id}`;
            const confidence = confidenceWord(item, issues);
            const signals = issues.filter((issue) => !CONFIDENCE_ISSUES.has(issue)).map((issue) => ISSUE_LABELS[issue] ?? issue);
            if (item.is_excluded) signals.unshift(item.exclusion_reason ? `Exclu : ${item.exclusion_reason}` : "Exclu");
            const blocking = issues.some((issue) => PRIORITY_ISSUES.has(issue) && !CONFIDENCE_ISSUES.has(issue));
            return (
              <tr key={item.id} aria-labelledby={designationId}>
                {/* The row is named by its designation alone. */}
                <th scope="row" id={designationId} className="review-cell-name">
                  <OneLine className={item.is_excluded ? "text-muted-foreground line-through" : "font-medium"}>
                    {item.designation || "(sans désignation)"}
                  </OneLine>
                </th>
                <td data-figure>{item.quantity} {item.unit}</td>
                <td className="review-cell-signals">
                  {item._saving || item._error ? (
                    <span role="status" className={item._error ? "text-danger" : "text-muted-foreground"}>
                      {item._error ? item._error : "Sauvegarde en cours…"}
                    </span>
                  ) : (
                    // The confidence word first, alone in its element; the line's other signals after it.
                    <span className="review-state">
                      <StateSign kind={blocking ? "blocking" : SIGN_OF_TONE[confidence.tone]} />
                      <span>{confidence.label}</span>
                      {signals.length > 0 ? <OneLine className="text-muted-foreground">{`· ${signals.join(" · ")}`}</OneLine> : null}
                    </span>
                  )}
                </td>
                <td className="review-cell-proof">
                  <span className="flex min-w-0 items-baseline gap-2">
                    {/* Its source file and page first, then what it rests on. */}
                    {item.source_file_name ? (
                      <OneLine className="typo-data">
                        {item.source_page !== null ? `${item.source_file_name} · p. ${item.source_page}` : item.source_file_name}
                      </OneLine>
                    ) : (
                      <span className="typo-data shrink-0">{item.source_page !== null ? `p. ${item.source_page}` : "—"}</span>
                    )}
                    {item.evidence
                      ? <OneLine>{item.evidence}</OneLine>
                      : <span className="text-muted-foreground">Aucune preuve</span>}
                  </span>
                </td>
                <td data-sticky="end">
                  <span className="review-row-actions">
                    <Button variant="outline" size="sm" onClick={() => onOpenEvidencePanel?.(item.id)} disabled={!onOpenEvidencePanel}>
                      {proofActionLabel(item, requiresLocalizedProof)}
                    </Button>
                    {/* Icons with their names (and tooltips): the row keeps its figures in view at 1280 px. */}
                    {!item.is_verified && onVerifyItem && !requiresLocalizedProof ? (
                      <IconButton label="Valider cet item" icon={<CheckIcon aria-hidden="true" />} onClick={() => onVerifyItem(item.id)} />
                    ) : null}
                    {item.is_excluded ? (
                      <IconButton label="Réintégrer" icon={<Undo2Icon aria-hidden="true" />}
                        onClick={() => onIncludeItem?.(item.id)} disabled={!onIncludeItem} />
                    ) : (
                      <IconButton label="Exclure" icon={<BanIcon aria-hidden="true" />}
                        onClick={() => onExcludeItem?.(item.id)} disabled={!onExcludeItem} />
                    )}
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
