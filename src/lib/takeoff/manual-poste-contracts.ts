import { z } from "zod";

import { isTakeoffCountUnit, toUnitToken } from "./units";

/**
 * « Nouveau poste » from the plan: the member adds to the affaire's list an article no poste names and counts it on the
 * plan of the analysis being reviewed (public.create_takeoff_manual_poste). Its quantity is its count marks' for a unit
 * that counts pieces, or its tracés' retained on the plan for a metric length or m² (« Tracer puis choisir »); the server
 * reads the list itself (the member names no revision: an addition never changes another poste), and the same intention
 * key replays the same poste.
 */

/** The counted units a poste pointed on the plan may take, each one the database counts (private.takeoff_count_unit_counts). */
export const MANUAL_POSTE_UNITS = ["u", "pce", "ens", "lot"] as const;
export type ManualPosteUnit = (typeof MANUAL_POSTE_UNITS)[number];

/**
 * The units a poste added on the plan is measured in by its tracés: the hand measures' (plan-traces/hand-measures.ts
 * HAND_UNITS), as normalised tokens; the database's private.takeoff_hand_measure_unit holds the same list.
 */
export const MANUAL_POSTE_MEASURED_UNIT_TOKENS = ["m", "ml", "cm", "mm", "km", "m2"] as const;

/** Whether a poste added on the plan in this unit is measured by its tracés (a metric length or m²). */
export function isManualPosteMeasuredUnit(unit: string | null | undefined) {
  return typeof unit === "string" && (MANUAL_POSTE_MEASURED_UNIT_TOKENS as readonly string[]).includes(toUnitToken(unit));
}

export function posteMeasure(unit: string | null | undefined) {
  if (isTakeoffCountUnit(unit)) return "u";
  if (!unit || !isManualPosteMeasuredUnit(unit)) return null;
  return toUnitToken(unit) === "m2" ? "m²" : "m";
}

const qualifier = z.string().trim().min(1).max(120).optional();

export const MANUAL_POSTE_LABEL_MAX = 300;

/**
 * The reason a manual answer carries (its only one): how a screen tells a poste added on the plan, or used there from the
 * list, from a reading.
 */
export const MANUAL_POSTE_REASON = "MANUAL_POSTE";

export const manualPosteRequestSchema = z.object({
  intent_key: z.string().uuid(),
  /** The analysis (the job) whose plan the poste is counted on. */
  job_id: z.string().uuid(),
  label: z.string().trim().min(1, "Désignation obligatoire.")
    .max(MANUAL_POSTE_LABEL_MAX, `Désignation : ${MANUAL_POSTE_LABEL_MAX} caractères au plus.`),
  /** A unit that counts pieces (u, pce, ens, lot…), its quantity its marks'; or a metric length or m², its tracés'. */
  unit: z.string().trim().min(1).max(16).refine((unit) => isTakeoffCountUnit(unit) || isManualPosteMeasuredUnit(unit),
    "Choisissez une unité comptée à la pièce, ou mesurée en mètres ou en m²."),
  measurement_basis: z.string().trim().max(300).nullable().optional().transform((value) => value ? value : null),
  qualifiers: z.object({ network: qualifier, material: qualifier, diameter: qualifier }).strict().default({}),
  /** A poste of the list whose section the new one joins; absent or null for « Postes ajoutés ». */
  section_of_item_id: z.string().uuid().nullable().optional(),
}).strict();

/** Whether the analysis of the plan shown takes a poste pointed on it (« Créer et pointer »), for the member. */
export const manualPosteAllowedQuerySchema = z.object({ analyse: z.string().uuid() }).strict();
export const manualPosteAllowedSchema = z.object({ allowed: z.boolean() }).strict();

export type ManualPosteRequest = z.infer<typeof manualPosteRequestSchema>;

/** « Utiliser » takes the identity and revision the operator saw. The saved item supplies its own unit and label. */
export const usePosteOnPlanSchema = z.object({
  job_id: z.string().uuid(),
  expected_revision: z.number().int().positive(),
}).strict();
export type UsePosteOnPlan = z.infer<typeof usePosteOnPlanSchema>;

export const manualPosteResultSchema = z.object({
  item_id: z.string().uuid(),
  answer_id: z.string().uuid(),
  list_revision: z.number().int().min(1),
  replayed: z.boolean(),
}).strict();

export type ManualPosteResult = z.infer<typeof manualPosteResultSchema>;

