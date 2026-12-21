import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { callApiKeyStructured } from "@/lib/ai/api-key-structured-call";
import { openAiApiKeyAccess } from "@/lib/ai/access/openai-api";
import { assertLocalTakeoffResumeReady, assertTakeoffJobStarter, resolveLocalTakeoffProvider } from "@/lib/ai/chatgpt-takeoff";
import { aiCeiling, formatAiCeiling } from "@/lib/ai/request-ceilings";
import { conflict } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Json } from "@/types/database.generated";
import { asRecord } from "@/lib/value-guards";
import { automaticChunk } from "./automatic-chunk-server";
import { checkedReading, independentReading } from "./automatic-control";
import { createPdfChunkBytes } from "./chunking";
import { CONTROL_HOLD } from "./control-hold";
import { fragmentViews, viewInstructions } from "./drawing-reading";
import { isSupportingView } from "./drawing-view";
import { assertTakeoffEnabled } from "./feature-flags";
import { automaticSourcesCurrent } from "./item-list-seal-server";
import { checkDurationMs, checkResult, checkSubject, currentItemCheck, singleControlPrompt, unconfirmedCharge, type ItemCheck } from "./item-recheck";
import type { TakeoffJobItem } from "./item-response-contracts";
import { assertTakeoffPayer, readTakeoffApiMandate } from "./payment-mandate-server";
import { takeoffExecutionSelectionSchema } from "./preparation";
import type { Supabase } from "./processing-context";
import { getTakeoffJobForProcessing } from "./processing-job-state";
import { estimatorInstruction, itemReadingPreparation } from "./prompts";
import { loadTakeoffSource } from "./source-loader";

type Scope = { tenantId: string; userId: string; supabase: Supabase; projectId: string; jobId: string; item: TakeoffJobItem };
const stale = () => conflict("Le contrôle ou l’ouvrage a changé. Actualisez le suivi avant de continuer.");
export const offerSchema = z.strictObject({
  source: z.enum(["plan", "key"]), ceiling: z.number().int().positive().nullable(), model: z.string().min(1),
});

// One newly confirmed request on the original connection. A completed launch has no lease to spend again.
async function prepare(scope: Scope) {
  const { supabase, tenantId, userId, projectId, jobId } = scope;
  const job = await getTakeoffJobForProcessing({ supabase, tenantId, jobId, level: "C" });
  if (job.status !== "completed" || job.project_id !== projectId || job.level !== "C" ||
    !scope.item.source_page || !scope.item.quantity || !scope.item.unit) throw stale();
  assertTakeoffJobStarter(job, userId);
  await assertLocalTakeoffResumeReady(supabase, tenantId, job);
  const selection = takeoffExecutionSelectionSchema.parse(asRecord(job.preparation_snapshot)?.execution_selection);
  const service = createServiceRoleClient();
  await assertTakeoffPayer(service, scope);
  if (selection.source !== "personal_api_key") {
    return { job, offer: { source: "plan" as const, model: selection.model, ceiling: null } };
  }
  const key = await readTakeoffApiMandate(service, scope, selection);
  const state = await openAiApiKeyAccess().state({ tenantId, userId });
  if (state.status !== "saved" || state.connection.connectionId !== key.connectionId ||
    state.connection.version !== key.connectionVersion) throw stale();
  const ceiling = Math.min(key.maxNanoUsd, aiCeiling("takeoff", state));
  return { job, key, offer: { source: "key" as const, model: key.model, ceiling } };
}

export async function itemCheckOffer(scope: Scope) {
  const { offer } = await prepare(scope);
  return { ...offer, label: offer.ceiling === null ? "Forfait ChatGPT" :
    "Clé API OpenAI · demande distincte plafonnée à " + formatAiCeiling(offer.ceiling) };
}

// The membership check above and the caller's heldItem read precede this narrowly scoped trusted write.
// No review field is edited. Compare-and-swap prevents two tabs from sending, or a late answer from replacing a decision.
async function saveCheck(scope: Scope, revision: string, check: ItemCheck) {
  const metadata = { ...scope.item.metadata, item_check: check };
  const { data, error } = await createServiceRoleClient().from("takeoff_items")
    .update({ metadata: metadata as Record<string, Json>, updated_at: new Date().toISOString() })
    .eq("tenant_id", scope.tenantId).eq("job_id", scope.jobId).eq("id", scope.item.id)
    .eq("updated_at", revision).eq("is_excluded", true).eq("exclusion_reason", CONTROL_HOLD)
    .select("updated_at").maybeSingle();
  if (error || !data || data.updated_at === revision) throw stale();
  return data.updated_at;
}

