import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import { isApiKeyError } from "@/lib/ai/access/api-key-errors";
import { openAiApiKeyAccess, type PreparedApiKeyCall } from "@/lib/ai/access/openai-api";
import { apiKeyStructuredInput } from "@/lib/ai/api-key-structured-call";
import { isLocalChatGptEnabled } from "@/lib/ai/chatgpt-local-auth";
import { callLocalChatGptStructured, LocalChatGptOverrideUnavailableError, readLocalChatGptModelOptions } from "@/lib/ai/chatgpt-local-inference";
import { chatGptPreferencesSchema, supportsReasoningEffort, type ChatGptPreferences } from "@/lib/ai/chatgpt-model-preferences";
import { ChatGptSignInError, LocalChatGptConnectionWithdrawnError } from "@/lib/ai/chatgpt-sign-in-errors";
import type { ChatGptConnection, ChatGptOwner } from "@/lib/ai/chatgpt-local-store";
import { aiCeiling, NANO_USD_PER_CENT } from "@/lib/ai/request-ceilings";
import { readAiRequestOptions, readStoredAiRequestDefaultSource, resolveAiRequest } from "@/lib/ai/request-settings-server";
import type { StructuredCallOptions } from "@/lib/ai/structured-call";
import { StructuredAiError } from "@/lib/ai/structured-ai-diagnostic";
import { INTAKE_AI_BUDGET_STOP, intakeLaunchPhaseSchema, type IntakeAiChoice, type IntakeAiOptions, type IntakePersonalAiReceipt } from "@/lib/affaires/intake-ai-settings";
import { isIntakeDecisionsSelected } from "@/lib/affaires/intake-decisions";
import { IntakePayerAccessLost, readSelectedIntakePlanConnection } from "@/lib/affaires/intake-payer-server";
import { INTAKE_TRANSCRIPTION_MODEL, INTAKE_TRANSCRIPTION_REASONING_EFFORT } from "@/lib/affaires/intake-transcription";
import { badRequest, internalError } from "@/lib/http/api-response";
import type { createServiceRoleClient } from "@/lib/supabase/service-role";
import { AffaireIntakeLeaseUnavailableError } from "@/lib/workflows/affaire-intake-lifecycle";

const policy = { allowedSources: ["chatgpt_plan", "personal_api_key"] } as const;
const connectionSchema = z.object({ profileId: z.string().min(1), authorizationId: z.string().min(1) });
// Queued batches created before transcription settings were recorded authorized Terra only.
const legacyTranscription = { model: "gpt-6.1-terra", reasoningEffort: "high" } as const;
const transcriptionSchema = z.object({
  model: z.literal(INTAKE_TRANSCRIPTION_MODEL), reasoningEffort: z.literal(INTAKE_TRANSCRIPTION_REASONING_EFFORT),
}).optional();
const selectionSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("rules_only") }),
  z.object({ source: z.literal("chatgpt_plan"), preferences: chatGptPreferencesSchema, transcription: transcriptionSchema, connection: connectionSchema }),
  z.object({ source: z.literal("personal_api_key"), ceilingNanoUsd: z.number().int().positive().multipleOf(NANO_USD_PER_CENT).optional(), preferences: chatGptPreferencesSchema, transcription: transcriptionSchema,
    connection: z.object({ id: z.string().min(1), version: z.number().int().positive() }) }),
]);
const batchSchema = z.object({
  id: z.uuid(), launch_id: z.uuid().nullable(), project_id: z.uuid(), tenant_id: z.uuid(), payer_id: z.uuid(),
  selection: selectionSchema.and(z.object({ phase: intakeLaunchPhaseSchema.optional() })),
  budget_stop_message: z.string().nullable(), finished_at: z.string().nullable(),
  ceiling_nano_usd: z.number().int().nonnegative(),
  remaining_nano_usd: z.number().int().nonnegative(),
}).refine(batch => batch.remaining_nano_usd <= batch.ceiling_nano_usd &&
  batch.ceiling_nano_usd === (batch.selection.source === "personal_api_key"
    ? batch.selection.ceilingNanoUsd ?? 2_000_000_000 : 0), "Le plafond du lot ne correspond pas au montant autorisé.");

