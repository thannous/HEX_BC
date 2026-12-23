import { stripAccents } from "@/lib/text/fold";
import type { PlanBox } from "@/lib/takeoff/plan-bring";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { boxesOverlap, type Box } from "@/lib/takeoff/vectors/geometry";
import { glyphBox } from "@/lib/takeoff/vectors/labels";
import { networkOfLegendCode } from "@/lib/takeoff/vectors/vocabulary";

/**
 * « Rechercher dans les plans »: a text searched in the text layer of the sheets of a takeoff, the way the
 * estimator reads a plan. Only the text layer of a vector PDF is read: a scan has none, and says so.
 *
 * - Case and accents are ignored, and so are spaces and punctuation: « cs esc b1 », « CS-ESC B1 » and « CSESCB1 » find
 *   the same tag.
 * - A tag the PDF cut into several pieces of text (« CS-ESC » then « B1 », on one line or stacked) is found whole: its
 *   pieces follow each other within 1.5 text heights, of comparable heights, at most four of them, each in reading order
 *   after the one before: further along its line, or on a line under it (« B1 CS-ESC » does not find « CS-ESC B1 »).
 * - A number is never cut: « DN 40 » does not find « DN 400 », « B1 » does not find « B12 ».
 * - A hit inside the legend (a column of three network codes or more, as legend.ts reads its rows, with their samples
 *   and descriptions to their right) or inside the title block (three of its headings or more in one quarter of the
 *   sheet) says so. Neither is recognised from the drawing itself, which this search does not read: a legend without
 *   network codes, or a title block without its usual headings, is not recognised.
 */

/** The shortest query searched, letters and digits only: one character would find every sheet. */
export const PLAN_SEARCH_MIN_LENGTH = 2;
const NEIGHBOUR_HEIGHTS = 1.5;
const MAX_PIECES = 4;
const LEGEND_ROWS = 3;
const TITLE_BLOCK_HEADINGS = 3;

export type PlanSearchZone = "légende" | "cartouche";
/** `x`, `y`: the start of its baseline; `angle`: the direction it reads in (radians, y down), as the PDF wrote it. */
type Piece = { id: number; text: string; compact: string; box: Box; width: number; height: number; x: number; y: number; angle: number };
type Zone = { kind: PlanSearchZone; box: Box };

// For an unrotated label of positive dimensions, the baseline and dimensions
// already give its exact box. Keep one object for both in a large sheet.
class HorizontalPiece implements Piece, Box {
  constructor(readonly id: number, readonly text: string, readonly compact: string,
    readonly x: number, readonly y: number, readonly width: number, readonly height: number) {}
  get angle() { return 0; }
  get box(): Box { return this; }
  get x0() { return this.x; }
  get y0() { return this.y - this.height; }
  get x1() { return this.x + this.width; }
  get y1() { return this.y; }
}

/** What the search knows of a sheet: its pieces of text, in the page's points, and its legend and title block. */
export type PlanSearchSheetIndex = {
  sheetId: string;
  size: { width: number; height: number };
  pieces: Piece[];
  zones: Zone[];
  /** Low-confidence OCR fragments stay in the spatial index so numerals cannot be shortened. */
  uncertain?: ReadonlySet<number>;
};

export type PlanSearchHit = {
  /** Unique among the hits of one search: the sheet and the pieces found. */
  id: string;
  sheetId: string;
  /** The text found, its pieces joined as the PDF wrote them. */
  text: string;
  /** In the page's points (scale 1, top-left origin), and normalised to the page for the viewer's bring. */
  box: Box;
  planBox: PlanBox;
  zone: PlanSearchZone | null;
};

/**
 * The text as the search reads it: compatibility forms unified, no accent, lower case, letters and digits only, a
 * diameter written « ø » whichever of its signs the PDF uses (« Ø », « ∅ », « ⌀ »).
 */
export function compactSearchText(value: string) {
  if (/^[ -~]*$/.test(value)) return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return stripAccents(value.normalize("NFKC")).toLowerCase().replace(/[∅⌀]/g, "ø").replace(/[^\p{L}\p{N}]/gu, "");
}

