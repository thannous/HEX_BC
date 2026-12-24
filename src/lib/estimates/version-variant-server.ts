import "server-only";

import type { Database } from "@/types/database";
import { badRequest, conflict, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { ESTIMATE_ENGINE_READ_ONLY_CODE, ESTIMATE_ENGINE_READ_ONLY_NEXT_STEP } from "@/lib/estimates/engine/capabilities";
import {
  assertDraftStatus,
  getAuthenticatedContext,
  getVersionAccessOrThrow,
  toRpcUuid,
} from "@/lib/estimates/server-context";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import { toNonEmptyString } from "@/lib/value-guards";

type EstimateVersionUpdate = Database["public"]["Tables"]["estimate_versions"]["Update"];

export async function duplicateEstimateVersion(
  versionId: string,
  options?: { as_variant?: boolean }
) {
  const context = await getAuthenticatedContext();
  const { supabase } = context;
  // Creer une version (ou une variante) est une ecriture de workflow, au meme
  // titre qu'une transition de statut : reservee aux roles ecrivains.
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const access = await getVersionAccessOrThrow(supabase, versionId, context);
  if (access.project.is_archived) {
    throw notFound("Version de chiffrage introuvable.");
  }

  const { data, error } = await supabase.rpc("duplicate_estimate_version", {
    source_version_id: versionId,
    as_variant: options?.as_variant === true,
  });

  if (error) {
    if (error.message === ESTIMATE_ENGINE_READ_ONLY_CODE) {
      throw conflict(
        "Ce devis a été créé avec un ancien mode de calcul : il reste consultable, mais ne peut plus être dupliqué. "
          + `Pour le reprendre, ${ESTIMATE_ENGINE_READ_ONLY_NEXT_STEP}`,
        undefined,
        ESTIMATE_ENGINE_READ_ONLY_CODE
      );
    }
    throw mapSupabaseError(error, "Impossible de dupliquer le chiffrage.");
  }

  const duplicatedVersionId = toRpcUuid(data);
  if (!duplicatedVersionId) {
    throw badRequest("Impossible de dupliquer le chiffrage.");
  }

  return {
    version_id: duplicatedVersionId,
  };
}

export async function createEstimateVariant(versionId: string) {
  return duplicateEstimateVersion(versionId, { as_variant: true });
}

export async function promoteEstimateVariant(versionId: string) {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId } = context;
  const { version } = await getVersionAccessOrThrow(supabase, versionId, context);
  const variantLabel = toNonEmptyString(version.variant_label);
  const parentVersionId = version.parent_version_id ?? null;

  if (!variantLabel || !parentVersionId) {
    throw badRequest(
      "Cette version n'est pas une variante.",
      undefined,
      "ESTIMATE_VARIANT_REQUIRED"
    );
  }

  assertDraftStatus(version.status);

  const promotionPayload = {
    parent_version_id: null,
    variant_label: null,
  } as EstimateVersionUpdate;

  const { data, error } = await supabase
    .from("estimate_versions")
    .update(promotionPayload)
    .eq("id", versionId)
    .eq("tenant_id", tenantId)
    .select("*")
    .single();

  if (error || !data) {
    if (error) {
      throw mapSupabaseError(error, "Impossible de promouvoir la variante.");
    }
    throw badRequest("Impossible de promouvoir la variante.");
  }

  return {
    version: data,
  };
}
