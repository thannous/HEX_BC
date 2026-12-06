"use client";

import type { Dispatch, SetStateAction } from "react";
import { useCallback, useMemo, useTransition } from "react";

import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/feedback/toast-provider";
import { ReviewItemCard } from "@/components/takeoff/ReviewItemCard";
import { ReviewProgressBar } from "@/components/takeoff/ReviewProgressBar";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";
import type { TakeoffApplyReadiness } from "@/lib/takeoff/apply-readiness";
import { FileTextIcon } from "lucide-react";

import "./takeoff-review-register.css";

type AssistedReviewPanelProps = {
  items: ReviewItem[];
  reviewedIds: Set<string>;
  markedForReviewIds: Set<string>;
  onReviewedIdsChange: Dispatch<SetStateAction<Set<string>>>;
  onMarkedForReviewIdsChange: Dispatch<SetStateAction<Set<string>>>;
  onExcludeItems: (itemIds: string[]) => void;
  onIncludeItems: (itemIds: string[]) => void;
  onApplyClick: () => void;
  readiness: TakeoffApplyReadiness;
  readOnly?: boolean;
};

export function AssistedReviewPanel({
  items,
  reviewedIds,
  markedForReviewIds,
  onReviewedIdsChange,
  onMarkedForReviewIdsChange,
  onExcludeItems,
  onIncludeItems,
  onApplyClick,
  readiness,
  readOnly = false,
}: AssistedReviewPanelProps) {
  const toast = useToast();
  const [isPending, startTransition] = useTransition();

  const { acceptedCount, rejectedCount, markedForReviewCount, pendingCount } = useMemo(() => {
    let accepted = 0;
    let rejected = 0;
    let markedForReview = 0;
    for (const item of items) {
      if (markedForReviewIds.has(item.id)) {
        markedForReview++;
      } else if (reviewedIds.has(item.id)) {
        if (item.is_excluded) {
          rejected++;
        } else {
          accepted++;
        }
      }
    }
    return {
      acceptedCount: accepted,
      rejectedCount: rejected,
      markedForReviewCount: markedForReview,
      pendingCount: items.length - reviewedIds.size,
    };
  }, [items, reviewedIds, markedForReviewIds]);

  const handleAccept = useCallback(
    (itemId: string) => {
      onIncludeItems([itemId]);
      onReviewedIdsChange((prev) => new Set(prev).add(itemId));
      onMarkedForReviewIdsChange((prev) => {
        if (!prev.has(itemId)) return prev;
        const next = new Set(prev);
        next.delete(itemId);
        return next;
      });
    },
    [onIncludeItems, onMarkedForReviewIdsChange, onReviewedIdsChange]
  );

  const handleReject = useCallback(
    (itemId: string) => {
      onExcludeItems([itemId]);
      onMarkedForReviewIdsChange((prev) => {
        if (!prev.has(itemId)) return prev;
        const next = new Set(prev);
        next.delete(itemId);
        return next;
      });
    },
    [onExcludeItems, onMarkedForReviewIdsChange]
  );

  const handleMarkForReview = useCallback(
    (itemId: string) => {
      onMarkedForReviewIdsChange((prev) => new Set(prev).add(itemId));
      onReviewedIdsChange((prev) => new Set(prev).add(itemId));
    },
    [onMarkedForReviewIdsChange, onReviewedIdsChange]
  );

  const handleAcceptAll = useCallback(() => {
    startTransition(() => {
      const idsToAccept = items
        .filter((item) => item.is_excluded && !markedForReviewIds.has(item.id))
        .map((item) => item.id);
      if (idsToAccept.length > 0) {
        onIncludeItems(idsToAccept);
      }
      const allIds = new Set(items.map((i) => i.id));
      onReviewedIdsChange(allIds);
      const skipped = markedForReviewIds.size;
      toast.success({
        title: `${items.length - skipped} items acceptés`,
        description: skipped > 0
          ? `${skipped} item(s) "à revoir" non affecté(s).`
          : "Tous les items ont été marqués comme revus.",
      });
    });
  }, [items, markedForReviewIds, onIncludeItems, onReviewedIdsChange, toast]);

  if (items.length === 0) {
    return (
      <EmptyState
        icon={<FileTextIcon aria-hidden="true" />}
        title="Aucun item à revoir"
        description="Le relevé ne contient aucun item à valider."
        headingLevel={2}
      />
    );
  }

  return (
    <div className="review-register">
      {/* Progress, counts and the bulk decision in one posée card: one band above the first card of work. */}
      <section className="review-card" aria-labelledby="assisted-review-heading">
        <div className="review-card-heading">
          <h2 id="assisted-review-heading">Revue guidée</h2>
          <span className="review-card-fact typo-data">
            {items.length} élément{items.length > 1 ? "s" : ""}
          </span>
        </div>
        <ReviewProgressBar
          acceptedCount={acceptedCount}
          rejectedCount={rejectedCount}
          markedForReviewCount={markedForReviewCount}
          totalCount={items.length}
        />
        <div className="review-actions justify-between">
          <p className="review-note">
            {readOnly ? "Consultez les éléments extraits des plans." : "Parcourez chaque item et décidez de le conserver ou de l'écarter."}{" "}
            L&apos;IA a détecté {items.length} élément{items.length > 1 ? "s" : ""} dans les plans.
          </p>
          {!readOnly && pendingCount > 0 && (
            <Button variant="outline" size="lg" onClick={handleAcceptAll} loading={isPending}>
              Tout accepter ({pendingCount} item{pendingCount > 1 ? "s" : ""})
            </Button>
          )}
        </div>
      </section>

      <div className="review-item-grid" aria-live="polite">
        {items.map((item) => {
          const isReviewed = reviewedIds.has(item.id);
          const isMarkedForReview = markedForReviewIds.has(item.id);
          const isAccepted = isReviewed && !item.is_excluded && !isMarkedForReview;

          return (
            <ReviewItemCard
              key={item.id}
              item={item}
              readOnly={readOnly}
              isReviewed={isReviewed}
              isAccepted={isAccepted}
              isMarkedForReview={isMarkedForReview}
              onAccept={() => handleAccept(item.id)}
              onReject={() => handleReject(item.id)}
              onMarkForReview={() => handleMarkForReview(item.id)}
            />
          );
        })}
      </div>

      {/* The send stays in reach while the cards scroll: the mode's one ink button. */}
      <div data-page-bottom-band="" className="review-card review-apply sticky bottom-(--shell-bottom-offset) z-10 mt-(--assistant-band-room,0px)">
        <p id="assisted-apply-readiness" className="text-sm text-muted-foreground">
          {(readiness.canOpen ? readiness.guidance : readiness.message) ?? `${acceptedCount} item${acceptedCount !== 1 ? "s" : ""} prêt${acceptedCount !== 1 ? "s" : ""} à appliquer`}
        </p>
        <Button
          variant="primary"
          size="lg"
          onClick={onApplyClick}
          disabled={acceptedCount === 0 || !readiness.canOpen}
          aria-describedby="assisted-apply-readiness"
        >
          Envoyer au tableau de chiffrage
        </Button>
      </div>
    </div>
  );
}
