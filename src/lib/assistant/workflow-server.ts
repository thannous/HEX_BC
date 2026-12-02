import "server-only";

import type { z } from "zod";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { badRequest, conflict, mapSupabaseError } from "@/lib/http/api-response";
import { listTenantTechnicians, requireProjectAccess } from "@/lib/material-requests/server-shared";

import { resolveAssistantEstimateProjectId } from "./estimate-reading-server";
import { AssistantToolError } from "./loop";
import { checkDictatedLine, matchDictatedTechnician } from "./material-dictation";
import {
  ASSISTANT_MATERIAL_DRAFT_MAX_LINES, assistantCctpReportSchema, type assistantCctpReviewTool, type assistantMaterialDraftTool,
  type AssistantMaterialProposal, type AssistantMaterialSubmit,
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
  const request = member.supabase.rpc("read_assistant_cctp_requirements_to_arbitrate", {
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

/**
 * The draft of `preparer_demande_materiel`, from what the model read and what the server knows itself: each figure is
 * checked against `request`, the words of the member's request (none from WebMCP: every figure is then to check), and
 * the technician is matched among the ones the member reads. Refused, before anything is shown, to a member who may
 * not write the affaire's requests. Nothing is saved.
 */
export async function prepareAssistantMaterialDraft(
  member: AssistantWorkflowOwner, projectId: string, input: z.infer<typeof assistantMaterialDraftTool.input>, request: string,
): Promise<{ draft: AssistantMaterialProposal } | { message: string }> {
  if (input.intention !== "nouvelle_demande") return {
    message: "S’agit-il d’une nouvelle demande ou d’une correction ? Vous pouvez corriger un brouillon depuis sa fiche.",
  };
  if (!input.lines?.length) return { message: "Quels articles voulez-vous demander, et en quelle quantité ?" };
  const { context } = await requireAssistantMaterialAccess(projectId, member);
  const technicians = await listTenantTechnicians(context);
  return { draft: {
    lines: input.lines.map(({ productType, quantity = null, unit = null, dimension = null }) => ({
      productType, quantity, unit, dimension, check: checkDictatedLine({ quantity, dimension }, request),
    })),
    urgent: input.urgent === true,
    neededOn: input.neededOn ?? null,
    technicianId: matchDictatedTechnician(input.technicianName, technicians, projectId),
    technicianName: input.technicianName ?? null,
  } };
}

/** Saves the confirmed draft and all its lines in one transaction, or nothing. A retry with the same id is safe. */
export async function persistAssistantMaterialDraft(owner: AssistantWorkflowOwner, form: AssistantMaterialSubmit) {
  const { context } = await requireAssistantMaterialAccess(form.projectId, owner);
  const { data, error } = await context.supabase.rpc("save_assistant_material_request", {
    p_id: form.id, p_project_id: form.projectId, p_is_urgent: form.urgent,
    p_lines: form.lines.map(({ productType, quantity, unit, dimension }) => ({ product_type: productType, quantity, unit, dimension })),
    ...(form.technicianId ? { p_technician_id: form.technicianId } : {}),
    ...(form.neededOn ? { p_needed_on: form.neededOn } : {}),
  });
  if (error?.message === "ASSISTANT_MATERIAL_DRAFT_TECHNICIAN") {
    throw badRequest("Ce technicien n’est plus disponible. Sélectionnez-en un autre.");
  }
  if (error?.message === "ASSISTANT_MATERIAL_DRAFT_LINE_LIMIT") {
    throw badRequest(`Une demande de l’assistant compte au plus ${ASSISTANT_MATERIAL_DRAFT_MAX_LINES} lignes.`);
  }
  if (error?.message === "ASSISTANT_MATERIAL_DRAFT_CONFLICT") {
    throw conflict("Cette demande a déjà été enregistrée ou modifiée. Retrouvez-la avant de recommencer.");
  }
  if (error?.code === "42501" || error?.code === "22023") {
    throw mapSupabaseError(error, "Les informations du brouillon sont invalides.");
  }
  if (error || !data) throw new AssistantMaterialSaveUnconfirmed();
  return data;
}
