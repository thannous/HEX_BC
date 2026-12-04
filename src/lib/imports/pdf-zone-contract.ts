import { z } from "zod";

export const pdfZoneBoxSchema = z.object({
  x: z.number().min(0).lt(1),
  y: z.number().min(0).lt(1),
  width: z.number().positive().max(1),
  height: z.number().positive().max(1),
}).refine(({ x, y, width, height }) =>
  x + width <= 1 + Number.EPSILON && y + height <= 1 + Number.EPSILON,
"Le rectangle doit rester dans la page.");

const cell = z.string().max(2000);

export const reviewedDpgfZoneSchema = z.object({
  page: z.number().int().min(1).max(200),
  box: pdfZoneBoxSchema,
  method: z.enum(["text", "ocr"]),
  headers: z.array(cell).min(2).max(64),
  rows: z.array(z.array(cell).min(2).max(64)).min(1).max(500),
  nativePlacement: z.object({ tableIndex: z.number().int().nonnegative(), side: z.enum(["before", "after"]) }).strict().optional(),
}).refine(({ headers, rows }) => rows.every((row) => row.length === headers.length),
"Chaque ligne doit conserver ses colonnes, y compris les cellules vides.");

export const approvedNativeTableSchema = z.object({
  sourcePage: z.number().int().positive(),
  tableIndex: z.number().int().nonnegative(),
}).strict();

export const MAX_PDF_ZONE_REVIEW_BYTES = 512 * 1024;

export const reviewedPdfSelectionSchema = z.object({
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  approvedTables: z.array(approvedNativeTableSchema).max(100),
  reviewedZones: z.array(reviewedDpgfZoneSchema).min(1).max(32),
}).strict();

export const intakeDpgfActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("review_pdf") }).strict(),
  z.object({
    action: z.literal("import"),
    approvedTables: z.array(approvedNativeTableSchema).max(100).optional(),
    sourceSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }).strict(),
  reviewedPdfSelectionSchema.extend({ action: z.literal("import_zones") }),
]);

export type ReviewedPdfSelection = z.infer<typeof reviewedPdfSelectionSchema>;
export type ReviewedDpgfZone = z.infer<typeof reviewedDpgfZoneSchema>;

type ReviewedPdfOrder = { ok: false; error: string } | {
  ok: true;
  nativeIndexesByPage: Map<number, number[]>;
  zones: Array<{ zone: ReviewedDpgfZone; slot: number }>;
};

export function compareReviewedPdfZones(a: ReviewedDpgfZone, b: ReviewedDpgfZone) {
  return a.page - b.page || a.box.y - b.box.y || a.box.x - b.box.x;
}

/** A slot is the number of retained native tables that precede a zone on its page. */
export function resolveReviewedPdfOrder({
  approvedTables, reviewedZones,
}: Pick<ReviewedPdfSelection, "approvedTables" | "reviewedZones">): ReviewedPdfOrder {
  const nativeIndexesByPage = new Map<number, number[]>();
  for (const { sourcePage, tableIndex } of [...approvedTables].sort((a, b) => a.tableIndex - b.tableIndex)) {
    const indexes = nativeIndexesByPage.get(sourcePage) ?? [];
    if (!indexes.includes(tableIndex)) indexes.push(tableIndex);
    nativeIndexesByPage.set(sourcePage, indexes);
  }

  const zones: Array<{ zone: ReviewedDpgfZone; slot: number }> = [];
  for (const zone of [...reviewedZones].sort(compareReviewedPdfZones)) {
    const indexes = nativeIndexesByPage.get(zone.page);
    let slot = 0;
    if (indexes?.length) {
      const placement = zone.nativePlacement;
      const anchor = placement ? indexes.indexOf(placement.tableIndex) : -1;
      if (!placement || anchor < 0) {
        return { ok: false, error: `Indiquez la position des zones de la page ${zone.page} par rapport aux tableaux natifs retenus.` };
      }
      slot = anchor + (placement.side === "after" ? 1 : 0);
      const previous = zones.at(-1);
      if (previous?.zone.page === zone.page && previous.slot > slot) {
        return { ok: false, error: `Respectez l’ordre physique des zones de la page ${zone.page}.` };
      }
    }
    zones.push({ zone, slot });
  }
  return { ok: true, nativeIndexesByPage, zones };
}
