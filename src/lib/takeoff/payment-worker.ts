import "server-only";

import { setTimeout as delay } from "node:timers/promises";
import { isApiKeyError } from "@/lib/ai/access/api-key-errors";
import { openAiApiKeyAccess, type ApiKeyStructuredFile } from "@/lib/ai/access/openai-api";
import type { LocalTakeoffProvider } from "@/lib/ai/chatgpt-takeoff";
import type { StructuredCall, StructuredCallFile, StructuredCallOptions } from "@/lib/ai/structured-call";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TAKEOFF_C_TIMEOUT_MS_DEFAULT } from "@/lib/takeoff/constants";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import type { TakeoffJobProcessingRow } from "@/lib/takeoff/job-lifecycle";
import { takeoffPaymentRefusal } from "@/lib/takeoff/launch-call-ledger";
import { TAKEOFF_NANO_USD_PER_CENT } from "@/lib/takeoff/payment-choice";
import { assertTakeoffApiConnection, assertTakeoffPayer, readTakeoffApiMandate, TAKEOFF_API_CONNECTION_CHANGED,
  takeoffPaymentError } from "@/lib/takeoff/payment-mandate-server";
import { takeoffExecutionSelectionSchema } from "@/lib/takeoff/preparation";
import { LocalGroupsRequestError, LocalGroupsStop } from "@/lib/takeoff/vectors/group-local-model";
import { TAKEOFF_KEY_STOP_MESSAGES } from "@/lib/takeoff/visible-status";
import { asRecord } from "@/lib/value-guards";
import { controlIssues } from "./control-diagnostic";

class ReprepareApiCall extends Error {
  constructor(readonly waitForSettlement: boolean) {
    super("The takeoff call needs a new budget bound");
  }
}

const SETTLEMENT_RETRY_DELAYS_MS = [0, 500, 1000];

function apiInput(prompt: string, attachments: StructuredCallFile[]) {
  const files: ApiKeyStructuredFile[] = [];
  for (const file of attachments) {
    switch (file.mimeType) {
      case "text/plain":
      case "text/csv":
        prompt += `\n\nContenu du document (${file.mimeType}) :\n${Buffer.from(file.data, "base64").toString("utf8")}`;
        break;
      case "application/pdf":
      case "image/jpeg":
      case "image/png":
      case "image/webp":
        files.push({ data: file.data, mimeType: file.mimeType, ...(file.detail ? { detail: file.detail } : {}) });
        break;
      default:
        throw takeoffPaymentError("Ce format de pièce ne peut pas être envoyé par le métré avec la clé API OpenAI.");
    }
  }
  return { prompt, files };
}

/**
 * The provider of a job paid by its creator's personal key. Its mandate's dollar ceiling is the request's only bound
 * (owner decision of 2026-11-27): before each call the ledger gives the dollars left, the call is prepared within them,
 * its dollar bound is reserved before it is sent, and what it cost is settled after. No token number bounds a call or the
 * request; the tokens a call used are recorded with its settlement, for the activity.
 */
