import { z } from "zod";

// The ordinary item and the optional transport dictionary use the same contract.
export const lineTruthSchema = z.object({
  source: z.object({
    kind: z.enum(["manual", "dpgf", "plan", "brief", "cctp", "assembly", "mixed", "unknown"]),
    label: z.string(), detail: z.string().nullable(),
  }),
  qtyStatus: z.object({
    measurement: z.object({ quantity: z.number().finite(), unit: z.string() }).optional(),
    code: z.enum(["imported_unverified", "measured", "assumed", "provisional", "to_confirm", "missing",
      "internal_provision", "hypothesis"]),
    label: z.string(), detail: z.string().nullable(),
  }),
  confidence: z.object({
    label: z.enum(["faible", "moyenne", "forte"]), score: z.number().finite().nullable(), detail: z.string().nullable(),
  }),
  needsReview: z.boolean(),
});
