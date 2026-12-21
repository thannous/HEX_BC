import { z } from "zod";

import { AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS, AFFAIRE_INTAKE_MISSING_PIECE_KIND_BY_CODE } from "./intake";

export const documentReasons = {
  answered: "Réponse retenue",
  absent: "Document inexistant",
  not_supplied: "Document non fourni",
  waiting: "Attendre le document",
  found: "Document retrouvé",
  pending: "À vérifier",
} as const;

export const documentChoiceSchema = z.discriminatedUnion("reason", [
  z.object({ reason: z.enum(["absent", "not_supplied", "waiting", "pending"]) }).strict(),
  z.object({ reason: z.literal("answered"), answer: z.string().trim().min(1).max(320) }).strict(),
  z.object({ reason: z.literal("found"), documentId: z.string().uuid() }).strict(),
]);
export const documentChoicesSchema = z.array(documentChoiceSchema).min(1).max(2);
export type DocumentChoice = z.infer<typeof documentChoiceSchema>;
export type DocumentReason = DocumentChoice["reason"];

// One intake gap covers both schedules. Preserve both answers in BPU / DQE order.
const PRICE_SCHEDULES = ["BPU", "DQE"];
export function documentSlots(code: string | null) {
  return code === "missing_bpu_dqe" ? PRICE_SCHEDULES : ["Document"];
}

export function documentStatus(choices: DocumentChoice[]) {
  if (choices.some(choice => choice.reason === "waiting")) return "clarify_with_client";
  if (choices.some(choice => choice.reason === "pending")) return "open";
  return choices.every(choice => choice.reason === "found" || choice.reason === "answered") ? "validated" : "rejected";
}

/** A shared answer covers only outstanding pieces. An earlier explicit choice survives, including after reopening. */
export function outstandingChoices(code: string | null, retained: DocumentChoice[] | undefined, change: DocumentChoice) {
  const slots = documentSlots(code);
  const hasOpen = retained?.some(choice => choice.reason === "pending" || choice.reason === "waiting");
  return slots.map((_, index) => {
    const earlier = retained?.[index];
    return hasOpen && earlier && earlier.reason !== "pending" && earlier.reason !== "waiting" ? earlier : change;
  });
}

const decisionSchema = z.object({
  choices: documentChoicesSchema,
  files: z.record(z.string().uuid(), z.string()),
  comment: z.string().nullable(),
  decidedAt: z.string(),
  decidedBy: z.string().uuid(),
});
export type RegisterDocumentDecision = z.infer<typeof decisionSchema>;

export function readDocumentDecision(metadata: Record<string, unknown>) {
  const result = decisionSchema.safeParse(metadata.documentDecision);
  return result.success ? result.data : null;
}

// The decision the entry's status still reflects. A decision the status no longer matches is history only.
export function currentDocumentDecision(metadata: Record<string, unknown>, status: unknown) {
  const decision = readDocumentDecision(metadata);
  return decision && documentStatus(decision.choices) === status ? decision : null;
}

// A reopened pair is a draft. It must not be used by the submission gate until confirmed.
export function previousSchedules(metadata: Record<string, unknown>) {
  const prior = decisionSchema.safeParse(metadata.previousSchedules);
  return prior.success && prior.data.choices.length === 2 ? prior.data : null;
}

export function nonSuppliedLabels(code: string | null, text: string, decision: RegisterDocumentDecision) {
  const kind = code && Object.hasOwn(AFFAIRE_INTAKE_MISSING_PIECE_KIND_BY_CODE, code)
    ? AFFAIRE_INTAKE_MISSING_PIECE_KIND_BY_CODE[code] : null;
  const labels = code === "missing_bpu_dqe" ? PRICE_SCHEDULES : [kind ? AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS[kind] : text];
  return labels.filter((_, index) => decision.choices[index]?.reason === "not_supplied");
}

export function documentSummary(decision: RegisterDocumentDecision) {
  const [first, second] = decision.choices;
  if (first.reason === "answered" && second?.reason === "answered" && first.answer === second.answer) {
    return "BPU et DQE · " + first.answer;
  }
  return decision.choices.map((choice, index) => {
    const label = choice.reason === "answered" ? choice.answer : choice.reason === "waiting" ? "En attente client" : documentReasons[choice.reason];
    const file = choice.reason === "found" ? decision.files[choice.documentId] : null;
    return [decision.choices.length > 1 ? PRICE_SCHEDULES[index] : null, label, file].filter(Boolean).join(" · ");
  }).join(" / ");
}
