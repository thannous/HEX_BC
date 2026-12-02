import { describe, expect, it } from "vitest";
import { measureBranchesAtFaces } from "@/lib/takeoff/vectors/branch-faces";
import { edge, routeBetweenFaces } from "@/lib/takeoff/vectors/face-route";
import type { VectorGroupKey } from "@/lib/takeoff/vectors/extraction";
import { segmentLength, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { NetworkRun, RawSegment, Run } from "@/lib/takeoff/vectors/measure";
import { runSegment } from "@/lib/takeoff/vectors/pipe-strokes";

const pt = (x: number, y: number) => ({ x, y });
const origin = pt(52, 3);
const side = (t: number, n = 0) => pt(origin.x + (t + n) / Math.SQRT2, origin.y + (n - t) / Math.SQRT2);
const pens: VectorGroupKey[] = [
  { color: "#aa0000", width: 0.4, layer: "waste", dash: null },
  { color: "#dd8888", width: 0.3, layer: "waste", dash: null },
  { color: "#aa0000", width: 0.4, layer: "second floor", dash: null },
];

function drawing(withCollar: boolean, sameLayerSpur = false, inletStart = 4) {
  function stroke(a: Point, b: Point, style: number): RawSegment {
    return { segment: edge(a, b), network: "EU", candidates: [], style };
  }
  const ink = [stroke(side(-5), side(0), 1), stroke(side(-5, 1), side(0, 1), 0)];
  if (withCollar) ink.push(stroke(side(0, 1.4), side(2, 1.4), 0));
  const profile = new Map<string, Set<number>>();
  function section(a: Point, b: Point, profileWidth?: number | null, styles = [0, 1]): Run {
    const length = Math.hypot(b.x - a.x, b.y - a.y), u = pt((b.x - a.x) / length, (b.y - a.y) / length), n = pt(-u.y, u.x);
    const start = a.x * u.x + a.y * u.y;
    return { a: start, b: start + length, u, n, offset: a.x * n.x + a.y * n.y, width: profileWidth ?? 2,
      profileWidth, labelledWidths: profileWidth === undefined ? undefined : profile,
      network: "EU", styles, candidates: [], breaks: [], printed: [] };
  }
  const runs = [section(pt(inletStart, 0), pt(50, 0), 2), section(pt(50, 0), pt(58, 0), null),
    section(pt(58, 0), pt(90, 0), 3), section(side(-25), side(1)), section(pt(11, 1), sameLayerSpur ? pt(11, 9) : pt(19, 1), undefined, [sameLayerSpur ? 0 : 2])];
  const native: NetworkRun[] = runs.map((r, i) => {
    const segment: Segment = runSegment(r);
    return { network: "EU", candidates: [], segment, length_pt: segmentLength(segment), width_pt: r.width,
      dn: i === 1 || i === 2 ? null : 32, material: "pvc", notation: "DN", insulated: false, attached: "label", label: "EU PVC DN 32" };
  });
  const marks = [pt(10, 0), side(-25)].map(centre => ({ centre, bore: 2, style: 0 }));
  const trimmed = new Map(sameLayerSpur ? [] : [[4, [native[4]]]]);
  const edits = measureBranchesAtFaces(runs, native, [[1, 4], [0, 2, 3], [1], [1, 4], [0, 3]], marks, ink, pens, 3, trimmed);
  return native.flatMap((r, i) => edits.get(i) ?? [r]);
}

describe("mixed waste fitting with two marked terminals", () => {
  it("measures from the marker projection when a nearby stroke introduces another cut", () => {
    const axes = [
      { id: 1, segment: edge(pt(4, 0), pt(50, 0)) },
      { id: 2, segment: edge(pt(11, 1), pt(12, 1)) },
    ];
    expect(routeBetweenFaces(axes, pt(10, 0.5), pt(50, 0), 3)?.length).toBeCloseTo(40, 6);
  });
  it("measures both inlets to their faces, preserves a separately drawn pipe, and returns the residue for review", () => {
    const measured = drawing(true);
    const size = measured.filter(r => r.dn === 32);
    expect(size.reduce((sum, r) => sum + r.length_pt, 0)).toBeCloseTo(40 + 25 + 8, 6);
    expect(measured.filter(r => r.reviewExtent).reduce((sum, r) => sum + r.length_pt, 0)).toBeCloseTo(7, 6);
  });
  it("preserves a separately labelled spur close to a terminal on the same layer", () => {
    const spur = drawing(true, true).find(r => Math.abs(r.segment.x0 - 11) < 1e-6 && Math.abs(r.segment.x1 - 11) < 1e-6);
    expect(spur).toMatchObject({ dn: 32, material: "pvc", attached: "label", length_pt: 8 });
  });
  it("preserves a continuous pipe extending well beyond a marked terminal", () => {
    const measured = drawing(true, false, -100);
    expect(measured.find(run => run.segment.x0 === -100)).toMatchObject({ dn: 32, length_pt: 150 });
  });
  it("preserves the original axes when the side inlet has no confirmed collar", () => {
    expect(drawing(false).filter(r => r.dn === 32).reduce((sum, r) => sum + r.length_pt, 0)).toBeCloseTo(46 + 26 + 8, 6);
  });
});
