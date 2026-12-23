import "server-only";

import { PDF_CROP_LIMITS, renderPdfPages, type PdfCropImage } from "@/lib/pdf/page-render-server";
import type { Box } from "@/lib/takeoff/vectors/geometry";
import type { TilePicture } from "./grid";

/**
 * A sheet of a building weighs far more than what the thumbnails were bounded for. An A3 key plan pasted at 460 dpi is
 * 17 million pixels: under the usual limit of 8, a whole sheet would lack an image and none of its zones be read.
 */
export const OBJECT_RENDER_LIMITS = { maxInputBytes: 128 * 1024 * 1024, maxPages: 1, timeoutMs: 300_000, maxHeapMb: 1536, maxEmbeddedImagePixels: 40_000_000 } as const;

/**
 * The pictures of one page, zones (with their code) or examples, a process for every PDF_CROP_LIMITS.count of them.
 * `masks` in points of the displayed page. `droppedImages` above 0: the page embeds an image that could not be drawn,
 * anywhere on it, so no zone of the page may be read as empty.
 */
export async function drawPictures(pdf: Uint8Array, page: number, pictures: ReadonlyArray<{ picture: TilePicture; code?: string }>, masks: readonly Box[]) {
  const crops = pictures.map(({ picture: { box, frame, scale }, code }) => ({ box, frame, scale, ...(code ? { code } : {}) }));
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
