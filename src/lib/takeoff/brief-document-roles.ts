import { z } from "zod";
import { scopeInstructionSchema } from "@/lib/affaires/scope-instruction";
import type { TakeoffPreparation, TakeoffPreparationSource } from "./preparation";
import { outlineTarget } from "./scope-restrictions";
import { reconcileTakeoffPageTriageStatuses } from "./page-triage";

export const briefRoleRequestSchema = z.strictObject({
  documentIds: z.array(z.string().min(1).max(4000)).min(1).max(80),
  sourceFingerprint: z.string().length(64),
  briefUpdatedAt: z.string().min(1).max(100),
  instruction: scopeInstructionSchema,
});
export type BriefRoleRequest = z.infer<typeof briefRoleRequestSchema>;

export const briefDocumentRoleSchema = z.enum(["measure", "cross_check", "reference", "consult", "review"]);
export type BriefDocumentRole = z.infer<typeof briefDocumentRoleSchema>;
export type BriefRoleProposal = {
  document_id: string;
  role: BriefDocumentRole;
  explanation: string;
};

export const roleLabels = {
  measure: "À mesurer", cross_check: "À recouper", reference: "Référence technique",
  consult: "Consultation seule", review: "À préciser",
} satisfies Record<BriefDocumentRole, string>;

/** A role changes the selection, never the confirmed drawing type, its pages or its reading method. */
export function readingRole(source: TakeoffPreparationSource) {
  if (source.kind === "cctp") return "reference";
  if (source.kind !== "plan") return null;
  return outlineTarget(source, []).measuring ? "measure" : "cross_check";
}

export function protectedRole(draft: TakeoffPreparation, source: TakeoffPreparationSource) {
  const id = source.document_id;
  if (source.confirmed) return "Sélection déjà confirmée";
  if (draft.scope.plan_areas?.some(area => area.document_id === id)) return "Contour déjà tracé";
  if (draft.conventions.calibration?.document_id === id) return "Plan utilisé pour l’échelle";
  if (source.alternate_of || draft.sources.some(other => other.alternate_of === id)
    || draft.plan_revision_decisions?.some(pair => pair.left.document_id === id || pair.right.document_id === id)) {
    return "Choix de version à conserver";
  }
  return null;
}

export function reviewDocumentRoles(draft: TakeoffPreparation, sources: TakeoffPreparationSource[], answer: BriefRoleProposal[]) {
  return sources.map(source => {
    const matches = answer.filter(row => row.document_id === source.document_id);
    const row = matches.length === 1 ? matches[0] : null;
    const locked = protectedRole(draft, source);
    if (row && (row.role === readingRole(source) || row.role === "review" || (row.role === "consult" && !locked))) return row;
    return { document_id: source.document_id, role: "review" as const,
      explanation: locked ?? "Proposition absente ou incompatible avec cette pièce. Vérifiez son rôle." };
  });
}

/** Apply only deliberate removals from the active reading. Never add documents or discard a traced area. */
export function applyDocumentRoles(draft: TakeoffPreparation, selected: TakeoffPreparationSource[], roles: BriefRoleProposal[]) {
  const ids = new Set(selected.map(source => source.document_id));
  if (!ids.size || ids.size !== roles.length || roles.some(row => !ids.has(row.document_id))) return null;
  const reviewed = reviewDocumentRoles(draft, selected, roles);
  if (reviewed.some(row => row.role === "review") || !reviewed.some(row => row.role === "measure")) return null;
  const remove = new Set(reviewed.filter(row => row.role === "consult").map(row => row.document_id));
  if (!remove.size) return draft;
  return { ...draft, scope: { ...draft.scope, confirmed: false }, sources: draft.sources.map(source =>
    remove.has(source.document_id)
      ? reconcileTakeoffPageTriageStatuses({ ...source, active: false, confirmed: false })
      : source.confirmed ? { ...source, confirmed: false } : source) };
}
