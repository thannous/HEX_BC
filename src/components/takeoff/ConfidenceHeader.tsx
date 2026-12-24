"use client";

import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import { asRecord } from "@/lib/value-guards";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";
import { RegisterCard } from "@/components/ui/register-card";
import { StackedBar, StackedBarSwatch } from "@/components/ui/stacked-bar";
import { CONFIDENCE_LEVEL_LABELS, lineConfidence } from "@/lib/takeoff/quantity-review-policy";
import { plural } from "@/lib/text/plural";

const TONES = { high: "success", medium: "warning", low: "danger" } as const;

/**
 * The confidence of a vector métré: its lines per level, as a bar and the levels that have some. A level, never a
 * percentage: it is not a measured accuracy. The takeoff's own global level is not shown: it can contradict its lines.
 * Nothing when every line has the same level, which each line says itself.
 */
export function ConfidenceHeader({ items }: { items: ReviewItem[] }) {
  const retained = items.filter(item => !item.is_excluded || takeoffArrivalReview(item));
  const included = retained.filter(item => !asRecord(item.metadata)?.outline_answer);
  const added = retained.length - included.length;
  if (!included.length) return null;
  const counts = { high: 0, medium: 0, low: 0 };
  for (const item of included) counts[lineConfidence(item).level] += 1;
  if (!added && Object.values(counts).filter(Boolean).length < 2) return null;
  const levels = (["high", "medium", "low"] as const).map(level => ({
    level, value: counts[level], tone: TONES[level], label: CONFIDENCE_LEVEL_LABELS[level] }));
  return (
    <RegisterCard title="Confiance de la lecture">
      <StackedBar label="Lignes par niveau de confiance" segments={levels} />
      <dl className="m-0 flex flex-wrap gap-x-6 gap-y-2 pt-4 text-sm">
        {levels.filter(({ value }) => value > 0).map(({ level, value, tone, label }) => (
          <div key={level} className="flex items-center gap-2">
            <StackedBarSwatch tone={tone} />
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="typo-data m-0">{plural(value, "ligne")}</dd>
          </div>
        ))}
      </dl>
      {added ? (
        <p className="pt-4 text-sm text-muted-foreground">
          {plural(added, "ouvrage ajouté", "ouvrages ajoutés")} en revue, sans niveau de confiance.
        </p>
      ) : null}
    </RegisterCard>
  );
}
