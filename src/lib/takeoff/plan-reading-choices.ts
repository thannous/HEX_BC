import { recoverySchema } from "./reading-recovery";
import { z } from "zod";

export const readingObjectives = ["measure_all", "count", "measure_length", "measure_area"] as const;
const pages = z
  .array(z.number().int().min(1).max(2000))
  .max(2000)
  .transform((value) => [...new Set(value)].sort((a, b) => a - b));

// Null inherits that part of the confirmed preparation. Each page selection belongs to a specific PDF.
export const planReadingChoicesSchema = z.strictObject({
  resumeFrom: recoverySchema.optional(),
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

/** Targeted remeasurements can carry their selection only in the sealed order, without per-plan settings. */
export function recoveryChoices(value: unknown, asked: unknown, listRevisionId: string | null) {
  const parsed = planReadingChoicesSchema.shape.itemIds.safeParse(asked ?? null);
  if (!parsed.success || (parsed.data && !listRevisionId)) return null;
  const choices = planReadingChoicesSchema.safeParse(value ?? {
    instruction: "", objective: null, pages: {}, itemIds: parsed.data, listRevisionId,
  });
  if (!choices.success || choices.data.listRevisionId !== listRevisionId ||
    JSON.stringify(choices.data.itemIds) !== JSON.stringify(parsed.data)) return null;
  return choices.data;
}