export type IntakeAiSelection = z.infer<typeof selectionSchema>;
export type IntakeAiBatch = z.infer<typeof batchSchema>;
type Service = ReturnType<typeof createServiceRoleClient>;
type Stage = "classification" | "transcription" | "brief";
export type IntakeAiRunner = ReturnType<typeof createIntakeAiRunner>;

export class IntakeAiBudgetStopped extends Error {
  constructor(message = INTAKE_AI_BUDGET_STOP) { super(message); }
}

function planGrantId(connection: ChatGptConnection) {
  return createHash("sha256").update(JSON.stringify([connection.profileId, connection.authorizationId])).digest("hex");
}

export async function readIntakeAiOptions(owner: ChatGptOwner): Promise<IntakeAiOptions> {
  const plan = await readSelectedIntakePlanConnection(owner);
  const displayedOwner = plan ? { ...owner, connection: plan } : owner;
  const { defaultSource, options } = await readAiRequestOptions(displayedOwner, policy);
  const key = options.personal_api_key;
  const planOption = options.chatgpt_plan;
  return {
    defaultSource,
    sources: {
      chatgpt_plan: planOption?.ok && plan
        ? { available: true, message: planOption.message, models: planOption.models, preferences: planOption.preferences }
        : { available: false, message: planOption?.ok ? "Reconnectez votre forfait ChatGPT dans Mon profil." : planOption?.message ?? "" },
      personal_api_key: key?.ok
        ? { available: true, message: key.message, models: key.models, ...(key.connection?.ceilings && { ceilings: key.connection.ceilings }), preferences: key.preferences }
        : { available: false, message: key?.message ?? "" },
    },
    planConnectionId: planOption?.ok && plan ? planGrantId(plan) : null,
    keyConnectionId: key?.ok ? key.connection?.id ?? null : null,
    decisionsSelected: isIntakeDecisionsSelected(),
  };
}

export async function resolveIntakeAiSelection(owner: ChatGptOwner, choice: IntakeAiChoice): Promise<IntakeAiSelection> {
  if (choice.source === "rules_only") return choice;
  // A new confirmation must match the grant shown with its model options.
  const { expectedConnectionId, ...settings } = choice;
  const planConnection = choice.source === "chatgpt_plan" ? await readSelectedIntakePlanConnection(owner) : null;
  if (choice.source === "chatgpt_plan" && (!planConnection || planGrantId(planConnection) !== expectedConnectionId)) {
    throw badRequest("Le forfait ChatGPT affiché a changé. Rechargez les réglages avant de lancer l’analyse.");
  }
  const selectedOwner = planConnection ? { ...owner, connection: planConnection } : owner;
  const resolved = await resolveAiRequest(selectedOwner, policy,
    choice.source === "personal_api_key" ? choice : settings);
  if (!resolved.ok) throw badRequest(resolved.message);
  const connection = resolved.source === "personal_api_key" ? resolved.connection : planConnection;
  return selectionSchema.parse({ source: resolved.source, preferences: resolved.preferences, connection,
    ...(resolved.connection && { ceilingNanoUsd: aiCeiling("documentBatch", resolved.connection) }),
    transcription: { model: INTAKE_TRANSCRIPTION_MODEL, reasoningEffort: INTAKE_TRANSCRIPTION_REASONING_EFFORT } });
}

export type IntakeAiBatchScope = { tenantId: string; projectId: string; payerId: string };

export function intakeAiScopeArgs(scope: IntakeAiBatchScope) {
  return { p_tenant_id: scope.tenantId, p_project_id: scope.projectId, p_payer_id: scope.payerId };
}

