import { isPen } from "@/lib/takeoff/vectors/colors";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { angleGap, boxArea, distanceToSegment, emptyBox, extendBox, orientation, orientationGap, type Box, type Point, type SegmentIndex } from "@/lib/takeoff/vectors/geometry";
import { isPipeSizeAlone, usualWriting } from "@/lib/takeoff/vectors/label-writings";
import { parsePipeLabel, type PipeLabel } from "@/lib/takeoff/vectors/vocabulary";

// Pipe labels of a page (TI-662 step 4). Text lines of one label (same angle
// and height within 30 %, the next line 0.9 to 1.7 heights below, overlapping
// along the baseline) form a block, read as one label: network, material, DN
// (vocabulary.ts); a line naming its own network starts another block. A
// block that names neither a network nor a DN is no label.
// Superposed labels (glyph boxes of two different blocks covering ≥ 30 % of
// the smaller) are flagged illegible: they are still attached by geometry and
// position, and a block whose reading is incomplete stays « à revoir ».

export type LabelBlock = {
  text: string;
  label: PipeLabel;
  /** Baseline direction (radians) and line height (pt). */
  angle: number;
  height: number;
  centre: Point;
  box: Box;
  /** Glyph boxes of the lines (axis-aligned), for leader search and superposition. */
  lines: Box[];
  /** Printed lines, in their true orientation, through which a leader may start. */
  glyphs: readonly VectorText[];
  superposed: boolean;
  /** Physical end of an unlisted fluid's leader and the page groups it actually touches; `retargeted`: a tie broken (classify.ts strayLeaderLanding). */
  unlistedTarget?: { tip: Point; groups: number[]; retargeted?: true };
  /**
   * A label held from the votes because its leader's tip touches a detached tint (label-votes.ts): the tip. Fallback
   * evidence: it may still size a measured run of the label's own network whose band holds the tip, where no label is
   * attached to that run directly; it never cuts a run (run-labels.ts splitAtLabelChanges, measure.ts).
   */
  heldTint?: { tip: Point };
};

/** Strokes close enough and parallel to the label to be an inline inscription. */
export function inlineLabelStrokes(block: LabelBlock, index: SegmentIndex) {
  const reach = 2.5 * block.height;
  const angle = ((block.angle % Math.PI) + Math.PI) % Math.PI;
  return index.near(block.centre, reach).flatMap((id) => {
    const segment = index.segments[id];
    if (orientationGap(orientation(segment), angle) > Math.PI / 18) return [];
    const distance = distanceToSegment(block.centre, segment);
    return distance <= reach ? [{ id, distance }] : [];
  });
}

/** The axis-aligned box of a printed text: from its baseline start along its angle, its glyphs rising across it. */
export function glyphBox(text: VectorText): Box {
  const c = Math.cos(text.angle), s = Math.sin(text.angle);
  // Baseline from (x, y) along (c, s); the glyphs rise along (s, -c) in page space (y down).
  const box = emptyBox();
  const endX = text.x + c * text.width, endY = text.y + s * text.width;
  const upX = s * text.height, upY = c * text.height;
  extendBox(box, text.x, text.y);
  extendBox(box, endX, endY);
  extendBox(box, text.x + upX, text.y - upY);
  extendBox(box, endX + upX, endY - upY);
  return box;
}

