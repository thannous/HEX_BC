"use client";

import { useMemo } from "react";
import { CheckIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { StateSign } from "@/components/ui/state-sign";
import {
  detectAnomalies,
  ANOMALY_LABELS,
} from "@/components/takeoff/TakeoffReviewTable";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";
import { CONFIDENCE_LEVEL_LABELS, CONFIDENCE_LEVEL_VARIANTS, lineConfidence } from "@/lib/takeoff/quantity-review-policy";

import "./review/takeoff-review-register.css";

type ReviewItemCardProps = {
  item: ReviewItem;
  isReviewed: boolean;
  isAccepted: boolean;
  isMarkedForReview?: boolean;
  readOnly?: boolean;
  onAccept: () => void;
  onReject: () => void;
  onMarkForReview?: () => void;
};

/**
 * One item of the guided review as a small posée card: its designation and confidence, the reasons and anomalies as
 * signs and words, its quantity and source in data type, and three quiet decisions. The decision taken reads on its
 * pressed button (and a struck designation once rejected), not on a coloured card: the mode's one ink is its send.
 */
export function ReviewItemCard({
  item,
  isReviewed,
  isAccepted,
  isMarkedForReview = false,
  readOnly = false,
  onAccept,
  onReject,
  onMarkForReview,
}: ReviewItemCardProps) {
  const anomalies = useMemo(() => detectAnomalies(item), [item]);
  const isRejected = isReviewed && !isAccepted && !isMarkedForReview;

  const confidence = useMemo(() => lineConfidence(item), [item]);

  return (
    <article
      aria-label={item.designation || "Item sans désignation"}
      className="review-card review-item-card"
    >
      <div className="flex items-start gap-2">
        <p className={`min-w-0 flex-1 break-words text-sm font-medium text-foreground ${isRejected ? "line-through" : ""}`}>
          {item.designation || "(sans désignation)"}
        </p>
        <Badge variant={CONFIDENCE_LEVEL_VARIANTS[confidence.level]} size="sm" className="shrink-0">
          <span className="sr-only">Confiance </span>
          {CONFIDENCE_LEVEL_LABELS[confidence.level]}
          {item.confidence === null ? " · non évaluée" : ""}
        </Badge>
      </div>

      <p className="flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground">
        {/* The quantity alone in its element: it is read (and found) as the figure, apart from its unit. */}
        <span className="typo-data shrink-0 text-foreground"><span>{String(item.quantity).replace(".", ",")}</span> {item.unit}</span>
        {item.source_file_name ? <OneLine className="typo-data">{item.source_file_name}</OneLine> : null}
        {item.source_page !== null ? <span className="typo-data shrink-0">p. {item.source_page}</span> : null}
      </p>

      {confidence.reasons.length > 0 ? (
        <ul aria-label="Raisons du niveau de confiance" className="grid gap-1 text-xs text-muted-foreground">
          {confidence.reasons.map((reason) => (
            <li key={reason} className="flex items-center gap-2"><StateSign kind="proposed" />{reason}</li>
          ))}
        </ul>
      ) : null}

      {/* Anomalies, visible (no hover-only tooltip) */}
      {anomalies.length > 0 ? (
        <ul aria-label="Anomalies détectées" className="grid gap-1 text-xs text-foreground">
          {anomalies.map((anomaly) => (
            <li key={anomaly} className="flex items-center gap-2">
              <StateSign kind="blocking" />
              {ANOMALY_LABELS[anomaly]}
            </li>
          ))}
        </ul>
      ) : null}

      {!readOnly && <div className="review-actions mt-auto">
        <Button
          variant="outline"
          size="sm"
          data-pressed={isAccepted ? "" : undefined}
          className="data-pressed:bg-secondary"
          onClick={onAccept}
          leftIcon={isAccepted ? <CheckIcon aria-hidden="true" /> : undefined}
        >
          {isAccepted ? "Accepté" : "Accepter"}
        </Button>
        {onMarkForReview && (
          <Button variant="ghost" size="sm" data-pressed={isMarkedForReview ? "" : undefined} className="data-pressed:bg-secondary"
            onClick={onMarkForReview}>
            {isMarkedForReview ? "Marqué à revoir" : "À revoir"}
          </Button>
        )}
        <Button variant="ghost" size="sm" data-pressed={isRejected ? "" : undefined} className="data-pressed:bg-secondary" onClick={onReject}>
          {isRejected ? "Rejeté" : "Rejeter"}
        </Button>
      </div>}
    </article>
  );
}
