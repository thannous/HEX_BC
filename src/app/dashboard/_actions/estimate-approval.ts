"use server";

import { updateEstimateReviewCorrectionItemStatus } from "@/lib/estimates/approval-review-server";
import { approveEstimateDirectly, submitEstimateApproval } from "@/lib/estimates/approval-workflow-server";
import type {
  EstimateApprovalDecisionCommentInput,
  SubmitEstimateReviewRequestResult,
  EstimateReviewDecision,
  EstimateReviewCorrectionStatus,
} from "@/lib/estimates/approval-types";
import { revalidatePath } from "next/cache";
import { z } from "zod";

function revalidateApprovalPaths(versionId: string, projectId: string) {
  revalidatePath(`/dashboard/estimates/${versionId}`);
  revalidatePath(`/dashboard/affaires/${projectId}`);
  revalidatePath("/dashboard/approvals");
}

export async function submitEstimateForReviewAction(input: {
  versionId: string;
  projectId: string;
  ruleIds: string[];
  submissionMessage?: string | null;
  assignedReviewerUserId?: string | null;
}): Promise<SubmitEstimateReviewRequestResult> {
  const result = await submitEstimateApproval({
    versionId: input.versionId,
    action: "submit_for_review",
    ruleIds: input.ruleIds,
    submissionMessage: input.submissionMessage ?? null,
    assignedReviewerUserId: input.assignedReviewerUserId ?? null,
  });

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
  const result = await approveEstimateDirectly(request);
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
  });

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
  });

  revalidateApprovalPaths(input.versionId, input.projectId);
  return result;
}
