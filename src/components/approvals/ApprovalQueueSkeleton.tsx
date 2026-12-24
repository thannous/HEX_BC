import { PageHeadSkeleton } from "@/components/layout/page-skeleton";
import { Skeleton } from "@/components/ui/skeleton";

export function ApprovalQueueSkeleton() {
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">Chargement des approbations…</span>
      <PageHeadSkeleton />
      <Skeleton aria-hidden="true" className="mb-4 h-9 w-80 max-w-full" />
      <div aria-hidden="true" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            data-slot="card" className="space-y-4 rounded-card border border-border bg-surface p-card"
          >
            <div className="flex items-start justify-between">
              <Skeleton className="h-5 w-3/5" />
              <Skeleton className="h-5 w-10 rounded-tag" />
            </div>
            <Skeleton className="h-4 w-2/5" />
            <div className="flex gap-4">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-4 w-16" />
              <Skeleton className="h-4 w-24" />
            </div>
            <div className="flex gap-2">
              <Skeleton className="h-6 w-20 rounded-tag" />
              <Skeleton className="h-6 w-24 rounded-tag" />
            </div>
            <div className="flex items-center justify-between pt-2">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-6 w-16 rounded-tag" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
