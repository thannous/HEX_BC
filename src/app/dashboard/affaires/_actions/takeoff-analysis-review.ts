"use server";

import { takeoffJobIdSchema } from "@/lib/takeoff/schemas";
import { ApiError } from "@/lib/http/api-response";
import { readAnalysisReviewPage } from "@/lib/takeoff/analysis-review-server";
import type { ItemDetailQueueRequest } from "@/lib/takeoff/item-detail-client";

export async function loadAnalysisReviewPageAction(
  projectId: string, jobId: string, planKey: string, selection: ItemDetailQueueRequest, expectedRevision: string | null,
) {
  const valid = [projectId, jobId, planKey].every((id) => takeoffJobIdSchema.safeParse(id).success)
    && (expectedRevision === null || takeoffJobIdSchema.safeParse(expectedRevision).success)
    && (selection?.kind === "focus" ? takeoffJobIdSchema.safeParse(selection.itemId).success
      : selection?.kind === "page" && Number.isSafeInteger(selection.offset) && selection.offset >= 0 && selection.offset <= 100_000);
  if (!valid) return { ok: false as const, status: 400, message: "Page de revue invalide." };
  try {
    const data = await readAnalysisReviewPage(projectId, jobId, planKey, selection, expectedRevision);
    if ((data.listRevisionId ?? null) !== expectedRevision) {
      return { ok: false as const, status: 409, message: "La liste des postes a changé. Rechargez la revue." };
    }
    return { ok: true as const, data };
  } catch (error) {
    return { ok: false as const, status: error instanceof ApiError ? error.status : 500,
      message: "Impossible de lire les postes de cette analyse." };
  }
}
