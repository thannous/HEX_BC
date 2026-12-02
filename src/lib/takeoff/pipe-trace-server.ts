import "server-only";
import { z } from "zod";
import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { getAuthenticatedTakeoffContext, getTakeoffJobDetailByIdOrThrow } from "@/lib/takeoff/job-read-server";
import {
  PIPE_TRACE_LIMITS,
  pipeTraceCommandSchema,
  pipeTraceHistorySchema,
  pipeTraceReceiptSchema,
} from "@/lib/takeoff/pipe-trace-contracts";
import { pipeTraceScaleUsable } from "@/lib/takeoff/pipe-trace-scale";
import { assertTakeoffOperatorActionRole, parseWithSchema } from "@/lib/takeoff/server-helpers";
import { createPipeTraceIndex } from "@/lib/takeoff/vectors/pipe-trace";
import { getTakeoffVectorReading, readAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";

const missing = () =>
  new TakeoffError({
    status: 404,
    code: TakeoffErrorCode.NOT_FOUND,
    message: "Feuille du métré introuvable.",
    retryable: false,
  });
const conflict = (message: string) =>
  new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, message, retryable: false });
const stale = () => conflict("Le plan, l’échelle ou le parcours a changé. Rechargez la feuille et vérifiez le tracé.");

export async function readPipeTraces(rawJobId: string, rawPageId: string, rawCursor: string | null) {
  const jobId = parseWithSchema(z.uuid(), rawJobId, "Identifiant du métré invalide.");
  const pageId = parseWithSchema(z.uuid(), rawPageId, "Identifiant de feuille invalide.");
  const context = await getAuthenticatedTakeoffContext();
  await getTakeoffJobDetailByIdOrThrow({ supabase: context.supabase, tenantId: context.tenantId, jobId });
  const page = await context.supabase
    .from("takeoff_vector_pages")
    .select("id")
    .eq("tenant_id", context.tenantId)
    .eq("job_id", jobId)
    .eq("id", pageId)
    .maybeSingle();
  if (page.error) throw mapSupabaseError(page.error, "Impossible de lire la feuille.");
  if (!page.data) throw missing();
  let query = context.supabase
    .from("takeoff_pipe_trace_receipts")
    .select("id,proof,created_at,created_by")
    .eq("vector_page_id", pageId);
  if (rawCursor !== null) {
    const cursor = parseWithSchema(z.uuid(), rawCursor, "Curseur de parcours invalide.");
    const prior = await context.supabase
      .from("takeoff_pipe_trace_receipts")
      .select("id,created_at")
      .eq("vector_page_id", pageId)
      .eq("id", cursor)
      .maybeSingle();
    if (prior.error) throw mapSupabaseError(prior.error, "Impossible de lire la suite des parcours.");
    if (!prior.data) throw missing();
    query = query.or(
      `created_at.lt.${prior.data.created_at},and(created_at.eq.${prior.data.created_at},id.lt.${prior.data.id})`,
    );
  }
  const { data, error } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(PIPE_TRACE_LIMITS.receipts + 1);
  if (error) throw mapSupabaseError(error, "Impossible de lire les parcours validés.");
  const rows = data.slice(0, PIPE_TRACE_LIMITS.receipts);
  return pipeTraceHistorySchema.parse({
    receipts: rows.map(({ proof, ...row }) => ({ ...z.record(z.string(), z.unknown()).parse(proof), ...row })),
    next_cursor: data.length > rows.length ? rows.at(-1)!.id : null,
  });
}

