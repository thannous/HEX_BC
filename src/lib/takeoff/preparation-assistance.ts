import { z } from "zod";
import type { intakeAiDocumentKindSchema } from "@/lib/affaires/intake";

import {
  changeTakeoffObjective,
  takeoffObjectiveSchema,
  takeoffPreparationSchema,
  type TakeoffPreparation,
} from "@/lib/takeoff/preparation";
import { planReadingRole } from "@/lib/takeoff/plan-reading-inputs";

export const preparationProposalFieldSchema = z.enum([
  "objective", "scope.lots", "scope.networks", "scope.levels", "scope.zones",
  "scope.inclusions", "scope.exclusions", "conventions.unit",
]);
export type TakeoffPreparationProposal = {
  id: string;
  field: z.infer<typeof preparationProposalFieldSchema>;
  values: string[];
  source_document_ids: string[];
  origin?: "instruction";
  explanation: string;
  status: "proposed";
};
export type TakeoffPreparationQuestionProposal = {
  id: string;
  question: string;
  source_document_ids: string[];
  explanation: string;
  status: "proposed";
};
export type TakeoffPreparationWritingProvider = "chatgpt" | "openai_api";
export type TakeoffPreparationAssistanceCapabilities = {
  /**
   * Who writes the proposals: the choice of Mon profil only (the ChatGPT plan, or the member's own OpenAI key with its
   * model and effort). Where no profile can be read, or the instance has no AI, the writing is unavailable: no server key
   * stands in, and no other mode is tried on a failure.
   */
  writing: {
    status: "available" | "unavailable";
    provider: TakeoffPreparationWritingProvider | null;
    billing: "chatgpt_plan" | "personal_api_key" | "separate_api" | null;
    message: string;
  };
  decisions: {
    status: "disabled" | "not_configured" | "available";
    billing: "separate_api";
    model: string;
    message: string;
  };
};
export type TakeoffPreparationAssistance = {
  status: "available" | "unavailable" | "failed";
  message: string;
  capabilities: TakeoffPreparationAssistanceCapabilities;
  document_roles?: { id: string; rows: import("./brief-document-roles").BriefRoleProposal[] };
  proposals: TakeoffPreparationProposal[];
  questions: TakeoffPreparationQuestionProposal[];
  provenance: {
    tenant_id: string;
    project_id: string;
    revision: number | null;
    source_fingerprint: string;
    preparation_fingerprint: string;
    generated_at: string;
    provider: TakeoffPreparationWritingProvider | null;
    model: string | null;
    prompt_version: string;
    token_count: number | null;
  };
  decisions: {
    status: "available" | "partial" | "unavailable" | "failed";
    message: string;
    document_classifications: Array<{
      document_id: string;
      document_kind: z.infer<typeof intakeAiDocumentKindSchema> | null;
      status: "proposed" | "to_review";
    }>;
    ordered_question_ids: string[];
    next_action: "scope" | "sources" | "conventions" | "recap" | null;
    request_fingerprint: string | null;
    model: string | null;
    usage: { input_tokens: number; output_tokens: number; total_tokens: number } | null;
  };
};

/** An explicit user acceptance adds draft content; it never confirms or replaces it. */
export function applyTakeoffPreparationProposal(
  preparation: TakeoffPreparation,
  proposal: TakeoffPreparationProposal,
): TakeoffPreparation {
  const fromInstruction = proposal.origin === "instruction" && proposal.field === "scope.exclusions";
  if ((!fromInstruction && !proposal.source_document_ids.length) || proposal.source_document_ids.some((id) =>
    !preparation.sources.some((source) => source.document_id === id))) return preparation;
  const values = [...new Set(proposal.values.map((value) => value.trim()).filter(Boolean))];
  if (!values.length) return preparation;
  if (proposal.field === "objective") {
    if (preparation.objective || preparation.objective_confirmed) return preparation;
    const parsed = takeoffObjectiveSchema.safeParse(values.length === 1 ? values[0] : values);
    return parsed.success ? changeTakeoffObjective(preparation, parsed.data) : preparation;
  }
  if (proposal.field === "conventions.unit") {
    if (preparation.conventions.confirmed || preparation.conventions.unit_mode === "per_item" || preparation.conventions.unit) return preparation;
    return takeoffPreparationSchema.parse({ ...preparation, conventions: { ...preparation.conventions, unit: values[0] } });
  }
  if (preparation.scope.confirmed) return preparation;
  const key = proposal.field.slice("scope.".length) as Exclude<keyof TakeoffPreparation["scope"], "confirmed" | "plan_areas" | "instruction">;
  const existing = preparation.scope[key] ?? [];
  const additions = values.filter((value) => !existing.some((entry) => entry.toLocaleLowerCase("fr-FR") === value.toLocaleLowerCase("fr-FR")));
  if (additions.length === 0) return preparation;
  const scope = takeoffPreparationSchema.shape.scope.safeParse({ ...preparation.scope, [key]: [...existing, ...additions] });
  return scope.success ? { ...preparation, scope: scope.data } : preparation;
}

/**
 * A reservation records one piece. A question that cites several records one no reading of plans receives when it cites
 * one (a DPGF, an annex), so that the reading rule withholds it (M653-02, `planReadingReservations`); its first otherwise.
 */
export function createTakeoffPreparationQuestion(
  preparation: TakeoffPreparation,
  proposal: TakeoffPreparationQuestionProposal,
): TakeoffPreparation {
  const cited = proposal.source_document_ids.map((id) => preparation.sources.find((source) => source.document_id === id));
  if (preparation.unknowns.some((unknown) => unknown.id === proposal.id || unknown.question === proposal.question) ||
      cited.some((source) => !source)) return preparation;
  const recorded = cited.find((source) => planReadingRole(source!.kind) === null) ?? cited[0];
  return takeoffPreparationSchema.parse({ ...preparation, unknowns: [...preparation.unknowns, {
    id: proposal.id, question: proposal.question, impact: "reservation", status: "open",
    answer: null, responsible: null, source_document_id: recorded?.document_id ?? null, page: null,
  }] });
}

export function attachTakeoffPreparationAssistanceProvenance(
  preparation: TakeoffPreparation,
  assistance: TakeoffPreparationAssistance,
  acceptedProposalId: string,
): TakeoffPreparation {
  const proposal = [...assistance.proposals, ...assistance.questions].find((candidate) => candidate.id === acceptedProposalId);
  if (!proposal && assistance.document_roles?.id !== acceptedProposalId) return preparation;
  const current = preparation.assistance;
  const sameRequest = current?.provenance.preparation_fingerprint === assistance.provenance.preparation_fingerprint;
  const ids = [...new Set([...(sameRequest ? current.accepted_proposal_ids : []), acceptedProposalId])].slice(0, 200);
  return takeoffPreparationSchema.parse({ ...preparation, assistance: {
    provenance: { ...assistance.provenance,
      decisions_request_fingerprint: assistance.decisions.request_fingerprint,
      decisions_model: assistance.decisions.model,
    }, accepted_proposal_ids: ids,
  } });
}

/** Stable advice changes presentation only; every question remains in the result. */
export function orderTakeoffPreparationQuestions<T extends { id: string }>(
  questions: T[],
  orderedIds: string[],
): T[] {
  const ranks = new Map(orderedIds.map((id, index) => [id, index]));
  return questions.map((question, index) => ({ question, index }))
    .sort((left, right) => (ranks.get(left.question.id) ?? Number.MAX_SAFE_INTEGER) -
      (ranks.get(right.question.id) ?? Number.MAX_SAFE_INTEGER) || left.index - right.index)
    .map(({ question }) => question);
}
