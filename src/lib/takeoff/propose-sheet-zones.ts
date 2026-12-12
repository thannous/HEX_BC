import type { VectorText } from "./vectors/extraction";
import { boxContains, boxesOverlap, textCentre, type Box } from "./vectors/geometry";
import { cartoucheScale } from "./vectors/scale";
import { MAX_SHEET_ZONES, type SheetZone } from "./sheet-zones";
import { printedFrames } from "./printed-scale-views";

type Paper = { width: number; height: number };
type Raster = Paper & { data: Uint8ClampedArray };
type Anchor = { x: number; y: number; ratio: number };

// Use the blankest strip between captions. Prefer a gap close to the next caption when
// the ratios are aligned at the left/bottom of the views, as on common CAD exports.
function separator(image: Raster, size: Paper, box: Box, horizontal: boolean, start: number, end: number, target: number) {
  const scale = horizontal ? image.height / size.height : image.width / size.width;
  const cross = horizontal ? image.width / size.width : image.height / size.height;
  const from = Math.ceil((horizontal ? box.x0 : box.y0) * cross);
  const to = Math.floor((horizontal ? box.x1 : box.y1) * cross);
  let best = Infinity, at = (start + end) / 2;
  for (let i = Math.ceil(start * scale); i <= end * scale; i++) {
    let ink = 0;
    for (let j = from; j < to; j++) {
      const k = (horizontal ? i * image.width + j : j * image.width + i) * 4;
      if (image.data[k + 3] > 128 && image.data[k] + image.data[k + 1] + image.data[k + 2] < 660) ink++;
    }
    const score = ink / Math.max(1, to - from) + 0.02 * Math.abs(i / scale - target) / (end - start);
    if (score < best) { best = score; at = i / scale; }
  }
  return at;
}

/** Editable proposals only. The strict printed-scale reader and the measurement engine never consume guesses. */
export function proposeSheetZones(image: Raster, size: Paper, words: VectorText[]): SheetZone[] {
  const { width, height } = size;
  const anchors: Anchor[] = [];
  for (const word of words) {
    if (!/1\s*[:/]/.test(word.str) || /(?:page|feuille|folio|planche|date)\b/i.test(word.str)) continue;
    const { scale, multipleScales } = cartoucheScale([word]);
    if (!scale || multipleScales) continue;
    const { x, y } = textCentre(word);
    if (!(x > 0 && y > 0 && x < width && y < height)) continue;
    const nearby = anchors.find(a => Math.abs(a.x - x) < width * .035 && Math.abs(a.y - y) < height * .04);
    if (nearby) {
      if (nearby.ratio !== scale.denominator) nearby.ratio = 0;
      continue;
    }
    anchors.push({ x, y, ratio: scale.denominator });
    if (anchors.length > MAX_SHEET_ZONES) return [];
  }
  if (!anchors.length) return [];
  const frames = printedFrames(image, size);
  const zones: SheetZone[] = [];
  const lowerCaptions = Math.max(...anchors.map(a => a.y)) > height * .83;
  function split(box: Box, group: Anchor[]) {
    if (group.length === 1) {
      const anchor = group[0];
      const frame = frames.filter(f => boxContains(f, anchor) &&
        !anchors.some(a => a !== anchor && boxContains(f, a)) && !zones.some(z => boxesOverlap(z.bounds, f)))
        .sort((a, b) => (a.x1 - a.x0) * (a.y1 - a.y0) - (b.x1 - b.x0) * (b.y1 - b.y0))[0];
      const bounds = frame ?? box;
      if (bounds.x1 - bounds.x0 >= 2 && bounds.y1 - bounds.y0 >= 2)
        zones.push({ bounds, ratio: anchor.ratio, include: false });
      return;
    }
    const gaps = (["y", "x"] as const).flatMap(axis => {
      const sorted = [...group].sort((a, b) => a[axis] - b[axis]);
      return sorted.slice(1).map((b, i) => {
        const a = sorted[i][axis], gap = b[axis] - a;
        return { axis, a, gap, score: gap / (axis === "y" ? height : width), sorted, index: i + 1 };
      });
    });
    const { axis, a, gap, sorted, index } = gaps.sort((a, b) => b.score - a.score)[0];
    const horizontal = axis === "y";
    const target = horizontal ? (lowerCaptions ? .09 : .5) : (sorted[0].x - box.x0 < width * .12 ? .89 : .5);
    const cut = separator(image, size, box, horizontal, a + gap * .06, a + gap * .94, a + gap * target);
    const pad = Math.min(gap * .025, (horizontal ? height : width) * .004);
    split({ ...box, [axis + "1"]: cut - pad }, sorted.slice(0, index));
    split({ ...box, [axis + "0"]: cut + pad }, sorted.slice(index));
  }
  split({ x0: 0, y0: 0, x1: width, y1: height }, anchors);
  // A strong printed frame may extend past a provisional separator. Avoid a conflicting draft.
  if (zones.some((zone, i) => zones.slice(0, i).some(other => boxesOverlap(other.bounds, zone.bounds)))) {
    frames.length = zones.length = 0;
    split({ x0: 0, y0: 0, x1: width, y1: height }, anchors);
  }
  return zones;
}
