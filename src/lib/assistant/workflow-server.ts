import "server-only";

import type { z } from "zod";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { badRequest, conflict, mapSupabaseError } from "@/lib/http/api-response";
import { requireProjectAccess } from "@/lib/material-requests/server-shared";

import { resolveAssistantEstimateProjectId } from "./estimate-reading-server";
import { AssistantToolError } from "./loop";
import {
  assistantCctpReportSchema, type assistantCctpReviewTool, type assistantMaterialSubmitSchema,
} from "./workflow-contract";

export class AssistantMaterialSaveUnconfirmed extends Error {
  constructor() {
    super("L’enregistrement n’a pas été confirmé. Vous pouvez réessayer avec les mêmes informations.");
  }
}

export type AssistantWorkflowOwner = Pick<AuthenticatedTenantContext, "userId" | "tenantId">;

export function assertWorkflowOwner(current: AssistantWorkflowOwner, expected: AssistantWorkflowOwner) {
  if (current.userId !== expected.userId || current.tenantId !== expected.tenantId) {
    throw conflict("La session active a changé. Actualisez la page.");
  }
}

export async function readAssistantCctpReview(
  member: AuthenticatedTenantContext,
  versionId: string,
  input: z.infer<typeof assistantCctpReviewTool.input>,
  projectId?: string,
  signal?: AbortSignal,
) {
  if (projectId && await resolveAssistantEstimateProjectId(member, versionId) !== projectId) {
    throw new AssistantToolError("Ce devis n’appartient pas à l’affaire de cette conversation.");
  }
  signal?.throwIfAborted();
  const request = member.supabase.rpc("read_assistant_unlinked_cctp_requirements", {
    p_version_id: versionId, ...(input.apres ? { p_after_id: input.apres } : {}),
  });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw mapSupabaseError(error, "Les exigences du CCTP n’ont pas pu être lues.");
  return assistantCctpReportSchema.parse(data);
}

export async function requireAssistantMaterialAccess(projectId: string, owner: AssistantWorkflowOwner) {
  const access = await requireProjectAccess(projectId, "write");
  assertWorkflowOwner(access.context, owner);
  return access;
}

export async function persistAssistantMaterialDraft(
  owner: AssistantWorkflowOwner, form: z.infer<typeof assistantMaterialSubmitSchema>,
) {
  const { context } = await requireAssistantMaterialAccess(form.projectId, owner);
  const { data, error } = await context.supabase.rpc("save_assistant_material_draft", {
    p_id: form.id, p_project_id: form.projectId, p_technician_id: form.technicianId,
    p_product_type: form.productType, p_quantity: form.quantity,
    ...(form.unit ? { p_unit: form.unit } : {}),
    ...(form.dimension ? { p_dimension: form.dimension } : {}),
    ...(form.neededOn ? { p_needed_on: form.neededOn } : {}),
    ...(form.sourceText ? { p_source_text: form.sourceText } : {}),
  });
  if (error?.message === "ASSISTANT_MATERIAL_DRAFT_TECHNICIAN") {
    throw badRequest("Ce technicien n’est plus disponible. Sélectionnez-en un autre.");
  }
  if (error?.message === "ASSISTANT_MATERIAL_DRAFT_CONFLICT") {
    throw conflict("Cette demande a déjà été enregistrée ou modifiée. Consultez les demandes de l’affaire avant de recommencer.");
  }
  if (error?.code === "42501" || error?.code === "22023") {
    throw mapSupabaseError(error, "Les informations du brouillon sont invalides.");
  }
  if (error || !data) throw new AssistantMaterialSaveUnconfirmed();
  return data;
}
