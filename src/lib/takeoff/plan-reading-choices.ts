import { z } from "zod";

export const readingObjectives = ["measure_all", "count", "measure_length", "measure_area"] as const;
const pages = z
  .array(z.number().int().min(1).max(2000))
  .min(1)
  .max(2000)
  .transform((value) => [...new Set(value)].sort((a, b) => a - b));

// Null inherits that part of the confirmed preparation. Each page selection belongs to a specific PDF.
export const planReadingChoicesSchema = z.strictObject({
  objective: z.enum(readingObjectives).nullable(),
  itemIds: z
    .array(z.string().uuid().toLowerCase())
    .min(1)
    .max(1000)
    .transform((ids) => [...new Set(ids)].sort())
    .nullable(),
  listRevisionId: z.string().uuid().nullable(),
  pages: z.record(z.string().uuid(), pages),
  instruction: z.string().max(2000).trim(),
});
export type PlanReadingChoices = z.infer<typeof planReadingChoicesSchema>;
