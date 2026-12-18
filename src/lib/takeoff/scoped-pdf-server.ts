import "server-only";

import type { PDFDocument } from "pdf-lib";
import { unprocessableEntity } from "@/lib/http/api-response";
import { renderPdfPages } from "@/lib/pdf/page-render-server";
import type { TakeoffPlanArea } from "./plan-areas";
import type { ZoneSheet } from "./sheet-zones";

export function retainedFrames(sheet?: ZoneSheet) {
  if (!sheet) return [];
  const { width, height } = sheet;
  return sheet.zones.filter(zone => zone.include).map(({ bounds: { x0, y0, x1, y1 } }) => ({
    mode: "frame" as const, outline: [
      { x: x0 / width, y: y0 / height }, { x: x1 / width, y: y0 / height },
      { x: x1 / width, y: y1 / height }, { x: x0 / width, y: y1 / height },
    ],
  }));
}

/** A scoped page must never fall back to an unmasked original, even on a partial PDF render. */
export async function appendMaskedPage(book: PDFDocument, bytes: Uint8Array, page: number, areas: TakeoffPlanArea[],
  frames: ReturnType<typeof retainedFrames>, deadline: number, sheet?: { scales?: ZoneSheet }) {
  const mask = [...frames, ...areas.map(({ mode, outline }) => ({ mode, outline }))];
  const timeoutMs = Math.min(15_000, deadline - Date.now());
  const refused = () => unprocessableEntity(`Impossible de lire le périmètre de la page ${page}. Vérifiez le tracé avant de continuer.`);
  if (timeoutMs <= 0) throw refused();
  const result = await renderPdfPages(bytes, {
    pages: [page], maxTextCharsPerPage: 1, maxTextItemsPerPage: 1, textItemOverflow: "truncate",
    ...(sheet && { textItems: { x0: 0, y0: 0, x1: 1, y1: 1, maxChars: 1 } }),
    limits: { timeoutMs, maxHeapMb: 384, maxPages: 1 },
    image: { mode: "each", maxEdgePx: 3200, maxScale: 6, maxBytes: 4_000_000, jpegQualities: [95, 86, 75],
      mask: mask.length ? mask : undefined },
  });
  const rendered = result.pages[0];
  if (result.status !== "complete" || rendered?.page !== page || rendered.failed || rendered.droppedImages ||
    !rendered.image || rendered.image.blank) throw refused();
  // pdf-lib reads the backing buffer from offset zero, even for pooled small JPEGs.
  const image = await book.embedJpg(Uint8Array.from(Buffer.from(rendered.image.data, "base64")));
  if (sheet) {
    // Match the renderer's visible crop after rotation. Preserve PDF points, not raster pixels,
    // so calibrated lengths, frame coordinates and the plan shown in review still agree.
    if (!rendered.textItems) throw refused();
    const { pageWidth: width, pageHeight: height } = rendered.textItems;
    if (!(width > 0 && height > 0) || (sheet.scales &&
      (Math.abs(sheet.scales.width - width) > 0.1 || Math.abs(sheet.scales.height - height) > 0.1))) throw refused();
    const includes = areas.filter(area => area.mode === "include");
    const points = (includes.length ? includes : frames).flatMap(area => area.outline);
    const xs = points.map(point => point.x);
    const ys = points.map(point => point.y);
    const x0 = points.length ? Math.min(...xs) : 0;
    const y0 = points.length ? Math.min(...ys) : 0;
    const x1 = points.length ? Math.max(...xs) : 1;
    const y1 = points.length ? Math.max(...ys) : 1;
    book.addPage([width, height]).drawImage(image, { x: x0 * width, y: (1 - y1) * height,
      width: (x1 - x0) * width, height: (y1 - y0) * height });
  } else {
    book.addPage([image.width, image.height]).drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
  }
  return rendered.image.bytes;
}