export async function readIntakeAiBatch(service: Service, batchId: string, scope: IntakeAiBatchScope) {
  const { data, error } = await service.rpc("read_affaire_intake_ai_batch", { ...intakeAiScopeArgs(scope), p_batch_id: batchId });
  if (error) throw internalError("Impossible de lire les réglages IA du lot.", error);
  return batchSchema.nullable().parse(data);
}

const INTAKE_PLAN_UNAVAILABLE = "La connexion IA choisie pour ce lot est indisponible.";

async function requireIntakePlanOwner(owner: ChatGptOwner, profileId: string) {
  const connection = await readSelectedIntakePlanConnection(owner);
  if (connection?.profileId !== profileId) throw new LocalChatGptConnectionWithdrawnError(INTAKE_PLAN_UNAVAILABLE);
  return { ...owner, connection };
}

async function requireIntakePlanPreferences(owner: ChatGptOwner, preferences: ChatGptPreferences) {
  const { models } = await readLocalChatGptModelOptions(owner);
  const model = models.find(({ id }) => id === preferences.model);
  if (!model || !supportsReasoningEffort(model, preferences.reasoningEffort)) {
    throw new LocalChatGptConnectionWithdrawnError(INTAKE_PLAN_UNAVAILABLE);
  }
}

export async function canRunIntakeAiBatch(batch: IntakeAiBatch) {
  const { selection } = batch;
  if (selection.source === "rules_only" || batch.budget_stop_message) return true;
  if (!isLocalChatGptEnabled()) return false;
  const owner = { userId: batch.payer_id, tenantId: batch.tenant_id };
  if (selection.source === "personal_api_key") return openAiApiKeyAccess().hasConnection(owner, selection.connection);
  try {
    const planOwner = await requireIntakePlanOwner(owner, selection.connection.profileId);
    await requireIntakePlanPreferences(planOwner, selection.preferences);
    return true;
  } catch {
    return false;
  }
}

function apiInput<T>(options: StructuredCallOptions<T>) {
  return apiKeyStructuredInput(options.prompt, options.files ?? []);
}

/**
 * Without an AI batch, which carries the key's ledger and ceiling, only the ChatGPT plan may be called, and only when
 * it is the profile's default for this owner. A key default, or a profile that cannot be read, calls nothing: the
 * caller keeps its rules-only result. A missing owner (null, or undefined on an instance without the local plan) is
 * left to the plan call, which refuses it.
 */
export async function intakeMayUsePlanWithoutBatch(owner: ChatGptOwner | null | undefined) {
  if (!owner) return true;
  return await readStoredAiRequestDefaultSource(owner) === "chatgpt_plan";
}