export async function savePipeTrace(rawJobId: string, rawPageId: string, input: unknown) {
  const jobId = parseWithSchema(z.uuid(), rawJobId, "Identifiant du métré invalide.");
  const pageId = parseWithSchema(z.uuid(), rawPageId, "Identifiant de feuille invalide.");
  const command = parseWithSchema(
    pipeTraceCommandSchema,
    input,
    "Vérifiez le départ, les bifurcations et le motif du parcours.",
  );
  if (Object.keys(command.choices).length > PIPE_TRACE_LIMITS.choices)
    throw conflict("Ce parcours comporte trop de bifurcations.");
  const context = await getAuthenticatedTakeoffContext();
  assertTakeoffOperatorActionRole(context.tenantRole);
  await getTakeoffJobDetailByIdOrThrow({ supabase: context.supabase, tenantId: context.tenantId, jobId });
  const service = createServiceRoleClient();
  const target = { p_tenant: context.tenantId, p_job: jobId, p_page: pageId };
  // A retry after a lost response must still recall the original proof if the sheet has since changed.
  const original = await service.rpc("save_takeoff_pipe_trace", {
    ...target,
    p_actor: context.userId,
    p_intent: command.intent,
    p_proof: {
      reason: command.reason,
      revision: command.revision,
      source_sha256: command.source_sha256,
      seed_id: command.seed_id,
      choices: command.choices,
    },
  });
  if (original.error?.code === "23505" && original.error.message === "TAKEOFF_PIPE_TRACE_INTENT_CONFLICT")
    throw conflict("Cette validation correspond déjà à un autre parcours.");
  if (original.error) throw mapSupabaseError(original.error, "Impossible de relire la validation du parcours.");
  if (original.data) return { receipt: pipeTraceReceiptSchema.parse(original.data) };
  const stamp = await service.rpc("takeoff_pipe_trace_stamp", target);
  if (stamp.error) throw mapSupabaseError(stamp.error, "Impossible de vérifier le plan du parcours.");
  if (!stamp.data) throw missing();
  const reading = await getTakeoffVectorReading(jobId);
  const page = reading.pages.find((p) => p.id === pageId);
  const sheet = page?.pipe_trace_sheet;
  if (
    !page?.plan_file_id ||
    !sheet ||
    !sheet.can_validate ||
    sheet.revision !== command.revision ||
    sheet.source_sha256 !== command.source_sha256
  )
    throw stale();
  const trace = createPipeTraceIndex(page.items).trace(command.seed_id, command.choices);
  if (
    !trace ||
    !trace.segments.length ||
    trace.junctions.length ||
    Object.keys(trace.appliedChoices).length !== Object.keys(command.choices).length ||
    !Object.entries(command.choices).every(([key, value]) => trace.appliedChoices[key] === value)
  )
    throw conflict("Confirmez chaque bifurcation ou choisissez d’y terminer le parcours.");
  if (trace.segments.length > PIPE_TRACE_LIMITS.segments)
    throw conflict("Ce parcours dépasse la limite de tronçons par preuve.");
  if (
    !pipeTraceScaleUsable(
      page.reading.scale,
      trace.segments.map((s) => s.segment_m),
    )
  )
    throw conflict("Le parcours sort de la zone dont l’échelle est vérifiée.");
  // Verify the exact bytes that the viewer drew before sealing the source hash.
  await readAttestedTakeoffPlan(jobId, page.plan_file_id);
  const proof = {
    page_id: pageId,
    plan_file_id: page.plan_file_id,
    source_page: page.source_page,
    source_name: sheet.name,
    scale: { status: page.reading.scale.status, denominator: page.reading.scale.denominator },
    source_index: sheet.index,
    source_sha256: sheet.source_sha256,
    revision: sheet.revision,
    seed_id: command.seed_id,
    choices: trace.appliedChoices,
    reason: command.reason,
    network: trace.segments[0].network,
    length_m: trace.length_m,
    segments: trace.segments.map((s) => ({ ...s, segment_m: [...s.segment_m] })),
  };
  const { data, error } = await service.rpc("save_takeoff_pipe_trace", {
    ...target,
    p_actor: context.userId,
    p_intent: command.intent,
    p_stamp: stamp.data,
    p_proof: proof,
  });
  if (error) throw mapSupabaseError(error, "Impossible d’enregistrer le parcours.");
  if (!data) throw stale();
  return { receipt: pipeTraceReceiptSchema.parse(data) };
}
