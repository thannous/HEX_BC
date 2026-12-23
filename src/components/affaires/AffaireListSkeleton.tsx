import { Skeleton } from "@/components/ui/skeleton";

/** The list's shape while it loads: the head, then the card with its row of filters and its lines. */
export function AffaireListSkeleton() {
  return (
    <div role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Chargement des affaires…</span>
      <div aria-hidden="true">
        <div className="page-head-row mb-4">
          <Skeleton className="h-7 w-40 max-w-full" />
          <Skeleton className="ms-auto h-9 w-40 rounded-control" />
        </div>
        <div data-slot="card" className="rounded-card border border-border bg-surface">
          <div className="flex flex-wrap gap-2 border-b border-border-subtle px-6 py-2">
            <Skeleton className="h-9 w-64 max-w-full rounded-control" />
            {[1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-9 w-24 rounded-control" />
            ))}
          </div>
          {Array.from({ length: 10 }, (_, i) => (
            <div key={i} className="flex h-11 items-center gap-4 border-b border-border-subtle px-6 last:border-b-0">
              <Skeleton className="h-3.5 w-2/5" />
              <Skeleton className="h-5 w-18 rounded-tag" />
              <Skeleton className="ms-auto h-3 w-20" />
              <Skeleton className="h-3 w-18" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
