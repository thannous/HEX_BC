import type { VectorGroupKey } from "@/lib/takeoff/vectors/extraction";
import { orientation, orientationGap, segmentLength, SegmentIndex, type Point } from "@/lib/takeoff/vectors/geometry";
import type { RawSegment } from "@/lib/takeoff/vectors/measure";

// A drafting symbol consists of two equal crosshairs, two diameters long,
// and a complete circular ring. Its horizontal arm can overlap a pipe.
// Match individual printed strokes, so a pipe leaving or crossing it survives.
export type TerminalMark = { centre: Point; bore: number; style: number };

export function withoutTerminalSymbols(raw: RawSegment[], styles: readonly VectorGroupKey[], maxDiameter: number, marks: TerminalMark[]) {
  const arms = new Map<number, number[]>();
  const ignored = new Set<number>();
  let index: SegmentIndex | undefined;
  const cell = 0.1;
  function key(x: number, y: number) { return x + y * 1_000_003; }

  function ringAt(centre: Point, radius: number, style: number) {
    index ??= new SegmentIndex(raw.map(x => x.segment), 1, 8);
    const pen = styles[style];
    const byStyle = new Map<number, { start: number; end: number; id: number }[]>();
    const tolerance = Math.min(0.06, radius * 0.04);
    for (const id of index.near(centre, radius + tolerance)) {
      const { segment: s, style: edgeStyle } = raw[id];
      if (styles[edgeStyle].color !== pen.color || styles[edgeStyle].layer !== pen.layer) continue;
      const x0 = s.x0 - centre.x, y0 = s.y0 - centre.y, x1 = s.x1 - centre.x, y1 = s.y1 - centre.y;
      if (Math.abs(Math.hypot(x0, y0) - radius) > tolerance || Math.abs(Math.hypot(x1, y1) - radius) > tolerance) continue;
      let start = Math.atan2(y0, x0), end = Math.atan2(y1, x1);
      if (end < start) [start, end] = [end, start];
      if (end - start > Math.PI) [start, end] = [end, start + 2 * Math.PI];
      if (end - start > Math.PI / 3 || end <= start) continue;
      const arcs = byStyle.get(edgeStyle) ?? [];
      if (!arcs.length) byStyle.set(edgeStyle, arcs);
      arcs.push({ start, end: Math.min(end, Math.PI), id });
      if (end > Math.PI) arcs.push({ start: -Math.PI, end: end - 2 * Math.PI, id });
    }
    const result: number[] = [];
    for (const arcs of byStyle.values()) {
      arcs.sort((a, b) => a.start - b.start);
      let cursor = -Math.PI;
      for (const arc of arcs) {
        if (arc.start > cursor + tolerance / radius) break;
        cursor = Math.max(cursor, arc.end);
      }
      if (cursor >= Math.PI - tolerance / radius) result.push(...arcs.map(a => a.id));
    }
    return result;
  }

  // Some exporters overprint the entire block hundreds of times. Match the shape once per
  // distinct stroke, then suppress every coincident copy (including a reversed copy).
  const copies = new Map<number, number[]>();
  const representative = new Map<string, number>();
  for (const [id, entry] of raw.entries()) {
    const s = entry.segment, length = segmentLength(s);
    if (length < 4 * Math.max(styles[entry.style].width, cell) || length > 2 * maxDiameter) continue;
    const reverse = s.x0 > s.x1 || (s.x0 === s.x1 && s.y0 > s.y1);
    const signature = [entry.style, ...(reverse ? [s.x1, s.y1, s.x0, s.y0] : [s.x0, s.y0, s.x1, s.y1])].join(",");
    const first = representative.get(signature);
    if (first !== undefined) {
      const group = copies.get(first) ?? [];
      group.push(id); copies.set(first, group); continue;
    }
    representative.set(signature, id);
    const x = (s.x0 + s.x1) / 2, y = (s.y0 + s.y1) / 2;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
    for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) {
      for (const other of arms.get(key(i, j)) ?? []) {
        const a = raw[other], b = a.segment;
        if (a.style !== entry.style || Math.abs(segmentLength(b) - length) > 0.05) continue;
        if (Math.hypot((b.x0 + b.x1) / 2 - x, (b.y0 + b.y1) / 2 - y) > Math.min(0.04, length / 50)) continue;
        if (orientationGap(orientation(s), orientation(b)) < Math.PI / 2 - 0.02) continue;
        const ring = ringAt({ x, y }, length / 4, entry.style);
        if (!ring.length) continue;
        if (!ignored.has(id) && !ignored.has(other)) marks.push({ centre: { x, y }, bore: length / 2, style: entry.style });
        ignored.add(id);
        ignored.add(other);
        for (const edge of ring) ignored.add(edge);
      }
    }
    const k = key(cx, cy), list = arms.get(k);
    if (list) list.push(id);
    else arms.set(k, [id]);
  }
  for (const [id, extras] of copies) if (ignored.has(id)) for (const extra of extras) ignored.add(extra);
  return ignored.size ? raw.filter((_, id) => !ignored.has(id)) : raw;
}
