import type { VectorPageExtraction, VectorText } from "@/lib/takeoff/vectors/extraction";
import { boxContains, distance, textCentre, type Box, type Point } from "@/lib/takeoff/vectors/geometry";
import { mergeTextLines, readMergedLabelBlocks, type LabelBlock } from "@/lib/takeoff/vectors/labels";
import { printedSize } from "@/lib/takeoff/vectors/vocabulary";
import type { FlowDirection, FlowPoint, FlowReading } from "./contracts";
import { flowArrows, type FlowArrow } from "./flow-arrows";
import { terminalColors } from "./flow-terminals";

// A title-block elevation is evidence for one floor only. It never gives a pipe length.
export function printedLevel(lines: readonly VectorText[]): FlowReading["level"] {
  const pattern = /^NIVEAU (BRUT|FINI) (NVP|NGF|IGN69) (SS ?\d{1,2}|RDC|R[+-]\d{1,2})\s*[:=]\s*([+-]?\d{1,4}(?:[.,]\d{1,3})?)\s*M?$/;
  let result: FlowReading["level"] = null;
  for (const { str } of lines) {
    const parts = pattern.exec(str.toUpperCase().trim().replace(/\s+/g, " "));
    if (!parts) continue;
    const label = parts[3].replace(" ", ""), altitude = Number(parts[4].replace(",", "."));
    const finish = parts[1] === "BRUT" ? "brut" : "fini";
    if (result && (result.label !== label || result.datum !== parts[2] ||
      result.finish !== finish || result.altitude_m !== altitude)) return null;
    result = { label, datum: parts[2], finish, altitude_m: altitude };
  }
  return result;
}

function direction(arrow: FlowArrow) {
  if (arrow.end.y < arrow.joint.y) return arrow.inbound ? "arrivee_haute" : "depart_haut";
  return arrow.inbound ? "arrivee_basse" : "depart_bas";
}
type Single = ReturnType<typeof direction>;
const signs = new Map<string, Single>([
  ["fluide venant du haut", "arrivee_haute"], ["fluide venant du bas", "arrivee_basse"],
  ["fluide allant vers le haut", "depart_haut"], ["fluide allant vers le bas", "depart_bas"],
]);

// Confirm the four conventions against the actual symbols printed left of their captions.
// Also exclude the following rows, which can show both arrows on a single legend example.
function signKey(lines: VectorText[], arrows: FlowArrow[]): Box[] | null {
  const keys: Box[] = [];
  const found = new Set<Single>();
  for (const line of lines) {
    const name = signs.get(line.str.trim().toLowerCase().replace(/\s+/g, " "));
    if (!name || line.height <= 0 || Math.abs(line.angle) > 0.1) continue;
    const h = line.height;
    const sample = arrows.filter(({ joint, end }) => {
      const left = line.x - (joint.x + end.x) / 2;
      return left > 0 && left < 8 * h && Math.abs((joint.y + end.y) / 2 - textCentre(line).y) < 1.15 * h;
    });
    // A duplicated shaft is still one sample. Distinct ends or opposite arrows remain ambiguous.
    const first = sample[0];
    if (first && sample.every(a => direction(a) === direction(first)
      && distance(a.joint, first.joint) <= 0.12 && distance(a.end, first.end) <= 0.12)) {
      if (direction(first) !== name) return null;
      found.add(name);
    }
    keys.push({ x0: line.x - 12 * h, x1: line.x + line.width, y0: line.y - 5 * h, y1: line.y + 12 * h });
    if (keys.length > 32) return null;
  }
  return found.size === signs.size ? keys : null;
}

function combined(directions: Set<Single>): FlowDirection | null {
  if (directions.size === 1) return [...directions][0];
  if (directions.size !== 2) return null;
  if (directions.has("arrivee_haute") && directions.has("depart_bas")) return "traversee_descendante";
  if (directions.has("arrivee_basse") && directions.has("depart_haut")) return "traversee_montante";
  return null;
}

