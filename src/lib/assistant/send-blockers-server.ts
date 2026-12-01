import "server-only";

import { AssistantToolError, isUserFacingRefusal } from "@/lib/assistant/loop";
import { evaluateEstimateSendGating } from "@/lib/estimates/gating";
import { readEditorVersionAccess } from "@/lib/estimates/request-version-access";
import {
  estimateLinesInOrder, presentSendBlockers, SEND_GATING_DRAFT_ONLY_MESSAGE, sendBlockersNameLines, type EstimateTreeRow,
  type SendBlockersReading,
} from "@/lib/estimates/send-blockers";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";
import { readAllRows } from "@/lib/supabase/read-all";

export const SEND_BLOCKERS_REFUSED = "Ce devis est introuvable, ou son contrôle d’envoi est réservé au propriétaire de l’affaire et aux administrateurs.";

/**
 * What blocks the send of a draft, for the assistant (TI-742). The same path and the same access as
 * `GET /api/estimates/{version}/gating`: the member's own client, the editor's rule (the affaire's owner or an
 * administrator). Like that read, it may update the status of an active V0 draft. It forces nothing and sends nothing.
 * `projectId`, when given, is the conversation's affaire: another affaire's estimate is refused.
 */
export async function readEstimateSendBlockers({ versionId, projectId }: { versionId: string; projectId?: string }): Promise<SendBlockersReading> {
  const { supabase, tenantId } = await getAuthenticatedContext();
  const access = await readEditorVersionAccess(versionId).catch((error: unknown) => {
    if (isUserFacingRefusal(error)) throw new AssistantToolError(SEND_BLOCKERS_REFUSED);
    throw error;
  });
  const { version, project } = access;
  if (projectId !== undefined && version.project_id !== projectId) {
    throw new AssistantToolError("Ce devis n’appartient pas à l’affaire de cette conversation.");
  }
  if (version.status !== "draft") return { draft: false, message: SEND_GATING_DRAFT_ONLY_MESSAGE };

  const gating = await evaluateEstimateSendGating({ supabase, tenantId, version, project });
  let lines: ReturnType<typeof estimateLinesInOrder> = [];
  if (sendBlockersNameLines(gating, version.id)) {
    // The order of the estimate needs the sections too: a position counts among siblings only. One read of the
    // version's tree (one page up to 1 000 rows), in place of the titles of the first identifiers.
    const { data, error } = await readAllRows(() => supabase.from("estimate_items")
      .select("id, parent_id, position, item_type, title", { count: "exact" })
      .eq("tenant_id", tenantId).eq("version_id", version.id), { pageSize: 1000, concurrency: 4 })
      .catch(() => ({ data: null, error: true }));
    if (error || !data) throw new AssistantToolError("Les lignes du contrôle d’envoi n’ont pas pu être lues.");
    lines = estimateLinesInOrder(data as EstimateTreeRow[]);
  }
  return presentSendBlockers({ gating, versionId: version.id, projectId: project.id, lines });
}
