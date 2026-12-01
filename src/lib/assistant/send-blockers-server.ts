import "server-only";

import { AssistantToolError, isUserFacingRefusal } from "@/lib/assistant/loop";
import { evaluateEstimateSendGating } from "@/lib/estimates/gating";
import { readEditorVersionAccess } from "@/lib/estimates/request-version-access";
import {
  estimateLinesInOrder, presentSendBlockers, SEND_GATING_DRAFT_ONLY_MESSAGE, sendBlockersNameLines, type SendBlockersReading,
} from "@/lib/estimates/send-blockers";
import { readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";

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
    // The order of the estimate needs the sections too: a position counts among siblings only. The version's tree comes
    // by the path the control has just read it (`read_estimate_version_items`: its select policy is checked once per
    // statement, not per item), with the same client, tenant and version. React's request cache does not share the
    // control's read in a Server Action or a Route Handler: this is a second read of the same rows.
    const items = await readAllEstimateItems({ supabase, tenantId, versionId: version.id }).catch(() => null);
    if (!items) throw new AssistantToolError("Les lignes du contrôle d’envoi n’ont pas pu être lues.");
    lines = estimateLinesInOrder(items);
  }
  return presentSendBlockers({ gating, versionId: version.id, projectId: project.id, lines });
}
