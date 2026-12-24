import { isAirNetwork } from "@/lib/takeoff/trade-keys";
import { orientation, orientationGap, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { isTubeSize } from "@/lib/takeoff/vectors/tubes/outer-diameters";

// The size printed along a drawing says that it is a pipe, whatever its shape: three filled rectangles laid end to end are
// a drain at its width, not a surface, and four closed boxes alike the drains of four WCs, not radiators. The rules that
// take a drawing out of the measure by its shape ask this first.

/** How far from the edge of a drawing its size is printed, in heights of the text. */
const REACH = 1.6;
/** The size runs along its pipe. */
const ANGLE = Math.PI / 18;

/** Whether the size of a pipe is printed along the axis of a drawing `width` wide, beside it or inside. */
export function sizePrintedAlong(labels: readonly LabelBlock[]): (axis: Segment, width: number) => boolean {
  const sizes = labels.filter(({ label }) => isTubeSize(label) && !isAirNetwork(label.network));
  return ({ x0, y0, x1, y1 }, width) => {
    const length = Math.hypot(x1 - x0, y1 - y0);
    if (!(length > 0)) return false;
    const ux = (x1 - x0) / length, uy = (y1 - y0) / length, theta = orientation({ x0, y0, x1, y1 });
    return sizes.some(({ centre, angle, height }) => {
      const along = (centre.x - x0) * ux + (centre.y - y0) * uy, across = Math.abs((centre.y - y0) * ux - (centre.x - x0) * uy);
      return along >= 0 && along <= length && across <= width / 2 + REACH * height && orientationGap(((angle % Math.PI) + Math.PI) % Math.PI, theta) <= ANGLE;
    });
  };
}
