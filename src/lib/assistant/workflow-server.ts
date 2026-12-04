import "server-only";

import type { z } from "zod";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { badRequest, conflict, mapSupabaseError } from "@/lib/http/api-response";
import { listTenantTechnicians, requireProjectAccess } from "@/lib/material-requests/server-shared";

import { resolveAssistantEstimateProjectId } from "./estimate-reading-server";
import { AssistantToolError } from "./loop";
import { checkDictatedLines, matchDictatedTechnician } from "./material-dictation";
import {
  ASSISTANT_MATERIAL_DRAFT_MAX_LINES, assistantCctpReportSchema, type assistantCctpReviewTool, type assistantMaterialCorrectionTool,
  type assistantMaterialDraftTool, type AssistantMaterialCorrection, type AssistantMaterialDraftView, type AssistantMaterialProposal,
  type AssistantMaterialSubmit,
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
 * The draft of `preparer_demande_materiel`, from what the model read and what the server knows itself: the figures of
 * all its lines are checked together against `request`, the words of the member's request, one number said for one
 * figure (none from WebMCP: every figure is then to check), and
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
  const lines = input.lines.map(({ productType, quantity = null, unit = null, dimension = null }) => ({ productType, quantity, unit, dimension }));
  const checks = checkDictatedLines(lines, request);
  return { draft: {
    lines: lines.map((line, index) => ({ ...line, check: checks[index] })),
    urgent: input.urgent === true,
    neededOn: input.neededOn ?? null,
    technicianId: matchDictatedTechnician(input.technicianName, technicians, projectId),
    technicianName: input.technicianName ?? null,
  } };
}

const NOTHING_CORRECTED = "Rien n’a été corrigé.";

/**
 * The correction of `corriger_demande_materiel` (TI-744), from what the model read and what the server knows itself:
 * each line it aims at, by its rank in `view` (the draft the page showed when the question left), turned into that
 * line's identity; the quantities and sizes of all its operations, checked together against `request` like a dictated
 * draft's (none from WebMCP: they stay to check); the technician matched among the ones the member reads. A reference that does not name one line,
 * a line aimed at twice or more than the cap of lines gives a question, not a correction. Refused to a member who may
 * not write the affaire's requests. Nothing is saved: the page applies the correction to its draft, or nothing.
 */
export async function prepareAssistantMaterialCorrection(
  member: AssistantWorkflowOwner, projectId: string, view: AssistantMaterialDraftView,
  input: z.infer<typeof assistantMaterialCorrectionTool.input>, request: string,
): Promise<{ correction: Omit<AssistantMaterialCorrection, "kind" | "projectId"> } | { message: string }> {
  const operations = input.operations ?? [];
  if (!operations.length && input.urgent === undefined && input.neededOn === undefined && !input.technicianName) {
    return { message: `${NOTHING_CORRECTED} Quelle correction l’utilisateur veut-il apporter au brouillon ?` };
  }
  const { context } = await requireAssistantMaterialAccess(projectId, member);
  const aimed = new Set<number>();
  type Planned =
    | { type: "add"; line: { productType: string; quantity: number | null; unit: string | null; dimension: string | null } }
    | { type: "remove"; lineId: number }
    | { type: "modify"; lineId: number; productType?: string; quantity?: number; unit?: string | null; dimension?: string | null };
  const planned: Planned[] = [];
  for (const operation of operations) {
    if (operation.action === "ajouter") {
      if (!operation.productType) return { message: `${NOTHING_CORRECTED} Demandez quel article ajouter.` };
      const { productType, quantity = null, unit = null, dimension = null } = operation;
      planned.push({ type: "add", line: { productType, quantity, unit, dimension } });
      continue;
    }
    // « c’est 8 » names no line: only a draft of one line leaves no doubt.
    const rank = operation.rang ?? (view.lines.length === 1 ? 1 : undefined);
    const line = rank === undefined ? undefined : view.lines[rank - 1];
    if (!line) {
      return { message: `${NOTHING_CORRECTED} Le brouillon compte ${view.lines.length} ligne${view.lines.length > 1 ? "s" : ""} : demandez à l’utilisateur laquelle il vise.` };
    }
    if (aimed.has(line.id)) return { message: `${NOTHING_CORRECTED} La ligne ${rank} est visée deux fois : demandez à l’utilisateur ce qu’il veut pour elle.` };
    aimed.add(line.id);
    if (operation.action === "retirer") {
      planned.push({ type: "remove", lineId: line.id });
      continue;
    }
    const { productType, quantity, unit, dimension } = operation;
    if (productType === undefined && quantity === undefined && unit === undefined && dimension === undefined) {
      return { message: `${NOTHING_CORRECTED} Demandez quelle valeur de la ligne ${rank} changer.` };
    }
    planned.push({ type: "modify", lineId: line.id, productType, quantity, unit, dimension });
  }
  const checks = checkDictatedLines(planned.map((operation) => operation.type === "add" ? operation.line
    : { quantity: operation.type === "modify" ? operation.quantity ?? null : null, dimension: operation.type === "modify" ? operation.dimension ?? null : null }), request);
  const corrected: AssistantMaterialCorrection["operations"] = planned.map((operation, index) => {
    if (operation.type !== "modify") return operation.type === "add" ? { ...operation, line: { ...operation.line, check: checks[index] } } : operation;
    const { lineId, productType, quantity, unit, dimension } = operation;
    return {
      type: "modify", lineId,
      ...(productType === undefined ? {} : { productType }),
      ...(quantity === undefined ? {} : { quantity: { value: quantity, check: checks[index].quantity === "found" ? "found" : "not_found" } }),
      ...(unit === undefined ? {} : { unit }),
      ...(dimension === undefined ? {} : { dimension: { value: dimension, check: dimension === null ? null : checks[index].dimension === "found" ? "found" : "not_found" } }),
    };
  });
  const count = view.lines.length + corrected.filter(({ type }) => type === "add").length - corrected.filter(({ type }) => type === "remove").length;
  if (count > ASSISTANT_MATERIAL_DRAFT_MAX_LINES) {
    return { message: `${NOTHING_CORRECTED} Une demande de l’assistant compte au plus ${ASSISTANT_MATERIAL_DRAFT_MAX_LINES} lignes.` };
  }
  let technicianId: string | undefined;
  if (input.technicianName) {
    technicianId = matchDictatedTechnician(input.technicianName, await listTenantTechnicians(context), projectId) ?? undefined;
    if (!technicianId) {
      return { message: `${NOTHING_CORRECTED} « ${input.technicianName} » ne désigne pas un seul technicien actif : l’utilisateur le choisit dans la liste du brouillon.` };
    }
  }
  return { correction: {
    seen: view, operations: corrected,
    ...(input.urgent === undefined ? {} : { urgent: input.urgent }),
    ...(input.neededOn === undefined ? {} : { neededOn: input.neededOn }),
    ...(technicianId ? { technicianId } : {}),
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
