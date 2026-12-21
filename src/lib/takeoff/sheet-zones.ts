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

const sheet = z.strictObject({
  page: z.int().positive().max(100_000),
  width: coordinate.min(1), height: coordinate.min(1),
  zones: z.array(zone).max(MAX_SHEET_ZONES),
});

function checkSheet({ width, height, zones }: z.infer<typeof sheet>, ctx: z.RefinementCtx) {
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
}

// A layout guides one reading of the selected page. It grants no frame an independent
// measurement, even when a ratio was printed nearby. Zero means no scale (e.g. a perspective).
export const zoneSheetSchema = sheet.superRefine(checkSheet);
export const preparationSheetSchema = sheet.extend({
  reading: z.literal("combined").optional(),
  zones: z.array(zone.extend({ ratio: zone.shape.ratio.or(z.literal(0)) })).max(MAX_SHEET_ZONES),
}).superRefine((row, ctx) => {
  checkSheet(row, ctx);
  if (row.reading === "combined") {
    if (!row.zones.length || row.zones.some(item => item.include || item.reference))
      ctx.addIssue({ code: "custom", message: "Le repérage doit contenir des cadres sans mesure indépendante." });
  } else if (row.zones.some(item => !item.ratio)) {
    ctx.addIssue({ code: "custom", message: "Indiquez une échelle pour chaque zone." });
  }
});
export type ZoneSheet = z.infer<typeof preparationSheetSchema>;
function bookSchema(schema: z.ZodType<ZoneSheet>) {
  return z.strictObject({
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    sheets: z.array(schema).max(100).refine(rows => new Set(rows.map(s => s.page)).size === rows.length),
  });
}
export const zoneBookSchema = bookSchema(zoneSheetSchema);
export const preparationBookSchema = bookSchema(preparationSheetSchema);
export type ZoneBook = z.infer<typeof preparationBookSchema>;

/** Locators in the displayed page. Ratios, check dimensions and file identities stay out of this guide. */
export function layoutFrames(sheet: ZoneSheet) {
  const fraction = (n: number) => Number(n.toFixed(5));
  return sheet.zones.map(({ bounds: b }) => [
    fraction(b.x0 / sheet.width), fraction(b.y0 / sheet.height),
    fraction(b.x1 / sheet.width), fraction(b.y1 / sheet.height),
  ]);
}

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
