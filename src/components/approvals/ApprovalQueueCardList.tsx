import { SquareCheckBigIcon } from "lucide-react";

import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@/components/ui/button";
import type { ApprovalQueueItem } from "@/lib/approvals/server";

import { ApprovalQueueCard } from "./ApprovalQueueCard";

type ApprovalQueueCardListProps = {
  items: ApprovalQueueItem[];
  onlyExceptions?: boolean;
  /** The way out of an empty list of exceptions. */
  onShowAll: () => void;
};

export function ApprovalQueueCardList({ items, onlyExceptions = false, onShowAll }: ApprovalQueueCardListProps) {
  if (items.length === 0) {
    return (
      <EmptyState
        icon={<SquareCheckBigIcon aria-hidden="true" />}
        headingLevel={2}
        title={onlyExceptions ? "Aucune affaire avec exception" : "Aucune affaire en attente de revue"}
        action={onlyExceptions ? <Button variant="outline" onClick={onShowAll}>Voir toutes les affaires</Button> : null}
      />
    );
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((item) => (
        <ApprovalQueueCard key={item.cycleId} item={item} />
      ))}
    </div>
  );
}
