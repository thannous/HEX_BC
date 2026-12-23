import { isNearWhite } from "@/lib/takeoff/vectors/colors";
import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";

// Pages covered by images: a scan, or a drawing printed over a picture. Pages whose letters are drawings.

export const RASTER_COVERAGE = 0.9;

/** A page whose raster images cover RASTER_COVERAGE of it, known from its extraction alone, whatever is drawn over them. */
export function isRasterExtraction(extraction: Pick<VectorPageExtraction, "counts">) {
  return extraction.counts.imageCoverage >= RASTER_COVERAGE;
}

/** What lies in the middle of the sheet (15 to 85 % of its width and height), counted by quarter of that middle. */
function middleQuarters({ width, height }: Pick<VectorPageExtraction, "width" | "height">) {
  const quarters = [0, 0, 0, 0];
  return { quarters, add(x: number, y: number) {
    if (x > 0.15 * width && x < 0.85 * width && y > 0.15 * height && y < 0.85 * height)
      quarters[(x < width / 2 ? 0 : 1) + (y < height / 2 ? 0 : 2)] += 1;
  } };
}

/**
 * The text runs that make a page covered by images a drawing rather than a scan: at least this many in the middle of the
 * sheet, in at least three of that middle's quarters with DRAWING_TEXT_PER_QUARTER each. A scan's own text (its title
 * block, a notes column, a stamp, a page number) sits on the sheet's edges or in one place; a drawing's labels spread
 * over its middle. A real plan drawn over a full-page picture held 543 runs there, in its four quarters (104 to 180
 * each); the vector plans of the same affaire held 113 to 406, in three or four quarters.
 */
export const DRAWING_TEXT_MIN_RUNS = 40;
const DRAWING_TEXT_PER_QUARTER = 5;

/** Whether the text layer of a page covered by images is a drawing's (DRAWING_TEXT_MIN_RUNS). */
export function drawingTextOverImages(extraction: Pick<VectorPageExtraction, "texts" | "width" | "height">) {
  const { quarters, add } = middleQuarters(extraction);
  for (const text of extraction.texts) if (text.str.trim()) add(text.x, text.y);
  return quarters.reduce((sum, count) => sum + count, 0) >= DRAWING_TEXT_MIN_RUNS
    && quarters.filter((count) => count >= DRAWING_TEXT_PER_QUARTER).length >= 3;
}

/**
 * The strokes that make the same page a drawing to measure: this many in at least three quarters of the middle. The text
 * layer alone does not tell it: the characters read on a scan (OCR) spread over its drawing as labels do, but its lines
 * are in the picture, and only a frame, a stamp or a few marks are stroked over it. A drawing strokes thousands.
 */
export const DRAWING_STROKES_PER_QUARTER = 200;

/** A page covered by images with no drawing over them: its lines are in the pictures, no network is measured from its strokes. */
export function isScannedPage(extraction: Pick<VectorPageExtraction, "counts" | "texts" | "width" | "height" | "groups" | "paths" | "points">) {
  if (!isRasterExtraction(extraction)) return false;
  if (!drawingTextOverImages(extraction)) return true;
  const inked = extraction.groups.map((group) => !isNearWhite(group.color));
  const { quarters, add } = middleQuarters(extraction);
  for (const path of extraction.paths) if (inked[path.group]) add(extraction.points[2 * path.start], extraction.points[2 * path.start + 1]);
  return quarters.filter((count) => count >= DRAWING_STROKES_PER_QUARTER).length < 3;
}

/**
 * The marks (strokes and fills) over which a page without a single text has its letters drawn, each a filled outline or a
 * few strokes. On public plans, all 62 such pages over it hold drawn letters (2,293 marks at least). Under it, a page
 * may hold some too, or be almost empty: it is not told as one.
 */
const DRAWN_LETTERS_MARKS = 2_000;

/** A page whose letters are drawn: neither its labels nor its scale can be read. Told from its counts alone; never a scan. */
export function hasDrawnLetters(counts: Pick<VectorPageExtraction["counts"], "strokePaths" | "fillPaths" | "imageCoverage"> & { texts: number }) {
  return counts.texts === 0 && counts.strokePaths + counts.fillPaths > DRAWN_LETTERS_MARKS && counts.imageCoverage < RASTER_COVERAGE;
}
