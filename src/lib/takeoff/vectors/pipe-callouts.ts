import { distanceToSegment, orientation, orientationGap, SegmentIndex, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { RawSegment } from "@/lib/takeoff/vectors/measure";

type Spec = LabelBlock["label"];

/** Separate callouts that actually land on parallel ink are evidence of independent specifications. */
export function railCallouts(raw: readonly RawSegment[], labels: readonly LabelBlock[], width: number, leaderReach: number,
  tips: (block: LabelBlock) => readonly Point[], accepts: (stroke: RawSegment, network: Spec["network"]) => boolean) {
  const described = labels.filter(({ label }) => label.dn !== null || label.material !== null || label.insulated);
  let marks: Map<Segment, Spec[]> | undefined;
  return (strokes: readonly RawSegment[]) => {
    if (described.length < 2) return false;
    if (!marks) {
      marks = new Map();
      const index = new SegmentIndex(raw.map(stroke => stroke.segment), width);
      for (const block of described) {
        let nearest = Infinity;
        const hits: { segment: Segment; distance: number }[] = [];
        for (const tip of tips(block)) {
          for (const id of index.near(tip, leaderReach)) {
            const stroke = raw[id];
            if (!accepts(stroke, block.label.network)) continue;
            const distance = distanceToSegment(tip, stroke.segment);
            if (distance > leaderReach) continue;
            hits.push({ segment: stroke.segment, distance });
            nearest = Math.min(nearest, distance);
          }
        }
        // An inline specification printed on one parallel rail is also a direction to that pipe.
        if (hits.length === 0 && !block.superposed) {
          for (const id of index.near(block.centre, 1)) {
            const stroke = raw[id];
            if (!accepts(stroke, block.label.network) || orientationGap(orientation(stroke.segment), block.angle) > Math.PI / 18) continue;
            const distance = distanceToSegment(block.centre, stroke.segment);
            if (distance > 1) continue;
            hits.push({ segment: stroke.segment, distance });
            nearest = Math.min(nearest, distance);
          }
        }
        const closest = hits.filter(hit => hit.distance <= nearest + 0.1);
        const first = closest[0]?.segment;
        // A tie between distinct rails does not prove which pipe the leader names.
        if (!first || closest.some(({ segment }) => {
          const angle = orientation(first);
          return orientationGap(angle, orientation(segment)) > 0.002 ||
            Math.abs((segment.x0 - first.x0) * Math.sin(angle) - (segment.y0 - first.y0) * Math.cos(angle)) > 0.1;
        })) continue;
        for (const { segment } of closest) {
          const own = marks.get(segment);
          if (own) own.push(block.label);
          else marks.set(segment, [block.label]);
        }
      }
    }
    const marked = strokes.map(stroke => marks!.get(stroke.segment) ?? []);
    return marked.some((left, i) => left.some(a => marked.slice(i + 1).some(right => right.some(b =>
      (a.dn !== null && b.dn !== null && a.dn !== b.dn) || (a.material !== null && b.material !== null && a.material !== b.material)
      || (a.notation != null && b.notation != null && a.notation !== b.notation) || a.insulated !== b.insulated))));
  };
}
