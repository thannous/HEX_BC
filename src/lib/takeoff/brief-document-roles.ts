import { z } from "zod";
import { scopeInstructionSchema } from "@/lib/affaires/scope-instruction";
import type { TakeoffPreparation, TakeoffPreparationSource } from "./preparation";
import { MAX_TAKEOFF_PLAN_AREAS } from "./plan-areas";
import { canDrawPlan, changePlanScope, planScopeChoice, planScopeLabels } from "./plan-scope";
import { measurementPages } from "./scope-restrictions";
import { reconcileTakeoffPageTriageStatuses } from "./page-triage";

export const briefRoleRequestSchema = z.strictObject({
  documentIds: z.array(z.string().min(1).max(4000)).min(1).max(80),
  sourceFingerprint: z.string().length(64),
  briefUpdatedAt: z.string().min(1).max(100),
  instruction: scopeInstructionSchema,
});
export type BriefRoleRequest = z.infer<typeof briefRoleRequestSchema>;

export const briefDocumentRoleSchema = z.enum(["measure", "zone", "cross_check", "reference", "consult", "review"]);
export type BriefDocumentRole = z.infer<typeof briefDocumentRoleSchema>;
export type BriefRoleProposal = {
  document_id: string;
  role: BriefDocumentRole;
  explanation: string;
};

export const roleLabels = {
  measure: planScopeLabels.whole, zone: planScopeLabels.zone, cross_check: planScopeLabels.reference, reference: "Référence technique",
  consult: planScopeLabels.excluded, review: "À préciser",
} satisfies Record<BriefDocumentRole, string>;

/** A role changes the selection, never the confirmed drawing type, its pages or its reading method. */
export function readingRole(source: TakeoffPreparationSource) {
  if (source.kind === "cctp") return "reference";
  if (source.kind !== "plan") return null;
  return measurementPages(source).length ? "measure" : "cross_check";
}

export function protectedRole(draft: TakeoffPreparation, source: TakeoffPreparationSource) {
  const id = source.document_id;
  if (source.plan_scope) return "Périmètre déjà choisi";
  if (source.confirmed) return "Sélection déjà confirmée";
  if (draft.scope.plan_areas?.some(area => area.document_id === id)) return "Contour déjà tracé";
  if (draft.conventions.calibration?.document_id === id) return "Plan utilisé pour l’échelle";
  if (source.alternate_of || draft.sources.some(other => other.alternate_of === id)
    || draft.plan_revision_decisions?.some(pair => pair.left.document_id === id || pair.right.document_id === id)) {
    return "Choix de version à conserver";
  }
  return null;
}

export function currentDocumentRole(draft: TakeoffPreparation, source: TakeoffPreparationSource): BriefDocumentRole | null {
  return source.kind === "plan" && planScopeChoice(source, draft.scope) === "zone" ? "zone" : readingRole(source);
}

export function allowedDocumentRoles(draft: TakeoffPreparation, source: TakeoffPreparationSource): BriefDocumentRole[] {
  const role = currentDocumentRole(draft, source);
  if (!role) return [];
  if (protectedRole(draft, source)) return [role];
  if (role !== "measure") return [role, "consult"];
  return canDrawPlan(source) && (draft.scope.plan_areas?.length ?? 0) < MAX_TAKEOFF_PLAN_AREAS
    ? ["measure", "zone", "cross_check", "consult"] : ["measure", "cross_check", "consult"];
}

export function reviewDocumentRoles(draft: TakeoffPreparation, sources: TakeoffPreparationSource[], answer: BriefRoleProposal[]) {
  return sources.map(source => {
    const matches = answer.filter(row => row.document_id === source.document_id);
    const row = matches.length === 1 ? matches[0] : null;
    const locked = protectedRole(draft, source);
    if (row && (row.role === "review" || allowedDocumentRoles(draft, source).includes(row.role))) return row;
    return { document_id: source.document_id, role: "review" as const,
      explanation: locked ?? "Proposition absente ou incompatible avec cette pièce. Vérifiez son rôle." };
  });
}

/** Only apply reviewed choices to the selected documents. A zone proposal still requires a human drawing. */
export function applyDocumentRoles(draft: TakeoffPreparation, selected: TakeoffPreparationSource[], roles: BriefRoleProposal[],
  corrected: ReadonlySet<string> = new Set()) {
  const ids = new Set(selected.map(source => source.document_id));
  if (!ids.size || ids.size !== roles.length || roles.some(row => !ids.has(row.document_id))) return null;
  const reviewed = reviewDocumentRoles(draft, selected, roles);
  if (reviewed.some(row => row.role === "review") || !reviewed.some(row => row.role === "measure" || row.role === "zone")) return null;
  let next = draft;
  for (const row of reviewed) {
    const source = selected.find(plan => plan.document_id === row.document_id)!;
    const explicitWhole = row.role === "measure" && corrected.has(row.document_id) && !protectedRole(draft, source);
    if (!explicitWhole && row.role === currentDocumentRole(draft, source)) continue;
    if (source.kind === "plan") {
      const updated = changePlanScope(next, source.document_id, row.role === "consult" ? "excluded"
        : row.role === "cross_check" ? "reference" : row.role === "measure" ? "whole" : "zone");
      if (updated === next) return null;
      next = updated;
    } else if (row.role === "consult") {
      next = { ...next, sources: next.sources.map(s => s.document_id === row.document_id
        ? reconcileTakeoffPageTriageStatuses({ ...s, active: false, confirmed: false }) : s) };
    }
  }
  if (next === draft) return draft;
  return { ...next, scope: { ...next.scope, confirmed: false },
    sources: next.sources.map(source => source.confirmed ? { ...source, confirmed: false } : source) };
}
