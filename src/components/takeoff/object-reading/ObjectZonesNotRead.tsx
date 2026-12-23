"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import useSWR from "swr";

import { usePlanLayers } from "@/components/takeoff/plan-layers/PlanLayersScope";
import { fetchSheetReading } from "@/lib/takeoff/object-reading/client";
import { objectSheetHref } from "@/lib/takeoff/object-reading/href";
import { readingProgress } from "@/lib/takeoff/object-reading/screen";

/** Over the marks of a poste that a reading of this sheet feeds: its count is not whole while a part of the sheet was not read, found there or not. */
export function ObjectZonesNotRead({ itemId }: { itemId: string }) {
  const { projectId } = useParams<{ projectId: string }>();
  const sheet = usePlanLayers()?.sheet;
  const { data } = useSWR(sheet?.planFileId ? ["object-reading", projectId, sheet.planContentSha256, sheet.page] : null,
    () => fetchSheetReading(projectId, { sha256: sheet!.planContentSha256, page: sheet!.page }));
  if (!data || !sheet?.planFileId || data.state === "reading" || !data.kinds.some((kind) => kind.itemId === itemId) || readingProgress(data).unread.length === 0) return null;
  return (
    <Link href={objectSheetHref(projectId, sheet.planFileId, sheet.page)}
      className="flex min-h-11 items-center justify-between gap-2 border-b border-border bg-warning-light px-4 text-sm text-foreground
        hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
      Feuille lue en partie
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}
