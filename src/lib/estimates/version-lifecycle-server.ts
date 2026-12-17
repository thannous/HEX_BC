import "server-only";

import { preliminaryOffer } from "@/lib/estimates/preliminary";

import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";
import { usesSaleCoefficients } from "@/lib/estimates/engine/capabilities";
import { ApiError, badRequest, conflict, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { evaluateEstimateSendBlockers, evaluateEstimateSendGating, evaluateEstimateSendPreview } from "@/lib/estimates/gating";
import { packGatingLines } from "@/lib/estimates/send-gating-lines";
import { normalizeEstimateDraftLockSessionId } from "@/lib/estimates/lock-session";
import { loadVerifiedOfferDocument } from "@/lib/estimates/offer-document";
import type { DocumentProof1 } from "@/lib/estimates/offer-contract";
import { generateEstimatePdfNow } from "@/lib/estimates/pdf-generator";
import type { PatchEstimateStatusInput } from "@/lib/estimates/schemas";
import {
  assertDraftLockOwnedByCurrentUser,
  assertDraftStatus,
  getAuthenticatedContext,
  getVersionAccessOrThrow,
  isTenantAdmin,
} from "@/lib/estimates/server-context";
import { readEditorVersionAccess } from "@/lib/estimates/request-version-access";
import { freezeEstimateV3DocumentSnapshot } from "@/lib/estimates/v3-document-snapshot-server";
import {
  assertVersionConcurrencyToken,
  normalizeConcurrencyToken,
} from "@/lib/estimates/version-concurrency";
import {
  assertEstimateForceSendAllowed,
  assertEstimateStatusTransition,
  resolveEstimateSendOverride,
  resolveStatusEventType,
} from "@/lib/estimates/version-lifecycle-plan";
import {
  loadEstimateVersionForStatus,
  transitionEstimateVersionStatusAtomically,
} from "@/lib/estimates/version-lifecycle-repository";
import { getServiceRoleSupabaseClient } from "@/lib/estimates/version-workflow-client-server";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import type { Json } from "@/types/database";

async function readSendContext(versionId: string, detailPage = false) {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedContext();
  // Only the roles with draft actions see titles in the delivery panel.
  if (detailPage) assertCanWriteEstimateWorkflows(tenantRole);
  // Shared with the order readiness of the same request: both read after the approval projection.
  const { version, project } = await readEditorVersionAccess(versionId);
  return { supabase, tenantId, version, project };
}

async function currentSendRevision({ supabase, tenantId, version }: Awaited<ReturnType<typeof readSendContext>>) {
  const { data, error } = await supabase.from("estimate_versions")
    .select("updated_at,status,content_revision").eq("tenant_id", tenantId).eq("id", version.id)
    .abortSignal(new AbortController().signal).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de vérifier la version du chiffrage.");
  if (!data) throw notFound("Version de chiffrage introuvable.");
  return data;
}

/** The revision read after a control, refused when the version moved while it ran. */
async function unchangedSendRevision(input: Awaited<ReturnType<typeof readSendContext>>) {
  const revision = await currentSendRevision(input);
  if (revision.status !== input.version.status || revision.updated_at !== input.version.updated_at ||
      revision.content_revision !== input.version.content_revision) {
    throw conflict("Le devis a été modifié pendant le contrôle. Rechargez la page.");
  }
  return revision;
}

function sendRevisionToken(revision: { updated_at: string; status: string }) {
  return { versionUpdatedAt: revision.updated_at, draft: revision.status === "draft" };
}

export async function getEstimateSendGating(versionId: string, options?: { rereadRevision: boolean }) {
  const input = await readSendContext(versionId);
  const gating = options?.rereadRevision
    ? (await evaluateEstimateSendPreview(input)).gating
    : await evaluateEstimateSendGating(input);
  const revision = options?.rereadRevision ? await currentSendRevision(input) : input.version;
  return { gating: { ...gating, ...sendRevisionToken(revision) } };
}

export async function getEditorSendGating(versionId: string, lineSet: string) {
  const input = await readSendContext(versionId);
  const { gating, items } = await evaluateEstimateSendPreview(input);
  const revision = await unchangedSendRevision(input);
  return packGatingLines(versionId, items, lineSet, { ...gating, ...sendRevisionToken(revision) });
}

export async function getEstimateSendBlockers(versionId: string, options?: { page: true }) {
  const input = await readSendContext(versionId, true);
  // Only a draft goes further, so the comparison below also refuses a version sent meanwhile.
  assertDraftStatus(input.version.status);
  const display = await evaluateEstimateSendBlockers(input, options);
  const revision = await unchangedSendRevision(input);
  return { ...display, versionId, ...sendRevisionToken(revision) };
}

export async function freezeEstimateDocumentForSend(
  versionId: string,
  concurrencyToken: string,
  options: { draftLockSessionId?: string | null } = {}
) {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId, userId } = context;
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { version } = await getVersionAccessOrThrow(
    supabase,
    versionId,
    context
  );
  assertVersionConcurrencyToken(version.updated_at, concurrencyToken);
  const requestedUpdatedAt = normalizeConcurrencyToken(concurrencyToken);
  if (!requestedUpdatedAt) throw badRequest("Le devis doit être relu avant l'envoi.");
  const draftLockSessionId = normalizeEstimateDraftLockSessionId(options.draftLockSessionId);
  if (!draftLockSessionId) {
    throw conflict("Cette page doit détenir le verrou du devis avant l'envoi.", undefined, "LOCK_REQUIRED");
  }
  assertDraftStatus(version.status);
  try {
    await assertDraftLockOwnedByCurrentUser({
      supabase,
      tenantId,
      versionId,
      userId,
      draftLockSessionId,
    });
  } catch (error) {
    if (
      error instanceof ApiError && error.code === "CONFLICT" &&
      typeof error.details === "object" && error.details !== null && "lock" in error.details
    ) {
      const lock = error.details.lock;
      if (typeof lock === "object" && lock !== null && "is_current_session" in lock && lock.is_current_session === false) {
        throw conflict(error.message, undefined, "LOCK_REQUIRED");
      }
    }
    throw error;
  }
  if (!usesSaleCoefficients(resolveEstimateEngineVersion(version))) {
    return version;
  }
  return freezeEstimateV3DocumentSnapshot({
    supabase,
    rpcClient: getServiceRoleSupabaseClient(),
    tenantId,
    versionId,
    expectedUpdatedAt: requestedUpdatedAt,
    expectedContentRevision: version.content_revision,
    actorUserId: userId,
    draftLockSessionId,
  });
}

