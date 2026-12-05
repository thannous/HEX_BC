"use client";

import { StateSign } from "@/components/ui/state-sign";

type ReviewProgressBarProps = {
  acceptedCount: number;
  rejectedCount: number;
  markedForReviewCount?: number;
  totalCount: number;
};

/**
 * The guided review's progress: a sentence, one thin rule in proportion (accepted, to review again, rejected) and the
 * counts as signs and words. The rule is the progressbar, so its value is the number of items reviewed.
 */
export function ReviewProgressBar({
  acceptedCount,
  rejectedCount,
  markedForReviewCount = 0,
  totalCount,
}: ReviewProgressBarProps) {
  const reviewedCount = acceptedCount + rejectedCount + markedForReviewCount;
  const pendingCount = totalCount - reviewedCount;
  const share = (count: number) => (totalCount > 0 ? (count / totalCount) * 100 : 0);
  const allReviewed = reviewedCount === totalCount && totalCount > 0;

  return (
    <div className="grid gap-2">
      <p className="text-sm font-medium text-foreground">
        Progression : {reviewedCount}/{totalCount} items revus
      </p>
      <div
        className="review-progress"
        role="progressbar"
        aria-valuenow={reviewedCount}
        aria-valuemin={0}
        aria-valuemax={totalCount}
        aria-label={`${reviewedCount} items revus sur ${totalCount}`}
      >
        {acceptedCount > 0 ? <span className="bg-success" style={{ width: `${share(acceptedCount)}%` }} /> : null}
        {markedForReviewCount > 0 ? <span className="bg-warning" style={{ width: `${share(markedForReviewCount)}%` }} /> : null}
        {rejectedCount > 0 ? <span className="bg-danger" style={{ width: `${share(rejectedCount)}%` }} /> : null}
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="review-state"><StateSign kind="validated" /><span className="typo-data text-foreground">{acceptedCount}</span> acceptés</span>
        {markedForReviewCount > 0 ? (
          <span className="review-state"><StateSign kind="proposed" /><span className="typo-data text-foreground">{markedForReviewCount}</span> à revoir</span>
        ) : null}
        <span className="review-state"><StateSign kind="blocking" /><span className="typo-data text-foreground">{rejectedCount}</span> rejetés</span>
        <span className="review-state"><StateSign kind="manual" /><span className="typo-data text-foreground">{pendingCount}</span> en attente</span>
      </p>
      {allReviewed ? <p className="text-sm text-foreground">Tous les items ont été revus.</p> : null}
    </div>
  );
}
