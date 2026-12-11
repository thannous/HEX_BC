import { readItemKey } from "../bench/item-keys";
import { passesProfile } from "../vectors/pipe-profile";
import { clueFromLabel, hasConflictingNominalSizes } from "../poste-preselection";
import { PLAN_TRACE_LIMITS } from "./contracts";
import type { DrawnStrokes } from "./drawn-strokes";
import { isDarkColor, isGrey } from "../vectors/colors";
import { distanceToSegment, SegmentIndex, type Box, type Point, type Segment } from "../vectors/geometry";
import { traceLeaderTips } from "../vectors/label-leaders";
import { foldSubNetwork, subNetworkOfLabel } from "../vectors/vocabulary";
import type { LabelBlock } from "../vectors/labels";
import { bundle, dropCapsAndFittings, type RawSegment, type Run } from "../vectors/run-bundling";
import { runSegment } from "../vectors/pipe-strokes";
import { createPipeTraceIndex } from "../vectors/pipe-trace";
import type { NetworkCode } from "../trade-keys";

export type PipeEvidence = { text: string; box: Box };
export type PipeProposal = { continuity?: string; dn: number; network: NetworkCode; points: Point[]; proof: PipeEvidence[]; constraintLabels: string[] };
export type PipeSearch = { dn: number; network?: NetworkCode };
type Landing = { block: LabelBlock; tip: Point; group: string; ambiguous: boolean; singleTarget: boolean };
type Axis = { line: Segment; width: number };
const inkTolerance = 2.5;
const round = (n: number) => Math.round(n * 10000) / 10000;

/** Paired outlines end beyond a square elbow by half their bore. Join their centres only at
 * the intersection of both printed spans, inside both end caps. Interior crossings stay separate. */