export async function patchEstimateStatus(
  versionId: string,
  input: PatchEstimateStatusInput,
  concurrencyToken: string | undefined,
  options: { draftLockSessionId?: string | null } = {}
) {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId, userId } = context;
  // Les transitions de statut sont des écritures de workflow : réservées aux
  // rôles écrivains (admin/engineer). getVersionAccessOrThrow n'autorise que
  // propriétaire OU admin, ce qui laisserait un propriétaire rétrogradé
  // (director/viewer) sceller/accepter/archiver via le client service-role.
  assertCanWriteEstimateWorkflows(context.tenantRole);
  let { version, project } = await getVersionAccessOrThrow(
    supabase,
    versionId,
    context
  );
  assertVersionConcurrencyToken(version.updated_at, concurrencyToken);
  const requestedUpdatedAt = normalizeConcurrencyToken(concurrencyToken);
  if (!requestedUpdatedAt) {
    throw badRequest("Jeton de concurrence manquant.");
  }
  const draftLockSessionId = normalizeEstimateDraftLockSessionId(options.draftLockSessionId);
  if (version.status === "draft") {
    await assertDraftLockOwnedByCurrentUser({
      supabase,
      tenantId,
      versionId,
      userId,
      draftLockSessionId,
    });
  }

  if (version.status === input.status) {
    return {
      version: await loadEstimateVersionForStatus({ supabase, tenantId, versionId }),
    };
  }

  assertEstimateStatusTransition(version.status, input.status);

  let sealHash: string | null = null;
  let emittedDocument: DocumentProof1 | null = null;
  let emissionPayloadVersion: number | null = null;
  let forcedByAdmin = false;
  let forcedBlockingFlags: string[] = [];
  let transitionExpectedUpdatedAt = requestedUpdatedAt;

  if (version.status === "draft" && input.status === "sent") {
    if (!draftLockSessionId) {
      throw conflict("Le verrou de cette page est requis pour émettre le devis.", undefined, "LOCK_REQUIRED");
    }
    assertEstimateForceSendAllowed(input.force, isTenantAdmin(context.tenantRole));

    if (usesSaleCoefficients(resolveEstimateEngineVersion(version))) {
      const frozen = await freezeEstimateV3DocumentSnapshot({
        supabase,
        rpcClient: getServiceRoleSupabaseClient(),
        tenantId,
        versionId,
        expectedUpdatedAt: requestedUpdatedAt,
        expectedContentRevision: version.content_revision,
        actorUserId: userId,
        draftLockSessionId,
      });
      transitionExpectedUpdatedAt = frozen.updated_at;
      ({ version, project } = await getVersionAccessOrThrow(
        supabase,
        versionId,
        context
      ));
    }

    const gating = await evaluateEstimateSendGating({
      supabase,
      tenantId,
      version,
      project,
    });

    ({ forcedByAdmin, forcedBlockingFlags } = resolveEstimateSendOverride(gating, input.force));

    await generateEstimatePdfNow(versionId, {
      force: true,
      triggeredBy: "send",
    });

    const offer = await loadVerifiedOfferDocument({
      supabase,
      tenantId,
      versionId,
      requireSealed: false,
    });
    // Contrat 1 (v1) ou contrat 2 (v3) : l'appariement au moteur est prouvé par la relecture.
    if (offer.proof.clientContractVersion === null) {
      throw badRequest("La nouvelle émission exige une copie commerciale complète.", undefined, "OFFER_DOCUMENT_CONTRACT_INVALID");
    }
    sealHash = offer.sealHash;
    emittedDocument = offer.proof;
    emissionPayloadVersion = 5;
  } else {
    const offer = await loadVerifiedOfferDocument({ supabase, tenantId, versionId });
    emittedDocument = offer.proof;
    if (input.status === "accepted" && preliminaryOffer(offer.proof.clientContractSnapshot?.exclusions).preliminary) {
      throw conflict("Un préchiffrage ne peut pas être accepté. Créez une nouvelle version pour établir un devis ferme.");
    }
    emissionPayloadVersion = offer.sealPayloadVersion;
  }

  const statusEventType = resolveStatusEventType(input.status);
  if (!statusEventType) {
    throw badRequest(
      `Transition de statut invalide: ${version.status} -> ${input.status}.`
    );
  }

  const statusEventMetadata: Record<string, unknown> = {};
  if (forcedByAdmin) {
    statusEventMetadata.forced_by_admin = true;
    statusEventMetadata.forced_blocking_flags = forcedBlockingFlags;
  }

  const data = await transitionEstimateVersionStatusAtomically({
    versionId,
    tenantId,
    expectedUpdatedAt: transitionExpectedUpdatedAt,
    nextStatus: input.status,
    sealHash,
    actorUserId: userId,
    eventMetadata: statusEventMetadata as Json,
    occurredAt: new Date().toISOString(),
    sealPayloadVersion: emissionPayloadVersion,
    expectedDocumentContract: emittedDocument,
    draftLockSessionId: version.status === "draft" ? draftLockSessionId : null,
  });

  return {
    version: data,
  };
}
