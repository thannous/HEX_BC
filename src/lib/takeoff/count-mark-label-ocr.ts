import type { VectorText } from "./vectors/extraction";

/**
 * Labels printed inside the raster images of a vector plan (a sanitary « TYPE » schematic pasted as a picture): the text
 * layer has none of them, so the label locator reads them by OCR (count-mark-label-ocr-server.ts, which runs
 * count-mark-label-ocr-child.mjs) when a cited term has no text occurrence on its page. Here: the bounds of that reading
 * (which images, at which resolution) and how the words read come back as text runs for the same matcher
 * (count-mark-labels.ts), in the page's visible points (the frame of the marks).
 *
 * Measured on two real plans (31 labels, 6 schematics of 4960 × 3507 px placed at 461 dpi): each image drawn alone at
 * 144 dpi (about 1550 × 1100 px) and read whole finds 31/31 with no false hit, in about 1 to 1.5 s per schematic on one CPU
 * thread; at 216 dpi the same 31/31 costs about 2.6 s each. Cutting an image into tiles cuts words. A source
 * under 150 dpi is not read: enlarged by the render, it makes the recognizer invent words (« cYanmaGentaYel » at 0.5 to
 * 0.9), and on those plans it was a table of diameters, which cost most of the time and memory and gave one false hit.
 */

/** An image whose shorter side on the page is under 2 inches holds a symbol or a logo, not a schematic with labels. */
export const OCR_IMAGE_MIN_SIDE_PT = 144;
/** An image covering this share of the page or more is a scan of the page (out of scope: such a page is not located). */
export const OCR_IMAGE_MAX_PAGE_SHARE = 0.8;
/**
 * The resolution an image's place on the page is drawn at, the largest side and the most pixels of that crop (the
 * recognizer's memory grows with them: a blank 2048 × 2048 crop took 860 MB more), and the largest image decoded at all.
 */
export const OCR_RENDER_DPI = 144;
export const OCR_RENDER_MAX_SIDE_PX = 2048;
export const OCR_RENDER_MAX_PIXELS = 2_500_000;
export const OCR_MAX_IMAGE_PIXELS = 48_000_000;
/** At most this many images of a page are read (the largest sources first). */
export const OCR_PAGE_MAX_IMAGES = 12;
/** The longest one page's images are read for, the wait for another page included. */
export const LABEL_OCR_TIMEOUT_MS_PER_PAGE = 30_000;
/** An image less of which is visible (its clip, a form's box) is not read. */
export const OCR_MIN_VISIBLE_SHARE = 0.05;
/** The effective resolution an image must have on the page to be read. */
export const OCR_MIN_SOURCE_DPI = 150;
/** The confidence a word must reach (the true labels of the measured schematics read at 0.89 and more). */
export const OCR_MIN_CONFIDENCE = 0.5;

/** The words an OCR child read from one image: boxes in the render's pixels, which starts at (x0, y0) at `scale`. */
export type OcrImageWords = { x0: number; y0: number; scale: number; sourceDpi: number;
  words: Array<{ text: string; confidence: number; box: { x: number; y: number; width: number; height: number } }> };

/** A word read in an image, as a text run of the page (baseline at the bottom of its box, upright), with its confidence. */
export type OcrText = { text: VectorText; confidence: number };

/**
 * The words of the images read, back in visible-page points: a pixel p of a render is the point x0 + p / scale (the
 * crop is the page's own viewport, rotation included, moved to the image's corner), kept from OCR_MIN_CONFIDENCE.
 */
export function ocrPageTexts(images: readonly OcrImageWords[]): OcrText[] {
  return images.flatMap((image) => image.words.flatMap(({ text, confidence, box }) => {
    const str = text.trim();
    if (!str || !(confidence >= OCR_MIN_CONFIDENCE) || !(box.width > 0) || !(box.height > 0)) return [];
    const x = image.x0 + box.x / image.scale, top = image.y0 + box.y / image.scale;
    const width = box.width / image.scale, height = box.height / image.scale;
    return [{ text: { str: str.slice(0, 500), x, y: top + height, width, height, angle: 0 }, confidence }];
  }));
}
