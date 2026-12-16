"use server";

import { headers } from "next/headers";
import { z } from "zod";

import { getAuthenticatedContext, type AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { businessCommandSchema, businessScopeSchema } from "@/lib/assistant/business-command";
import { resolveBusinessTarget } from "@/lib/assistant/business-target-server";
import { suggestAssistantCctpTreatment } from "@/lib/assistant/cctp-suggestion-server";
import { estimateLineDetail } from "@/lib/assistant/estimate-reading";
import { loadEstimateReading, resolveAssistantEstimateProjectId } from "@/lib/assistant/estimate-reading-server";
import { AssistantToolError, isUserFacingRefusal } from "@/lib/assistant/loop";
import { assertAssistantRequest } from "@/lib/assistant/model";
import { buildAssistantPageTools } from "@/lib/assistant/page-tools";
import { readEstimateSendBlockers } from "@/lib/assistant/send-blockers-server";
import {
  assistantCctpReviewTool, assistantMaterialCorrectionTool, assistantMaterialDraftTool, assistantMaterialDraftViewSchema,
  assistantMaterialSubmitSchema, type AssistantMaterialCorrection, type AssistantMaterialProposal,
} from "@/lib/assistant/workflow-contract";
import {
  AssistantMaterialSaveUnconfirmed, assertWorkflowOwner, persistAssistantMaterialDraft, readAssistantCctpReview, requireAssistantMaterialAccess,
  type AssistantWorkflowOwner,
} from "@/lib/assistant/workflow-server";
import { listTenantTechnicians } from "@/lib/material-requests/server-shared";
import { parisToday } from "@/lib/purchase-orders/lifecycle";

async function workflowAction<T>(owner: AssistantWorkflowOwner, run: (member: AuthenticatedTenantContext) => Promise<T>) {
  try {
    const requestHeaders = await headers();
    assertAssistantRequest(requestHeaders.get("host"), requestHeaders.get("x-forwarded-proto"));
    const member = await getAuthenticatedContext();
    assertWorkflowOwner(member, owner);
    return { ok: true as const, data: await run(member) };
  } catch (error) {
    if (error instanceof AssistantMaterialSaveUnconfirmed) {
      return { ok: false as const, unconfirmed: true as const, message: error.message };
    }
    return {
      ok: false as const,
      message: isUserFacingRefusal(error) || error instanceof AssistantToolError ? error.message
        : error instanceof z.ZodError ? "Les informations transmises sont incomplètes ou invalides."
          : "Cette action de l’assistant est momentanément indisponible.",
    };
  }
}

export async function resolveBusinessTargetFromPage(owner: AssistantWorkflowOwner, command: unknown, scope: unknown) {
  return workflowAction(owner, member => resolveBusinessTarget(member, businessCommandSchema.parse(command), businessScopeSchema.parse(scope)));
}

export async function readSelectedEstimateLineFromPage(owner: AssistantWorkflowOwner, versionId: string, lineId: string) {
  return workflowAction(owner, async (member) => {
    const version = z.uuid().parse(versionId);
    const line = z.uuid().parse(lineId);
    const projectId = await resolveAssistantEstimateProjectId(member, version);
    return estimateLineDetail(await loadEstimateReading({ versionId: version, projectId }), line);
  });
}

/** What blocks the send of the open draft (TI-742): the card of the chatbox and the page's Web MCP tool. */
export async function readEstimateSendBlockersFromPage(owner: AssistantWorkflowOwner, versionId: string) {
  return workflowAction(owner, () => readEstimateSendBlockers({ versionId: z.uuid().parse(versionId) }));
}

export async function readAssistantCctpFromPage(owner: AssistantWorkflowOwner, versionId: string, input: unknown) {
  return workflowAction(owner, (member) =>
    readAssistantCctpReview(member, z.uuid().parse(versionId), assistantCctpReviewTool.input.parse(input)));
}

/**
 * The suggested treatment of the requirement a CCTP card shows: one request when the card shows it. The server reads
 * the requirement with the member’s rights before reserving the estimated tokens.
 */
export async function suggestAssistantCctpFromPage(owner: AssistantWorkflowOwner, versionId: string, requirementId: string) {
  return workflowAction(owner, (member) =>
    suggestAssistantCctpTreatment(member, z.uuid().parse(versionId), z.uuid().parse(requirementId)));
}

/**
 * WebMCP's preparer_demande_materiel, through the same page tool as the written and spoken assistant. The server knows
 * no words of the request here, so every proposed figure stays to check.
 */
export async function prepareAssistantMaterialFromPage(owner: AssistantWorkflowOwner, projectId: string, input: unknown) {
  return workflowAction(owner, async (member): Promise<{ draft: AssistantMaterialProposal } | { message: string }> => {
    let draft: AssistantMaterialProposal | undefined;
    const { tools } = buildAssistantPageTools({
      member, materialProjectId: z.uuid().parse(projectId), question: "", today: parisToday(), output: "text",
      publish: ({ workflow }) => { if (workflow.kind === "material") draft = workflow.draft; },
    });
    const tool = tools.find(({ name }) => name === assistantMaterialDraftTool.name);
    const result = await tool?.run(assistantMaterialDraftTool.input.parse(input), new AbortController().signal) as { message: string };
    return draft ? { draft } : { message: result.message };
  });
}

/**
 * WebMCP's corriger_demande_materiel (TI-744), through the same page tool as the written and spoken assistant, on the
 * draft the page shows at the call. The server knows no words here, so every quantity or size said stays to check.
 */
export async function correctAssistantMaterialFromPage(owner: AssistantWorkflowOwner, projectId: string, view: unknown, input: unknown) {
  type Correction = Omit<AssistantMaterialCorrection, "kind" | "projectId">;
  return workflowAction(owner, async (member): Promise<{ correction: Correction } | { message: string }> => {
    let correction: Correction | undefined;
    const { tools } = buildAssistantPageTools({
      member, materialProjectId: z.uuid().parse(projectId), materialBlocked: "open", materialDraft: assistantMaterialDraftViewSchema.parse(view),
      question: "", today: parisToday(), output: "text",
      publish: ({ workflow }) => {
        if (workflow.kind !== "material_correction") return;
        const { seen, operations, urgent, neededOn, technicianId } = workflow;
        correction = {
          seen, operations, ...(urgent === undefined ? {} : { urgent }), ...(neededOn === undefined ? {} : { neededOn }),
          ...(technicianId === undefined ? {} : { technicianId }),
        };
      },
    });
    const tool = tools.find(({ name }) => name === assistantMaterialCorrectionTool.name);
    const result = await tool?.run(assistantMaterialCorrectionTool.input.parse(input), new AbortController().signal) as { message: string };
    return correction ? { correction } : { message: result.message };
  });
}

export async function loadAssistantMaterialTechnicians(owner: AssistantWorkflowOwner, projectId: string) {
  return workflowAction(owner, async (member) => {
    const { context, project } = await requireAssistantMaterialAccess(z.uuid().parse(projectId), member);
    const technicians = await listTenantTechnicians(context);
    return {
      projectName: project.name,
      technicians: technicians.filter(({ is_active }) => is_active).map(({ id, name }) => ({ id, name })),
    };
  });
}

export async function saveAssistantMaterialFromPage(owner: AssistantWorkflowOwner, input: unknown) {
  return workflowAction(owner, (member) => persistAssistantMaterialDraft(member, assistantMaterialSubmitSchema.parse(input)));
}
