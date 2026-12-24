import type { StickySummaryCounts } from "@/lib/estimates/estimate-structure-draft";
import { plural } from "@/lib/text/plural";

type StickySummaryBarProps = {
  counts: StickySummaryCounts;
};

export function StickySummaryBar({ counts }: StickySummaryBarProps) {
  return (
    <div className="sticky top-0 z-10 -mx-6 -mt-6 mb-4 border-b border-border bg-surface/90 px-6 py-4 backdrop-blur-sm">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
        <span className="font-medium text-foreground-secondary">
          {plural(counts.selectedLots, "lot")}
        </span>
        <span className="text-success">{plural(counts.createCount, "création")}</span>
        <span className="text-warning">{plural(counts.mergeCount, "fusion")}</span>
        <span className="text-muted-foreground">{plural(counts.skipCount, "ignoré")}</span>
        {counts.lowConfidenceCount > 0 && (
          <span className="text-danger">
            {counts.lowConfidenceCount} confiance faible
          </span>
        )}
        {counts.duplicateCount > 0 && (
          <span className="text-info">{plural(counts.duplicateCount, "doublon")}</span>
        )}
      </div>
    </div>
  );
}
