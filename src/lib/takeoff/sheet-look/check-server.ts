import "server-only";

import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { sealedTakeoffPlanSources } from "@/lib/takeoff/attested-plan-source";
import { VectorPageRecordSchema } from "@/lib/takeoff/vectors/persistence";
import { sheetLookError, sheetLookFailure, type DrawingCheckAccess } from "./access-server";
import { checkResultSchema } from "./check-answer";
import type { DrawingCheckLaunch, DrawingCheckPreview, DrawingCheckView } from "./check-contracts";
import { linesThatCount, rereadCheck, tenOfReading } from "./check-holds";
import { readStoredLines } from "./check-lines-server";
import { planCheck } from "./check-request-server";
import { assertAskedHere, isMasked, lastDoneOn, launchSheetLook, lookEnd, READ_FAILURE, VIEW_COLUMNS } from "./look-server";
import { cardPrice, offerSheetLookPayment, sealedNanoUsd } from "./payment-server";
import { CARD_ARRIVED, DRAWING_CHECK, SHEET_CARD } from "./reader";
import { runDrawingCheck } from "./run-server";
import { openWholeSheet } from "./sheet-server";

const PAGE_FAILURE = "Impossible de lire les feuilles de ce métré.";
const NO_SEALED_PLAN = "MergeOne ne sait plus quelle version du plan ce métré a lue : sa feuille ne peut pas être contrôlée.";
const NOTHING = "Rien à contrôler sur cette feuille : Claude ne contrôle que les tracés sans diamètre d’au moins 1 m.";

/** A page of this very reading, and what tells its checks from those of another reading of the sheet: their `reader` names it. */
async function pageOfReading({ context: { supabase, tenantId }, jobId }: DrawingCheckAccess, vectorPageId: string) {
  const { data: page, error } = await supabase.from("takeoff_vector_pages").select("id, plan_file_id, source_page, reading")
    .match({ id: vectorPageId, job_id: jobId, tenant_id: tenantId }).maybeSingle();
  if (error) throw sheetLookFailure(error, PAGE_FAILURE);
  if (!page) throw sheetLookError("TAKEOFF_LOOKS_INVALID");
  // A single upload: no plan of the affaire holds it.
  if (!page.plan_file_id) throw sheetLookError("TAKEOFF_LOOKS_PLAN_UNKNOWN", NO_SEALED_PLAN);
  return { reading: page.reading, of: { kind: "check", about: { vectorPageId: page.id }, planFileId: page.plan_file_id, page: page.source_page } as const };
}

/** What the check of a page would ask, on this machine, or the refusal of a page that has none. The strokes are drawn on the plan: it is the one that was measured. */
async function openCheck(access: DrawingCheckAccess, { reading, of }: Awaited<ReturnType<typeof pageOfReading>>) {
  const { context: { supabase, tenantId }, service, jobId } = access, { vectorPageId } = of.about;
  const { data: job, error } = await supabase.from("takeoff_jobs").select("status, plan_set_id, preparation_snapshot").match({ id: jobId, tenant_id: tenantId }).maybeSingle();
  if (error) throw sheetLookFailure(error, PAGE_FAILURE);
  // Being measured, or sent to an estimate: its lines are not to be decided on.
  if (job?.status !== "completed") throw sheetLookError("TAKEOFF_LOOKS_INVALID");
  const measured = job.plan_set_id ? sealedTakeoffPlanSources(job.plan_set_id, job.preparation_snapshot).find(({ document_id }) => document_id === of.planFileId)?.content_hash : null;
  if (!measured) throw sheetLookError("TAKEOFF_LOOKS_PLAN_UNKNOWN", NO_SEALED_PLAN);
  const sheet = await openWholeSheet(access, of);
  if (sheet === "left_out") throw sheetLookError("TAKEOFF_LOOKS_LEFT_OUT");
  if (sheet.sha256 !== measured) throw sheetLookError("TAKEOFF_LOOKS_PLAN_REPLACED");
  const record = VectorPageRecordSchema.safeParse(reading);
  if (!record.success) throw sheetLookFailure({ message: "" }, PAGE_FAILURE);
  const check = planCheck({ page: of.page, reading: record.data, lines: linesThatCount(await readStoredLines(access, vectorPageId)) });
  if (check === "nothing") throw sheetLookError("TAKEOFF_LOOKS_NOTHING", NOTHING);
  return { pdf: sheet.pdf, sha256: sheet.sha256, check, isLeftOut: async () => {
    // A reading deleted, or sent to an estimate, while its sheet was drawn has nobody left to read the answer. With the server's rights: the member's session may be over.
    const left = await service.from("takeoff_vector_pages").select("id, job:takeoff_jobs!inner(status)").match({ id: vectorPageId, tenant_id: tenantId, "job.status": "completed" }).maybeSingle();
    if (left.error) throw left.error;
    return !left.data || await sheet.isLeftOut();
  } };
}

