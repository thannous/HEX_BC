import { z } from "zod";

import {
  EstimateBatchPreparationError, prepareEstimateBatch, sameEstimateBatchTimestamp, type EstimateBatchCreatedId,
  type EstimateBatchItem,
} from "@/lib/estimates/batch-preparation";
import { canonicalizeEstimateBatchOperations } from "@/lib/estimates/batch-request";
import { ApiError, badRequest, conflict, estimateAnalysisOutOfScope, internalError, type SupabaseErrorLike } from "@/lib/http/api-response";
import { batchOperationSchema, type BatchOperationInput } from "@/lib/estimates/schemas";
import {
  assertDraftLockOwnedByCurrentUser, assertDraftStatus, getAuthenticatedContext,
  getVersionAccessOrThrow, type AuthenticatedContext, type EmbeddedProjectAccess,
} from "@/lib/estimates/server-context";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import { startConcurrentRead } from "@/lib/supabase/concurrent-read";
import type { Database, Json } from "@/types/database";

import {
  ESTIMATE_BATCH_MAX_OPERATIONS, ESTIMATE_BATCH_MAX_BODY_BYTES, ESTIMATE_BATCH_MAX_RECEIPT_BYTES,
  parseEstimateBatchResponse, type EstimateBatchCommittedResult, type ExecuteEstimateBatchResult,
} from "@/lib/estimates/batch-contracts";
export {
  ESTIMATE_BATCH_MAX_OPERATIONS, ESTIMATE_BATCH_MAX_BODY_BYTES, ESTIMATE_BATCH_MAX_RECEIPT_BYTES,
  type EstimateBatchCommittedResult, type ExecuteEstimateBatchResult,
} from "@/lib/estimates/batch-contracts";

const DEFAULT_MAX_BATCH_OPERATIONS = 100;
const uuid = z.string().uuid();
export type ExecuteEstimateBatchOptions = {
  /** Server actions carry the same page lease that HTTP writers convey in their request header. */
  draftLockSessionId?: string;
  concurrencyToken?: string;
  operationKey?: string;
  dryRun?: boolean;
  maxOperations?: number;
  /** Server-side copies only (2.8b): identities of the created items, so that a child names a section created earlier in the batch, and the source_metadata of the copied item. Never set by the HTTP batch API. */
  createdIds?: EstimateBatchCreatedId[];
  /**
   * Server-side copies only (lot 3.1): every item of the target version, read by the caller after its access and
   * checked against `concurrencyToken` (assertEstimateVersionUnchanged), so the preparation does not read them again.
   * Never set by the HTTP batch API.
   */
  targetItems?: readonly EstimateBatchItem[];
  /**
   * HTTP batch API only: read the content revision of the version the batch committed and return it in
   * `current_version`. The SQL response carries no revision, and without it the editor read the whole estimate again
   * after every save to learn it.
   */
  currentContentRevision?: boolean;
  /**
   * Single-item writers that delegate to the batch (PATCH /items on a v1 tiered draft): an operation the preparation
   * refuses is thrown as its own error instead of being returned as a refused batch result.
   */
  throwPreparationErrors?: boolean;
};

export function resolveEstimateBatchMaxOperations(override?: number) {
  const configured = override ?? Number.parseInt(process.env.ESTIMATE_BATCH_MAX_OPERATIONS ?? "", 10);
  if (Number.isFinite(configured) && configured > ESTIMATE_BATCH_MAX_OPERATIONS) {
    throw badRequest("La limite de batch ne peut pas dépasser 1000 opérations.", undefined, "BATCH_LIMIT_EXCEEDED");
  }
  return Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : DEFAULT_MAX_BATCH_OPERATIONS;
}

function outcomeUnknown() {
  return new ApiError({ status: 503, code: "BATCH_OUTCOME_UNKNOWN",
    message: "Le résultat de cette opération doit être vérifié. Conservez la même demande avant de réessayer." });
}

function readUnavailable() {
  return new ApiError({ status: 503, code: "ESTIMATE_BATCH_READ_UNAVAILABLE",
    message: "Impossible de vérifier le résultat du batch. Réessayez la même demande." });
}

