import { distanceToSegment, orientation, orientationGap, SegmentIndex, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import { inlineLabelStrokes, type LabelBlock } from "@/lib/takeoff/vectors/labels";
import { networksJoin } from "@/lib/takeoff/vectors/legend";
import { INK_TOLERANCE } from "@/lib/takeoff/vectors/pipe-insulation";
import { elbowRailMatch, pipeAxisJunctions, printedLabelRails } from "@/lib/takeoff/vectors/pipe-label-geometry";
import { passesProfile } from "@/lib/takeoff/vectors/pipe-profile";
import type { RawSegment, Run } from "@/lib/takeoff/vectors/measure";

type Spec = LabelBlock["label"];

export function hasPipeSpecification({ label }: LabelBlock) {
  return label.network !== null || label.dn !== null || label.material !== null || label.insulated;
}

export function specificationsConflict(a: Spec, b: Spec) {
  return (a.network !== null && b.network !== null && !networksJoin(a.network, b.network))
    || (a.dn !== null && b.dn !== null && a.dn !== b.dn)
    || (a.material !== null && b.material !== null && a.material !== b.material)
    || (a.notation != null && b.notation != null && a.notation !== b.notation)
    || a.insulated !== b.insulated;
}

/** Separate callouts that actually land on parallel ink are evidence of independent specifications. */
export function railCallouts(raw: readonly RawSegment[], labels: readonly LabelBlock[], width: number, leaderReach: number,
  tips: (block: LabelBlock) => readonly Point[], accepts: (stroke: RawSegment, network: Spec["network"]) => boolean) {
  const described = labels.filter(hasPipeSpecification);
  let marks: Map<Segment, Spec[]> | undefined;
  return (rails: readonly (readonly RawSegment[])[]) => {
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
          for (const { id, distance } of inlineLabelStrokes(block, index)) {
            const stroke = raw[id];
            if (!accepts(stroke, block.label.network)) continue;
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
    const marked = rails.map(fragments => fragments.flatMap(stroke => marks!.get(stroke.segment) ?? []));
    return marked.some((left, i) => left.some(a => marked.slice(i + 1).some(right => right.some(b => specificationsConflict(a, b)))));
  };
}

/** Attach a specification to measured or original ink. A jacket rail may belong to two touching pipes. */
export function runLabelTargets(runs: readonly Run[], axes: SegmentIndex, width: number) {
  const rails = printedLabelRails(runs, width);
  const sameCorner = elbowRailMatch(rails);
  const index = rails.length ? new SegmentIndex([...axes.segments, ...rails.map(rail => rail.segment)], width) : axes;
  type Candidate = { id: number; distance: number };
  type Accepts = (id: number, style?: number) => boolean;
  let junctions: number[][] | undefined;
  const neighbours = (id: number) => (junctions ??= pipeAxisJunctions(runs, axes))[id];
  const sameTeeTip = (left: number, right: number, at: Point, distance: number,
    first?: (typeof rails)[number], second?: (typeof rails)[number]) => {
    const a = runs[left], b = runs[right];
    if (Math.abs(a.u.x * b.u.y - a.u.y * b.u.x) < 0.05 || !networksJoin(a.network, b.network)
      || !passesProfile(a.profileWidth, b.profileWidth)) return false;
    // At a tee the branch rail ends on the main. A shared edge elsewhere in the drawing stays ambiguous.
    const onEnd = [first, second].some(rail => rail && Math.min(
      Math.hypot(at.x - rail.segment.x0, at.y - rail.segment.y0),
      Math.hypot(at.x - rail.segment.x1, at.y - rail.segment.y1)) <= distance + INK_TOLERANCE);
    return onEnd && neighbours(left).includes(right);
  };
  const connectedTo = (start: number, accepts: Accepts) => {
    const connected = new Set([start]);
    for (const id of connected) {
      for (const next of neighbours(id)) {
        if (connected.has(next) || !accepts(next)) continue;
        const pipe = runs[next];
        if (networksJoin(runs[id].network, pipe.network) && networksJoin(runs[start].network, pipe.network)
          && passesProfile(runs[id].profileWidth, pipe.profileWidth) && passesProfile(runs[start].profileWidth, pipe.profileWidth)) connected.add(next);
      }
    }
    return connected;
  };
  const closest = (points: readonly Point[], near: (point: Point) => Candidate[], accepts: Accepts) => {
    type Hit = Candidate & { at: Point };
    const hits: Hit[] = [];
    let sharedTip = false;
    for (const at of points) {
      let best: Hit | null = null;
      let bestRail: (typeof rails)[number] | undefined;
      let shared = false;
      for (const { id: member, distance } of near(at)) {
        const rail = member < runs.length ? undefined : rails[member - runs.length];
        const id = rail?.id ?? member;
        if (!accepts(id, rail?.style)) continue;
        if (!best || distance < best.distance - 1e-7) {
          best = { id, distance, at };
          bestRail = rail;
          shared = false;
        } else if (id !== best.id && (rail || bestRail) && Math.abs(distance - best.distance) <= 1e-7
          && !sameCorner(bestRail, rail, at, distance) && !sameTeeTip(best.id, id, at, distance, bestRail, rail)) {
          shared = true;
        }
      }
      // Two leaders may point at different arms of the same labelled pipe.
      // Only ties at a single tip can identify a genuinely shared printed edge.
      if (shared) sharedTip = true;
      else if (best) hits.push(best);
    }
    if (!hits.length) return sharedTip ? "shared" as const : null;
    const nearest = hits.reduce((a, b) => a.distance <= b.distance ? a : b);
    // Two comparably precise tips on disconnected jackets do not identify a unique pipe.
    const others = hits.filter(hit => hit.id !== nearest.id && hit.distance <= nearest.distance + INK_TOLERANCE
      && (runs[hit.id].labelRails?.length || runs[nearest.id].labelRails?.length));
    if (!others.length) return [nearest];
    const connected = connectedTo(nearest.id, accepts);
    if (others.some(hit => !connected.has(hit.id))) return "shared" as const;
    // Keep every explicitly named arm. Another label on one of them may contradict this one.
    const distinct = new Map([[nearest.id, nearest]]);
    for (const hit of others) {
      const previous = distinct.get(hit.id);
      if (!previous || hit.distance < previous.distance) distinct.set(hit.id, hit);
    }
    return [...distinct.values()];
  };
  return {
    leader: (tips: readonly Point[], reach: number, accepts: Accepts) => closest(tips, at =>
      index.near(at, reach).flatMap(id => {
        const distance = distanceToSegment(at, index.segments[id]);
        return distance <= reach ? [{ id, distance }] : [];
      }), accepts),
    inline: (block: LabelBlock, accepts: Accepts) =>
      closest([block.centre], () => inlineLabelStrokes(block, index), accepts),
  };
}
