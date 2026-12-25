import "server-only";

import { PDF_CROP_LIMITS, renderPdfPages, type PdfCropImage, type PdfCropOverlay } from "@/lib/pdf/page-render-server";
import type { Box } from "@/lib/takeoff/vectors/geometry";
import type { PageSize, TilePicture } from "./grid";
import { OBJECT_READER } from "./reader";

/**
 * A sheet of a building weighs far more than what the thumbnails were bounded for. An A3 key plan pasted at 460 dpi is
 * 17 million pixels: under the usual limit of 8, a whole sheet would lack an image and none of its zones be read.
 */
export const OBJECT_RENDER_LIMITS = { maxInputBytes: 128 * 1024 * 1024, maxPages: 1, timeoutMs: 300_000, maxHeapMb: 1536, maxEmbeddedImagePixels: 40_000_000 } as const;

/**
 * The pictures of one page, zones (with their code) or examples, a process for every PDF_CROP_LIMITS.count of them.
 * `masks` in points of the displayed page. `droppedImages` above 0: the page embeds an image that could not be drawn,
 * anywhere on it, so no zone of the page may be read as empty (`zoneState`).
 */
export async function drawPictures(pdf: Uint8Array, page: number, pictures: ReadonlyArray<{ picture: Pick<TilePicture, "box" | "frame" | "scale">; code?: string; parts?: readonly Box[]; overlay?: PdfCropOverlay }>,
  masks: readonly Box[]) {
  const crops = pictures.map(({ picture: { box, frame, scale }, code, parts, overlay }) => ({ box, frame, scale, ...(code ? { code } : {}), ...(parts ? { parts: [...parts] } : {}), ...(overlay && { overlay }) }));
  const images: PdfCropImage[] = [];
  let droppedImages = 0;
  for (let from = 0; from < crops.length; from += PDF_CROP_LIMITS.count) {
    const result = await renderPdfPages(pdf, { pages: [page], image: { mode: "crops", crops: crops.slice(from, from + PDF_CROP_LIMITS.count), masks: [...masks] }, limits: OBJECT_RENDER_LIMITS });
    const drawn = result.pages[0];
    if (!drawn?.crops) throw new Error(`Page ${page} could not be drawn${result.timedOut ? " in time" : ""}.`);
    droppedImages = Math.max(droppedImages, drawn.droppedImages);
    for (const image of drawn.crops) {
      if (!image) throw new Error(`Page ${page} could not be drawn: ${drawn.imageIssue}.`);
      images.push(image);
    }
  }
  return { images, droppedImages };
}

/**
 * What is drawn in each part of a page, down to the faintest tint, on one small picture of it: known before anything is
 * announced, for the price of opening the page once. A part left pure white is blank; one that is not may still prove
 * blank once drawn large (`zoneState`).
 */
export async function inkOnPage(pdf: Uint8Array, page: number, size: PageSize, parts: readonly Box[], masks: readonly Box[]) {
  const box = { x0: 0, y0: 0, x1: size.width, y1: size.height };
  const { images: [image], droppedImages } = await drawPictures(pdf, page, [{ picture: { box, frame: box, scale: PDF_CROP_LIMITS.edgePx / Math.max(size.width, size.height) }, parts }], masks);
  return { ink: image.partsInk!, droppedImages };
}

/**
 * Whether a zone's picture is to be sent. The missing image comes before the ink: a scan that could not be drawn leaves
 * white paper, and its zones are not read, never without a line.
 */
export function zoneState({ inkPixels }: Pick<PdfCropImage, "inkPixels">, droppedImages: number): "image_missing" | "blank" | "waiting" {
  if (droppedImages > 0) return "image_missing";
  return inkPixels < OBJECT_READER.minInkPixels ? "blank" : "waiting";
}