/** What the check of a page would cost. The plan is read on this machine: nothing is sent, nothing is written. */
export async function previewDrawingCheck(access: DrawingCheckAccess, vectorPageId: string): Promise<DrawingCheckPreview> {
  await assertAskedHere();
  const { connectionId, maximumNanoUsd } = await offerSheetLookPayment(access);
  if (await isMasked(access)) throw sheetLookError("TAKEOFF_LOOKS_MASKED");
  const page = await pageOfReading(access, vectorPageId), { check, sha256 } = await openCheck(access, page), price = cardPrice(check);
  if (sealedNanoUsd(price.ceilingEuroCents) > maximumNanoUsd) throw sheetLookError("TAKEOFF_LOOKS_OVER_COMPANY_MAXIMUM");
  const known = await lastDoneOn(access.context.supabase, access.scope, page.of, sha256);
  if (known.error) throw sheetLookFailure(known.error, READ_FAILURE);
  return { connectionId, ...price, lastCheckId: known.data?.id ?? null };
}

/** Asks the check that was shown, once. Its id alone is told: it is paid, whether or not the list of the checks can be read. */
export async function launchDrawingCheck(access: DrawingCheckAccess, { vectorPageId, lastCheckId, ...shown }: DrawingCheckLaunch): Promise<{ id: string }> {
  const page = await pageOfReading(access, vectorPageId);
  const { id } = await launchSheetLook(access, { ...shown, ...page.of, last: lastCheckId,
    reader: { provider: SHEET_CARD.provider, model: SHEET_CARD.model, effort: DRAWING_CHECK.effort, promptVersion: DRAWING_CHECK.promptVersion },
    open: async () => {
      const { sha256, ...opened } = await openCheck(access, page);
      return { sha256, price: opened.check, run: (started, reader) => runDrawingCheck({ ...started, ...opened }, reader) };
    } });
  return { id };
}

/** The last check asked of each page of this reading, whoever asked for it, with what still holds of the last one that ended well. */
export async function readDrawingChecks(access: DrawingCheckAccess): Promise<DrawingCheckView[]> {
  const { context: { supabase, tenantId }, project, jobId } = access;
  const pages = await readAllRows(() => supabase.from("takeoff_vector_pages").select("id, scale:reading->scale", { count: "exact" }).eq("tenant_id", tenantId).eq("job_id", jobId));
  if (pages.error || !pages.data) throw sheetLookFailure(pages.error ?? { message: "" }, PAGE_FAILURE);
  // By page, not for the affaire: a result weighs up to 256 KB, and those of its other readings would be read to be thrown away.
  const looks = await readAllRowsInChunks(pages.data.map(({ id }) => id), (ids) => supabase.from("takeoff_sheet_looks")
    .select(`${VIEW_COLUMNS}, created_at, vectorPageId:reader->>vectorPageId`, { count: "exact" })
    .eq("tenant_id", tenantId).eq("project_id", project.id).eq("kind", "check").in("reader->>vectorPageId", ids));
  if (looks.error || !looks.data) throw sheetLookFailure(looks.error ?? { message: "" }, READ_FAILURE);
  const latest = looks.data.filter(({ failure }) => failure !== CARD_ARRIVED).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)), now = Date.now();
  const views: Array<Omit<DrawingCheckView, "found">> = [], ids: string[] = [], rereads: Array<() => Promise<ReturnType<typeof rereadCheck>>> = [];
  for (const { id, scale } of pages.data) {
    const own = latest.filter(({ vectorPageId }) => vectorPageId === id);
    if (!own.length) continue;
    const { state, failure, costEuroCents } = lookEnd(own[0], now);
    const [done, ...earlier] = own.filter((look) => look.state === "done").map((look) => ({ id: look.id, result: checkResultSchema.safeParse(look.result).data, finishedAt: look.finished_at! }));
    views.push({ id: own[0].id, vectorPageId: id, state, failure, costEuroCents, lastCheckId: done?.id ?? null });
    if (!done) continue;
    const { result, finishedAt } = done, drawn = VectorPageRecordSchema.shape.scale.safeParse(scale);
    if (!result || !drawn.success) throw sheetLookFailure({ message: "" }, READ_FAILURE);
    const { doubts } = result;
    ids.push(id);
    rereads.push(async () => {
      // What is counted several times depends on every line of the sheet, the other doubts on their own lines.
      const stored = !doubts.length ? [] : await readStoredLines(access, id, doubts.some(({ kind }) => kind === "repeated") ? undefined : doubts.flatMap(({ lines }) => lines.map((line) => line.id)));
      return rereadCheck({ result, finishedAt }, { scale: drawn.data }, stored, earlier);
    });
  }
  const found = tenOfReading(await mapWithConcurrency(rereads, 4, (reread) => reread()));
  return views.map((view) => ({ ...view, found: found[ids.indexOf(view.vectorPageId)] ?? null }));
}
