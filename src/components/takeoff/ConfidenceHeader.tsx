"use client";

import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import { asRecord } from "@/lib/value-guards";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";
import { DefinitionList } from "@/components/ui/definition-list";
import { StackedBar } from "@/components/ui/stacked-bar";
import { lineConfidence, quantityConfidence } from "@/lib/takeoff/quantity-review-policy";

import "./review/takeoff-review-register.css";

const LABELS = { high: "Élevée", medium: "Moyenne", low: "Faible" } as const;

/**
 * The confidence of a vector métré as one posée card: the global level as its title and one sentence on how to read
 * it, beside the lines per level as a bar and its facts, so the card stays one band above the first table on a wide
 * page. A level, never a percentage: it is not a measured accuracy.
 */
export function ConfidenceHeader({ globalConfidence, items }: { globalConfidence: number | null; items: ReviewItem[] }) {
  const retained = items.filter(item => !item.is_excluded || takeoffArrivalReview(item));
  const included = retained.filter(item => !asRecord(item.metadata)?.outline_answer);
  const added = retained.length - included.length;
  if (!included.length) return null;
  const counts = { high: 0, medium: 0, low: 0 };
  for (const item of included) counts[lineConfidence(item).level] += 1;
  const global = quantityConfidence(globalConfidence, []);
  return (
    <section role="region" aria-label="Indicateurs de confiance du métré" className="review-card review-confidence">
      <div className="review-confidence-reading">
        <div className="review-card-heading">
          <h2>Confiance globale : {LABELS[global]}</h2>
          <span className="review-card-fact typo-data">{included.length} relevé{included.length > 1 ? "s" : ""}</span>
        </div>
        <p className="review-note">
          {added ? `La confiance porte sur la lecture initiale. ${added} ouvrage${added > 1 ? "s ajoutés" : " ajouté"} en revue.`
            : "Estimation de la lecture initiale. Vérifiez les valeurs clés sur le plan."}
        </p>
      </div>
      <div className="review-confidence-figures">
        <StackedBar label="Lignes par niveau de confiance" segments={[
          { value: counts.high, tone: "success", label: LABELS.high },
          { value: counts.medium, tone: "warning", label: LABELS.medium },
          { value: counts.low, tone: "danger", label: LABELS.low },
        ]} />
        <DefinitionList items={(["high", "medium", "low"] as const).map(level => ({
          term: LABELS[level], value: `${counts[level]} ligne${counts[level] > 1 ? "s" : ""}`, tone: level === "low" && counts.low > 0 ? "danger" : "default",
        }))} />
      </div>
    </section>
  );
}
