import "server-only";

import { z } from "zod";
import { requireAffaireAccess } from "./access-server";
import { ENTRY_SELECT, normalizeAffaireRegisterEntryRow, REGISTER_ACCESS, toAffaireRegisterEntry } from "./register-store-server";
import { isAffaireRegisterEntryResolved } from "./register";
import { registerAnswerTool, registerSourceIds, type RegisterPlanCheck } from "./register-answer";
import { assertPreparationProjectAccess, preparationConflict, readPreparationSourceRows } from "@/lib/takeoff/preparation-repository";
import { loadPreparation, saveTakeoffPreparation } from "@/lib/takeoff/preparation-server";
import { getUnresolvedRevisionReading } from "@/lib/takeoff/preparation";
import { getDeducedPlanCandidates, resolveDeducedPlanVersions } from "@/lib/takeoff/preparation-from-dossier";
import { findPlanRevisionConflicts, hasCyclicPlanRevisionDecisions } from "@/lib/takeoff/plan-revision-identity";
import { assertTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { planReadingReservationReach } from "@/lib/takeoff/plan-reading-inputs";
import { measurementPages } from "@/lib/takeoff/scope-restrictions";
import { reconcileTakeoffPageTriageStatuses } from "@/lib/takeoff/page-triage";

const target = z.object({ projectId: z.uuid(), entryId: z.uuid(), expectedUpdatedAt: z.string().min(1) });
const decision = target.extend({
  revision: z.number().int().positive(), fingerprint: z.string().min(1),
  answer: z.string().trim().min(1).max(320), index: z.string().trim().min(1).max(40).optional(),
});

async function readContext(input: z.infer<typeof target>, write: boolean) {
  const { projectId, entryId, expectedUpdatedAt } = target.parse(input);
  const { context } = await requireAffaireAccess(projectId, write ? "write" : "read", REGISTER_ACCESS);
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  await assertPreparationProjectAccess(context, projectId, write);
  const result = await context.supabase.from("affaire_register_entries").select(ENTRY_SELECT as never)
    .eq("project_id", projectId as never).eq("id", entryId as never).eq("is_active", true as never).maybeSingle();
  const row = normalizeAffaireRegisterEntryRow(result.data);
  if (result.error || !row || row.updated_at !== expectedUpdatedAt || row.kind === "missing_piece" ||
      (write && isAffaireRegisterEntryResolved(row.status))) {
    preparationConflict("Ce point a changé. Actualisez le registre avant de continuer.");
  }
  const entry = toAffaireRegisterEntry(row);
  const linked = registerSourceIds(entry);
  const rows = await readPreparationSourceRows(context, projectId);
  const state = await loadPreparation(context, projectId, undefined, rows);
  const candidates = getDeducedPlanCandidates(state.draft.sources);
  const choices = state.draft.plan_revision_decisions ?? [];
  const conflicts = !!state.draft.provenance && (hasCyclicPlanRevisionDecisions(candidates, choices) ||
    findPlanRevisionConflicts(candidates, choices).length > 0);
  const effective = state.draft.provenance ? resolveDeducedPlanVersions(state.draft) : state.draft;
  const plans = effective.sources.flatMap(source => {
    const id = rows.intakeByPlan?.get(source.document_id);
    return id && linked.has(id) && source.active && source.kind === "plan" ? [{ id, source }] : [];
  });
  const control = registerAnswerTool(entry.text);
  const key = "manual:register:" + entryId;
  const previous = state.draft.unknowns.find(item => item.id === key);
  const reason = !state.revision ? "Préparez d’abord le métré."
    : conflicts ? "Arbitrez les versions des plans dans le métré."
    : state.changedSourceIds.length || state.needsSave ? "Vérifiez les changements dans la préparation du métré."
    : !linked.size || plans.length !== linked.size || new Set(plans.map(plan => plan.id)).size !== linked.size
      ? "Vérifiez les plans retenus dans le métré."
    : control === "revision" && (plans.length !== 1 || getUnresolvedRevisionReading(plans[0].source))
      ? "Choisissez l’indice applicable dans la préparation du métré."
    : previous && (previous.status !== "answered" || previous.question !== entry.text ||
        planReadingReservationReach(effective.sources, previous) !== "told")
      ? "Un autre choix est enregistré pour ce point. Vérifiez-le dans le métré."
    : null;
  const locked = Boolean(state.confirmedAt);
  const check: RegisterPlanCheck = {
    revision: state.revision, fingerprint: state.sourceFingerprint, reason, locked,
    plans: reason ? [] : plans.map(({ id, source }) => ({ id, name: source.document_name, revision: source.revision,
      measure: measurementPages(source).length > 0 })),
    answer: !reason && previous?.status === "answered" && previous.question === entry.text ? previous.answer : null,
  };
  return { check, entry, state, plans, key, control, userId: context.userId };
}

export async function readRegisterPlans(input: z.infer<typeof target>) {
  return (await readContext(input, false)).check;
}

// Only the selected revision or one attributed instruction changes. Scope, references and quantities stay intact.
// Saving the draft never closes the register. A separate human decision records the answer and its history.
export async function applyRegisterPlanDecision(input: z.infer<typeof decision>) {
  const parsed = decision.parse(input);
  const { check, state, entry, key, plans, control, userId } = await readContext(parsed, true);
  if (check.locked) preparationConflict("Métré déjà confirmé. Sa préparation reste inchangée.");
  if (check.reason || check.revision !== parsed.revision || check.fingerprint !== parsed.fingerprint) {
    preparationConflict(check.reason ?? "Le métré a changé. Rouvrez ce contrôle pour le relire.");
  }
  const draft = state.draft;
  if (control === "revision") {
    const index = parsed.index;
    const plan = plans[0].source;
    if (!index || (plan.plan_identity?.revision && plan.plan_identity.revision !== index && plan.revision !== index)) {
      preparationConflict("Vérifiez l’indice du cartouche dans la préparation du métré.");
    }
    draft.sources = draft.sources.map(source => source.document_id === plan.document_id
      ? reconcileTakeoffPageTriageStatuses({ ...source, revision: index, confirmed: false }) : source);
  } else {
    const instruction = { id: key, question: entry.text, impact: "reservation" as const, status: "answered" as const,
      register_sources: plans.map(({ source }) => ({ document_id: source.document_id, source_version: source.source_version,
        revision: source.revision, measure: measurementPages(source).length > 0 })),
      answer: parsed.answer, responsible: userId, source_document_id: plans.length === 1 ? plans[0].source.document_id : null, page: null };
    draft.unknowns = [...draft.unknowns.filter(item => item.id !== key), instruction];
    draft.conventions = { ...draft.conventions, confirmed: false };
  }
  const saved = await saveTakeoffPreparation({ projectId: parsed.projectId, expectedRevision: parsed.revision, draft },
    { entryId: parsed.entryId, expectedAt: parsed.expectedUpdatedAt });
  return { revision: saved.revision };
}
