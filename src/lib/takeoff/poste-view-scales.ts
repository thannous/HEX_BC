import { countMarkPageFrames } from "./count-mark-geometry-server";
import { drawingPurpose, isSupportingView } from "./drawing-view";
import { posteExchangeScaleText, type PosteExchangeViewScale } from "./poste-exchange";
import type { TakeoffPreparationSource } from "./preparation";
import { sha256Hex } from "./sha256";
import { scaleBook, zoneBookSchema } from "./sheet-zones";

/** Only validated frames of this exact PDF. Never send the check dimension, a hash or a document identifier. */
export async function posteViewScales(source: TakeoffPreparationSource | undefined,
  pdf: { bytes: ArrayBuffer; originalBytes?: ArrayBuffer }, planPages: readonly number[]): Promise<PosteExchangeViewScale[]> {
  if (!source) return [];
  const book = scaleBook(source);
  if (!book || source.plan_scope === "reference" || source.kind !== "plan" || !source.active || !source.confirmed || source.content_hash !== book.sha256) return [];
  const checked = zoneBookSchema.safeParse(book);
  if (!checked.success) return [];
  const original = new Uint8Array(pdf.originalBytes ?? pdf.bytes);
  if (sha256Hex(original) !== book.sha256) return [];
  const sheets = checked.data.sheets.flatMap(sheet => {
    const page = planPages.indexOf(sheet.page) + 1;
    const purpose = drawingPurpose(source, sheet.page);
    if (!page || (isSupportingView(purpose) && purpose !== "mixte")) return [];
    return [{ sheet, page }];
  });
  if (!sheets.length) return [];
  // A retained PDF may renumber the original pages. Check its actual visible dimensions (crop, rotation and UserUnit).
  const frames = await countMarkPageFrames(new Uint8Array(pdf.bytes), sheets.map(row => row.page), { omitUnreadable: true });
  return sheets.flatMap(({ page, sheet }) => {
    const size = frames.find(row => row.page === page)?.geometry;
    if (!size || Math.abs(sheet.width - size.width) > 0.02 || Math.abs(sheet.height - size.height) > 0.02) return [];
    return sheet.zones.flatMap(({ include, bounds, ratio }, index) => {
      if (!include) return [];
      // Round inward, never enlarge a reviewed frame. Keep the numbering of excluded frames.
      const lower = (value: number) => Math.ceil(value * 1e6) / 1e6;
      const upper = (value: number) => Math.floor(value * 1e6) / 1e6;
      return [{ page, view_id: `V${page}-${index + 1}`, scale: posteExchangeScaleText(ratio),
        x0: lower(bounds.x0 / sheet.width), y0: lower(bounds.y0 / sheet.height),
        x1: upper(bounds.x1 / sheet.width), y1: upper(bounds.y1 / sheet.height) }];
    });
  });
}