function overlap(left: Box, right: Box) {
  const width = Math.min(left.x1, right.x1) - Math.max(left.x0, right.x0);
  const height = Math.min(left.y1, right.y1) - Math.max(left.y0, right.y0);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * Text items on one baseline (same angle and height within 30 %, baseline offset under 0.25 height, the next
 * starting within 1.5 heights after the previous end) form one line: pdfjs splits a label at font changes.
 */
/** Buckets of 0.04 rad around the circle: keys −DIRECTION_KEYS … DIRECTION_KEYS − 1, ±π in one bucket. */
const DIRECTION_KEYS = Math.round(Math.PI / 0.04);

/** The neighbour of a direction bucket, around the circle (the last one is next to the first). */
function nextKey(key: number, step: 1 | -1) {
  const next = key + step;
  return next >= DIRECTION_KEYS ? next - 2 * DIRECTION_KEYS : next < -DIRECTION_KEYS ? next + 2 * DIRECTION_KEYS : next;
}

/**
 * The buckets whose texts may lie within 0.02 rad of a bucket's: its two neighbours and, beside the bucket at ±π
 * (2π is not a multiple of 0.04 rad, so that one is 0.0032 rad wide), the bucket past it on the other side.
 */
function poolKeys(key: number) {
  const keys = [key, nextKey(key, 1), nextKey(key, -1)];
  if (nextKey(key, 1) === -DIRECTION_KEYS) keys.push(nextKey(-DIRECTION_KEYS, 1));
  if (nextKey(key, -1) === -DIRECTION_KEYS) keys.push(nextKey(-DIRECTION_KEYS, -1));
  return keys;
}

/** The texts a bucket's texts are compared with (poolKeys), in no particular order. */
function poolOf(buckets: ReadonlyMap<number, number[]>, key: number) {
  return poolKeys(key).flatMap((entry) => buckets.get(entry) ?? []);
}

/** Texts of one direction (within 0.02 rad, a bucket of 0.04 rad and its neighbour, across ±π), as the merges compare them. */
function byDirection(items: readonly VectorText[]) {
  const buckets = new Map<number, number[]>();
  items.forEach((item, index) => {
    const turned = Math.round(Math.atan2(Math.sin(item.angle), Math.cos(item.angle)) / 0.04);
    const key = turned >= DIRECTION_KEYS ? turned - 2 * DIRECTION_KEYS : turned;
    const list = buckets.get(key);
    if (list) list.push(index);
    else buckets.set(key, [index]);
  });
  return buckets;
}

const sameStyle = (left: VectorText, right: VectorText) =>
  angleGap(left.angle, right.angle) <= 0.02 && Math.abs(left.height - right.height) <= 0.3 * Math.max(left.height, right.height);

// On horizontal baselines the sorted offsets are exactly x (or y for
// stacks). Skip large runs of marks in the same column or row. Keep the
// subtraction in the same order as the final geometric test.
function skipShortGaps(offsets: readonly number[], from: number, minimum: number) {
  const origin = offsets[from];
  let low = from + 1, high = offsets.length;
  // A short run costs less to scan than to bisect.
  const probe = low + 8;
  if (probe >= high || offsets[probe] - origin >= minimum) return low;
  low = probe + 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid] - origin < minimum) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function mergeTextLines(texts: readonly VectorText[]): VectorText[] {
  return mergeRuns(texts);
}

/** A source text of a merged line, and the characters [start, end) it gave the line's string (a space between runs is no run's). */
export type MergedTextRun = { text: VectorText; start: number; end: number };

/** mergeTextLines, each line with the source runs it was made of, in order: a place in the line maps back to its own run. */
export function mergeTextLineRuns(texts: readonly VectorText[]): Array<{ line: VectorText; runs: MergedTextRun[] }> {
  const runs: MergedTextRun[][] = [];
  return mergeRuns(texts, runs).map((line, i) => ({ line, runs: runs[i] }));
}

// Most readers need no map from the line back to its original glyphs.
function mergeRuns(texts: readonly VectorText[], sources?: MergedTextRun[][]) {
  const items = texts.filter((text) => text.height > 0 && text.str.trim().length > 0);
  const used = new Uint8Array(items.length);
  const lines: VectorText[] = [];
  const buckets = byDirection(items);
  // Each bucket's pool, in the order of its own reading direction (an upward label starts at its bottom).
  const pools = [...buckets.entries()].sort(([left], [right]) => left - right).map(([key, own]) => {
    const c = Math.cos(key * 0.04), s = Math.sin(key * 0.04);
    const along = (index: number) => items[index].x * c + items[index].y * s;
    const pool = poolOf(buckets, key).sort((left, right) => along(left) - along(right));
    return { mine: new Set(own), pool, offsets: pool.map(along), horizontal: key === 0 };
  });
  // The pieces after `position` in a pool that the line starting there may take, in order, while `take` accepts them.
  // The cut-off follows the pool's own order (along the bucket's direction, within 0.02 rad of the line's): a piece
  // the line may still take lies at most its reach plus that tilt across a quarter height further. Measured along
  // the line's own angle instead, a text far off its baseline could end the search early.
  const follow = (entry: (typeof pools)[number], position: number, take: (line: VectorText, piece: number, forward: number) => VectorText | null) => {
    const { pool, offsets } = entry;
    let line: VectorText = items[pool[position]];
    const lc = Math.cos(line.angle), ls = Math.sin(line.angle);
    const origin = offsets[position];
    const first = entry.horizontal && line.angle === 0 ? skipShortGaps(offsets, position, line.width - 0.5 * line.height) : position + 1;
    for (let next = first; next < pool.length; next += 1) {
      const candidate = pool[next];
      if (offsets[next] - origin > line.width + 1.5 * line.height + 0.25 * line.height * Math.sin(0.02)) break;
      if (used[candidate]) continue;
      const piece = items[candidate];
      const dx = piece.x - line.x, dy = piece.y - line.y;
      const forward = dx * lc + dy * ls, across = -dx * ls + dy * lc;
      if (Math.abs(across) > 0.25 * line.height || forward > line.width + 1.5 * line.height || forward < line.width - 0.5 * line.height
        || !sameStyle(piece, line)) continue;
      line = take(line, candidate, forward) ?? line;
    }
    return line;
  };
  // A piece that continues another one on its baseline starts no line while that one may still take it, whichever
  // bucket is read first (a label straddling two buckets, or on either side of ±π): those pieces start lines last.
  const continues = new Uint8Array(items.length);
  for (const entry of pools) {
    for (const position of entry.pool.keys()) {
      follow(entry, position, (_line, piece) => {
        continues[piece] = 1;
        return null;
      });
    }
  }
  for (const late of [false, true]) {
    for (const entry of pools) {
      for (const [position, start] of entry.pool.entries()) {
        if (used[start] || !entry.mine.has(start) || (!late && continues[start])) continue;
        used[start] = 1;
        const runs = sources ? [{ text: items[start], start: 0, end: items[start].str.length }] : undefined;
        const line = follow(entry, position, (line, piece, forward) => {
          used[piece] = 1;
          const offset = line.str.length + (forward > line.width + 0.15 * line.height ? 1 : 0);
          runs?.push({ text: items[piece], start: offset, end: offset + items[piece].str.length });
          return { ...line, str: `${line.str}${offset > line.str.length ? " " : ""}${items[piece].str}`, width: forward + items[piece].width };
        });
        if (runs) sources?.push(runs);
        lines.push(line === items[start] ? { ...line } : line);
      }
    }
  }
  return lines;
}

