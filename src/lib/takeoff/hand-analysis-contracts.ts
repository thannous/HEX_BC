import { z } from "zod";

/**
 * « Mesurer ce plan à la main »: a plan of the dossier opened for measuring without any automatic reading (the database's
 * public.open_takeoff_hand_analysis). The contracts of its route, its words and its refusals, shared by the server, the
 * screen and their tests.
 */

/** The reason every answer of a hand analysis carries (takeoff_item_answers.reason_code). */
export const HAND_ANALYSIS_REASON = "HAND_MEASURE";
/** The job provider of a hand analysis (takeoff_jobs.execution_provider) and its request's intent. */
export const HAND_ANALYSIS_PROVIDER = "hand";
export const HAND_ANALYSIS_INTENT = "hand_measure";

export const HAND_ANALYSIS_ACTION = "Mesurer ce plan à la main";
export const HAND_ANALYSIS_NAME = "Mesure à la main";
/** What a poste of a hand analysis is until the member measures it: never a reading that found nothing. */
export const HAND_ANALYSIS_ITEM_STATE = "À mesurer à la main";
export const HAND_ANALYSIS_ITEM_NOTE = "Ce plan est ouvert à la mesure à la main, sans lecture automatique : "
  + "les repères, les tracés et les surfaces que vous posez donnent la quantité du poste.";
/** The sentence of the confirmation that says what opening a plan by hand is not. */
export const HAND_ANALYSIS_NO_READING = "Aucune lecture automatique, aucun coût.";

/** The pages named in the confirmation: those the confirmed preparation retains, else the whole plan. */
export function describeHandAnalysisPages(pages: readonly number[] | null, pageCount: number | null) {
  if (pages?.length) {
    return pages.length === 1 ? `sa page ${pages[0]}` : `ses pages ${pages.slice(0, -1).join(", ")} et ${pages.at(-1)}`;
  }
  return pageCount === null ? "toutes ses pages" : pageCount === 1 ? "sa page unique" : `ses ${pageCount} pages`;
}

export const handAnalysisRequestSchema = z.object({
  intent_key: z.string().uuid(),
  plan_file_id: z.string().uuid(),
  /** The pages the confirmation named: the retained ones in ascending order, or null for the whole plan. */
  pages: z.array(z.number().int().min(1).max(2000)).min(1).max(2000).nullable(),
}).strict();
export type HandAnalysisRequest = z.infer<typeof handAnalysisRequestSchema>;

export const handAnalysisResultSchema = z.object({
  job_id: z.string().uuid(),
  /** The plan's identity in the table of postes and the detail of a poste (its dossier piece, or the copy itself). */
  plan_key: z.string().uuid(),
  answer_count: z.number().int().min(0),
  replayed: z.boolean(),
}).strict();
export type HandAnalysisResult = z.infer<typeof handAnalysisResultSchema>;

export const handAnalysisPlanSchema = z.object({
  plan_file_id: z.string().uuid(),
  plan_key: z.string().uuid().nullable(),
  name: z.string(),
  page_count: z.number().int().positive().nullable(),
  pages: z.array(z.number().int().positive()).nullable(),
  /** open: may be opened now; analysed: already has an analysis (job_id), measured there; unavailable: why (reason). */
  state: z.enum(["open", "analysed", "unavailable"]),
  job_id: z.string().uuid().nullable(),
  reason: z.string().nullable(),
}).strict();
export type HandAnalysisPlan = z.infer<typeof handAnalysisPlanSchema>;

export const handAnalysisPlansSchema = z.object({
  /** Whether this member is offered the hand analysis at all: the company's flag on, and the affaire's operator. */
  offered: z.boolean(),
  plans: z.array(handAnalysisPlanSchema),
}).strict();
export type HandAnalysisPlans = z.infer<typeof handAnalysisPlansSchema>;

/** The command's refusals, each by its own code, in the member's words. */
export const HAND_ANALYSIS_REFUSALS = {
  TAKEOFF_HAND_ANALYSIS_DISABLED: "La mesure à la main d’un plan sans lecture n’est pas activée pour votre entreprise.",
  TAKEOFF_HAND_ANALYSIS_FORBIDDEN: "Seuls un administrateur de l’entreprise ou l’ingénieur propriétaire de l’affaire ouvrent un plan à la mesure à la main.",
  TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND: "Ce plan n’est plus dans le dossier de l’affaire : rechargez la page.",
  TAKEOFF_HAND_ANALYSIS_PLAN_REPLACED: "Ce plan a été remplacé dans le dossier : rechargez la page pour mesurer sa version actuelle.",
  TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED: "Ce plan a déjà une analyse : mesurez-y vos postes, sans en ouvrir une seconde.",
  TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED: "Ce plan n’est pas confirmé tel quel dans « Paramètres du métré » : confirmez-le pour le mesurer à la main.",
  TAKEOFF_HAND_ANALYSIS_NO_LIST: "L’affaire n’a pas encore de liste de postes : enregistrez-la avant de mesurer un plan à la main.",
  TAKEOFF_HAND_ANALYSIS_READING_RUNNING: "Une lecture automatique est en cours sur cette affaire : attendez sa fin pour ouvrir un plan à la mesure à la main.",
  TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED: "Le fichier de ce plan ou sa préparation a changé pendant l’ouverture : rechargez la page puis recommencez.",
  TAKEOFF_HAND_ANALYSIS_LIST_CHANGED: "La liste des postes a changé pendant l’ouverture : recommencez.",
  TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED: "Les pages retenues pour ce plan ont changé : rechargez la page, vérifiez-les puis recommencez.",
  TAKEOFF_HAND_ANALYSIS_UNREADABLE: "Le fichier de ce plan ne s’ouvre pas (PDF illisible, protégé ou absent du stockage) : il ne peut pas être mesuré à la main.",
  TAKEOFF_HAND_ANALYSIS_TOO_LONG: "Ce plan dépasse 2 000 pages : retenez ses pages utiles dans « Préparer le métré » avant de l’ouvrir.",
  TAKEOFF_HAND_ANALYSIS_INTENT_REUSED: "Cette demande a déjà servi pour une autre ouverture : rechargez la page puis recommencez.",
  TAKEOFF_HAND_ANALYSIS_INVALID: "Ce plan n’a pas pu être ouvert à la mesure à la main : rechargez la page puis recommencez.",
} as const;
export type HandAnalysisRefusal = keyof typeof HAND_ANALYSIS_REFUSALS;
