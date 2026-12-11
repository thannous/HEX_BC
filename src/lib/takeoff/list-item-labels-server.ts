import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { AffaireAccess } from "@/lib/affaires/access-server";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { Database } from "@/types/database";

/** `listed`: the entry was found in the latest revision of the list (the poste is in the current list). */
export type ItemLabelEntry = { label: string; expectedUnit: string | null; listed: boolean };
/** Earlier revisions of the list read at once for the items the latest one no longer holds. */
const LABEL_REVISIONS_AT_ONCE = 6;

/**
 * Each poste's designation and expected unit from the newest revision of the affaire's list that holds it, read with the
 * member's session; a poste no revision holds has none. `failureMessage` is the caller's sentence when a read fails.
 */
export async function readItemLabels(access: AffaireAccess, itemIds: readonly string[], failureMessage: string):
  Promise<Map<string, ItemLabelEntry>> {
  const labels = new Map<string, ItemLabelEntry>();
  const uniqueIds = [...new Set(itemIds.map((id) => id.toLowerCase()))];
  if (!uniqueIds.length) return labels;

  const client = access.context.supabase as unknown as SupabaseClient<Database>;
  const { context, project } = access;
  const revisionsResult = await readAllRows<{ id: string; revision: number }, unknown>(() =>
    client
      .from("takeoff_list_revisions")
      .select("id, revision", { count: "exact" })
      .eq("tenant_id", context.tenantId)
      .eq("project_id", project.id) as never,
  );
  if (revisionsResult.error) throw mapSupabaseError(revisionsResult.error as never, failureMessage);

  const orderedRevisions = [...(revisionsResult.data ?? [])].sort((a, b) => b.revision - a.revision);
  const readRevision = (revisionId: string, ids: readonly string[]) =>
    readAllRowsInChunks<{ item_id: string; label: string; expected_unit: string | null }, unknown>(
      ids,
      (chunk) =>
        client
          .from("takeoff_list_revision_entries")
          .select("item_id, label, expected_unit", { count: "exact" })
          .eq("tenant_id", context.tenantId)
          .eq("project_id", project.id)
          .eq("revision_id", revisionId)
          .in("item_id", chunk) as never,
      { primaryKey: "item_id" },
    );

  // Each item's label in the newest revision that holds it: the latest list first, then the items it no longer holds in
  // the earlier revisions, several at once (LABEL_REVISIONS_AT_ONCE) instead of one after the other.
  let remainingIds = uniqueIds;
  for (let start = 0; start < orderedRevisions.length && remainingIds.length; ) {
    const listed = start === 0;
    const batch = orderedRevisions.slice(start, listed ? 1 : start + LABEL_REVISIONS_AT_ONCE);
    start += batch.length;
    const asked = remainingIds;
    const results = await Promise.all(batch.map((rev) => readRevision(rev.id, asked)));
    // Newest revision first: an item keeps the label of the newest one that holds it.
    for (const entriesResult of results) {
      if (entriesResult.error) throw mapSupabaseError(entriesResult.error as never, failureMessage);
      for (const entry of entriesResult.data ?? []) {
        const key = entry.item_id.toLowerCase();
        if (!labels.has(key)) {
          labels.set(key, { label: entry.label, expectedUnit: entry.expected_unit ?? null, listed });
        }
      }
    }
    remainingIds = remainingIds.filter((id) => !labels.has(id));
  }

  return labels;
}
