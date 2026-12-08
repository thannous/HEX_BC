import type { VectorText } from "./vectors/extraction";
import { mergeTextLineRuns } from "./vectors/labels";

/**
 * « Dans les pièces » by sanitary block (owner request of 2026-12-08). A poste reading counts fixtures from the labels of
 * the raster « TYPE » schematics pasted on a plan (« WC », « LAVABO » in the schematic « TYPE: H »); on the plan itself,
 * each block built to that schematic is marked by a text « TYPE: H ». When the member asks the paid mark reader for
 * proposals (« Proposer des repères à vérifier »), the reader reads one image centred on each such block instead of the
 * page's grid of tiles: the schematics whose letter the OCR child read (count-mark-label-ocr-child.mjs) and where the
 * poste's cited labels were found say which letters to look for; the page's text layer says where those blocks are.
 * Everything here is deterministic and free; a page without a matching block keeps the grid.
 */

export type Box = { x0: number; y0: number; x1: number; y1: number };
/**
 * A raster schematic of the page (visible-page points) with the letter read after its « TYPE: » words (null when none
 * reads or they differ) and its source's pixel count (width × height).
 */
export type Schematic = { box: Box; letter: string | null; pixels: number };
/**
 * Where a page's sanitary blocks may be read instead of its grid: every image its OCR read (place and pixel count), the
 * letters wanted (their observation).
 */
export type PageBlockTargets = { schematics: readonly Pick<Schematic, "box" | "pixels">[]; targets: ReadonlyMap<string, number | null> };
/** A « TYPE: X » text of the plan: its letter, centre and text height (visible-page points). */
export type BlockLabel = { letter: string; x: number; y: number; height: number };
/** One image to read: its area (visible-page points), the blocks it is centred on, the observation they belong to. */
export type BlockCrop = { box: Box; letters: string[]; observation: number | null };

/** A crop's side, in heights of its block label's text (a 24 pt label gives 720 pt, a block and its rooms), 5 inches at least. */
export const BLOCK_CROP_TEXT_HEIGHTS = 30;
export const BLOCK_CROP_MIN_SIDE_PT = 360;
/** Two crops overlapping by more than this share of the smaller one are read as one. */
export const BLOCK_CROP_MERGE_SHARE = 0.5;

const TYPE_LABEL = /^TYPE\s*:?\s*([A-Z])$/i;
/** A label a little askew (measured: 0.0095 rad) of a quarter turn is still that quarter turn (the crop is square). */
const NEARLY_SQUARE = 0.05;
const quarterTurn = (angle: number) => Math.abs(angle - Math.round(angle / (Math.PI / 2)) * (Math.PI / 2)) <= NEARLY_SQUARE;

const inside = (box: Box, x: number, y: number) => x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1;

/**
 * The « TYPE: X » (or « TYPE X ») texts of a page's text layer, a line being nothing else: outside the schematics' images
 * (their captions) and where `keep` allows (a legend, a title block), upright or turned by a quarter turn (within 3°).
 */
export function blockLabels(texts: readonly VectorText[], options: { exclude?: readonly Box[]; keep?: (point: { x: number; y: number }) => boolean } = {}) {
  const found: BlockLabel[] = [];
  for (const { line } of mergeTextLineRuns(texts)) {
    const match = TYPE_LABEL.exec(line.str.trim());
    if (!match || !quarterTurn(line.angle) || !(line.height > 0)) continue;
    // From its baseline's start, half its width along the text and half its height up (visible page, y down).
    const cos = Math.cos(line.angle), sin = Math.sin(line.angle);
    const x = line.x + (line.width / 2) * cos + (line.height / 2) * sin, y = line.y + (line.width / 2) * sin - (line.height / 2) * cos;
    if (options.exclude?.some((box) => inside(box, x, y)) || (options.keep && !options.keep({ x, y }))) continue;
    found.push({ letter: match[1].toUpperCase(), x, y, height: line.height });
  }
  return found;
}

/**
 * The letters worth a targeted read, each with the observation whose labels its schematic carries: a schematic with a
 * letter holding at least one of the poste's label occurrences read in images (page points). Its observation is the one
 * most of those occurrences belong to, none on a tie (an occurrence cited by several observations is proposed to each);
 * a letter whose schematics point at different observations keeps none.
 */
export function schematicTargets(schematics: readonly Pick<Schematic, "box" | "letter">[], labels: ReadonlyArray<{ x: number; y: number; observation: number }>) {
  const targets = new Map<string, number | null>();
  for (const schematic of schematics) {
    if (!schematic.letter) continue;
    const counts = new Map<number, number>();
    for (const label of labels) if (inside(schematic.box, label.x, label.y)) counts.set(label.observation, (counts.get(label.observation) ?? 0) + 1);
    if (!counts.size) continue;
    const ranked = [...counts.entries()].sort(([a, n], [b, m]) => m - n || a - b);
    // Observations citing the same labels as often (one occurrence proposed to each): none is the schematic's.
    const observation = ranked.length > 1 && ranked[1][1] === ranked[0][1] ? null : ranked[0][0];
    const previous = targets.get(schematic.letter);
    targets.set(schematic.letter, previous === undefined || previous === observation ? observation : null);
  }
  return targets;
}

