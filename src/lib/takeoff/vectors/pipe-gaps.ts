import { isAirNetwork, type NetworkCode } from "../trade-keys";
import { foldSubNetwork, subNetworkOfLabel, type PipeLabel } from "./vocabulary";
import type { LabelBlock } from "./labels";
import { distanceToSegment, SegmentIndex, type Point, type Segment } from "./geometry";

/** The printed tips, and the corner actually traversed for a dashed elbow. */
export type PipeBridge = { kind: "crossing" | "text" | "dash" | "hidden"; from: Point; to: Point; via?: Point };
export const CROSSING_GAP_PT = 6;
export const LABEL_GAP_PT = 64;

export function bridgeSummary(bridges: readonly PipeBridge[]) {
  const count = (kind: PipeBridge["kind"]) => bridges.reduce((n, bridge) => n + Number(bridge.kind === kind), 0);
  const crossings = count("crossing"), texts = count("text"), dashes = count("dash"), hidden = count("hidden");
  return [
    crossings && `${crossings} croisement${crossings > 1 ? "s" : ""}`,
    texts && `${texts} passage${texts > 1 ? "s" : ""} sous texte`,
    dashes && `${dashes} intervalle${dashes > 1 ? "s" : ""} entre tirets`,
    hidden && `${hidden} passage${hidden > 1 ? "s" : ""} masqué${hidden > 1 ? "s" : ""}`,
  ].filter(Boolean).join(", ");
}

/** Direction points out of the ink. Distances below are in sheet points in both readers. */
export function pipeTip(line: Segment, end: 0 | 1) {
  const dx = (line.x1 - line.x0) * (end ? 1 : -1), dy = (line.y1 - line.y0) * (end ? 1 : -1);
  const length = Math.hypot(dx, dy);
  const at = end ? { x: line.x1, y: line.y1 } : { x: line.x0, y: line.y0 };
  return { at, length, x: dx / length, y: dy / length };
}
type Tip = ReturnType<typeof pipeTip>;
const along = (tip: Tip, point: Point) => (point.x - tip.at.x) * tip.x + (point.y - tip.at.y) * tip.y;
const aside = (tip: Tip, point: Point) => (point.x - tip.at.x) * tip.y - (point.y - tip.at.y) * tip.x;
const parallel = (a: Tip, text: LabelBlock) => Math.abs(a.x * Math.cos(text.angle) + a.y * Math.sin(text.angle)) >= 0.996;

export type NearbyLabels = (point: Point, radius: number) => LabelBlock[];
export function gapLabels(labels: readonly LabelBlock[]): NearbyLabels {
  const index = new SegmentIndex(labels.map(({ centre: { x, y } }) => ({ x0: x, y0: y, x1: x, y1: y })), 1, 64);
  return (point: Point, radius: number) => index.near(point, radius).map(id => labels[id]);
}

/** Bound work and reject very long or dense ambiguous rails instead of sampling one label. */
export function marksOnTip(tip: Tip, near: NearbyLabels): LabelBlock[] | null {
  if (tip.length > 5000) return null;
  const matches = new Set<LabelBlock>();
  for (let t = 0; t < tip.length; t += 96) {
    const centre = { x: tip.at.x - (t + 48) * tip.x, y: tip.at.y - (t + 48) * tip.y };
    const blocks = near(centre, 80);
    if (blocks.length > 128) return null;
    for (const block of blocks) if (inlineAtTip(tip, block)) matches.add(block);
  }
  return [...matches];
}

function inlineAtTip(tip: Tip, block: LabelBlock) {
  const t = along(tip, block.centre);
  return parallel(tip, block) && t <= 0 && t >= -tip.length && Math.abs(aside(tip, block.centre)) <= 2 * block.height;
}

/** One inline pipe label must actually cover the blank. A nearby label or a room name is no evidence. */
export function gapLabel(a: Tip, b: Tip, labels: readonly LabelBlock[]) {
  const gap = along(a, b.at);
  const printed = labels.filter(block => {
    const t = along(a, block.centre);
    if (!parallel(a, block) || t <= 0 || t >= gap || Math.abs(aside(a, block.centre)) > 0.48 * block.height) return false;
    const width = block.glyphs[0]?.width ?? 0;
    return gap <= width + 2 * block.height && width >= gap * 0.5 && width <= gap + block.height
      && Math.abs(t - gap / 2) <= Math.min(block.height, gap * 0.2);
  });
  const label = printed.length === 1 ? printed[0] : null;
  return label && !label.superposed && !label.heldTint && !label.unlistedTarget && label.glyphs.length === 1
    && (label.label.dn !== null || label.label.network !== null) ? label : null;
}

type Mark = Pick<PipeLabel, "network" | "dn" | "material" | "insulated"> &
  { notation?: PipeLabel["notation"]; label: string | null };

