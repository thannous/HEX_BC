import "server-only";

import { boundPageAnchors, type PageAnchors } from "@/lib/takeoff/rules/registration";

/**
 * The anchors only the common band reads (public.takeoff_sheet_band_anchors): a page laid on a background image that keeps
 * a text layer gets no rule_anchors (the vector rules keep reading what they read before), so the worker hands its
 * anchors here once its reading is published. Best effort: a band without them is « non recalée » and the member may
 * recompute them (sheet-band-server.ts). Service role only.
 */

type RpcClient = { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ error: { message: string } | null }> };

/** Each published page (in the order the persistence built them, one per outcome with a reading) and its band anchors. */
export function sheetBandAnchorRows(outcomes: ReadonlyArray<{ record: unknown; bandAnchors?: PageAnchors }>,
  pages: ReadonlyArray<{ id: string }>) {
  const rows: Array<{ vectorPageId: string; anchors: PageAnchors }> = [];
  let index = 0;
  for (const outcome of outcomes) {
    if (!outcome.record) continue;
    const page = pages[index++];
    if (page && outcome.bandAnchors) rows.push({ vectorPageId: page.id, anchors: boundPageAnchors(outcome.bandAnchors) });
  }
  return rows;
}

export async function writeSheetBandAnchors(client: RpcClient, tenantId: string,
  rows: ReadonlyArray<{ vectorPageId: string; anchors: PageAnchors }>, actorId: string | null = null) {
  for (const row of rows) {
    const { error } = await client.rpc("write_takeoff_sheet_band_anchors", { p_tenant_id: tenantId, p_vector_page_id: row.vectorPageId,
      p_anchors: row.anchors, p_actor_id: actorId });
    if (error) throw new Error(error.message);
  }
}

/** The worker's write, after its publication committed: never fails the job. */
export async function writeSheetBandAnchorsQuietly(client: RpcClient, tenantId: string,
  rows: ReadonlyArray<{ vectorPageId: string; anchors: PageAnchors }>) {
  if (!rows.length) return;
  try {
    await writeSheetBandAnchors(client, tenantId, rows);
  } catch (error) {
    console.error("takeoff.sheet_band.anchors_failed", { tenant_id: tenantId, pages: rows.length,
      message: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
  }
}
