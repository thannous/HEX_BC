"use client";

import { useState } from "react";

import { ListPagination } from "@/components/catalogue/ListPagination";

type RegisterPaginationProps = {
  cursor: string | null;
  nextCursor: string | null;
  isFilterPending: boolean;
  onApplyCursor: (cursor: string | null) => void;
};

/** The way through the register's pages, in the card's foot, which already draws the hairline and the inset. */
export function RegisterPagination({
  cursor,
  nextCursor,
  isFilterPending,
  onApplyCursor,
}: Readonly<RegisterPaginationProps>) {
  // The server only reads forward: the pages crossed since the first one lead back. A page opened from its address,
  // with no known way back, returns to the first.
  const [trail, setTrail] = useState<{ from: string | null; to: string }[]>([]);

  return (
    <div className="min-w-0 flex-1 [&>nav]:border-t-0 [&>nav]:p-0">
      <ListPagination
        label="Pagination du registre"
        hasPrevious={cursor !== null}
        hasNext={nextCursor !== null}
        pending={isFilterPending}
        onPrevious={() => onApplyCursor(trail.findLast((step) => step.to === cursor)?.from ?? null)}
        onNext={() => {
          if (nextCursor === null) return;
          setTrail((steps) => [...steps.filter((step) => step.to !== nextCursor), { from: cursor, to: nextCursor }]);
          onApplyCursor(nextCursor);
        }}
      />
    </div>
  );
}
