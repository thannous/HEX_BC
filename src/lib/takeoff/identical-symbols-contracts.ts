import { z } from "zod";

import { SYMBOL_DOUBTS } from "./bench/count-pins/symbol-doubts";
import { SYMBOL_SEARCH_LIMITS } from "./count-marks-symbol-contracts";

/**
 * « Symboles identiques » (POST /api/affaires/{projectId}/takeoff/count-marks/identical-symbols): the symbol under a tap
 * on the plan shown, or framed by a box, and its identical copies on the same page. A viewing aid: it writes nothing,
 * counts nothing, places no mark. The plan is named as the client holds it (the reading and the copy whose attested bytes
 * it shows); the server finds its bytes itself, within the member's tenant and the affaire. Boxes and points are
 * normalised on the visible page, from its top left corner.
 */

export const IDENTICAL_SYMBOLS_LIMITS = {
  /** Copies answered at most; beyond, the answer is `limited`. */
  occurrences: SYMBOL_SEARCH_LIMITS.pageHits,
  /** The whole answer, plan read and page drawn included. */
  elapsedMs: 15_000,
  /** The largest tolerance around a tap, as a share of the page's width. */
  tolerance: 0.05,
  /** The largest framed box, as a share of the page's sides (as the search by example). */
  box: 0.35,
} as const;

const unit = z.number().finite().min(0).max(1);
const uuid = z.uuid();
export const identicalSymbolsBoxSchema = z.strictObject({ x0: unit, y0: unit, x1: unit, y1: unit });

export const identicalSymbolsRequestSchema = z.strictObject({
  jobId: uuid.describe("La lecture du plan affiché."),
  planFileId: uuid.describe("La copie du plan affichée, scellée par cette lecture."),
  page: z.number().int().min(1).max(100_000).describe("Page originale affichée (à partir de 1)."),
  tab: z.uuid().optional()
    .describe("L’onglet qui demande : un nouvel appui du même membre sur la même page dans cet onglet remplace le précédent."),
  at: z.strictObject({
    x: unit,
    y: unit,
    tolerance: z.number().finite().positive().max(IDENTICAL_SYMBOLS_LIMITS.tolerance)
      .describe("Rayon autour du point, en part de la largeur de la page (une douzaine de pixels au zoom affiché)."),
  }).optional().describe("Le point touché."),
  box: identicalSymbolsBoxSchema.refine(({ x0, y0, x1, y1 }) => x1 - x0 >= 0.0005 && y1 - y0 >= 0.0005
    && x1 - x0 <= IDENTICAL_SYMBOLS_LIMITS.box && y1 - y0 <= IDENTICAL_SYMBOLS_LIMITS.box)
    .optional().describe("Le rectangle tracé autour du symbole, quand le point ne suffit pas."),
}).refine(({ at, box }) => (at === undefined) !== (box === undefined), "Un point ou un rectangle, pas les deux.");
export type IdenticalSymbolsRequest = z.infer<typeof identicalSymbolsRequestSchema>;

export const IDENTICAL_SYMBOLS_STATUSES = [
  /** Every copy of a vector symbol on the page. */
  "vector",
  /** Every copy found by the raster matcher. With no example and no copy: the page is a scan, frame the symbol. */
  "raster",
  /** The matcher stopped at a limit: the copies answered are only some of them. */
  "limited",
  /** Nothing usable under the point or in the box (a wall, a text, the paper). */
  "no_symbol",
  /** The page cannot be read within the limits. */
  "unreadable",
  /** The server computes too many searches at once: try again in a moment. */
  "busy",
] as const;
export const identicalSymbolsStatusSchema = z.enum(IDENTICAL_SYMBOLS_STATUSES);
export type IdenticalSymbolsStatus = z.infer<typeof identicalSymbolsStatusSchema>;

export const identicalSymbolOccurrenceSchema = z.strictObject({
  box: identicalSymbolsBoxSchema,
  legend: z.boolean().describe("La copie est dans une légende ou un détail type : montrée, jamais comptée."),
  doubts: z.array(z.enum(SYMBOL_DOUBTS)).min(1).max(SYMBOL_DOUBTS.length).optional()
    .describe("Copie à vérifier en raison de la couleur, de la taille, du remplissage, du texte, de hachures ou de traits fragmentés. Présentée à part, jamais comptée."),
});
export type IdenticalSymbolOccurrence = z.infer<typeof identicalSymbolOccurrenceSchema>;

export const identicalSymbolsResponseSchema = z.strictObject({
  status: identicalSymbolsStatusSchema,
  example: identicalSymbolsBoxSchema.nullable().describe("Le symbole touché ou encadré, tel que la recherche l’a lu."),
  occurrences: z.array(identicalSymbolOccurrenceSchema).max(IDENTICAL_SYMBOLS_LIMITS.occurrences)
    .describe("Le symbole lui-même d’abord, puis ses copies dans l’ordre de lecture (rangées de haut en bas, de gauche à droite), puis les copies douteuses, les plus probables d’abord (40 au plus)."),
  setAside: z.number().int().nonnegative().optional()
    .describe("Copies de même contour écartées : leur texte intérieur diffère de celui du symbole."),
  unpresented: z.number().int().nonnegative().optional()
    .describe("Copies douteuses au-delà des 40 montrées, les moins probables : annoncées, jamais montrées."),
  elapsedMs: z.number().int().nonnegative(),
});
export type IdenticalSymbolsResponse = z.infer<typeof identicalSymbolsResponseSchema>;

/** A search stopped at a limit before it found the symbol: neither example nor copy. */
export const limitedIdenticalSymbols = () =>
  ({ status: "limited" as const, example: null, occurrences: [] as IdenticalSymbolOccurrence[] });