const RPC_ERRORS: Record<string, [ApiError["status"], string]> = {
  ESTIMATE_BATCH_INVALID_INPUT: [400, "Cette modification n’a pas pu être enregistrée. Rien n’a été écrit."],
  ESTIMATE_BATCH_OPERATION_KEY_REQUIRED: [400, "Rechargez l’application avant d’enregistrer ce batch : sa clé d’opération est absente."],
  ESTIMATE_BATCH_FORBIDDEN: [403, "Cette modification du devis n’est pas autorisée."],
  ESTIMATE_BATCH_NOT_FOUND: [404, "Version de chiffrage introuvable."],
  ESTIMATE_BATCH_STALE: [409, "Le devis a changé. Rechargez avant de préparer une nouvelle demande."],
  ESTIMATE_BATCH_CONTEXT_CHANGED: [409, "Les paramètres de calcul ont changé. Rechargez le devis."],
  ESTIMATE_BATCH_LOCK_REQUIRED: [409, "Un verrou actif de cette page est requis."],
  ESTIMATE_BATCH_IDEMPOTENCY_CONFLICT: [409, "Cette clé correspond à une autre demande."],
  ESTIMATE_BATCH_PROJECTION_MISMATCH: [400, "La projection du batch ne correspond pas à ses lignes."],
  // 2.8b, revue Codex de la PR #59 (G2) : provenance (import, mapping, ligne mappée, document) d'une autre entreprise.
  ESTIMATE_BATCH_SOURCE_METADATA_FOREIGN: [400, "La provenance d’un élément désigne un import ou un document d’une autre entreprise. Rien n’a été écrit."],
  // 2.8b : reçu au-delà de 2 Mio, refusé par son nom dans la transaction (rien n’est écrit), plus en 400 générique.
  ESTIMATE_BATCH_RECEIPT_TOO_LARGE: [413, "Le reçu de ce lot dépasserait 2 Mio. Rien n’a été écrit : découpez-le en lots plus petits."],
};

/**
 * The error of a batch the transaction refused (committed: false), from its failed operation, for a caller that answers
 * one request with it: the status of the refusal code, never a 500, because nothing was written. The transaction gives
 * every refusal the same message (« Le lot a été annulé. »), so the sentence is that of the code.
 */
export function estimateBatchRefusalError(results: ReadonlyArray<{ status: string; code?: string; message?: string }>) {
  const failure = results.find((result) => result.status === "error");
  const known = failure?.code ? RPC_ERRORS[failure.code] : undefined;
  if (!failure?.code || !known) return internalError("Impossible de mettre à jour l'élément.");
  return new ApiError({ status: known[0], code: failure.code, message: known[1] });
}

function rpcError(error: SupabaseErrorLike, mutation: boolean) {
  if (error.code === "M0A01") return estimateAnalysisOutOfScope();
  const known = RPC_ERRORS[error.message];
  if (known && ["22023", "42501", "40001", "55000", "P0001", "P0002"].includes(error.code)) {
    return new ApiError({ status: known[0], code: error.message, message: known[1] });
  }
  if (["40001", "40P01", "55P03"].includes(error.code)) {
    return conflict("Le devis est en cours de modification. Réessayez la même demande.", undefined, "ESTIMATE_BATCH_STALE");
  }
  return mutation ? outcomeUnknown() : readUnavailable();
}

function parseCommitted(value: unknown, input: {
  versionId: string; operationKey: string; actorId: string;
}): EstimateBatchCommittedResult {
  try {
    const result = parseEstimateBatchResponse(value, input);
    if (!result.committed) throw outcomeUnknown();
    return result;
  } catch {
    throw outcomeUnknown();
  }
}

/**
 * The content revision of the version as the batch left it. Left out when the read fails or the version has moved
 * since the commit: the caller then reads it itself, and the commit stays acknowledged either way.
 */
async function withCurrentContentRevision(
  context: AuthenticatedContext, result: ExecuteEstimateBatchResult
): Promise<ExecuteEstimateBatchResult> {
  if (!result.committed || result.current_version.content_revision !== undefined) return result;
  try {
    const { data, error } = await context.supabase.from("estimate_versions")
      .select("id, updated_at, content_revision")
      .eq("tenant_id", context.tenantId).eq("id", result.current_version.id).maybeSingle();
    const revision = data?.content_revision;
    if (error || !data || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 ||
      !sameEstimateBatchTimestamp(data.updated_at, result.current_version.updated_at)) return result;
    return { ...result, current_version: { ...result.current_version, content_revision: revision } };
  } catch {
    return result;
  }
}

