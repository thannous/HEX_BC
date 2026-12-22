import { z } from "zod";

export const SYMBOL_SEARCH_LIMITS = { pages: 12, plans: 12, pageHits: 200, elapsedMs: 45_000 } as const;

const unit = z.number().finite().min(0).max(1);
const page = z.number().int().min(1).max(100_000);
const uuid = z.uuid();
export const symbolAreaSchema = z.strictObject({
  answerId: uuid,
  page,
  box: z.strictObject({ x0: unit, y0: unit, x1: unit, y1: unit })
    .refine(({ x0, y0, x1, y1 }) => x1 - x0 >= 0.0005 && y1 - y0 >= 0.0005),
});
export type SymbolArea = z.infer<typeof symbolAreaSchema>;

const symbolExampleSchema = symbolAreaSchema.safeExtend({
  isEquipment: z.literal(true).optional().describe("L’exemple est un équipement à compter sur sa feuille retenue."),
});
export type SymbolExample = z.infer<typeof symbolExampleSchema>;

const symbolReferenceSchema = z.strictObject({
  planKey: uuid,
  jobId: uuid,
  fileId: uuid.optional(),
  planName: z.string(),
  revision: z.string().nullable(),
  itemLabel: z.string(),
  inLegend: z.boolean(),
});

const symbolProofTargetSchema = z.strictObject({ planName: z.string(), revision: z.string().nullable() });
export const symbolSearchProofTargetsSchema = z.array(symbolProofTargetSchema.extend({ answerId: uuid })).max(SYMBOL_SEARCH_LIMITS.plans);

export const symbolProofSchema = z.strictObject({
  example: symbolExampleSchema,
  reference: symbolReferenceSchema.optional(),
  target: symbolProofTargetSchema.optional(),
});
export type SymbolProof = z.infer<typeof symbolProofSchema>;

export const symbolSearchQuerySchema = z.strictObject({ poste: uuid });
export const symbolSearchRequestSchema = z.strictObject({
  itemId: uuid,
  intentKey: uuid,
  example: symbolExampleSchema.refine(({ box }) => box.x1 - box.x0 <= 0.35 && box.y1 - box.y0 <= 0.35),
  exclusions: z.array(symbolAreaSchema).max(24),
});
export type SymbolSearchRequest = z.infer<typeof symbolSearchRequestSchema>;

export const symbolSearchPageStatusSchema = z.enum([
  "vector", "raster", "limited", "unreadable", "not_read", "limit", "revision", "revision_unresolved", "sent", "duplicate", "outside",
]);
export type SymbolSearchPageStatus = z.infer<typeof symbolSearchPageStatusSchema>;

export const symbolSearchReportSchema = z.strictObject({
  scopeKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  scopeStamp: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  proofTargets: symbolSearchProofTargetsSchema.optional(),
  example: symbolExampleSchema,
  reference: symbolReferenceSchema.optional(),
  exclusions: z.array(symbolAreaSchema),
  elapsedMs: z.number().int().nonnegative(),
  plans: z.array(z.strictObject({
    answerId: uuid,
    planKey: uuid,
    fileId: uuid,
    jobId: uuid,
    generation: z.string().nullable(),
    planName: z.string(),
    revision: z.string().nullable(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    pages: z.array(z.strictObject({
      page,
      status: symbolSearchPageStatusSchema,
      matches: z.number().int().nonnegative(),
      doubtful: z.number().int().nonnegative().optional()
        .describe("Parmi les repères proposés, les copies douteuses : autre plume, autre taille, rempli, texte ou partie manquante à vérifier."),
      unpresented: z.number().int().nonnegative().optional()
        .describe("Copies douteuses au-delà des 40 proposées, les moins probables : annoncées, jamais proposées."),
      setAside: z.number().int().nonnegative().optional()
        .describe("Copies de même contour écartées, leur texte intérieur différant de celui de l’exemple."),
    })),
    omitted: z.number().int().nonnegative().optional(),
  })),
  unreadPlans: z.array(z.strictObject({
    fileId: z.string(),
    planName: z.string(),
    revision: z.string().nullable(),
    pages: z.array(page).nullable(),
    omitted: z.number().int().nonnegative().optional(),
  })).optional(),
  omittedPlans: z.number().int().nonnegative(),
});
export type SymbolSearchReport = z.infer<typeof symbolSearchReportSchema>;

export const symbolSearchResultSchema = z.strictObject({
  report: symbolSearchReportSchema,
  added: z.number().int().nonnegative(),
  answerIds: z.array(uuid),
});
export type SymbolSearchResult = z.infer<typeof symbolSearchResultSchema>;

export const symbolSearchResponseSchema = symbolSearchResultSchema.extend({
  stale: z.boolean().nullable().describe("La recherche porte sur une ancienne sélection. Null si le membre ne peut pas confirmer le périmètre."),
  verifiedTotal: z.number().int().nonnegative().nullable(),
});
export type SymbolSearchResponse = z.infer<typeof symbolSearchResponseSchema>;
