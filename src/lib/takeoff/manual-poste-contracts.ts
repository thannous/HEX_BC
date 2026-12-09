import { z } from "zod";

import { isTakeoffCountUnit } from "./units";

/**
 * « Nouveau poste » from the plan: the member adds to the affaire's list an article no poste names and counts it on the
 * plan of the analysis being reviewed (public.create_takeoff_manual_poste). Its quantity is its count marks', so its unit
 * is one that counts pieces; the server reads the list itself (the member names no revision: an addition never changes
 * another poste), and the same intention key replays the same poste.
 */

/** The counted units a poste pointed on the plan may take, each one the database counts (private.takeoff_count_unit_counts). */
export const MANUAL_POSTE_UNITS = ["u", "pce", "ens", "lot"] as const;
export type ManualPosteUnit = (typeof MANUAL_POSTE_UNITS)[number];

const qualifier = z.string().trim().min(1).max(120).optional();

export const MANUAL_POSTE_LABEL_MAX = 300;

/** The reason a manual answer carries (its only one): how a screen tells a poste added on the plan from a reading. */
export const MANUAL_POSTE_REASON = "MANUAL_POSTE";

export const manualPosteRequestSchema = z.object({
  intent_key: z.string().uuid(),
  /** The analysis (the job) whose plan the poste is counted on. */
  job_id: z.string().uuid(),
  label: z.string().trim().min(1, "Désignation obligatoire.")
    .max(MANUAL_POSTE_LABEL_MAX, `Désignation : ${MANUAL_POSTE_LABEL_MAX} caractères au plus.`),
  /** A unit that counts pieces (u, pce, ens, lot…): its quantity is its marks'. */
  unit: z.string().trim().min(1).max(16).refine(isTakeoffCountUnit, "Choisissez une unité comptée à la pièce."),
  measurement_basis: z.string().trim().max(300).nullable().optional().transform((value) => value ? value : null),
  qualifiers: z.object({ network: qualifier, material: qualifier, diameter: qualifier }).strict().default({}),
  /** A poste of the list whose section the new one joins; absent or null for « Postes ajoutés ». */
  section_of_item_id: z.string().uuid().nullable().optional(),
}).strict();

/** Whether the analysis of the plan shown takes a poste pointed on it (« Créer et pointer »), for the member. */
export const manualPosteAllowedQuerySchema = z.object({ analyse: z.string().uuid() }).strict();
export const manualPosteAllowedSchema = z.object({ allowed: z.boolean() }).strict();

export type ManualPosteRequest = z.infer<typeof manualPosteRequestSchema>;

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
  TAKEOFF_MANUAL_POSTE_SUPERSEDED: "Une lecture plus récente de ce plan existe : ajoutez le poste depuis la dernière analyse du plan.",
  TAKEOFF_MANUAL_POSTE_UNIT: "Un poste pointé sur le plan se compte à la pièce : choisissez une unité comptée.",
  TAKEOFF_MANUAL_POSTE_INVALID: "Ce poste n’a pas pu être ajouté : vérifiez sa désignation et réessayez.",
  TAKEOFF_ITEM_LIST_STALE: "La liste des postes a changé pendant l’ajout : réessayez.",
  TAKEOFF_ITEM_LIST_INTENT_CONFLICT: "Cet ajout a déjà été enregistré avec un autre contenu : rouvrez le formulaire.",
  TAKEOFF_MANUAL_POSTE_SECTION_GONE: "La section choisie n’est plus dans la liste : choisissez-en une autre.",
  TAKEOFF_MANUAL_POSTE_NO_LIST: "L’affaire n’a pas encore de liste de postes enregistrée.",
} as const;

export type ManualPosteRefusal = keyof typeof MANUAL_POSTE_REFUSALS;
