import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import type { TakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import { PreparationPlanSealError } from "@/lib/takeoff/preparation-server";
import { openPreparedPlan } from "@/lib/takeoff/preparation-source-loader";
import type { Database } from "@/types/database";

type Service = SupabaseClient<Database>;

/**
 * The pages of each plan a command reads whose row stores no count, counted on its bytes as the worker opens it (the
 * member's confirmation counted them, but a snapshot keeps the stored count). A plan whose bytes cannot be read or opened
 * refuses the command by name, as the automatic sealing refuses it: weighed as one page, a whole PDF would take a share
 * of the envelope it cannot be read with.
 */
export async function countUnstoredPlanPages(service: Service, sources: TakeoffPreparationSnapshot["preparation"]["sources"]) {
  const counted = new Map<string, number>();
  for (const source of sources) {
    if (source.kind !== "plan" || !source.active || source.page_count != null) continue;
    const piece = { id: source.document_id, name: source.document_name };
    if (!source.file_path) throw new PreparationPlanSealError(piece, "unreadable");
    const { data, error } = await service.storage.from(PLAN_FILES_BUCKET).download(source.file_path);
    if (error || !data) throw new PreparationPlanSealError(piece, "unreadable");
    let pages: number;
    try {
      pages = (await openPreparedPlan(new Uint8Array(await data.arrayBuffer()), [])).pdf.getPageCount();
    } catch {
      throw new PreparationPlanSealError(piece, "invalid");
    }
    counted.set(source.document_id, pages);
  }
  return counted;
}

/** A command whose plans, each read by its own analysis, pass the page limit of a reading: named. */
export function planPagesPastLimit(plans: ReadonlyArray<{ document_id: string; document_name: string }>, maxPages: number) {
  const names = plans.map((plan) => `« ${plan.document_name} »`).join(", ");
  return new TakeoffError({ status: 422, code: TakeoffErrorCode.TAKEOFF_FILE_TOO_LARGE, retryable: false,
    message: plans.length === 1
      ? `Le plan ${names} dépasse les ${maxPages} pages qu’une analyse lit : retirez-le de la préparation ou réduisez-le, puis relancez.`
      : `Les plans ${names} dépassent chacun les ${maxPages} pages qu’une analyse lit : retirez-les de la préparation ou réduisez-les, puis relancez.`,
    details: { pieces: plans.map((plan) => ({ id: plan.document_id, name: plan.document_name })), max_pdf_pages: maxPages } });
}
