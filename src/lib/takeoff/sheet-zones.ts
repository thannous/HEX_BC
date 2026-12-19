import { z } from "zod";
import { boxContains, boxesOverlap, pointsToMetres } from "./vectors/geometry.ts";

// The vector record reserves index 0 for paper outside every frame.
export const MAX_SHEET_ZONES = 11;
const coordinate = z.number().nonnegative().max(100_000);
const point = z.strictObject({ x: coordinate, y: coordinate });
const frame = z.strictObject({ x0: coordinate, y0: coordinate, x1: coordinate, y1: coordinate });
const zone = z.strictObject({
  bounds: frame,
  ratio: z.number().min(1).max(10_000),
  include: z.boolean(),
  reference: z.strictObject({ from: point, to: point, metres: z.number().positive().max(100_000) }).optional(),
});
export type SheetZone = z.infer<typeof zone>;

export function zoneCheck({ bounds, reference, ratio }: SheetZone) {
  if (!reference || !boxContains(bounds, reference.from, -0.01) || !boxContains(bounds, reference.to, -0.01)) return null;
  const span = Math.hypot(reference.from.x - reference.to.x, reference.from.y - reference.to.y);
  if (span < 2) return null;
  const measured = pointsToMetres(span, ratio);
  const deviation = Math.abs(measured - reference.metres) / reference.metres;
  return { measured, deviation, consistent: deviation <= 0.02 + 1e-9, corrected: reference.metres / pointsToMetres(span, 1) };
}

export const zoneSheetSchema = z.strictObject({
  page: z.int().positive().max(100_000),
  width: coordinate.min(1), height: coordinate.min(1),
  zones: z.array(zone).max(MAX_SHEET_ZONES),
}).superRefine(({ width, height, zones }, ctx) => {
  for (const [i, item] of zones.entries()) {
    const b = item.bounds;
    if (b.x1 > width || b.y1 > height || b.x1 - b.x0 < 2 || b.y1 - b.y0 < 2)
      ctx.addIssue({ code: "custom", message: "Chaque cadre doit rester dans la feuille." });
    if (zones.slice(0, i).some(other => boxesOverlap(other.bounds, b)))
      ctx.addIssue({ code: "custom", message: "Écartez les cadres qui se chevauchent ou se touchent." });
    if (item.include && !zoneCheck(item)?.consistent)
      ctx.addIssue({ code: "custom", message: "Vérifiez la cote de chaque zone incluse au métré." });
    if (item.reference && !zoneCheck(item))
      ctx.addIssue({ code: "custom", message: "Pointez deux extrémités distinctes dans le même cadre." });
  }
});
export type ZoneSheet = z.infer<typeof zoneSheetSchema>;
export const zoneBookSchema = z.strictObject({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sheets: z.array(zoneSheetSchema).max(100).refine(rows => new Set(rows.map(s => s.page)).size === rows.length),
});
export type ZoneBook = z.infer<typeof zoneBookSchema>;

/** Local decisions override only the reviewed pages. Keep the dossier and its provenance intact. */
export function scaleBook(source: { drawing_view?: { scaleSheets?: ZoneBook }; view_scales?: ZoneBook }) {
  const dossier = source.drawing_view?.scaleSheets;
  const local = source.view_scales;
  if (!local || !dossier) return local ?? dossier;
  const pages = new Set(local.sheets.map(sheet => sheet.page));
  return { sha256: local.sha256, sheets: [...dossier.sheets.filter(sheet => !pages.has(sheet.page)), ...local.sheets]
    .sort((a, b) => a.page - b.page) };
}

export function scaleSummary(zones: SheetZone[]) {
  const values = new Set(zones.map(z => z.ratio).filter(n => n > 0));
  const ratios = Array.from(values);
  return ratios.length > 1 ? ratios.length + " échelles" :
    ratios.length ? "1:" + ratios[0].toLocaleString("fr-FR", { maximumFractionDigits: 3 }) : "Échelle inconnue";
}