async function controlInput(scope: Scope, job: Awaited<ReturnType<typeof prepare>>["job"]) {
  const { item } = scope;
  const source = await loadTakeoffSource({ supabase: scope.supabase, job, level: "C" });
  const snapshot = source.preparationSnapshot;
  const method = snapshot?.preparation.measurement_method;
  const doc = asRecord(item.metadata.source_document);
  if (!snapshot || method?.kind !== "automatic" || doc?.kind !== "plan_file" || !doc.plan_file_id) throw stale();
  const pages = source.sourceDocumentsByPage?.flatMap((ref, i) => ref.kind === "plan_file" &&
    ref.plan_file_id === doc.plan_file_id && source.sourcePageNumbersByPage?.[i] === item.source_page ? [i + 1] : []);
  if (!pages || pages.length !== 1) throw stale();
  const chunk = { index: 0, startPage: pages[0], endPage: pages[0] };
  const fragment = await automaticChunk(source, chunk, fragmentViews(source, chunk));
  if (isSupportingView(fragment.views[0])) throw stale();
  const bytes = fragment.bytes ?? await createPdfChunkBytes({ bytes: source.bytes, chunk });
  const prompt = singleControlPrompt(item, [viewInstructions(fragment.views), fragment.instructions,
    JSON.stringify(itemReadingPreparation(snapshot)), ...estimatorInstruction(snapshot)].join("\n"));
  return { revision: method.list_revision, view: fragment.views[0], prompt,
    files: [{ mimeType: "application/pdf", data: Buffer.from(bytes).toString("base64") }] };
}

export async function runItemCheck(scope: Scope, revision: string, requested: z.input<typeof offerSchema>) {
  const { item, userId, supabase, tenantId } = scope;
  const previous = currentItemCheck(item);
  if (item.updated_at !== revision || previous?.state === "running" || previous?.state === "matched") throw stale();
  const confirmed = offerSchema.parse(requested);
  const { job, offer, key } = await prepare(scope);
  if (confirmed.source !== offer.source || confirmed.ceiling !== offer.ceiling || confirmed.model !== offer.model) throw stale();
  const check: ItemCheck = { attempt: randomUUID(), started: Date.now(), subject: checkSubject(item), state: "running",
    actor: userId, model: offer.model, source: offer.source, ...(offer.ceiling && { ceiling: offer.ceiling }) };
  const claimed = await saveCheck(scope, revision, check);
  let result: ItemCheck;
  let sent = false;
  let failure = "Impossible de retrouver la page du plan. Vérifiez le fichier et son périmètre.";
  // Preparation consumes the same claim as transport. Reserve the tail for persisting the result.
  const deadline = check.started + checkDurationMs - 20_000;
  try {
    const { revision: listRevision, view, ...input } = await controlInput(scope, job);
    failure = "La préparation a pris trop de temps. Aucun contrôle envoyé. Réessayez sur cet ouvrage.";
    const timeoutMs = Math.min(90_000, deadline - Date.now());
    if (timeoutMs <= 0) throw stale();
    const signal = AbortSignal.timeout(timeoutMs);
    failure = "Vérifiez votre accès IA dans Mon profil et la disponibilité du plan avant de réessayer.";
    const beforeSend = async () => {
      await assertTakeoffEnabled(tenantId, { supabase });
      await assertTakeoffPayer(createServiceRoleClient(), scope);
      if (!await automaticSourcesCurrent(supabase, scope, listRevision)) throw stale();
      const { data, error } = await supabase.from("takeoff_items").select("id")
        .eq("tenant_id", tenantId).eq("job_id", job.id).eq("id", item.id).eq("updated_at", claimed)
        .eq("is_excluded", true).eq("exclusion_reason", CONTROL_HOLD).maybeSingle();
      if (error || !data || Date.now() >= deadline) throw stale();
      signal.throwIfAborted();
      sent = true;
    };
    const options = { ...input, schema: independentReading, timeoutMs, signal, beforeSend };
    const answer = key
      ? await callApiKeyStructured({ tenantId, userId }, { ...options, preferences: { model: key.model, reasoningEffort: key.reasoningEffort },
        connection: { id: key.connectionId, version: key.connectionVersion },
        ceilingNanoUsd: offer.ceiling, outputCap: 4096, minOutputTokens: 256 })
      : await (await resolveLocalTakeoffProvider(supabase, job)).call(options);
    result = { ...check, ...checkResult(item, checkedReading(independentReading.parse(answer.data), view)) };
  } catch {
    result = { ...check, state: "failed", evidence: !sent ? failure : key ? unconfirmedCharge
      : "Aucune réponse exploitable. Réessayez sur cet ouvrage ou vérifiez le plan vous-même." };
  }
  await saveCheck(scope, claimed, result);
  return result.state;
}