/** The command's refusals, by their own code, in the member's words. */
export const MANUAL_POSTE_REFUSALS = {
  TAKEOFF_MANUAL_POSTE_FORBIDDEN: "Seuls un administrateur de l’entreprise ou l’ingénieur propriétaire de l’affaire ajoutent un poste.",
  TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND: "Cette analyse n’est plus disponible sur ce plan : rechargez la page.",
  TAKEOFF_MANUAL_POSTE_NOT_PUBLISHED: "L’analyse de ce plan n’a pas encore publié ses postes : attendez sa fin pour en ajouter un.",
  TAKEOFF_MANUAL_POSTE_PLAN_SENT: "Ce plan est déjà envoyé au devis : un nouveau poste ne s’y ajoute plus.",
  TAKEOFF_MANUAL_POSTE_IN_FLIGHT: "L’analyse de ce poste est en cours sur ce plan. Attendez la fin de la lecture.",
  TAKEOFF_MANUAL_POSTE_SUPERSEDED: "Une lecture plus récente de ce plan existe : ajoutez le poste depuis la dernière analyse du plan.",
  TAKEOFF_MANUAL_POSTE_UNIT: "Un poste ajouté sur le plan se compte à la pièce ou se mesure en mètres ou en m² : choisissez une de ces unités.",
  TAKEOFF_MANUAL_POSTE_INVALID: "Ce poste n’a pas pu être ajouté : vérifiez sa désignation et réessayez.",
  TAKEOFF_ITEM_LIST_STALE: "La liste des postes a changé pendant l’ajout : réessayez.",
  TAKEOFF_ITEM_LIST_INTENT_CONFLICT: "Cet ajout a déjà été enregistré avec un autre contenu : rouvrez le formulaire.",
  TAKEOFF_MANUAL_POSTE_SECTION_GONE: "La section choisie n’est plus dans la liste : choisissez-en une autre.",
  TAKEOFF_MANUAL_POSTE_NO_LIST: "L’affaire n’a pas encore de liste de postes enregistrée.",
} as const;

export type ManualPosteRefusal = keyof typeof MANUAL_POSTE_REFUSALS;

/**
 * « Supprimer ce poste »: a poste added by hand leaves the list with its tracés and its marks, when no quantity is retained
 * and nothing was sent (public.remove_takeoff_manual_poste). The preview says what goes with it, or why it stays; the
 * command names the list's revision and the counts the member confirmed, and replays by its intention key.
 */
export const manualPosteRemovalPreviewSchema = z.object({
  item_id: z.string().uuid(),
  label: z.string().nullable(),
  list_revision: z.number().int().min(0).nullable(),
  traces: z.number().int().min(0),
  marks: z.number().int().min(0),
  /** The refusal's code, null when the poste may be removed. */
  refusal: z.string().nullable(),
  /** The refusal in the member's words. */
  reason: z.string().nullable(),
}).strict();
export type ManualPosteRemovalPreview = z.infer<typeof manualPosteRemovalPreviewSchema>;

export const manualPosteRemovalRequestSchema = z.object({
  intent_key: z.string().uuid(),
  expected_revision: z.number().int().min(1),
  traces: z.number().int().min(0),
  marks: z.number().int().min(0),
}).strict();
export type ManualPosteRemovalRequest = z.infer<typeof manualPosteRemovalRequestSchema>;

export const manualPosteRemovalResultSchema = z.object({
  item_id: z.string().uuid(),
  list_revision: z.number().int().min(1),
  traces: z.number().int().min(0),
  marks: z.number().int().min(0),
  replayed: z.boolean(),
}).strict();
export type ManualPosteRemovalResult = z.infer<typeof manualPosteRemovalResultSchema>;

/** The removal's refusals, by their own code, in the member's words. */
export const MANUAL_POSTE_REMOVAL_REFUSALS = {
  TAKEOFF_ITEM_LIST_FORBIDDEN: "Seuls un administrateur de l’entreprise ou l’ingénieur propriétaire de l’affaire suppriment un poste.",
  TAKEOFF_POSTE_REMOVAL_NOT_FOUND: "Ce poste n’est plus dans la liste : rechargez la page.",
  TAKEOFF_POSTE_REMOVAL_NOT_MANUAL: "Seul un poste ajouté à la main se supprime : un poste venu du DPGF, d’un gabarit, du dossier ou de la lecture reste dans la liste.",
  TAKEOFF_POSTE_REMOVAL_RETAINED: "Retirez d’abord la quantité retenue.",
  TAKEOFF_POSTE_REMOVAL_SENT: "Ce poste a été envoyé au devis : il ne se supprime plus.",
  TAKEOFF_ITEM_LIST_STALE: "La liste des postes a changé : rouvrez la suppression.",
  TAKEOFF_POSTE_REMOVAL_CHANGED: "Les tracés ou les repères du poste ont changé : vérifiez de nouveau ce qui sera retiré.",
  TAKEOFF_ITEM_LIST_INTENT_CONFLICT: "Cette suppression a déjà été enregistrée avec un autre contenu : rouvrez-la.",
  TAKEOFF_POSTE_REMOVAL_INVALID: "Ce poste n’a pas pu être supprimé : réessayez.",
} as const;
export type ManualPosteRemovalRefusal = keyof typeof MANUAL_POSTE_REMOVAL_REFUSALS;

/** What the removal takes with it, in one sentence (« 2 tracés et 3 repères seront retirés. »), or null for nothing. */
export function manualPosteRemovalSummary(traces: number, marks: number): string | null {
  const parts = [[traces, "tracé"], [marks, "repère"]].filter(([count]) => Number(count) > 0)
    .map(([count, noun]) => `${count} ${noun}${Number(count) > 1 ? "s" : ""}`);
  if (parts.length === 0) return null;
  const plural = parts.length > 1 || traces + marks > 1;
  return `${parts.join(" et ")} ${plural ? "seront retirés" : "sera retiré"}.`;
}
