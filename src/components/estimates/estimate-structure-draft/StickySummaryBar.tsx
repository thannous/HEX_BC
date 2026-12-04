import type { StickySummaryCounts } from "@/lib/estimates/estimate-structure-draft";

type StickySummaryBarProps = {
  counts: StickySummaryCounts;
};

export function StickySummaryBar({ counts }: StickySummaryBarProps) {
  return (
    <div className="sticky top-0 z-10 -mx-6 -mt-6 mb-4 border-b border-border bg-surface/95 px-6 py-4 backdrop-blur-sm">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
        <span className="font-medium text-foreground-secondary">
          {counts.selectedLots} lot(s)
        </span>
        <span className="text-success">{counts.createCount} création(s)</span>
        <span className="text-warning">{counts.mergeCount} fusion(s)</span>
        <span className="text-muted-foreground">{counts.skipCount} ignoré(s)</span>
        {counts.lowConfidenceCount > 0 && (
          <span className="text-danger">
            {counts.lowConfidenceCount} confiance faible
          </span>
        )}
        {counts.duplicateCount > 0 && (
          <span className="text-info">{counts.duplicateCount} doublon(s)</span>
        )}
      </div>
    </div>
  );
}
