"use server";

import { updateEstimateReviewCorrectionItemStatus } from "@/lib/estimates/approval-review-server";
import { approveEstimateDirectly, submitEstimateApproval } from "@/lib/estimates/approval-workflow-server";
import type {
  EstimateApprovalDecisionCommentInput,
  SubmitEstimateReviewRequestResult,
  EstimateReviewDecision,
  EstimateReviewCorrectionStatus,
} from "@/lib/estimates/approval-types";
import { SESSION_EXPIRED } from "@/lib/http/action-refusal";
import { ApiError } from "@/lib/http/api-error";
import { revalidatePath } from "next/cache";
import { z } from "zod";

function revalidateApprovalPaths(versionId: string, projectId: string) {
  revalidatePath(`/dashboard/estimates/${versionId}`);
  revalidatePath(`/dashboard/estimates/${versionId}/synthese`);
  revalidatePath(`/dashboard/affaires/${projectId}`);
  revalidatePath("/dashboard/approvals");
}

/**
 * Next masks exceptions in production: a refusal is returned, in wording written for the person. A listed code keeps its
 * own sentence; any other 4xx gives its text, except a failure of the database (its code is in the details).
 */
function approvalFailure(error: unknown) {
  if (!(error instanceof ApiError)) throw error;
  switch (error.code) {
    case "ESTIMATE_V3_TAX_RATE_NOT_ALLOWED":
      return { refusal: "TVA non autorisée. Vérifiez les taux des lignes dans la synthèse avant envoi." };
    case "ESTIMATE_V3_UNIT_REQUIRED":
      return { refusal: "Renseignez l’unité sur chaque ligne chiffrée." };
    case "ESTIMATE_LABOR_ROLE_REQUIRED":
    case "ESTIMATE_V3_LABOR_ROLE_REQUIRED":
      return { refusal: "Renseignez le rôle de main-d’œuvre des lignes qui comportent des heures." };
    case "VERSION_CONFLICT":
    case "CONTEXT_CHANGED":
    case "CONFLICT":
      return { refusal: "Le devis ou les conditions de validation ont changé. Vérifiez la page actualisée." };
    default:
      if (error.status >= 500 || isDatabaseFailure(error.details)) throw error;
      return { refusal: error.status === 401 ? SESSION_EXPIRED : error.message };
  }
}

/** mapSupabaseError answers 4xx for a failure too, with the database's code in the details. Without a code (Supabase out of reach), its own French sentence is shown. */
function isDatabaseFailure(details: unknown) {
  return typeof details === "object" && details !== null && "code" in details;
}

export async function submitEstimateForReviewAction(input: {
  versionId: string;
  projectId: string;
  ruleIds: string[];
  submissionMessage?: string | null;
  assignedReviewerUserId?: string | null;
}): Promise<SubmitEstimateReviewRequestResult | { refusal: string }> {
  const result = await submitEstimateApproval({
    versionId: input.versionId,
    action: "submit_for_review",
    ruleIds: input.ruleIds,
    submissionMessage: input.submissionMessage ?? null,
    assignedReviewerUserId: input.assignedReviewerUserId ?? null,
  }).catch(approvalFailure);
  if ("refusal" in result) return result;

  revalidateApprovalPaths(input.versionId, input.projectId);

  if (!result.cycle || !result.requestedApprovalCount || !result.requestedRuleIds) {
    throw new Error("Soumission de revue incomplete.");
  }

  return {
    cycle: result.cycle,
    requestedApprovalCount: result.requestedApprovalCount,
    requestedRuleIds: result.requestedRuleIds,
  };
}

const directApprovalInput = z.object({
  versionId: z.uuid(),
  expectedKey: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

export async function approveEstimateDirectlyAction(input: z.infer<typeof directApprovalInput>) {
  const request = directApprovalInput.parse(input);
  const result = await approveEstimateDirectly(request).catch(approvalFailure);
  if ("refusal" in result) return result;
  revalidateApprovalPaths(request.versionId, result.projectId);
}

export async function decideEstimateApprovalAction(input: {
  versionId: string;
  projectId: string;
  decision: EstimateReviewDecision;
  comments: EstimateApprovalDecisionCommentInput[];
}) {
  const result = await submitEstimateApproval({
    versionId: input.versionId,
    action: "decide",
    decision: input.decision,
    comments: input.comments,
  }).catch(approvalFailure);
  if ("refusal" in result) return result;

  revalidateApprovalPaths(input.versionId, input.projectId);
  return result;
}

export async function updateEstimateReviewCorrectionItemStatusAction(input: {
  versionId: string;
  projectId: string;
  itemId: string;
  status: Exclude<EstimateReviewCorrectionStatus, "pending">;
  note?: string | null;
}) {
  const result = await updateEstimateReviewCorrectionItemStatus({
    versionId: input.versionId,
    itemId: input.itemId,
    status: input.status,
    note: input.note ?? null,
  }).catch(approvalFailure);
  if ("refusal" in result) return result;

  revalidateApprovalPaths(input.versionId, input.projectId);
  return result;
}
