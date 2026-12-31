import "server-only";

import type { ServerSupabaseClient } from "@/lib/auth/tenant-context";
import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import { sha256Hex } from "@/lib/takeoff/sha256";
import type { DownloadedTakeoffFile } from "@/lib/takeoff/source-loader";
import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { cardResultSchema } from "./card-answer";
import { sheetLookOpen } from "./offered-server";

/** What the cards propose: plan file id → page (1-based) → reading group id → network. */
export type PlanCards = ReadonlyMap<string, ReadonlyMap<number, ReadonlyMap<string, NetworkCode>>>;

const LOOKS_COLUMNS = "id, plan_file_id, page, plan_content_sha256, result, finished_at";

/**
 * The cards of a job's plan files, as readTakeoffVectorPages takes them: for each page the last one, made from the very bytes
 * the job reads. A card is an aid: with the switch off, without a plan file or whatever fails here, the pages are read without.
 * The worker never asks Claude.
 */
export async function keptCardsOfJob(supabase: ServerSupabaseClient, job: { id: string; tenant_id: string; project_id?: string },
  source: Pick<DownloadedTakeoffFile, "originalPdfSources">): Promise<{ cards?: PlanCards }> {
  const plans = new Map((source.originalPdfSources ?? []).flatMap(({ document, bytes }) => (document.kind === "plan_file" ? [[document.plan_file_id, bytes] as const] : [])));
  const { project_id: projectId } = job;
  if (plans.size === 0 || !projectId) return {};
  try {
    if (!await sheetLookOpen(job.tenant_id, "card")) return {};
    const looks = await readAllRowsInChunks([...plans.keys()], (ids) => supabase.from("takeoff_sheet_looks").select(LOOKS_COLUMNS, { count: "exact" })
      .eq("tenant_id", job.tenant_id).eq("project_id", projectId).eq("kind", "card").eq("state", "done").in("plan_file_id", ids));
    if (looks.error) throw looks.error;
    const rows = (looks.data ?? []).sort((a, b) => Date.parse(a.finished_at!) - Date.parse(b.finished_at!));
    const read = new Map([...new Set(rows.map((row) => row.plan_file_id))].map((id) => [id, sha256Hex(new Uint8Array(plans.get(id)!))]));
    const cards = new Map<string, Map<number, ReadonlyMap<string, NetworkCode>>>();
    for (const row of rows) {
      if (row.plan_content_sha256 !== read.get(row.plan_file_id)) continue;
      const result = cardResultSchema.safeParse(row.result), pages = cards.get(row.plan_file_id) ?? new Map<number, ReadonlyMap<string, NetworkCode>>();
      cards.set(row.plan_file_id, pages);
      // The last card of a page replaces those before, even when it proposes nothing or can no longer be read.
      pages.set(row.page, new Map(result.success ? result.data.pens.map(({ id, network }) => [id, network]) : []));
    }
    return { cards };
  } catch (error) {
    // The code only: the message of a database error may quote what a card holds.
    console.error("takeoff.vector.cards_unread", { job_id: job.id, tenant_id: job.tenant_id, code: (error as { code?: string } | null)?.code ?? null });
    return {};
  }
}