export function createIntakeAiRunner(service: Service, batch: IntakeAiBatch, leaseToken: string | null) {
  const { selection } = batch;
  const owner = { userId: batch.payer_id, tenantId: batch.tenant_id };
  const scope = { tenantId: batch.tenant_id, projectId: batch.project_id, payerId: batch.payer_id };
  const reservationArgs = { ...intakeAiScopeArgs(scope), p_batch_id: batch.id, p_lease_token: leaseToken };
  return {
    source: selection.source,
    async run<T>(stage: Stage, options: StructuredCallOptions<T>): Promise<{ data: T; receipt: IntakePersonalAiReceipt }> {
      if (selection.source === "rules_only") throw new Error("Ce lot utilise le classement sans source personnelle.");
      const preferences: ChatGptPreferences = stage === "transcription"
        ? selection.transcription ?? legacyTranscription
        : selection.preferences;
      const { model, reasoningEffort } = preferences;
      if (selection.source === "chatgpt_plan") {
        // The batch pays with this account. Each call pins its current grant.
        const planOwner = await requireIntakePlanOwner(owner, selection.connection.profileId);
        try {
          if (stage === "transcription") await requireIntakePlanPreferences(planOwner, selection.preferences);
          const answer = await callLocalChatGptStructured(planOwner, {
            ...options,
            beforeSend: async () => {
              await options.beforeSend?.();
              const current = await requireIntakePlanOwner(owner, selection.connection.profileId);
              if (current.connection.authorizationId !== planOwner.connection.authorizationId) {
                throw new LocalChatGptConnectionWithdrawnError(INTAKE_PLAN_UNAVAILABLE);
              }
            },
          }, undefined, preferences, { allowUnselectedModel: true });
          return { data: answer.data, receipt: { source: selection.source, model: answer.model, reasoningEffort: answer.reasoningEffort } };
        } catch (error) {
          if ((error instanceof StructuredAiError && error.code === "AI_AUTH_REQUIRED") ||
              (error instanceof ChatGptSignInError && error.reason === "renewal") ||
              (stage !== "transcription" && error instanceof LocalChatGptOverrideUnavailableError)) {
            throw new LocalChatGptConnectionWithdrawnError(INTAKE_PLAN_UNAVAILABLE);
          }
          throw error;
        }
      }

      const latest = await readIntakeAiBatch(service, batch.id, scope);
      if (!latest || latest.finished_at) throw new IntakeAiLedgerError("Ce lot IA n’est plus disponible.");
      if (latest.budget_stop_message) throw new IntakeAiBudgetStopped(latest.budget_stop_message);
      const reserve = async (bound: number | null) => {
        const { data, error } = await service.rpc("reserve_affaire_intake_ai_call", {
          ...reservationArgs, p_stage: stage, p_model: model, p_effort: reasoningEffort, p_bound: bound,
        });
        if (error?.message === "INTAKE_LEASE_LOST") throw new AffaireIntakeLeaseUnavailableError(batch.id);
        if (error?.message === "INTAKE_LAUNCH_FORBIDDEN") throw new IntakePayerAccessLost();
        if (error) throw new IntakeAiLedgerError("Impossible de réserver le budget IA.", { cause: error });
        if (!data) throw new IntakeAiBudgetStopped();
        return data;
      };
      if (latest.remaining_nano_usd === 0) {
        await options.beforeSend?.();
        await reserve(null);
      }
      // The adapter sanitizes provider failures. Preserve the caller's own
      // cancellation, rights and budget errors across that boundary.
      let gateFailure: unknown;
      const gate = (callback: () => Promise<void>) => async () => {
        try { await callback(); } catch (error) { gateFailure = error; throw error; }
      };
      const api = openAiApiKeyAccess();
      let prepared: PreparedApiKeyCall;
      try {
        prepared = await api.prepare(owner, {
          ...apiInput(options), schema: options.schema, model, reasoningEffort,
          expectedVersion: selection.connection.version, expectedConnectionId: selection.connection.id,
          allotmentNanoUsd: latest.remaining_nano_usd, outputCap: 12_288,
          minOutputTokens: 2_048, signal: options.signal,
          beforeSend: gate(async () => { await options.beforeSend?.(); }),
        });
      } catch (error) {
        if (gateFailure) throw gateFailure;
        if (isApiKeyError(error) && error.code === "AI_KEY_CEILING") await reserve(null);
        throw error;
      }
      let callId: string | undefined;
      try {
        const answer = await api.execute<T>(owner, prepared, {
          timeoutMs: options.timeoutMs ?? 120_000, signal: options.signal,
          beforeSend: gate(async () => {
            await options.beforeSend?.();
            callId = await reserve(prepared.boundNanoUsd);
          }),
        });
        if (!callId) throw new IntakeAiLedgerError("Réservation IA manquante.");
        const { error } = await service.rpc("settle_affaire_intake_ai_call", {
          ...reservationArgs, p_call_id: callId, p_model: answer.model, p_cost: answer.costNanoUsd,
        });
        if (error) throw new IntakeAiLedgerError("Impossible d’enregistrer le reçu IA.", { cause: error });
        if (answer.schemaError) throw answer.schemaError;
        return { data: answer.data, receipt: { source: selection.source, model: answer.model, reasoningEffort } };
      } catch (error) {
        throw gateFailure ?? error;
      }
    },
  };
}

export class IntakeAiLedgerError extends Error {}
