import { segmentEntersBox, type Box } from "../takeoff/vectors/geometry";
import { CAD_PATH_CLOSED, CAD_PATH_FILLED, type CadDrawing } from "./model";
import type { Affine } from "./geometry";

/** Test the ink of a path against the visible paper rectangle, including a filled hatch covering the whole window. */
export function visibleCadPath(drawing: CadDrawing, start: number, end: number, matrix: Affine, clip: Box) {
  if (clip.x1 <= clip.x0 || clip.y1 <= clip.y0) return false;
  const { paths, points } = drawing, [a,b,c,d,e,f] = matrix;
  const cx = (clip.x0 + clip.x1) / 2, cy = (clip.y0 + clip.y1) / 2;
  let inside = false;
  for (let path = start; path <= end; path++) {
    const first = paths.start[path], size = paths.size[path], filled = !!(paths.flags[path] & CAD_PATH_FILLED);
    const closed = filled || !!(paths.flags[path] & CAD_PATH_CLOSED);
    let px = 0, py = 0;
    for (let j = 0; j < size + Number(closed); j++) {
      const pos = (first + j % size) * 2, u = points[pos], v = points[pos+1];
      const x = a*u + c*v + e, y = b*u + d*v + f;
      if (j > 0) {
        if (segmentEntersBox(px,py,x,y,clip)) return true;
        if (filled && (y > cy) !== (py > cy) && cx < (px-x)*(cy-y)/(py-y)+x) inside = !inside;
      }
      px = x; py = y;
    }
  }
  return inside;
}
