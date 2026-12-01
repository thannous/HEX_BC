import "server-only";

import { AssistantToolError, isUserFacingRefusal } from "@/lib/assistant/loop";
import { evaluateEstimateSendGating } from "@/lib/estimates/gating";
import { readEditorVersionAccess } from "@/lib/estimates/request-version-access";
import {
  presentSendBlockers, SEND_GATING_DRAFT_ONLY_MESSAGE, sendBlockerCandidateLineIds, type SendBlockersReading,
} from "@/lib/estimates/send-blockers";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";

export const SEND_BLOCKERS_REFUSED = "Ce devis est introuvable, ou son contrôle d’envoi est réservé au propriétaire de l’affaire et aux administrateurs.";
const IN_FILTER_CHUNK = 100;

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
  const ids = sendBlockerCandidateLineIds(gating, version.id);
  const titles = new Map<string, string>();
  for (let start = 0; start < ids.length; start += IN_FILTER_CHUNK) {
    const { data, error } = await supabase.from("estimate_items").select("id, title")
      .eq("tenant_id", tenantId).eq("version_id", version.id).eq("item_type", "line")
      .in("id", ids.slice(start, start + IN_FILTER_CHUNK));
    if (error) throw new AssistantToolError("Les lignes du contrôle d’envoi n’ont pas pu être lues.");
    for (const row of data ?? []) titles.set(row.id, row.title ?? "");
  }
  return presentSendBlockers({ gating, versionId: version.id, projectId: project.id, titles });
}