/**
 * The stacks of merged lines that read as one label: lines of one direction and style (same angle and height within
 * 30 %), the next line 0.9 to 1.7 heights below a line's baseline and overlapping it along that baseline, joined
 * transitively. `startsAnother` keeps a line out of the stack above it (it may still head its own). Each stack is the
 * indices of its lines, in the order of their first line; a line alone is a stack of one.
 */
export function stackedLineGroups(lines: readonly VectorText[], startsAnother?: (line: VectorText, above: VectorText) => boolean): number[][] {
  const parent = lines.map((_, index) => index);
  const find = (index: number) => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  // Lines of one direction, ordered across it (the next line of a label is 0.9 to 1.7 heights « below » its baseline).
  const buckets = byDirection(lines);
  for (const [key, own] of buckets) {
    const mine = new Set(own);
    const pool = poolOf(buckets, key);
    const c = Math.cos(key * 0.04), s = Math.sin(key * 0.04);
    const downOf = (index: number) => -lines[index].x * s + lines[index].y * c;
    pool.sort((left, right) => downOf(left) - downOf(right));
    const offsets = pool.map(downOf);
    // A line's own normal lies within 0.02 rad of the bucket's: across it, a next line offset along by up to the
    // widest line of the pool sits that far times sin(0.02) further than its own spacing.
    const tilt = pool.reduce((max, index) => Math.max(max, lines[index].width), 0) * Math.sin(0.02);
    for (let a = 0; a < pool.length; a += 1) {
      if (!mine.has(pool[a])) continue;
      const first = lines[pool[a]];
      const h = first.height, base = offsets[a];
      const fc = Math.cos(first.angle), fs = Math.sin(first.angle);
      const start = key === 0 && first.angle === 0 ? skipShortGaps(offsets, a, 0.9 * h) : a + 1;
      for (let b = start; b < pool.length; b += 1) {
        const second = lines[pool[b]];
        if (offsets[b] - base > 1.8 * h + tilt) break;
        const dx = second.x - first.x, dy = second.y - first.y;
        const along = dx * fc + dy * fs;
        const down = -dx * fs + dy * fc; // perpendicular, positive below the baseline in page space
        if (down < 0.9 * h || down > 1.7 * h) continue;
        if (along > first.width || along + second.width < 0 || !sameStyle(first, second)) continue;
        if (startsAnother?.(second, first)) continue;
        parent[find(pool[b])] = find(pool[a]);
      }
    }
  }
  const groups = new Map<number, number[]>();
  lines.forEach((_, index) => {
    const root = find(index);
    const group = groups.get(root);
    if (group) group.push(index);
    else groups.set(root, [index]);
  });
  return [...groups.values()];
}

type LabelReading = { alsoKeeps?: (text: string) => boolean; alsoStarts?: (line: string) => boolean; air?: boolean; writings?: boolean };

/**
 * Another reader of the labels (« Postes compatibles » reads a network after the size, an ID/OD pair, « Cuivre 20/22 EF »)
 * may give `alsoKeeps`, a block the pipe label leaves out that it still takes, and `alsoStarts`, a line that starts
 * another label for it; the vector reading gives neither. `air`: the vector reading's measure also reads the air ducts'
 * labels (vocabulary.ts parsePipeLabel); the other readers do not. `writings`: it also reads the other ways a label is
 * written (label-writings.ts), and a size under another one is another pipe's label.
 */
export function readLabelBlocks(texts: readonly VectorText[],
  reading: LabelReading = {}): LabelBlock[] {
  return readMergedLabelBlocks(mergeTextLines(texts), reading);
}