const GRID_PT = 24;
// Keep common grid coordinates in a small integer, with an unbounded
// fallback for distant cells. Negative coordinates occur on cropped sheets.
function cellKey(i: number, j: number) {
  return Math.abs(i) < 16384 && Math.abs(j) < 16384 ? i * 32768 + j : `${i}:${j}`;
}
const cells = (box: Box, margin: number) => {
  const keys: (number | string)[] = [];
  for (let i = Math.floor((box.x0 - margin) / GRID_PT); i <= Math.floor((box.x1 + margin) / GRID_PT); i++) {
    for (let j = Math.floor((box.y0 - margin) / GRID_PT); j <= Math.floor((box.y1 + margin) / GRID_PT); j++) keys.push(cellKey(i, j));
  }
  return keys;
};

/** Reads a sheet's text layer once; every search of the sheet then reads this index. A text without an `id` is known by its place. */
export function indexPlanSheet(sheetId: string, texts: readonly (VectorText & { id?: number })[], size: { width: number; height: number }): PlanSearchSheetIndex {
  const pieces: Piece[] = [];
  for (let place = 0; place < texts.length; place++) {
    const text = texts[place];
    const { id = place } = text;
    const compact = compactSearchText(text.str);
    if (!compact) continue;
    const label = text.str.trim();
    const { x, y, width, height, angle } = text;
    pieces.push(angle === 0 && height >= 0.1 && width >= 0
      ? new HorizontalPiece(id, label, compact, x, y, width, height)
      : { id, text: label, compact, box: glyphBox(text), x, y, width, height: Math.max(height, 0.1), angle });
  }
  return { sheetId, size, pieces, zones: [...legendZones(pieces), ...titleBlockZones(pieces, size)] };
}

/** Whether the sheet has a text layer to search: a scan has none. */
export function isReadableSheet(index: PlanSearchSheetIndex) {
  return index.pieces.length > 0;
}

const nearlyHorizontal = (box: Box, height: number) => box.y1 - box.y0 <= height * 1.6;