async function lookupReceipt(context: AuthenticatedContext, versionId: string, operationKey: string) {
  let response;
  try {
    response = await context.supabase.rpc("get_estimate_batch_receipt", {
      p_version_id: versionId, p_operation_key: operationKey,
    });
  } catch { throw readUnavailable(); }
  if (response.error) throw rpcError(response.error, false);
  if (response.data === null) return null;
  if (Buffer.byteLength(JSON.stringify(response.data), "utf8") > ESTIMATE_BATCH_MAX_RECEIPT_BYTES) throw readUnavailable();
  return parseCommitted(response.data, { versionId, operationKey, actorId: context.userId });
}

export async function getEstimateBatchReceipt(versionId: string, operationKey: string) {
  const context = await getAuthenticatedContext();
  return lookupReceipt(context, uuid.parse(versionId).toLowerCase(), uuid.parse(operationKey).toLowerCase());
}

export async function executeEstimateBatch(
  versionId: string, incomingOperations: BatchOperationInput[], options: ExecuteEstimateBatchOptions
): Promise<ExecuteEstimateBatchResult> {
  if (incomingOperations.length === 0) throw badRequest("operations ne peut pas être vide.");
  const limit = resolveEstimateBatchMaxOperations(options.maxOperations);
  if (incomingOperations.length > limit) throw badRequest(`operations ne peut pas contenir plus de ${limit} opérations.`,
    { max_operations: limit, received_operations: incomingOperations.length }, "BATCH_LIMIT_EXCEEDED");
  const concurrencyToken = options.concurrencyToken?.trim();
  if (!concurrencyToken) throw badRequest("Jeton de concurrence manquant.");
  if (!Number.isFinite(Date.parse(concurrencyToken))) throw badRequest("Jeton de concurrence invalide.");
  const operationKey = options.operationKey ? uuid.parse(options.operationKey).toLowerCase() : undefined;
  if (!options.dryRun && !operationKey) {
    const [status, message] = RPC_ERRORS.ESTIMATE_BATCH_OPERATION_KEY_REQUIRED;
    throw new ApiError({ status, code: "ESTIMATE_BATCH_OPERATION_KEY_REQUIRED", message });
  }
  const operations = canonicalizeEstimateBatchOperations(z.array(batchOperationSchema).parse(incomingOperations));
  if (Buffer.byteLength(JSON.stringify({ operations, operation_key: operationKey, concurrency_token: concurrencyToken }), "utf8") > ESTIMATE_BATCH_MAX_BODY_BYTES) {
    throw new ApiError({ status: 413, code: "ESTIMATE_BATCH_PAYLOAD_TOO_LARGE", message: "Le batch dépasse la limite de 1 Mio." });
  }
  versionId = uuid.parse(versionId).toLowerCase();
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const versionAccessPromise = startConcurrentRead(
    getVersionAccessOrThrow<
      Database["public"]["Tables"]["estimate_versions"]["Row"] & {
        estimate_projects: EmbeddedProjectAccess | EmbeddedProjectAccess[] | null;
      },
      EmbeddedProjectAccess
    >(context.supabase, versionId, context, {
      mode: "owner_or_admin",
      versionColumns: "*",
    })
  );
  const lockPromise = startConcurrentRead(
    assertDraftLockOwnedByCurrentUser({
      supabase: context.supabase,
      tenantId: context.tenantId,
      versionId,
      userId: context.userId,
      draftLockSessionId: options.draftLockSessionId,
    })
  );
  if (!options.dryRun && operationKey) {
    const saved = await lookupReceipt(context, versionId, operationKey);
    if (saved) {
      if (!sameEstimateBatchTimestamp(saved.receipt.expected_updated_at, concurrencyToken) ||
        JSON.stringify(canonicalizeEstimateBatchOperations(saved.receipt.operations)) !== JSON.stringify(operations)) {
        throw conflict("Cette clé correspond à une autre demande.", undefined, "ESTIMATE_BATCH_IDEMPOTENCY_CONFLICT");
      }
      // GET has read permissions; POST must recheck writer permissions under the
      // SQL actor gate even when membership changed after our initial TS check.
      let replay;
      try {
        replay = await context.supabase.rpc("commit_estimate_batch", {
          p_version_id: versionId, p_operation_key: operationKey, p_expected_updated_at: concurrencyToken,
          p_draft_lock_session_id: null, p_operations: operations as Json,
          p_created_ids: [], p_item_updates: [], p_version_patch: {},
          p_calculation_context: {}, p_expected_aid_policy: null,
        });
      } catch { throw outcomeUnknown(); }
      if (replay.error) throw rpcError(replay.error, true);
      if (Buffer.byteLength(JSON.stringify(replay.data), "utf8") > ESTIMATE_BATCH_MAX_RECEIPT_BYTES) throw outcomeUnknown();
      const confirmed = parseCommitted(replay.data, { versionId, operationKey, actorId: context.userId });
      if (!confirmed.replayed || JSON.stringify(confirmed.receipt) !== JSON.stringify(saved.receipt) ||
        JSON.stringify(confirmed.results) !== JSON.stringify(saved.results) ||
        JSON.stringify(confirmed.totals) !== JSON.stringify(saved.totals) ||
        !sameEstimateBatchTimestamp(confirmed.version.updated_at, saved.version.updated_at)) throw outcomeUnknown();
      return confirmed;
    }
  }
  const { version, project } = await versionAccessPromise;
  assertDraftStatus(version.status);
  if (project.is_archived) throw conflict("Cette affaire est archivée.");
  if (!sameEstimateBatchTimestamp(version.updated_at, concurrencyToken)) {
    throw conflict("Le devis a changé. Rechargez avant de réessayer.", undefined, "VERSION_CONFLICT");
  }
  const lock = await lockPromise;
  if (!lock.session_id) throw conflict("Un verrou actif de cette page est requis.", undefined, "LOCK_REQUIRED");
  const initialVersion = { id: versionId, updated_at: version.updated_at };
  let prepared;
  try {
    prepared = await prepareEstimateBatch({ context, versionId, projectUserId: project.user_id,
      expectedUpdatedAt: version.updated_at, operations, createdIds: options.createdIds,
      targetItems: options.targetItems, version, dryRun: options.dryRun });
  } catch (error) {
    if (!(error instanceof EstimateBatchPreparationError)) throw error;
    if (options.throwPreparationErrors) throw error.failure;
    return { committed: false, version: initialVersion, results: [
      ...operations.slice(0, error.index).map((operation, index) => ({
        index, op: operation.op, status: "ok" as const, data: { rolled_back: true },
      })),
      { index: error.index, op: error.operation, status: "error", code: error.failure.code, message: error.failure.message },
    ] };
  }
  if (options.dryRun) {
    if (!prepared.preview) throw internalError("Simulation du batch indisponible.");
    return {
      committed: false, version: initialVersion,
      results: operations.map((operation, index) => ({ index, op: operation.op, status: "ok", data: { dry_run: true } })),
      preview: prepared.preview,
    };
  }
  let response;
  try {
    response = await context.supabase.rpc("commit_estimate_batch", {
      p_version_id: versionId, p_operation_key: operationKey!, p_expected_updated_at: concurrencyToken,
      p_draft_lock_session_id: lock.session_id, p_operations: operations as Json,
      p_created_ids: prepared.createdIds as Json, p_item_updates: prepared.itemUpdates,
      p_version_patch: prepared.versionPatch, p_calculation_context: prepared.calculationContext as Json,
      p_expected_aid_policy: prepared.expectedAidPolicy,
    });
  } catch { throw outcomeUnknown(); }
  if (response.error) throw rpcError(response.error, true);
  if (Buffer.byteLength(JSON.stringify(response.data), "utf8") > ESTIMATE_BATCH_MAX_RECEIPT_BYTES) throw outcomeUnknown();
  let committed;
  try {
    committed = parseEstimateBatchResponse(response.data, {
      versionId, operationKey, actorId: context.userId, expectedUpdatedAt: concurrencyToken, operations,
    });
  } catch {
    throw outcomeUnknown();
  }
  return options.currentContentRevision ? withCurrentContentRevision(context, committed) : committed;
}
