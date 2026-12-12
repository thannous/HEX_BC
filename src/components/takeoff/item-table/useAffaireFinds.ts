import useSWR from "swr";
import { fetchUnlistedFinds } from "@/lib/takeoff/item-table-client";

// The sheet and the table share one read of the member's visible findings. A new list
// or analysis invalidates both, without requesting a report for each PDF.
export function useAffaireFinds(viewerKey: string, projectId: string, revisionId?: string | null, signature?: string | null) {
  return useSWR(revisionId ? ["unlisted-finds", viewerKey, projectId, "affaire", revisionId, signature ?? ""] : null,
    () => fetchUnlistedFinds(projectId), { shouldRetryOnError: false });
}