/** Columns of network codes alone (« EF », « ECS », « EU/EV »): three distinct ones or more, rows close together. */
function legendZones(pieces: readonly Piece[]): Zone[] {
  const networks = new Map<number, string>();
  const codes = pieces.filter(piece => {
    if (!nearlyHorizontal(piece.box, piece.height) || /\d/.test(piece.text)) return false;
    const network = networkOfLegendCode(piece.text);
    if (network === null) return false;
    networks.set(piece.id, network);
    return true;
  }).sort((left, right) => left.box.x0 - right.box.x0 || left.box.y0 - right.box.y0);
  const used = new Set<number>(), zones: Zone[] = [];
  // A column of the same network repeated down the sheet is not a legend.
  // Track the shortest span of distinct codes starting at each position.
  // Ignore height and used rows here: only reject impossible columns.
  const counts = new Map<string, number>();
  let end = 0;
  codes.forEach((first, at) => {
    while (end < codes.length && counts.size < LEGEND_ROWS) {
      const code = networks.get(codes[end++].id)!;
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    const possible = counts.size >= LEGEND_ROWS && codes[end - 1].box.x0 - first.box.x0 <= first.height;
    const code = networks.get(first.id)!;
    const remaining = counts.get(code)! - 1;
    if (remaining) counts.set(code, remaining);
    else counts.delete(code);
    if (!possible || used.has(first.id)) return;
    // Codes are sorted by their left edge: a column's rows follow the first one within one text height.
    const column: Piece[] = [];
    for (let next = at; next < codes.length && codes[next].box.x0 - first.box.x0 <= first.height; next++) {
      const piece = codes[next];
      if (!used.has(piece.id) && Math.abs(piece.height - first.height) <= first.height * 0.3) column.push(piece);
    }
    column.sort((left, right) => left.box.y0 - right.box.y0);
    // Rows of one legend: each within four text heights of the one above.
    let run: Piece[] = [];
    const close = () => {
      if (new Set(run.map((piece) => networks.get(piece.id))).size >= LEGEND_ROWS) {
        run.forEach((piece) => used.add(piece.id));
        const h = first.height;
        zones.push({ kind: "légende", box: { x0: Math.min(...run.map((p) => p.box.x0)) - h, y0: run[0].box.y0 - 3 * h,
          x1: Math.max(...run.map((p) => p.box.x1)) + 40 * h, y1: run[run.length - 1].box.y1 + h } });
      }
    };
    for (const piece of column) {
      if (run.length && piece.box.y0 - run[run.length - 1].box.y1 > 4 * first.height) {
        close();
        run = [];
      }
      run.push(piece);
    }
    close();
  });
  return zones;
}

const TITLE_BLOCK_HEADING = /^(?:echelles?|indices?|ind|dates?|phases?|dessine(?:e|par)?|dessinateur|verifie(?:par)?|maitre(?:d)?ouvrage|maitrisedouvrage|maitredoeuvre|maitrisedoeuvre|moa|moe|planche|n(?:o|°)?(?:de)?plan|format|emetteur|modifications?|objetdelamodification|affaire|projet)$/;

/** The title block: three of its headings or more in the same quarter of the sheet, and around them. */
function titleBlockZones(pieces: readonly Piece[], size: { width: number; height: number }): Zone[] {
  const headings = pieces.filter((piece) => TITLE_BLOCK_HEADING.test(piece.compact.replace(/\d+$/, "")));
  const quarters = new Map<string, Piece[]>();
  for (const piece of headings) {
    const key = `${piece.box.x0 > size.width / 2 ? 1 : 0}:${piece.box.y0 > size.height / 2 ? 1 : 0}`;
    const quarter = quarters.get(key);
    if (quarter) quarter.push(piece);
    else quarters.set(key, [piece]);
  }
  return [...quarters.values()].filter((found) => new Set(found.map((piece) => piece.compact)).size >= TITLE_BLOCK_HEADINGS)
    .map((found) => {
      const margin = Math.min(size.width, size.height) * 0.03;
      return { kind: "cartouche" as const, box: { x0: Math.min(...found.map((p) => p.box.x0)) - margin, y0: Math.min(...found.map((p) => p.box.y0)) - margin,
        x1: Math.max(...found.map((p) => p.box.x1)) + margin, y1: Math.max(...found.map((p) => p.box.y1)) + margin } };
    });
}

const isDigit = (value: string | undefined) => value !== undefined && /\p{N}/u.test(value);
/** A number found is never a part of a longer one: no digit before a query that opens with one, nor after one that ends with one. */
const opensWell = (text: string, at: number, query: string) => !(isDigit(query[0]) && isDigit(text[at - 1]));
const endsWell = (text: string, end: number, query: string) => !(isDigit(query[query.length - 1]) && isDigit(text[end]));

// A spatial grid is needed only for adjoining pieces. The text stays searchable
// across visits without having to keep every sheet's cells in memory.
const grids = new WeakMap<Piece[], Map<number | string, Piece[]>>();
function gridFor(pieces: Piece[]) {
  const available = grids.get(pieces);
  if (available) return available;
  const grid = new Map<number | string, Piece[]>();
  for (const piece of pieces) {
    for (const key of cells(piece.box, 0)) {
      const cell = grid.get(key);
      if (cell) cell.push(piece);
      else grid.set(key, [piece]);
    }
  }
  grids.set(pieces, grid);
  return grid;
}

export function releasePlanSearchGrid(index: PlanSearchSheetIndex) {
  grids.delete(index.pieces);
}

export function planSearchNeighbours(index: PlanSearchSheetIndex, piece: Piece) {
  const grid = gridFor(index.pieces);
  const margin = NEIGHBOUR_HEIGHTS * piece.height, found = new Set<Piece>();
  for (const key of cells(piece.box, margin)) {
    for (const other of grid.get(key) ?? []) {
      const ratio = other.height / piece.height;
      if (other !== piece && ratio >= 0.5 && ratio <= 2 && boxesOverlap(piece.box, other.box, margin)) found.add(other);
    }
  }
  return [...found];
}

/**
 * Whether `next` can go on with `piece` as the estimator reads them: further along the same line, or on a line under it
 * (a stacked label, whatever its alignment), in the direction `piece` reads in, so a rotated label is read along its angle.
 */
function follows(piece: Piece, next: Piece) {
  const dx = next.x - piece.x, dy = next.y - piece.y;
  const along = dx * Math.cos(piece.angle) + dy * Math.sin(piece.angle);
  const across = -dx * Math.sin(piece.angle) + dy * Math.cos(piece.angle);
  return across > piece.height / 2 || (Math.abs(across) <= piece.height / 2 && along > 0);
}

/** How far apart, in text heights, two runs of one line are still one word: the PDF wrote « DN 400 » as « DN 40 », « 0 ». */
const GLUED_HEIGHTS = 0.15;

/** The pieces glued to `piece` on its line, right after it (`after`) or right before it: one word written in several runs. */
function glued(index: PlanSearchSheetIndex, piece: Piece, after: boolean) {
  const h = piece.height;
  return planSearchNeighbours(index, piece).filter((other) => Math.abs(other.box.y0 - piece.box.y0) <= h / 2
    && Math.abs(other.box.y1 - piece.box.y1) <= h / 2
    && (after ? other.box.x0 - piece.box.x1 : piece.box.x0 - other.box.x1) <= GLUED_HEIGHTS * h
    && (after ? other.box.x0 >= piece.box.x1 - GLUED_HEIGHTS * h : other.box.x1 <= piece.box.x0 + GLUED_HEIGHTS * h));
}

/**
 * A number found at the very edge of its piece, which a glued piece of the same line goes on with (« DN 40 » then « 0 »,
 * « B1 » then « 2 »): the number is longer than the one searched, so this is no hit.
 */
function numberGoesOn(index: PlanSearchSheetIndex, query: string, first: Piece, at: number, last: Piece, end: number) {
  const before = at === 0 && isDigit(query[0]) && glued(index, first, false).some((other) => isDigit(other.compact.at(-1)) || index.uncertain?.has(other.id));
  const after = end === last.compact.length && isDigit(query.at(-1))
    && glued(index, last, true).some((other) => isDigit(other.compact[0]) || index.uncertain?.has(other.id));
  return before || after;
}

// OCR tokens are horizontal in the rendered page. A reading must not jump over
// a token on the same line, even when it is too uncertain to be a result itself.
function skipsScanToken(left: Piece, right: Piece, neighbours: Piece[]) {
  const tolerance = left.height / 2;
  if (Math.abs(left.y - right.y) > tolerance) return false;
  return neighbours.some(other => other !== right && Math.abs(other.y - left.y) <= tolerance
    && other.x + other.width / 2 > left.x + left.width && other.x + other.width / 2 < right.x);
}

/** The hits of a query on one sheet, in reading order (top to bottom, then left to right). */
export function searchPlanSheet(index: PlanSearchSheetIndex, query: string): PlanSearchHit[] {
  return searchCompact(index, compactSearchText(query));
}

function searchCompact(index: PlanSearchSheetIndex, q: string): PlanSearchHit[] {
  if (q.length < PLAN_SEARCH_MIN_LENGTH) return [];
  const chains: Piece[][] = [];
  const whole = new Set<number>();
  const starts: Piece[] = [];
  const numericEdge = isDigit(q[0]) || isDigit(q.at(-1));
  for (const piece of index.pieces) {
    if (index.uncertain?.has(piece.id)) continue;
    const term = piece.compact;
    const first = term.indexOf(q[0]);
    if (first < 0) continue;
    // At or beyond this position there is room only for the beginning
    // of a match continued by a neighbouring run.
    const suffix = term.length - q.length + 1;
    if (first >= suffix || term.indexOf(q[0], suffix) >= 0) starts.push(piece);
    if (first >= suffix) continue;
    for (let at = term.indexOf(q, first); at >= 0; at = term.indexOf(q, at + 1)) {
      if (!numericEdge || (opensWell(piece.compact, at, q) && endsWell(piece.compact, at + q.length, q)
        && !numberGoesOn(index, q, piece, at, piece, at + q.length))) {
        chains.push([piece]);
        whole.add(piece.id);
        break;
      }
    }
  }
  // A query cut into pieces: the end of one piece opens it, the start of a neighbour goes on with it.
  const seen = new Set<string>();
  const extend = (chain: Piece[], rest: string, at: number) => {
    const previous = chain[chain.length - 1];
    const neighbours = planSearchNeighbours(index, previous);
    for (const next of neighbours) {
      if (!next.compact.startsWith(rest) && !rest.startsWith(next.compact)) continue;
      if (chain.includes(next) || !follows(previous, next) || index.uncertain?.has(next.id)) continue;
      if (index.uncertain && skipsScanToken(previous, next, neighbours)) continue;
      if (next.compact.startsWith(rest) && endsWell(next.compact, rest.length, q)
        && !numberGoesOn(index, q, chain[0], at, next, rest.length)) {
        const found = [...chain, next], key = found.map((piece) => piece.id).sort((a, b) => a - b).join(",");
        if (!seen.has(key) && !found.some((piece) => whole.has(piece.id))) chains.push(found);
        seen.add(key);
      } else if (chain.length + 1 < MAX_PIECES && rest.startsWith(next.compact)) {
        extend([...chain, next], rest.slice(next.compact.length), at);
      }
    }
  };
  for (const piece of starts) {
    const term = piece.compact;
    for (let at = term.indexOf(q[0], term.length - q.length + 1); at >= 0; at = term.indexOf(q[0], at + 1)) {
      if (q.startsWith(term.slice(at)) && opensWell(term, at, q)) extend([piece], q.slice(term.length - at), at);
    }
  }
  return planSearchHits(index, chains);
}

/** Shared page geometry, exclusions and reading order for literal searches and trade labels. */
export function planSearchHits(index: PlanSearchSheetIndex, chains: readonly Piece[][]): PlanSearchHit[] {
  const { width, height } = index.size;
  return chains.map((chain): PlanSearchHit => {
    // Build the identity, label and bounds in reading order without
    // allocating six intermediate arrays per occurrence.
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    let text = "", id = index.sheetId + ":";
    for (let i = 0; i < chain.length; i++) {
      const piece = chain[i];
      const bounds = piece.box;
      x0 = Math.min(x0, bounds.x0);
      y0 = Math.min(y0, bounds.y0);
      x1 = Math.max(x1, bounds.x1);
      y1 = Math.max(y1, bounds.y1);
      text += (i ? " " : "") + piece.text;
      id += (i ? "+" : "") + piece.id;
    }
    const box = { x0, y0, x1, y1 };
    const centre = { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 };
    const zone = index.zones.find((entry) => centre.x >= entry.box.x0 && centre.x <= entry.box.x1 && centre.y >= entry.box.y0 && centre.y <= entry.box.y1);
    return {
      id, sheetId: index.sheetId,
      text: text.slice(0, 120), box, zone: zone?.kind ?? null,
      planBox: { x0: box.x0 / width, y0: box.y0 / height, x1: box.x1 / width, y1: box.y1 / height },
    };
  }).sort((left, right) => left.box.y0 - right.box.y0 || left.box.x0 - right.box.x0);
}

export type PlanSearchSheet = { id: string; name: string; level: string | null };
export type PlanSearchGroup = { sheet: PlanSearchSheet; hits: PlanSearchHit[]; scan?: boolean };

/**
 * The hits of a query on every sheet, grouped by sheet in the sheets' order, only the sheets with a hit. A sheet not
 * indexed yet has no group unless its scan was explicitly read.
 */
export function searchPlanSheets(sheets: readonly PlanSearchSheet[], indexes: ReadonlyMap<string, PlanSearchSheetIndex>, query: string,
  scans?: ReadonlyMap<string, PlanSearchSheetIndex>) {
  return preparePlanSearch(query)(sheets, indexes, scans);
}

/** The PDF reader publishes sheets one by one. Keep only the current query's
 * results, keyed on the actual sheet index so a new reading replaces them. */
export function preparePlanSearch(query: string) {
  const term = compactSearchText(query);
  if (term.length < PLAN_SEARCH_MIN_LENGTH) return () => [];
  const prior = new WeakMap<PlanSearchSheetIndex, PlanSearchHit[]>();
  const search = (index: PlanSearchSheetIndex) => {
    const saved = prior.get(index);
    if (saved) return saved;
    const hits = searchCompact(index, term);
    prior.set(index, hits);
    return hits;
  };
  return (sheets: readonly PlanSearchSheet[], indexes: ReadonlyMap<string, PlanSearchSheetIndex>,
    scans?: ReadonlyMap<string, PlanSearchSheetIndex>) => sheets.flatMap((sheet): PlanSearchGroup[] => {
    const index = indexes.get(sheet.id);
    const hits = index ? search(index) : [];
    // Prefer exact PDF text. A mixed page must never appear twice for the same query.
    if (hits.length) return [{ sheet, hits }];
    const scan = scans?.get(sheet.id);
    if (!scan) return [];
    const images = search(scan).map(hit => ({ ...hit, id: "scan:" + hit.id }));
    return images.length ? [{ sheet, hits: images, scan: true }] : [];
  });
}
