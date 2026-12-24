import "server-only";

import type { TakeoffJobProcessingRow } from "@/lib/takeoff/job-lifecycle";
import type { Supabase } from "@/lib/takeoff/processing-context";
import type { VectorPageOutcome } from "@/lib/takeoff/vectors/worker-server";
import type { Json } from "@/types/database";

/** Pages written at a time: each may weigh QUESTION_SHEET_MAX_BYTES. */
const AT_ONCE = 4;
/** A database without the column yet: no other page would do better. */
const NO_COLUMN = ["42703", "PGRST204"];

/**
 * What each sheet of a reading asks (question-sheet.ts), on its page just published. Apart from the publication, which
 * carries a paid reading in one call: these sheets weigh more than all of it, and must never be what refuses it. Awaited,
 * so that the worker does not stop before the end. It never throws: a page without questions reads as before, and the log
 * says which ones, a page that was not found included.
 */
export async function saveQuestionSheets({ supabase, job, resultId, outcomes }: {
  supabase: Supabase; job: Pick<TakeoffJobProcessingRow, "id" | "tenant_id">; resultId: string; outcomes: readonly VectorPageOutcome[];
}): Promise<void> {
  const sheets = outcomes.flatMap(({ record, questions, document, page }) =>
    (record && questions && document.kind === "plan_file" ? [{ page, questions, planFileId: document.plan_file_id }] : []));
  const unsaved: Array<{ plan_file_id: string; page: number }> = [];
  let message = "", refused = false;
  const failed = async ({ page, questions, planFileId }: (typeof sheets)[number]) => {
    if (refused) return true;
    try {
      const { data, error } = await supabase.from("takeoff_vector_pages").update({ questions: questions as Json })
        .eq("tenant_id", job.tenant_id).eq("result_id", resultId).eq("plan_file_id", planFileId).eq("source_page", page).select("id");
      refused ||= NO_COLUMN.includes(error?.code ?? "");
      if (!error && data.length > 0) return false;
      message = error?.message ?? "page not found";
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    return true;
  };
  for (let at = 0; at < sheets.length; at += AT_ONCE) {
    await Promise.all(sheets.slice(at, at + AT_ONCE).map(async (sheet) => {
      if (await failed(sheet) && await failed(sheet)) unsaved.push({ plan_file_id: sheet.planFileId, page: sheet.page });
    }));
  }
  if (unsaved.length > 0) console.error("takeoff.vector.questions_unsaved", { job_id: job.id, tenant_id: job.tenant_id,
    result_id: resultId, pages: unsaved, message: message.slice(0, 500) });
}
