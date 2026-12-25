import "server-only";

import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import { StoredVectorItemGeometrySchema } from "@/lib/takeoff/vectors/persistence";
import { sheetLookFailure, type SheetLookAccess } from "./access-server";
import type { StoredLine } from "./check-holds";

const READ_FAILURE = "Impossible de lire les lignes de ce métré.";
/** The most rows the database gives at once (supabase/config.toml). */
const PAGE_SIZE = 1000;

/**
 * The lines a page of a reading was measured in, with the member's own session, as they are today. The same read plans a check and
 * reads it again: the prints compare like with like. `only`: these lines, when a doubt does not depend on the others.
 *
 * The database asks the member's right to every line it reads, which is nearly all the time this takes. So the whole sheet is read
 * page after page by its key, until none is left: a count, or an offset, would ask it of the same lines again, and what was paid for
 * on a large sheet could not be shown any more.
 */
export async function readStoredLines({ context: { supabase, tenantId } }: Pick<SheetLookAccess, "context">, vectorPageId: string, only?: readonly string[]): Promise<StoredLine[]> {
  const lines = (count?: "exact") => supabase.from("takeoff_item_geometries")
    .select("takeoff_item_id, geometry, item:takeoff_items(designation, quantity, unit, is_excluded, is_verified, verified_at, exclusion_reason, metadata)", { count })
    .eq("tenant_id", tenantId).eq("vector_page_id", vectorPageId).eq("geometry->>kind", "network");
  async function whole() {
    const rows: NonNullable<Awaited<ReturnType<typeof lines>>["data"]> = [];
    let last = "00000000-0000-0000-0000-000000000000";
    for (;;) {
      const { data, error } = await lines().gt("takeoff_item_id", last).order("takeoff_item_id").limit(PAGE_SIZE);
      if (error || !data.length) return { data: error ? null : rows, error };
      rows.push(...data);
      last = data.at(-1)!.takeoff_item_id;
    }
  }
  const { data, error } = only ? await readAllRowsInChunks(only, (ids) => lines("exact").in("takeoff_item_id", ids), { primaryKey: "takeoff_item_id" }) : await whole();
  if (error || !data) throw sheetLookFailure(error ?? { message: "" }, READ_FAILURE);
  return data.map(({ takeoff_item_id: id, geometry, item }) => {
    const drawn = StoredVectorItemGeometrySchema.safeParse(geometry);
    if (!item || !drawn.success) throw sheetLookFailure({ message: "" }, READ_FAILURE);
    const { designation, quantity, unit, ...state } = item;
    return { id, item: { designation, quantity: Number(quantity), unit: unit ?? "" }, geometry: drawn.data, state };
  });
}
