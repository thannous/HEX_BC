import "server-only";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { badRequest, forbidden, notFound } from "@/lib/http/api-error";
import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Json } from "@/types/database";

import { COUNT_MARK_LABEL_METHOD, COUNT_MARK_LABEL_OCR_METHOD, locatableObservations } from "./count-mark-labels";
import { LABEL_LOCATE_ROUTE_BUDGET_MS, labelLocateTrace, locateLabelGeneration } from "./count-mark-labels-server";
import type { CountMarksLocateRequest, CountMarksLocateResult } from "./count-mark-locate-contracts";
import { TAKEOFF_COUNT_MARK_EDIT_REFUSALS } from "./count-marks";
import { mayOperate, throwMarkEditRefusal } from "./count-marks-server";
import { isTakeoffCountUnit } from "./units";
import { readAttestedTakeoffPlan } from "./vectors/read-server";

const READ_FAILURE = "Impossible de lire la lecture de ce poste.";
const NOT_COUNTED = "Seul un poste compté en pièces et mesuré se situe sur le plan.";

/**
 * « Situer sur le plan » for an answer read before the analysis recorded positions: the same free locator and the same
 * proposals as a new reading publishes (count-mark-labels.ts), written once per answer by the database's command
 * (public.locate_takeoff_answer_count_marks), which checks the operator's right, the answer and the once-only rule again
 * under its locks. An answer that already has them is answered as it is, without reading its plan again. Nothing here
 * gives a quantity: the proposals are marks to verify.
 */
type SupabaseLike = Awaited<ReturnType<typeof requireAffaireAccess>>["context"]["supabase"];

/** Rows per read of the label proposals: under the API's `max_rows` (1,000), so each page comes back whole. */
const PROPOSAL_PAGE = 1000;

/**
 * Every label proposal of an answer, read page by page in a stable order: an answer may hold more than one API page of
 * them (up to 2,000 marks per item and page), and the counts of an earlier locate are made from all of them.
 */
async function labelProposalsOf(client: SupabaseLike, tenantId: string, answerId: string) {
  const rows: { mark_id: string; observation_id: string | null }[] = [];
  for (let from = 0; ; from += PROPOSAL_PAGE) {
    const { data, error } = await client.from("takeoff_count_mark_proposals").select("mark_id, observation_id")
      .eq("tenant_id", tenantId).eq("answer_id", answerId).in("method", [COUNT_MARK_LABEL_METHOD, COUNT_MARK_LABEL_OCR_METHOD]).order("id")
      .range(from, from + PROPOSAL_PAGE - 1);
    if (error) return { data: null, error };
    rows.push(...(data ?? []));
    if (!data || data.length < PROPOSAL_PAGE) return { data: rows, error: null };
  }
}

export async function locateAnswerCountMarks(projectId: string, input: CountMarksLocateRequest): Promise<CountMarksLocateResult> {
  const deadline = performance.now() + LABEL_LOCATE_ROUTE_BUDGET_MS;
  // The right of the marks' edit (count-marks POST): an operator of the affaire; the command checks it again.
  const access = await requireAffaireAccess(projectId, "read");
  if (!mayOperate(access)) throw forbidden(TAKEOFF_COUNT_MARK_EDIT_REFUSALS.TAKEOFF_MARKS_FORBIDDEN, undefined, "TAKEOFF_MARKS_FORBIDDEN");
  const { context, project } = access;
  const client = context.supabase;
  const answerId = input.answerId.toLowerCase();
  const { data: answer, error } = await client.from("takeoff_item_answers")
    .select("id, job_id, item_id, list_revision_id, plan_file_id, outcome, quantity")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).eq("id", answerId).maybeSingle();
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  if (!answer) throw notFound(TAKEOFF_COUNT_MARK_EDIT_REFUSALS.TAKEOFF_MARKS_ANSWER_NOT_FOUND, undefined, "TAKEOFF_MARKS_ANSWER_NOT_FOUND");
  const [observations, entry, labels] = await Promise.all([
    client.from("takeoff_item_answer_observations").select("ordinal, role, source, page, method, unit, evidence, confidence")
      .eq("tenant_id", context.tenantId).eq("answer_id", answerId).order("ordinal"),
    client.from("takeoff_list_revision_entries").select("label, expected_unit")
      .eq("revision_id", answer.list_revision_id).eq("item_id", answer.item_id).maybeSingle(),
    labelProposalsOf(client, context.tenantId, answerId),
  ]);
  for (const read of [observations, entry, labels]) if (read.error) throw mapSupabaseError(read.error, READ_FAILURE);
  if (!entry.data || !isTakeoffCountUnit(entry.data.expected_unit) || answer.outcome !== "measured") throw badRequest(NOT_COUNTED);
  const counted = locatableObservations({ outcome: answer.outcome, observations: observations.data ?? [] }, entry.data.expected_unit);
  const result = (already: boolean, marks: number, located: number, unread = 0): CountMarksLocateResult => ({ answerId, already, marks,
    located, unlocated: Math.max(0, counted.length - located), unread });
  const known = labels.data ?? [];
  if (known.length) {
    return result(true, new Set(known.map(({ mark_id }) => mark_id)).size,
      new Set(known.flatMap(({ observation_id }) => observation_id ? [observation_id] : [])).size);
  }
  if (!counted.length) return result(false, 0, 0);

  const bytes = new Uint8Array(await readAttestedTakeoffPlan(answer.job_id, answer.plan_file_id));
  const answers = [{ itemId: answer.item_id, label: entry.data.label,
    quantity: answer.quantity === null ? null : Number(answer.quantity), observations: counted }];
  const outcome = await locateLabelGeneration({ bytes, deadline, answers });
  // The server's log keeps what the locator did (counts, pages and reasons, never the plan's content).
  console.info("Takeoff label locate", { answerId, ...labelLocateTrace(answers, outcome) });
  const { generation, unread } = outcome;
  if (!generation) return result(false, 0, 0, unread.length);
  // The command checks the answer is still the current reading both before and after it locks the answer's marks state
  // (TI-798, 20261208201633_takeoff_count_mark_label_ocr.sql): that second check covers the writers that take the same
  // lock (a mark edit, another locate). A new reading of the poste publishes without that lock, so one published between
  // the check and this command's writes is not seen: the same window as a mark edit's, and the proposals then stay on the
  // replaced answer, which is history.
  const { data, error: locateError } = await createServiceRoleClient().rpc("locate_takeoff_answer_count_marks", {
    p_tenant_id: context.tenantId, p_project_id: project.id, p_actor_id: context.userId, p_answer_id: answerId,
    p_pages: generation.pages as unknown as Json, p_marks: generation.marks as unknown as Json,
  });
  if (locateError) throwMarkEditRefusal(locateError);
  const written = data as { already?: unknown; marks?: unknown; located?: unknown } | null;
  return result(written?.already === true, Number(written?.marks ?? 0), Number(written?.located ?? 0), written?.already === true ? 0 : unread.length);
}
