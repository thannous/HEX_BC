import { installationRegions } from "./bench/count-pins/propose";
import { isGrey, isNearWhite } from "./vectors/colors";
import type { CompactVectorPage, VectorPath, VectorText } from "./vectors/extraction";
import type { Point } from "./vectors/geometry";
import { readLegend } from "./vectors/legend";
import { buildPageModel } from "./vectors/page-model";
import { sampleHeading } from "./vectors/sample-heading";
import { networkOfLegendText, normalizeToken } from "./vectors/vocabulary";

const GRID = 512;
const MAX_MASK_CELLS = 32_000_000;
const MAX_SEGMENTS = 60_000;
const YIELD_POINTS = 262_144;
// readLegend compares the candidate rows against the texts and the coloured samples.
const MAX_ROW_COMPARISONS = 2_500_000;
type ZoneLegend = { onInstallation: ((point: Point) => boolean) | null; limited: boolean };
type SampleWindow = { text: VectorText; left: number; right: number; top: number; bottom: number };

/** Global exclusion of legend samples, even if a row straddles the edges of several zones. */
export async function zoneInstallationOf(page: CompactVectorPage): Promise<ZoneLegend> {
  const { texts, groups, pathRuns, points } = page;
  if (texts.length > 20_000) return { onInstallation: null, limited: true };
  if (!texts.length) return { onInstallation: () => true, limited: false };
  const titlesOnly = (limited = false) => {
    const heading = sampleHeading(texts);
    return { onInstallation: (point: Point) => !heading(point), limited };
  };
  const hidden = new Set(page.layers.filter((layer) => !layer.visible).map((layer) => layer.id));
  const colored = Uint8Array.from(groups, ({ layer, color }) =>
    Number((layer === null || !hidden.has(layer)) && !isGrey(color) && !isNearWhite(color)));
  if (!colored.some(Boolean)) return titlesOnly();

  // A conservative mask of possible sample rows. legendRowsAlong reads a sample up to
  // 41 heights either side of the text, with both endpoints within 2 heights of its
  // baseline. A split status label can span another 40 heights before its sample.
  const cells = new Uint8Array(GRID * GRID);
  const cell = (n: number, extent: number) => Math.min(GRID - 1, Math.max(0, Math.floor(n * GRID / extent)));
  let maxH = 0, maxW = 0;
  for (const { height, width } of texts) {
    maxH = Math.max(maxH, height);
    maxW = Math.max(maxW, Math.abs(width));
  }
  const windows: SampleWindow[] = [];
  let maskCells = 0;
  for (const text of texts) {
    const { str, height, width, angle, x, y } = text;
    const split = /EXIST|CONSERV|DEPOS/.test(normalizeToken(str));
    if (height <= 0 || (!split && !networkOfLegendText(str))) continue;
    const along = split ? 82 * maxH + maxW : 42 * height + Math.abs(width);
    const across = split ? 3 * maxH : 2 * height;
    const vertical = Math.abs(Math.sin(angle)) > 0.7;
    const dx = vertical ? across : along, dy = vertical ? along : across;
    const left = cell(x - dx, page.width), right = cell(x + dx, page.width);
    const top = cell(y - dy, page.height), bottom = cell(y + dy, page.height);
    maskCells += (right - left + 1) * (bottom - top + 1);
    if (maskCells > MAX_MASK_CELLS) return titlesOnly(true);
    windows.push({ text, left, right, top, bottom });
    for (let j = top; j <= bottom; j++) cells.fill(1, j * GRID + left, j * GRID + right + 1);
  }
  if (!windows.length) return titlesOnly();

  // Reuse the page's points and the original style indices. The legend reads
  // individual segments, so a long polyline need not be materialised in full.
  const paths: VectorPath[] = [];
  let start = 0, nextYield = YIELD_POINTS;
  for (let i = 0; i < pathRuns.length; i += 4) {
    const group = pathRuns[i], count = pathRuns[i + 2], end = start + pathRuns[i + 1] * count;
    if (colored[group]) {
      for (let first = start; first < end; first += count) {
        for (let k = first; k < first + count - 1; k++) {
          if (k >= nextYield) {
            await new Promise<void>((resolve) => setImmediate(resolve));
            nextYield = k + YIELD_POINTS;
          }
          const index = cell(points[2 * k + 1], page.height) * GRID + cell(points[2 * k], page.width);
          if (!cells[index]) continue;
          if (paths.length >= MAX_SEGMENTS) return titlesOnly(true);
          cells[index] = 2;
          paths.push({ group, start: k, count: 2, closed: false });
        }
      }
    }
    start = end;
    if (i > 0 && i % (4 * YIELD_POINTS) === 0) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  if (!paths.length) return titlesOnly();

  // Only charge rows with a possible coloured sample. Keep the other texts in
  // the model: they delimit the sample windows and determine the reading axis.
  const candidates = new Set<VectorText>();
  const hasSample = ({ left, right, top, bottom }: SampleWindow) => {
    for (let j = top; j <= bottom; j++) {
      for (let i = j * GRID + left; i <= j * GRID + right; i++) if (cells[i] === 2) return true;
    }
    return false;
  };
  let comparisons = 0;
  for (const window of windows) {
    if (!hasSample(window)) continue;
    comparisons += texts.length + paths.length;
    if (comparisons > MAX_ROW_COMPARISONS) return titlesOnly(true);
    candidates.add(window.text);
  }
  // Keep all groups and layers: a second ink on the same layer can disqualify a sample.
  const vector = { ...page, paths };
  const legend = readLegend(buildPageModel(vector), candidates);
  return { onInstallation: installationRegions(vector, { legend, networks: null }).onInstallation, limited: false };
}