/** No parent/member shortcut, even between two labels of the same colour. */
export function pipeIdentity(blocks: readonly LabelBlock[], marks: readonly Mark[] = []): NetworkCode | null {
  if (blocks.some(b => b.superposed || b.heldTint || b.unlistedTarget || b.label.unlistedFluid)) return null;
  const evidence = [...marks, ...blocks.map(b => ({ ...b.label, label: b.text }))];
  const network = evidence.find(e => e.network)?.network;
  if (!network || isAirNetwork(network) || evidence.some(e => e.network && e.network !== network)) return null;
  for (const key of ["dn", "notation", "material"] as const) {
    if (new Set(evidence.map(e => e[key]).filter(value => value != null)).size > 1) return null;
  }
  if (new Set(evidence.filter(e => e.dn !== null && e.network).map(e => e.insulated)).size > 1) return null;
  const heads = evidence.map(e => subNetworkOfLabel(e.label, network)).filter((s): s is string => !!s);
  return new Set(heads.map(foldSubNetwork)).size <= 1 ? network : null;
}

/** The same blank within 20 %, or half a point on short dashes. */
export function regularBlank(gap: number, pitch: number) {
  return Math.abs(gap - pitch) <= Math.max(0.5, 0.2 * pitch);
}

/** A continuous dash pattern is not proof of a shared fluid. Read all straight
 * portions including the gaps, since a label can fall between two dashes. */
export function acceptsDashLabels(points: readonly Point[], near: NearbyLabels, expected?: NetworkCode | null) {
  const blocks = new Set<LabelBlock>();
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const found = marksOnTip(pipeTip({ x0: a.x, y0: a.y, x1: b.x, y1: b.y }, 1), near);
    if (!found) return false;
    for (const block of found) if (block.label.network || block.label.unlistedFluid) blocks.add(block);
  }
  if (!blocks.size) return true;
  // The automatic reader subsequently splits a continuous dashed pipe at
  // printed reducers. Different sizes of that one fluid are legitimate here.
  const network = expected ?? [...blocks][0].label.network;
  if (!network) return false;
  const heads = new Set<string>();
  for (const block of blocks) {
    if (block.label.network !== network || block.label.unlistedFluid) return false;
    const sub = subNetworkOfLabel(block.text, network);
    if (sub) heads.add(foldSubNetwork(sub));
  }
  return heads.size <= 1;
}

export function alignedGap(a: Tip, b: Tip) {
  const gap = along(a, b.at);
  if (!(a.x * b.x + a.y * b.y < -0.9998 && gap > 1 && gap <= LABEL_GAP_PT)) return null;
  if (Math.min(a.length, b.length) < Math.max(6, gap / 2)) return null;
  if (Math.abs(aside(a, b.at)) > 0.2 || Math.abs(aside(b, a.at)) > 0.2) return null;
  return gap;
}

/** A crossing continues on both sides, inside the middle half of the blank. Never follow the crossing stroke. */
export function crossesGap(tip: Tip, gap: number, line: Segment) {
  const start = { x: line.x0, y: line.y0 }, end = { x: line.x1, y: line.y1 };
  const n = aside(tip, start), m = aside(tip, end);
  if (n * m >= 0 || Math.min(Math.abs(n), Math.abs(m)) < Math.max(3, gap)) return false;
  const t = along(tip, start), u = along(tip, end);
  if (Math.abs(t - u) > Math.abs(n - m)) return false;
  const at = t + (u - t) * n / (n - m);
  return at > gap * 0.25 && at < gap * 0.75;
}

/** Reject tees, competing crossings and ink inside an apparent blank in either reader. */
export function gapIsClear(bridge: PipeBridge, a: Tip, gap: number | null, network: NetworkCode,
  others: readonly number[], line: (id: number) => Segment, crossingNetwork: (id: number) => NetworkCode | null) {
  const { from, to, via } = bridge;
  const middle = via ?? { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const radius = Math.max(Math.hypot(from.x - middle.x, from.y - middle.y), Math.hypot(to.x - middle.x, to.y - middle.y));
  const through = others.filter(id => distanceToSegment(middle, line(id)) <= radius + 0.25);
  if (bridge.kind !== "crossing") return through.length === 0;
  if (through.length !== 1 || gap === null || !crossesGap(a, gap, line(through[0]))) return false;
  const crossing = crossingNetwork(through[0]);
  return crossing !== null && crossing !== network;
}

/** Two independently regular series stop either side of a right angle. Charge the two legs, not the diagonal. */
export function dashElbow(a: Tip, b: Tip, firstGap: number, secondGap: number): PipeBridge | null {
  if (Math.abs(a.x * b.x + a.y * b.y) > 0.015 || Math.min(firstGap, secondGap) <= 1 || Math.max(firstGap, secondGap) > 10) return null;
  const tolerance = Math.max(0.35, 0.1 * Math.min(firstGap, secondGap));
  if (Math.abs(firstGap - secondGap) > tolerance) return null;
  const ca = along(a, b.at), cb = along(b, a.at);
  if (Math.min(ca, cb) <= 0.25 || Math.abs(ca + cb - firstGap) > tolerance || Math.abs(ca + cb - secondGap) > tolerance) return null;
  return { kind: "dash", from: a.at, to: b.at, via: { x: a.at.x + ca * a.x, y: a.at.y + ca * a.y } };
}
