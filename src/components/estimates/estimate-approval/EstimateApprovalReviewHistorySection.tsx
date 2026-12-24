import { Disclosure } from "@/components/ui/disclosure";
import type { EstimateApprovalSummary } from "@/lib/estimates/approval-types";

import { APPROVAL_SECTION_CLASS, DecisionBadge, formatDateTime, REVIEW_SCOPE_ORDER, SCOPE_LABELS } from "./shared";

type ReviewCycle = EstimateApprovalSummary["reviewHistory"][number];

export function EstimateApprovalReviewHistorySection({
  latestReview,
  olderReviews,
  saidByCard = false,
}: Readonly<{
  latestReview: ReviewCycle | null;
  olderReviews: ReviewCycle[];
  /** The card's own tag already gives this decision. */
  saidByCard?: boolean;
}>) {
  if (!latestReview) {
    return null;
  }
  const decidedAt = formatDateTime(latestReview.decidedAt);
  // The page already names the affaire: its comments need a title only beside others.
  const onlyAffaire = latestReview.comments.every((comment) => comment.scopeType === "project");

  return (
    <section className={APPROVAL_SECTION_CLASS}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <p className="min-w-0 text-sm text-foreground-secondary">
          {saidByCard ? "Décidé" : "Dernière décision"} le {decidedAt}
          {latestReview.deciderName ? ` par ${latestReview.deciderName}` : ""}
          {olderReviews.length > 0 ? ` · Cycle ${latestReview.cycleNumber}` : ""}
        </p>
        {saidByCard ? null : <DecisionBadge decision={latestReview.decision} />}
      </div>

      {latestReview.assignedReviewer && latestReview.assignedReviewer.fullName !== latestReview.deciderName ? (
        <p className="mt-4 break-words text-sm text-foreground-secondary">
          Validateur assigné :{" "}
          <span className="font-medium text-foreground">
            {latestReview.assignedReviewer.fullName}
          </span>
          {latestReview.assignedReviewer.workEmail &&
          latestReview.assignedReviewer.workEmail !== latestReview.assignedReviewer.fullName
            ? ` (${latestReview.assignedReviewer.workEmail})`
            : ""}
        </p>
      ) : null}
      {latestReview.submissionMessage ? (
        <div className="mt-4">
          <p className="typo-meta">Message de contexte</p>
          <p className="mt-1 whitespace-pre-line break-words text-sm text-foreground-secondary">
            {latestReview.submissionMessage}
          </p>
        </div>
      ) : null}

      {latestReview.comments.length === 0 ? null : (
        <div className="mt-4 space-y-4">
          {REVIEW_SCOPE_ORDER.map((scopeType) => ({
            scopeType,
            comments: latestReview.comments.filter(
              (comment) => comment.scopeType === scopeType
            ),
          }))
            .filter((group) => group.comments.length > 0)
            .map((group) => (
              <div key={group.scopeType}>
                {onlyAffaire ? null : (
                  <p className="typo-meta">
                    {SCOPE_LABELS[group.scopeType]}
                    {group.comments.length > 1 ? ` (${group.comments.length})` : ""}
                  </p>
                )}
                <ul className="divide-y divide-border-subtle">
                  {group.comments.map((comment) => (
                    <li
                      key={comment.id}
                      className="py-2"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        {/* The page already names the affaire. */}
                        {comment.scopeType === "project" ? null : (
                          <p className="min-w-0 break-words text-sm font-semibold text-foreground">
                            {comment.scopeLabel}
                          </p>
                        )}
                        {formatDateTime(comment.createdAt) === decidedAt ? null : (
                          <span className="text-xs text-muted-foreground">{formatDateTime(comment.createdAt)}</span>
                        )}
                      </div>
                      <p className="mt-1 break-words text-sm text-foreground-secondary">
                        {comment.comment}
                      </p>
                      {comment.authorName && comment.authorName !== latestReview.deciderName ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Par {comment.authorName}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
        </div>
      )}

      {olderReviews.length > 0 ? (
        <Disclosure label="Cycles précédents" count={olderReviews.length} className="mt-2">
          <div className="divide-y divide-border-subtle">
            {olderReviews.map((cycle) => (
              <div
                key={cycle.id}
                className="py-4 first:pt-0"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground">
                      Cycle {cycle.cycleNumber}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Demandé le {formatDateTime(cycle.requestedAt)} · Décidé le{" "}
                      {formatDateTime(cycle.decidedAt)}
                    </p>
                  </div>
                  <DecisionBadge decision={cycle.decision} />
                </div>
                {cycle.assignedReviewer ? (
                  <p className="mt-2 break-words text-sm text-foreground-secondary">
                    Validateur assigné : {cycle.assignedReviewer.fullName}
                  </p>
                ) : null}
                {cycle.submissionMessage ? (
                  <p className="mt-2 whitespace-pre-line break-words text-sm text-foreground-secondary">
                    {cycle.submissionMessage}
                  </p>
                ) : null}
                {cycle.comments.length > 0 ? (
                  <ul className="mt-2 space-y-1">
                    {cycle.comments.map((comment) => (
                      <li key={comment.id} className="break-words text-sm text-foreground-secondary">
                        <span className="font-medium text-foreground">
                          {comment.scopeLabel}
                        </span>
                        {" : "}
                        {comment.comment}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ))}
          </div>
        </Disclosure>
      ) : null}
    </section>
  );
}