export async function resolveTakeoffApiProvider(job: TakeoffJobProcessingRow, lease: () => string | null,
  service = createServiceRoleClient(), access = openAiApiKeyAccess()): Promise<LocalTakeoffProvider> {
  const pinned = takeoffExecutionSelectionSchema.safeParse((job.preparation_snapshot as { execution_selection?: unknown } | null)?.execution_selection);
  if (!pinned.success || pinned.data.source !== "personal_api_key" || !job.project_id || !job.created_by) {
    throw takeoffPaymentError("Le mandat de paiement de ce métré est incomplet.", job.id);
  }
  const owner = { tenantId: job.tenant_id, projectId: job.project_id, userId: job.created_by };
  const assertOwnerActive = () => assertTakeoffPayer(service, owner);
  await assertOwnerActive();
  const mandate = await readTakeoffApiMandate(service, owner, pinned.data);
  await assertTakeoffApiConnection(owner, mandate);
  // One code for the three stops of a request, and the reason its member reads: its dollars, its confirmed calls, one call.
  const stopFor = (reason: keyof typeof TAKEOFF_KEY_STOP_MESSAGES) => new TakeoffError({
    status: 422, code: TakeoffErrorCode.TAKEOFF_REQUEST_BUDGET_EXHAUSTED, retryable: false, jobId: job.id,
    message: TAKEOFF_KEY_STOP_MESSAGES[reason],
  });
  const stopForLedger = (tileAttempted = false) => new TakeoffError({
    status: 409, code: TakeoffErrorCode.TAKEOFF_USAGE_UNRECORDED, retryable: false, jobId: job.id,
    message: "Impossible de vérifier le registre des dépenses de ce métré. Aucun autre appel ne sera envoyé.",
    ...(tileAttempted && { details: { tileAttempted } }),
  });
  const inFlight = new Set<Promise<void>>();
  let halted: TakeoffError | undefined;
  let vectorStop: LocalGroupsStop | undefined;
  const paid = (lane: "pdf" | "vector_group"): StructuredCall => async <T>(options: StructuredCallOptions<T>) => {
    if (halted) throw halted;
    const token = lease();
    if (!token) throw stopForLedger();
    const tile = options.takeoffTile;
    const branch = tile ? "count_tile" : lane;
    const tileKey = tile ? `tile:${tile.page}:${tile.ordinal}` : undefined;
    const args = { p_job_id: job.id, p_tenant_id: owner.tenantId, p_project_id: owner.projectId,
      p_payer_id: owner.userId, p_lease_token: token };
    async function reserve(bound?: number, tokens?: number, exhausted = false) {
      if (halted) throw halted;
      if (branch === "vector_group" && vectorStop) throw vectorStop;
      options.signal?.throwIfAborted();
      const { data, error } = await service.rpc("reserve_takeoff_api_call", {
        ...args, p_module_default: takeoffModuleDefault(), p_branch: branch, p_bound: bound, p_tokens: tokens, p_exhausted: exhausted,
        p_tile_key: tileKey,
      });
      const row = data?.[0];
      if (error || !row) throw stopForLedger();
      // A bound is prepared again when the dollars left no longer hold it. Refused with dollars to hold it, the ledger
      // follows another rule than this worker (one older than the dollar-only ceiling): preparing again would never end.
      if (row.reason === "REPREPARE" && !exhausted && bound !== undefined && row.remaining_nano_usd >= bound) throw stopForLedger();
      if (row.reason === "CAPACITY_HELD" || row.reason === "REPREPARE") {
        throw new ReprepareApiCall(row.reason === "CAPACITY_HELD");
      }
      if (row.reason === "BUDGET_EXHAUSTED") throw stopFor("dollarCeiling");
      if (row.reason === "CALLS_EXHAUSTED") throw stopFor("confirmedCalls");
      if (row.reason === "CALL_OVER_BOUND") throw stopFor("callOverBound");
      if (row.reason === "TILE_ALREADY_ATTEMPTED") throw new TakeoffError({
        code: TakeoffErrorCode.TAKEOFF_USAGE_UNRECORDED, retryable: false, jobId: job.id,
        message: "Cette tuile a déjà été envoyée. Elle ne sera pas facturée une deuxième fois.",
        details: { tileAttempted: true },
      });
      if (row.reason) throw takeoffPaymentRefusal(job.id, row.reason);
      return row;
    }
    let callId: string | null = null;
    let settlementStarted = false;
    let endCall: (() => void) | undefined;
    async function settle(cost: number | null, tokens: number | null) {
      if (!callId) return;
      settlementStarted = true;
      const settlement = {
        ...args, p_call_id: callId, p_cost: cost ?? undefined, p_tokens: tokens ?? undefined,
      };
      // The transaction might have committed before the response was lost. Repeat the exact same settlement.
      for (const retryDelay of SETTLEMENT_RETRY_DELAYS_MS) {
        if (retryDelay > 0) await delay(retryDelay);
        const reply = await Promise.resolve(service.rpc("settle_takeoff_api_call", settlement)).catch(() => null);
        if (!reply || reply.error) continue;
        if (reply.data !== true) break;
        callId = null;
        return;
      }
      throw stopForLedger();
    }
    async function send() {
      const input = apiInput(options.prompt, options.files ?? []);
      for (;;) {
        try {
          const balance = await reserve();
          const prepared = await access.prepare(owner, {
            model: mandate.model, reasoningEffort: mandate.reasoningEffort, expectedVersion: mandate.connectionVersion,
            expectedConnectionId: mandate.connectionId, recheckConnection: true, schema: options.schema,
            ...input, allotmentNanoUsd: balance.remaining_nano_usd,
            outputCap: branch === "vector_group" ? 4_096 : 32_768, minOutputTokens: branch === "vector_group" ? 256 : 1_024,
            signal: options.signal,
          }).catch(async (error: unknown) => {
            if (isApiKeyError(error) && error.code === "AI_KEY_CEILING") {
              await reserve(balance.remaining_nano_usd, undefined, true);
            }
            throw error;
          });
          const answer = await access.execute<T>(owner, prepared, {
            timeoutMs: options.timeoutMs ?? TAKEOFF_C_TIMEOUT_MS_DEFAULT, signal: options.signal,
            reserveBeforeSend: async () => {
              await options.beforeSend?.();
              callId = (await reserve(prepared.boundNanoUsd, prepared.inputTokens + prepared.maxOutputTokens)).call_id;
              if (!callId) throw stopForLedger();
              const done = new Promise<void>((resolve) => { endCall = resolve; });
              inFlight.add(done);
              void done.then(() => inFlight.delete(done));
            },
          });
          return { answer, prepared };
        } catch (error) {
          if (!(error instanceof ReprepareApiCall)) throw error;
          if (error.waitForSettlement) {
            if (inFlight.size > 0) await Promise.race(inFlight);
            else await delay(250, undefined, { signal: options.signal });
          }
        }
      }
    }
    try {
      const { answer, prepared } = await send();
      const totalTokens = Math.max(answer.usage.total, answer.usage.input + answer.usage.output);
      await settle(answer.costNanoUsd, totalTokens);
      if (answer.costNanoUsd === null) {
        halted = stopForLedger();
        throw tile ? stopForLedger(true) : halted;
      }
      // A call that cost more than the dollars it reserved stops the request. Its tokens are recorded, never compared.
      if (answer.costNanoUsd > prepared.boundNanoUsd) throw stopFor("callOverBound");
      if (answer.schemaError && branch === "vector_group") {
        throw new LocalGroupsRequestError("La réponse OpenAI n’a pas le format attendu pour les groupes.", totalTokens);
      }
      if (answer.schemaError) throw new TakeoffError({
        code: TakeoffErrorCode.AI_SCHEMA, retryable: false, jobId: job.id,
        message: "La réponse OpenAI n’a pas le format attendu pour le métré.",
        details: tile ? { paidUsage: totalTokens } : options.prompt.startsWith("CONTRÔLE INDÉPENDANT DU MÉTRÉ.")
          ? { controlIssues: controlIssues(answer.schemaError, answer.refused) } : undefined,
      });
      const tokenUsage = { inputTokens: answer.usage.input, reasoningTokens: answer.usage.reasoning,
        outputTokens: Math.max(0, answer.usage.output - answer.usage.reasoning), totalTokens };
      return { data: answer.data, model: answer.model, durationMs: answer.durationMs, tokenUsage,
        tokenCount: tokenUsage.totalTokens, costCents: Math.floor(answer.costNanoUsd / TAKEOFF_NANO_USD_PER_CENT),
        promptVersion: options.context?.promptVersion ?? job.prompt_version ?? "" };
    } catch (error) {
      if (error instanceof LocalGroupsRequestError || error instanceof LocalGroupsStop) throw error;
      if (settlementStarted && callId !== null) {
        halted = stopForLedger();
        throw halted;
      }
      const coverage = tile && error instanceof TakeoffError ? asRecord(error.details) : null;
      if (coverage?.tileAttempted || typeof coverage?.paidUsage === "number") throw error;
      const apiError = isApiKeyError(error) ? error : null;
      const usage = apiError?.usage;
      const tokens = usage ? Math.max(usage.total, usage.input + usage.output) : apiError?.costNanoUsd === 0 ? 0 : null;
      const attempted = callId !== null;
      const attemptedTile = tile && attempted;
      try {
        await settle(apiError?.costNanoUsd ?? null, tokens);
      } catch {
        halted = stopForLedger();
        throw attemptedTile ? stopForLedger(true) : halted;
      }
      if (branch === "vector_group" && attempted && apiError && apiError.costNanoUsd !== null && tokens !== null) {
        if (apiError.costNanoUsd === 0 && tokens === 0) {
          if (apiError.code === "AI_KEY_RATE_LIMITED") {
            vectorStop = new LocalGroupsStop("local_quota", apiError.message);
            throw vectorStop;
          }
          if (apiError.code === "AI_KEY_REQUEST_REJECTED" || apiError.code === "AI_KEY_UNREACHABLE") {
            throw new LocalGroupsRequestError(apiError.message, 0);
          }
        }
        if (usage && (apiError.code === "AI_KEY_OUTPUT_LIMIT" || apiError.code === "AI_KEY_PROVIDER_FAILED")) {
          throw new LocalGroupsRequestError(apiError.message, tokens);
        }
      }
      if (attemptedTile && (apiError?.costNanoUsd == null || tokens === null)) {
        halted = stopForLedger();
        throw stopForLedger(true);
      }
      if (attemptedTile && usage && tokens !== null) {
        throw new TakeoffError({ code: TakeoffErrorCode.AI_PROVIDER, retryable: false, jobId: job.id,
          message: apiError?.message, details: { paidUsage: tokens, truncated: apiError?.code === "AI_KEY_OUTPUT_LIMIT" } });
      }
      const disconnected = apiError?.code === "AI_KEY_CHANGED" || apiError?.code === "AI_KEY_MISSING"
        || apiError?.code === "AI_KEY_PROFILE_MISMATCH" || apiError?.code === "AI_KEY_PROFILE_REQUIRED";
      halted = error instanceof TakeoffError ? error : takeoffPaymentError(disconnected
        ? TAKEOFF_API_CONNECTION_CHANGED : apiError?.message ?? "L’appel OpenAI du métré a été interrompu.", job.id);
      throw halted;
    } finally {
      endCall?.();
    }
  };
  return {
    model: mandate.model, reasoningEffort: mandate.reasoningEffort,
    selection: { ...pinned.data, model: mandate.model, reasoningEffort: mandate.reasoningEffort },
    assertOwnerActive, call: paid("pdf"), callApiVectorGroup: paid("vector_group"),
  };
}