/** For readers which already need the merged lines of the same page. */
export function readMergedLabelBlocks(lines: readonly VectorText[],
  reading: LabelReading = {}): LabelBlock[] {
  const { alsoKeeps, alsoStarts, air, writings } = reading;
  // A line that names its own network starts another label (two pipes labelled side by side).
  const starts = new Map<string, boolean>();
  // Parsing options are fixed within one call. Give each block its own label.
  const parsed = new Map<string, PipeLabel>();
  const parse = (text: string) => {
    const known = parsed.get(text);
    if (known) return known;
    const value = parsePipeLabel(writings ? usualWriting(text) : text, { air });
    if (text.length <= 128 && parsed.size < 2048) parsed.set(text, value);
    return value;
  };
  const groups = stackedLineGroups(lines, (line, above) => {
    const nextLabel = parse(line.str);
    if (nextLabel.network !== null || nextLabel.unlistedFluid) return true;
    // Two lines in two pens of the drawing are two pipes' labels, or a pipe's label and the « + + » of the line under it.
    if (writings && isPen(line.color) && isPen(above.color) && line.color !== above.color) return true;
    if (writings && nextLabel.dn !== null && isPipeSizeAlone(line.str) && parse(above.str).dn !== null) return true;
    if (!alsoStarts) return false;
    if (!starts.has(line.str)) starts.set(line.str, alsoStarts(line.str));
    return starts.get(line.str)!;
  });
  const blocks: LabelBlock[] = [];
  for (const members of groups) {
    const sorted = members.map((index) => lines[index]).sort((left, right) => {
      const c = Math.cos(left.angle), s = Math.sin(left.angle);
      return (-(left.x) * s + left.y * c) - (-(right.x) * s + right.y * c) || left.x - right.x;
    });
    const text = sorted.map((line) => line.str.trim()).join(" ").replace(/\s+/g, " ");
    const label = parse(text);
    if (label.network === null && !label.unlistedFluid && label.dn === null && !alsoKeeps?.(text)) continue;
    const boxes = sorted.map(glyphBox);
    const box = emptyBox();
    for (const entry of boxes) {
      extendBox(box, entry.x0, entry.y0);
      extendBox(box, entry.x1, entry.y1);
    }
    blocks.push({ text, label: { ...label }, angle: sorted[0].angle, height: sorted[0].height,
      centre: { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 }, box, lines: boxes, glyphs: sorted, superposed: false });
  }
  markSuperposed(blocks, writings ? completing : () => false);
  return blocks;
}

/** A name without a size and a size without a name: the size printed over the name its line repeats contradicts nothing. */
const completing = ({ label: one }: LabelBlock, { label: other }: LabelBlock) => !one.unlistedFluid && !other.unlistedFluid
  && (one.network === null) !== (other.network === null) && (one.dn === null) !== (other.dn === null) && (one.network === null) === (one.dn !== null);

/** Only intersecting blocks can share printed area. Sweep in the direction
 * that separates the most labels, including on a single row or column. */
function markSuperposed(blocks: LabelBlock[], harmless: (one: LabelBlock, other: LabelBlock) => boolean) {
  if (blocks.length < 2 || blocks.every((block) => block.text === blocks[0].text)) return;
  const extent = emptyBox();
  let widths = 0, heights = 0;
  const order = blocks.map(({ box }, i) => {
    extendBox(extent, box.x0, box.y0);
    extendBox(extent, box.x1, box.y1);
    widths += box.x1 - box.x0;
    heights += box.y1 - box.y0;
    return i;
  });
  const horizontal = (extent.x1 - extent.x0) * heights > (extent.y1 - extent.y0) * widths;
  const start = horizontal ? "x0" : "y0", end = horizontal ? "x1" : "y1";
  order.sort((a, b) => blocks[a].box[start] - blocks[b].box[start]);
  const areas = blocks.map((block) => block.lines.reduce((sum, line) => sum + boxArea(line), 0));
  for (const [i, first] of order.entries()) {
    const left = blocks[first];
    for (let j = i + 1; j < order.length; j++) {
      const second = order[j], right = blocks[second];
      if (right.box[start] >= left.box[end]) break;
      if ((left.superposed && right.superposed) || left.text === right.text || !overlap(left.box, right.box) || harmless(left, right)) continue;
      // Preserve source order even for sums exactly at the 30% threshold.
      const a = Math.min(first, second), b = Math.max(first, second);
      const smaller = Math.min(areas[a], areas[b]);
      const shared = blocks[a].lines.reduce((sum, lhs) => sum + blocks[b].lines.reduce((inner, rhs) => inner + overlap(lhs, rhs), 0), 0);
      if (smaller > 0 && shared >= 0.3 * smaller) {
        left.superposed = true;
        right.superposed = true;
      }
    }
  }
}