function nearby(site: Point, labels: LabelBlock[]) {
  // Report only a standardised nearby label. Do not spread a DN over a tee or between networks.
  const possible = labels.map(block => ({ block, d: distance(block.centre, site) }))
    .filter(({ block, d }) => d <= Math.min(120, 17 * block.height)).sort((a, b) => a.d - b.d);
  const closest = possible[0];
  const networks = new Set<string>(), sizes = new Set<string>();
  for (const { block, d } of possible) {
    if (d > closest.d + 3 * closest.block.height) break;
    const { network, dn, notation, unlistedFluid } = block.label;
    // The local abbreviation EUH must never be merged into EU or silently classified as another network.
    const code = network ?? (unlistedFluid === "EUH" ? "EUH" : null);
    if (!code || block.superposed) return { nearby_network: null, nearby_size: null };
    networks.add(code);
    if (dn) sizes.add(printedSize(dn, notation));
  }
  const network = networks.size === 1 ? [...networks][0] : null;
  return { nearby_network: network, nearby_size: network && sizes.size === 1 ? [...sizes][0] : null };
}

export function readFlowPoints(p: VectorPageExtraction, excluded: Box[]): FlowReading {
  if (p.texts.length > 30_000 || p.paths.length > 1_000_000 || excluded.length > 200) return { status: "limit", level: null, points: [] };
  if (p.layers.some(l => !l.visible) || !p.paths.length || p.width <= 0 || p.height <= 0) return { status: "unsupported", level: null, points: [] };
  const onSheet = (pt: Point) => pt.x >= 0 && pt.y >= 0 && pt.x <= p.width && pt.y <= p.height;
  const lines = mergeTextLines(p.texts.filter(t => onSheet(textCentre(t))));
  const level = printedLevel(lines.filter(line => !excluded.some(box => boxContains(box, textCentre(line)))));
  const noLegend: FlowReading = { status: "no_legend", level, points: [] };
  const limit: FlowReading = { status: "limit", level, points: [] };
  if (!lines.some(line => /fluide\s+venant/i.test(line.str))) return noLegend;
  const arrows = flowArrows(p);
  if (!arrows) return limit;
  const keys = signKey(lines, arrows.filter(a => onSheet(a.joint) && onSheet(a.end)));
  if (!keys) return noLegend;
  const boxes = [...excluded, ...keys];
  const outside = (pt: Point) => !onSheet(pt) || boxes.some(box => boxContains(box, pt));
  const sites: { joint: Point; directions: Set<Single> }[] = [];
  for (const arrow of arrows) {
    if (outside(arrow.joint) || outside(arrow.end)) continue;
    const site = sites.find(other => distance(other.joint, arrow.joint) <= 0.12);
    if (site) site.directions.add(direction(arrow));
    else sites.push({ joint: arrow.joint, directions: new Set([direction(arrow)]) });
    if (sites.length > 500) return limit;
  }
  const colors = terminalColors(p, sites.map(s => s.joint));
  if (!colors) return limit;
  if (!colors.some(Boolean)) return { status: "read", level, points: [] };
  const labels = readMergedLabelBlocks(lines).filter(b => (b.label.network || b.label.unlistedFluid) && !outside(b.centre));
  if (labels.length > 2000) return limit;
  const points: FlowPoint[] = [];
  sites.forEach(({ joint, directions }, i) => {
    const kind = combined(directions), color = colors[i];
    if (!kind || !color) return;
    points.push({ direction: kind, color, ...nearby(joint, labels),
      x_pct: Math.round(joint.x / p.width * 10000) / 100, y_pct: Math.round(joint.y / p.height * 10000) / 100 });
  });
  points.sort((a, b) => a.y_pct - b.y_pct || a.x_pct - b.x_pct);
  return { status: "read", level, points };
}