function centreLines(axes: Axis[], width: number) {
  const lines = axes.map((axis) => axis.line);
  const index = new SegmentIndex(lines, width);
  const end = (axis: Axis, x: number, y: number) => {
    const a = axis.line;
    const dx = a.x1 - a.x0,
      dy = a.y1 - a.y0;
    const limit = Math.min(inkTolerance, axis.width / 2 + 0.4);
    const meetings: Point[] = [];
    for (const i of index.near({ x, y }, inkTolerance * 2)) {
      const other = axes[i],
        b = other.line;
      const ex = b.x1 - b.x0,
        ey = b.y1 - b.y0;
      const cross = dx * ey - dy * ex;
      if (Math.abs(cross) < 0.25 * Math.hypot(dx, dy) * Math.hypot(ex, ey)) continue;
      const t = ((b.x0 - a.x0) * ey - (b.y0 - a.y0) * ex) / cross;
      const u = ((b.x0 - a.x0) * dy - (b.y0 - a.y0) * dx) / cross;
      if (t < -0.00001 || t > 1.00001 || u < -0.00001 || u > 1.00001) continue;
      const p = { x: a.x0 + t * dx, y: a.y0 + t * dy };
      if (Math.hypot(p.x - x, p.y - y) > Math.min(inkTolerance, other.width / 2 + 0.4)) continue;
      if (Math.min(Math.hypot(p.x - b.x0, p.y - b.y0), Math.hypot(p.x - b.x1, p.y - b.y1)) > limit) continue;
      meetings.push(p);
    }
    const p = meetings[0];
    return p && meetings.every((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.01) ? p : { x, y };
  };
  return axes.map((axis) => {
    const { x0, y0, x1, y1 } = axis.line;
    const a = end(axis, x0, y0),
      b = end(axis, x1, y1);
    // The topology index works in metres. A fixed internal unit preserves connectivity;
    // only the page calibration in HandMeasuresScope supplies a physical measurement.
    return [round(a.x / 100), round(a.y / 100), round(b.x / 100), round(b.y / 100)] as [number, number, number, number];
  });
}

type Rail = { offset: number; intervals: [number, number][] };

/** Two solid tube walls can each be printed in multiple touching strokes. Keep real gaps.
 * The short overhang at an elbow belongs to the outer face of the other run. */
function continuousBores(parts: Run[]) {
  const { printed, u, n, offset } = parts[0];
  const start = Math.min(...parts.map((p) => p.a)),
    end = Math.max(...parts.map((p) => p.b));
  const tolerance = 0.1;
  const overhang = Math.min((end - start) / 4, Math.max(...parts.map((p) => p.width)) + 2 * tolerance);
  const rails: Rail[] = [];
  for (const {
    segment: { x0, y0, x1, y1 },
  } of printed) {
    const oa = x0 * n.x + y0 * n.y - offset,
      ob = x1 * n.x + y1 * n.y - offset;
    const distance = (oa + ob) / 2;
    if (Math.abs(oa - ob) > 2 * tolerance || Math.abs(distance) < 0.25) continue;
    let rail = rails.find((r) => Math.abs(r.offset - distance) <= tolerance);
    if (!rail) {
      rail = { offset: distance, intervals: [] };
      rails.push(rail);
    }
    const a = x0 * u.x + y0 * u.y,
      b = x1 * u.x + y1 * u.y;
    rail.intervals.push([Math.min(a, b), Math.max(a, b)]);
  }
  const whole = rails.filter((r) => {
    let reached = start + overhang;
    for (const [a, b] of r.intervals.sort((a, b) => a[0] - b[0])) {
      if (a > reached + 0.03) return false;
      reached = Math.max(reached, b);
      if (reached >= end - overhang) return true;
    }
    return false;
  });
  return whole
    .filter((r) => r.offset < 0)
    .flatMap((low) =>
      whole
        .filter((high) => high.offset > 0 && Math.abs(low.offset + high.offset) <= 2 * tolerance)
        .map((high) => high.offset - low.offset),
    )
    .sort((a, b) => a - b);
}

/** For unprofiled elbows a single printed pair establishes the bore. On an explicitly
 * insulated tube, the continuous inner pair distinguishes repeated jacket dashes from reducers. */
function printedBores(runs: readonly Run[]) {
  const sections = new Map<Run["printed"], Run[]>();
  for (const run of runs) {
    const siblings = sections.get(run.printed) ?? [];
    siblings.push(run);
    sections.set(run.printed, siblings);
  }
  const bores = new Map<Run["printed"], { plain?: number; insulated?: number }>();
  for (const [printed, parts] of sections) {
    if (printed.length < 2) continue;
    const [inner, outer] = continuousBores(parts);
    if (inner === undefined) continue;
    if (parts.every((p) => p.profileWidth === undefined)) {
      bores.set(printed, { plain: outer === undefined ? inner : undefined, insulated: inner });
      continue;
    }
    const widths = parts.flatMap((part) => part.profileWidth ?? []);
    const wider = widths.filter((w) => !passesProfile(inner, w));
    if (wider.length >= 3 && passesProfile(inner, Math.min(...widths))) bores.set(printed, { insulated: inner });
  }
  return bores;
}

/** Read visible PDF ink, never user annotations. A leader must land on one ink family and one
 * continuous, unbranched axis. Conflicting sizes or networks on that axis disqualify it. */
export function findPipeProposals(
  strokes: DrawnStrokes,
  labels: LabelBlock[],
  request: Partial<PipeSearch>,
): PipeProposal[] {
  const { width, height } = strokes.pageSize;
  const marksOnPage = labels.filter((b) => b.label.dn !== null || b.label.network || b.label.unlistedFluid);
  if (!width || !height || marksOnPage.length > 240 || strokes.count > 180000) return [];
  const dark: Segment[] = [],
    color: Segment[] = [],
    keys: string[] = [];
  const joins = new Set<number>();
  const darkStyles: number[] = [];
  let previousDark = -2;
  const groups = new Map<string, RawSegment[]>();
  for (let i = 0; i < strokes.count; i++) {
    const style = strokes.styles[strokes.styleOf[i]];
    const [x0, y0, x1, y1] = strokes.segments.subarray(i * 4, i * 4 + 4);
    const segment = { x0, y0, x1, y1 };
    if (isGrey(style.color)) {
      if (isDarkColor(style.color)) {
        if (previousDark === i - 1 && strokes.subpathOf[i] === strokes.subpathOf[i - 1]) joins.add(dark.length - 1);
        previousDark = i;
        darkStyles.push(strokes.styleOf[i]);
        dark.push(segment);
      }
      continue;
    }
    const key = JSON.stringify([style.color, style.layer, style.dashed]);
    const group = groups.get(key) ?? [];
    group.push({ segment, style: strokes.styleOf[i], network: null, candidates: [] });
    groups.set(key, group);
    color.push(segment);
    keys.push(key);
  }
  const leaders = {
      index: new SegmentIndex(dark, width),
      paths: { joins, neutralStyles: darkStyles, styles: darkStyles },
    },
    ink = new SegmentIndex(color, width);
  const landings: Landing[] = [];
  for (const printed of marksOnPage) {
    const clue = clueFromLabel(printed.text, { measure: "length", places: [] });
    const block = { ...printed, label: { ...printed.label, network: clue.network, material: clue.material } };
    const key = readItemKey({ designation: printed.text, unit: "ml" }, { rooms: [] });
    const ambiguous =
      printed.superposed ||
      hasConflictingNominalSizes(printed.text) ||
      (key.status === "unreadable" && key.reason === "dn_ambiguous");
    const hits: Landing[] = [];
    for (const { tip, segments } of traceLeaderTips(block, leaders, "size")) {
      // Tiny glyph and hatch fragments can touch both text and ink in a crowded
      // detail. A printed leader must have a visible span relative to its label.
      const span = segments.reduce((sum, s) => sum + Math.hypot(s.x1 - s.x0, s.y1 - s.y0), 0);
      if (span < block.height * 0.05) continue;
      const nearby = ink
        .near(tip, inkTolerance)
        .map((i) => ({ key: keys[i], distance: distanceToSegment(tip, color[i]) }))
        .filter((hit) => hit.distance <= inkTolerance)
        .sort((a, b) => a.distance - b.distance);
      const touched = new Set(nearby.filter((hit) => hit.distance <= nearby[0].distance + 0.5).map((hit) => hit.key));
      for (const group of touched) hits.push({ block, tip, group, ambiguous, singleTarget: false });
    }
    // A multi-target note cannot establish a route alone. Keep every possible landing:
    // its diameter and network still constrain any route proposed from another label.
    if (hits.length === 1) hits[0].singleTarget = true;
    landings.push(...hits);
  }
  const proposals: PipeProposal[] = [];
  for (const group of new Set(landings.map((l) => l.group))) {
    const marks = landings.filter((l) => l.group === group);
    const network = marks.find(
      (m) => m.block.label.network && (!request.network || request.network === m.block.label.network),
    )?.block.label.network;
    const raw = groups.get(group)!;
    if (!network || raw.length > 8000) continue;
    const runs = dropCapsAndFittings(bundle(raw));
    const boresByInk = printedBores(runs);
    const axes = runs.map((run) => ({
      line: runSegment(run),
      width: run.width,
      profile: run.profileWidth === undefined ? boresByInk.get(run.printed)?.plain : run.profileWidth,
      core: boresByInk.get(run.printed)?.insulated,
    }));
    const segments_m = centreLines(axes, width);
    const index = createPipeTraceIndex([
      {
        takeoff_item_id: "ink",
        geometry: {
          kind: "network",
          network,
          material: null,
          dn: null,
          segments_m,
        },
      },
    ]);
    const seen = new Set<string>();
    const hits = marks.map((mark) => ({
      mark,
      edges: index.hitTest({ x: mark.tip.x / 100, y: mark.tip.y / 100 }, inkTolerance / 100),
    }));
    for (const { mark, edges } of hits) {
      const { dn, network: printedNetwork, notation } = mark.block.label;
      if (
        !mark.singleTarget ||
        mark.ambiguous ||
        !dn ||
        !printedNetwork ||
        notation !== "DN" ||
        (request.network && request.network !== printedNetwork) ||
        !edges.length
      )
        continue;
      const route = index.trace(edges[0].id);
      if (!route) continue;
      // Walk from the evidenced segment in both directions. An unprofiled elbow may
      // connect like bores, but neither a reducer body nor a different bore carries this DN.
      const seed = route.segments.findIndex((s) => s.id === edges[0].id);
      const sectionBore = (i: number) =>
        mark.block.label.insulated ? (axes[i].core ?? axes[i].profile) : axes[i].profile;
      const profile = (i: number) => sectionBore(route.segments[i].segmentIndex);
      if (profile(seed) === null) continue;
      function last(direction: -1 | 1) {
        let i = seed,
          bore = profile(seed);
        while (i + direction >= 0 && i + direction < route!.segments.length) {
          const next = profile(i + direction);
          if (!passesProfile(bore, next)) break;
          bore ??= next;
          i += direction;
        }
        return i;
      }
      const segments = route.segments.slice(last(-1), last(1) + 1);
      const bores = segments.map((s) => sectionBore(s.segmentIndex)).filter((w): w is number => typeof w === "number");
      if (bores.length && !passesProfile(Math.min(...bores), Math.max(...bores))) continue;
      const ids = new Set(segments.map((s) => s.id));
      const key = [...ids].sort().join("/");
      if (seen.has(key)) continue;
      seen.add(key);
      const connected = hits.filter((h) => h.edges.some((e) => ids.has(e.id)));
      const specs = [...new Set(connected.map((h) => h.mark.block))];
      if (
        new Set(specs.flatMap((b) => b.label.material ?? [])).size > 1 ||
        new Set(specs.filter((b) => b.label.dn !== null).map((b) => b.label.insulated)).size > 1 ||
        new Set(
          specs.flatMap((b) => {
            const sub = subNetworkOfLabel(b.text, b.label.network);
            return sub ? [foldSubNetwork(sub)] : [];
          }),
        ).size > 1
      )
        continue;
      if (
        connected.some(
          (h) =>
            h.mark.ambiguous ||
            h.edges.some((e) => !ids.has(e.id)) ||
            (h.mark.block.label.dn !== null &&
              (h.mark.block.label.dn !== dn || h.mark.block.label.notation !== notation)) ||
            h.mark.block.label.network !== printedNetwork,
        )
      )
        continue;
      const points: Point[] = [];
      const add = (x: number, y: number) => {
        const p = { x: (x * 100) / width, y: (y * 100) / height };
        const a = points.at(-2),
          b = points.at(-1);
        if (a && b && distanceToSegment(b, { x0: a.x, y0: a.y, x1: p.x, y1: p.y }) < 1e-8) points.pop();
        points.push(p);
      };
      const first = segments[0].segment_m;
      add(first[0], first[1]);
      for (const {
        segment_m: [, , x, y],
      } of segments)
        add(x, y);
      if (points.length > PLAN_TRACE_LIMITS.points || points.some((p) => p.x < 0 || p.y < 0 || p.x > 1 || p.y > 1))
        continue;
      const proof = connected
        .filter((hit) => hit.mark.singleTarget)
        .map((hit) => hit.mark.block)
        .sort(
          (a, b) =>
            Number(b.label.dn !== null) - Number(a.label.dn !== null) ||
            Number(Boolean(b.label.material)) - Number(Boolean(a.label.material)),
        )
        .map((block) => ({
          text: block.text,
          box: {
            x0: block.box.x0 / width,
            y0: block.box.y0 / height,
            x1: block.box.x1 / width,
            y1: block.box.y1 / height,
          },
        }));
      const constraintLabels = [...new Set(specs.map((block) => block.text))];
      const material = specs.find(block => block.label.material)?.label.material ?? null;
      const sub = specs.map(block => subNetworkOfLabel(block.text, printedNetwork)).find(Boolean);
      const continuity = JSON.stringify([group, printedNetwork, dn, material, mark.block.label.insulated, foldSubNetwork(sub ?? "")]);
      proposals.push({ continuity, dn, network: printedNetwork, points, proof, constraintLabels });
    }
  }
  return proposals.sort(
    (a, b) => Number(b.dn === request.dn) - Number(a.dn === request.dn) || b.proof.length - a.proof.length,
  );
}
