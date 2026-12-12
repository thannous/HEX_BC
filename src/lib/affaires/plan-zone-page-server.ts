import "server-only";
import { renderPdfPages } from "@/lib/pdf/page-render-server";
import type { ZoneSheet } from "@/lib/takeoff/sheet-zones";

export async function matchesZoneSheet(bytes: Uint8Array, sheet: Pick<ZoneSheet, "page" | "width" | "height">) {
  // The bounded PDF reader returns displayed dimensions (rotation and CropBox applied) to 0.1 pt.
  const reading = await renderPdfPages(bytes, { pages: [sheet.page], maxTextCharsPerPage: 1,
    maxTextItemsPerPage: 1, textItemOverflow: "truncate", textItems: { x0: 0, y0: 0, x1: 1, y1: 1, maxChars: 1 } });
  const size = reading.pages.find(p => p.page === sheet.page)?.textItems;
  return !!size && size.pageWidth === Math.round(sheet.width * 10) / 10 && size.pageHeight === Math.round(sheet.height * 10) / 10;
}
