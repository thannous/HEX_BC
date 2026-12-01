import type { SupabaseClient } from "@supabase/supabase-js";

import { requireEstimateEngineVersion, usesSaleCoefficients } from "@/lib/estimates/engine/capabilities";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Database } from "@/types/database";

import { freezeEstimateV3Snapshot } from "./v3-snapshot-server";

type ApprovalSnapshotContext = {
  supabase: unknown;
  tenantId: string;
  userId: string;
};

type ApprovalSnapshotVersion = Pick<
  Database["public"]["Tables"]["estimate_versions"]["Row"],
  "id" | "status" | "updated_at" | "content_revision" | "calc_engine_version"
>;

/**
 * Fige un brouillon qui utilise le moteur 3 avant toute capture d’approbation. La valeur de retour
 * indique au workflow qu'il doit relire la version apres le CAS serveur.
 */
export async function freezeApprovalDraftIfRequired(
  context: ApprovalSnapshotContext,
  version: ApprovalSnapshotVersion
) {
  const engine = requireEstimateEngineVersion(version);
  if (version.status !== "draft" || !usesSaleCoefficients(engine)) return false;

  await freezeEstimateV3Snapshot({
    supabase: context.supabase as SupabaseClient<Database>,
    rpcClient: createServiceRoleClient(),
    tenantId: context.tenantId,
    versionId: version.id,
    expectedUpdatedAt: version.updated_at,
    expectedContentRevision: version.content_revision,
    actorUserId: context.userId,
    purpose: "approval",
  });
  return true;
}