const area = (box: Box) => Math.max(0, box.x1 - box.x0) * Math.max(0, box.y1 - box.y0);
function overlapShare(left: Box, right: Box) {
  const common = area({ x0: Math.max(left.x0, right.x0), y0: Math.max(left.y0, right.y0), x1: Math.min(left.x1, right.x1),
    y1: Math.min(left.y1, right.y1) });
  const smaller = Math.min(area(left), area(right));
  return smaller > 0 ? common / smaller : 0;
}

/** A square of `side` centred on (x, y), moved inside the page (and cut to it when the page is smaller). */
export function centredSquare(x: number, y: number, side: number, page: { width: number; height: number }): Box {
  const along = (centre: number, length: number) => {
    const size = Math.min(side, length);
    const start = Math.min(Math.max(0, centre - size / 2), length - size);
    return [start, start + size] as const;
  };
  const [x0, x1] = along(x, page.width);
  const [y0, y1] = along(y, page.height);
  return { x0, y0, x1, y1 };
}

/**
 * The images to read on a page: one square per block label whose letter is a target, BLOCK_CROP_TEXT_HEIGHTS label heights
 * wide, inside the page; crops overlapping by more than half of the smaller one merge into their bounding box (its letters
 * together, its observation only when theirs agree). In reading order (top to bottom, then left to right).
 */
export function blockCrops(labels: readonly BlockLabel[], targets: ReadonlyMap<string, number | null>, page: { width: number; height: number }) {
  let crops: BlockCrop[] = labels.filter((label) => targets.has(label.letter)).map((label) => ({
    box: centredSquare(label.x, label.y, Math.max(BLOCK_CROP_MIN_SIDE_PT, BLOCK_CROP_TEXT_HEIGHTS * label.height), page),
    letters: [label.letter],
    observation: targets.get(label.letter) ?? null,
  }));
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let i = 0; i < crops.length; i++) for (let j = i + 1; j < crops.length; j++) {
      if (overlapShare(crops[i].box, crops[j].box) <= BLOCK_CROP_MERGE_SHARE) continue;
      const [a, b] = [crops[i], crops[j]];
      const joined: BlockCrop = {
        box: { x0: Math.min(a.box.x0, b.box.x0), y0: Math.min(a.box.y0, b.box.y0), x1: Math.max(a.box.x1, b.box.x1), y1: Math.max(a.box.y1, b.box.y1) },
        letters: [...new Set([...a.letters, ...b.letters])].sort(),
        observation: a.observation !== null && a.observation === b.observation ? a.observation : null,
      };
      crops = [...crops.slice(0, i), joined, ...crops.slice(i + 1, j), ...crops.slice(j + 1)];
      merged = true;
      break outer;
    }
  }
  return crops.sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0);
}

/** The tiles of a targeted read, in the slots of the page's sealed grid (`slots` calls at most); null: read the grid. */
export function blockTiles(crops: readonly BlockCrop[], slots: number) {
  if (!crops.length || crops.length > slots) return null;
  return crops.map((crop, id) => ({ id, core: crop.box, crop: crop.box, letters: crop.letters, observation: crop.observation }));
}

/**
 * Whether a block's image may be read although its render left pictures out. The render leaves out any picture above its
 * pixel bound wherever it stands on the page (measured on a real plan: its 5 schematics of 4960 × 3507 px, 17 MP each, are
 * left out of every crop, the grid's included). A block's image misses nothing only when the pictures left out are exactly
 * the page's schematics read by OCR above that bound (as many) and none of them touches the image: any other picture left
 * out (a plan's background, one that could not be decoded) leaves the block unread.
 */
export function droppedOutside(dropped: number, crop: Box, rasters: readonly Pick<Schematic, "box" | "pixels">[], maxPixels: number) {
  const over = rasters.filter((raster) => raster.pixels > maxPixels);
  const touches = ({ box }: Pick<Schematic, "box">) => box.x0 < crop.x1 && crop.x0 < box.x1 && box.y0 < crop.y1 && crop.y0 < box.y1;
  return dropped === over.length && !over.some(touches);
}

/** The prompt version of a targeted read (its prompt differs from the grid's). */
export const BLOCK_PROMPT_VERSION = "count-marks-v1-bloc";

/** The sentence a targeted image adds to the reader's prompt. */
export function blockPromptSentence(letters: readonly string[]) {
  const named = letters.map((letter) => `« TYPE: ${letter} »`);
  return named.length === 1
    ? `Le bloc sanitaire repéré ${named[0]} est au centre de l’image ; ne localise que les appareils installés de ce bloc.`
    : `Les blocs sanitaires repérés ${named.join(", ")} sont dans l’image ; ne localise que les appareils installés de ces blocs.`;
}

/** The source key suffix of a proposal read in a targeted image (« bloc:H », « bloc:H-I »). */
export const blockSourceKey = (letters: readonly string[]) => "bloc:" + letters.join("-");
