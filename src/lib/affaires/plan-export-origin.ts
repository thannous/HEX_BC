import { z } from "zod";

const sourceSchema = z.enum(["autocad", "gstarcad", "other_cad", "dalux_box", "dalux_sync", "dalux_tender"]);
export type PlanExportSource = z.infer<typeof sourceSchema>;

export const PLAN_EXPORT_SOURCES = {
  autocad: "AutoCAD",
  gstarcad: "GstarCAD",
  other_cad: "Autre logiciel de CAO",
  dalux_box: "Dalux Box",
  dalux_sync: "Dalux Sync",
  dalux_tender: "Dalux Tender",
} satisfies Record<PlanExportSource, string>;

/** Only the path inside the delivery is retained, independently of the storage key. */
export function isPlanExportPath(path: string): boolean {
  return path.length > 0 && path.length <= 1024 && !/[\\:\p{Cc}]/u.test(path)
    && path.split("/").every((part) => part.trim() && part !== "." && part !== ".." && part.length <= 255);
}

export function isPlanExportDrawing(path: string) {
  return /\.(pdf|dwg|dxf)$/i.test(path);
}

const label = z.string().trim().min(1).max(120).regex(/^[^\p{Cc}]+$/u);
export const planExportOriginSchema = z.object({
  source: sourceSchema,
  relativePath: z.string().refine(isPlanExportPath).refine(isPlanExportDrawing),
  importId: z.uuid(),
  daluxVersion: label.optional(),
  declaredRevision: label.optional(),
  sheetNumber: label.optional(),
  distinctByFolder: z.literal(true).optional(),
}).strict().refine((value) => !value.daluxVersion || value.source.startsWith("dalux_"));

export type PlanExportOrigin = z.infer<typeof planExportOriginSchema>;
