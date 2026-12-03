import { z } from "zod";

export const SURFACE_BASIS_SOURCES = {
  legend: "Légende",
  title_block: "Cartouche",
  area_schedule: "Tableau des surfaces",
  other_document: "Autre document",
} as const;

const declarationSchema = z.object({
  basis: z.enum(["net_floor", "shab", "equipped", "other"]),
  source: z.enum(["legend", "title_block", "area_schedule", "other_document"]),
  reference: z.string().trim().min(1).max(500),
}).strict();

export const pageSurfaceBasisSchema = z.object({ revision: z.uuid(), declaration: declarationSchema.nullable() }).strict();
export type PageSurfaceBasis = z.infer<typeof pageSurfaceBasisSchema>;

export const savePageSurfaceBasisSchema = z.object({
  expected_revision: z.uuid().nullable(),
  declaration: declarationSchema.nullable(),
}).strict();
export const pageSurfaceBasisResultSchema = z.object({ page_basis: pageSurfaceBasisSchema.nullable(), reopened: z.number().int().nonnegative() });

/** The original measurement and whether the rule currently compares and manages the retained quantity. */
const pageSurfaceMeasureSchema = z.object({
  comparable: z.boolean(), measured: z.number().nonnegative(), retained: z.number().nonnegative().nullable(),
  edited: z.literal(true).optional(),
});
export type PageSurfaceMeasure = z.infer<typeof pageSurfaceMeasureSchema>;

export function readPageSurfaceMeasure(metadata: unknown) {
  if (!metadata || typeof metadata !== "object") return null;
  return pageSurfaceMeasureSchema.safeParse((metadata as Record<string, unknown>).page_surface_measure).data ?? null;
}
