import { boxContains, distance, MM_PER_POINT, type Box, type Point } from "@/lib/takeoff/vectors/geometry";
import { familyOf, named, type TubeIdentity, type TubeReading } from "@/lib/takeoff/vectors/tubes/read-tubes";
import { chooseSizeSystems, fluidOf, roundingOf, widthTolerance } from "@/lib/takeoff/vectors/tubes/tube-labels";

// A riser is seen from its end: a circle of its outer diameter in the pen of its network. Each of its tags is printed
// along a slanted leader of its own that ends at the circle: the one above says that the pipe goes on through the ceiling
// of the level, the one below that it comes from under its floor. A circle without a tag is most often a drop to a fixture
// or an elbow. One leader through the circle, a tag at each end, is not read: none of the 24 sheets measured draws it.

export type Riser = Point & TubeIdentity & { outer: number; up: boolean; down: boolean };

/** A tag's direction is this far from the sheet's axes, its leader passes this close to the centre of the circle and ends this near its edge. */
const TAG = { slant: (20 * Math.PI) / 180, aside_pt: 3, reach_pt: 160, tip_pt: 6 } as const;
/** The circles of one tube: its own, its socket's, the same one drawn twice. */
const SAME_SPOT_PT = 2;

const ofFamily = (fluid: string, dn?: number) => (own: TubeIdentity) => own.fluid !== null && familyOf(own.fluid) === familyOf(fluid) && (dn === undefined || own.dn === dn);

/** `names`: what the labels of the pen print at this size; none for a pen no label names. */
type Circle = Point & { pen: number; width: number; size: TubeIdentity & { outer: number } | null; names: readonly TubeIdentity[]; up: boolean; down: boolean };

/** The circles as wide as a size of their pen, with what their tags say of the levels above and below. */
export function readRisers({ pens, labels, strokes, rings }: TubeReading, denominator: number, excluded: readonly Box[] = []): Riser[] {
  const mm = MM_PER_POINT * denominator, rounding = roundingOf(denominator, strokes.grid);
  const fits = (width: number, outer: number) => Math.abs(width - outer) <= widthTolerance(outer, rounding);
  const sizes = new Map(pens.map(({ pen, sizes: own }) => [strokes.pens.indexOf(pen), own]));
  const circles: Circle[] = [];
  for (const { x, y, pen, diameter } of [...rings].sort((left, right) => right.diameter - left.diameter)) {
    const width = diameter * mm, known = sizes.get(pen);
    if (excluded.some((box) => boxContains(box, { x, y }))) continue;
    const best = known?.filter(({ outer }) => fits(width, outer)).sort((left, right) => Math.abs(width - left.outer) - Math.abs(width - right.outer))[0];
    if (known?.length && !best) continue;
    const { fluid, network, dn, notation, material, outer, others } = best ?? { fluid: null, network: null, dn: 0, notation: null, material: null, outer: 0, others: [] };
    const size = best ? { fluid, network, dn, notation, material, outer } : null;
    if (size && circles.some((other) => other.pen === pen && other.size?.dn === dn && distance(other, { x, y }) < SAME_SPOT_PT)) continue;
    circles.push({ x, y, pen, width, size, names: size ? [size, ...others] : [], up: false, down: false });
  }
  const { systems } = chooseSizeSystems(labels, denominator, strokes.grid);
  for (const label of labels) {
    const { centre, angle, label: { dn, notation, material } } = label.block, fluid = fluidOf(label.block);
    const turn = ((angle % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2), outer = systems.of(label).outerDiameter(label.dn);
    if (fluid === null || dn === null || outer === null || Math.min(turn, Math.PI / 2 - turn) < TAG.slant) continue;
    let nearest: { away: number; bare: boolean; circle: Circle; name: TubeIdentity } | null = null, before = false, after = false;
    for (const circle of circles) {
      const dx = circle.x - centre.x, dy = circle.y - centre.y;
      if (Math.hypot(dx, dy) > TAG.reach_pt || Math.abs(dx * Math.sin(angle) - dy * Math.cos(angle)) > TAG.aside_pt) continue;
      // The circle of a pen no label names is this tag's when it is exactly as wide as the tag prints, and no other is:
      // drawn over a circle of the same network, it is that tube's again.
      const bare = !circle.names.length;
      const name = !bare ? circle.names.find(ofFamily(fluid, dn))
        : fits(circle.width, outer) && !circles.some((other) => other.names.some(ofFamily(fluid)) && distance(other, circle) < SAME_SPOT_PT)
          ? { ...named(fluid), dn, notation, material } : null;
      if (!name) continue;
      if (dx * Math.cos(angle) + dy * Math.sin(angle) < 0) before = true;
      else after = true;
      // The leader tells the circle: where fixtures line up along the slant, the text of one stands nearer to the next.
      const away = label.tips.length ? Math.min(...label.tips.map((tip) => distance(tip, circle))) : Math.hypot(dx, dy);
      if (label.tips.length && away > circle.width / mm / 2 + TAG.tip_pt) continue;
      if (!nearest || (nearest.bare === bare ? away < nearest.away : nearest.bare)) nearest = { away, bare, circle, name };
    }
    // Without a leader that can be read, a text between two circles belongs to neither.
    if (!nearest || (!label.tips.length && before && after)) continue;
    const { circle, name } = nearest;
    // The size is the pen's, the rest what its tags print: a pen of EU draws EV as well, one of cast iron draws PVC.
    const printed = material ?? (circle.up || circle.down ? circle.size?.material : null) ?? name.material;
    circle.size = { ...name, ...named(fluid), notation: notation ?? name.notation, material: printed, outer: circle.size?.outer ?? outer };
    if (centre.y < circle.y) circle.up = true;
    else circle.down = true;
  }
  return circles.flatMap(({ x, y, size, up, down }) => (size ? [{ x, y, ...size, up, down }] : []));
}
