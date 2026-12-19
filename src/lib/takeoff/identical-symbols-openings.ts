import { readBits, type RasterPage } from "./count-marks-symbol-bits";
import { IDENTICAL_SYMBOLS_LIMITS } from "./identical-symbols-contracts";
import type { Box, Point } from "./vectors/geometry";

type Opening = { box: Box; span: number; depth: number };
const MAX_SPAN = 76;
const MAX_DEPTH = 22;
const JAMB = 4;

/** Project along the glazing, not along the connected ink of the wall. A window
 * has two light strips, a separator and two outer rails between solid jambs.
 * The same test applies to a vertical opening by exchanging the axes. */
function openingRows({ width, height, ink }: RasterPage, vertical: boolean) {
  const across = vertical ? height : width, rows = vertical ? width : height;
  const bit = (x: number, y: number) => {
    const i = vertical ? x * width + y : y * width + x;
    return ink instanceof DataView ? readBits(ink, i) & 1 : ink[i];
  };
  const solid = (x: number, y: number, step: number) => {
    for (let k = 0; k < JAMB; k++) if (!bit(x + step * k, y)) return false;
    return true;
  };

  // Start at an uninterrupted stretch of paper between two thick dark ends.
  // Check its cross-section on several lines to tolerate speckles and slight skew.
  function verify(left: number, right: number, row: number): Opening | null {
    const cx = Math.floor((left + right) / 2), length = right - left;
    const dark = (y: number) => {
      let n = 0;
      for (let k = -4; k <= 4; k++) n += bit(cx + Math.round(k * length / 12), y);
      return n >= 6;
    };
    const start = Math.max(0, row - MAX_DEPTH), end = Math.min(rows, row + MAX_DEPTH + 1);
    const edges: number[] = [];
    for (let y = start, on = false; y < end; y++) {
      if (dark(y) !== on) { edges.push(y); on = !on; }
    }
    for (let i = 0; i + 5 < edges.length; i += 2) {
      const [top, a, b, c, d, bottom] = edges.slice(i, i + 6);
      if (!(row >= a && row < b || row >= c && row < d)) continue;
      const depth = bottom - top;
      if (top < start + 2 || bottom > end - 2 || depth > MAX_DEPTH || Math.min(a - top, b - a, d - c, bottom - d) < 2 ||
          c - b > 5 || Math.abs((b - a) - (d - c)) > 3 || length < 1.7 * depth || length > 6 * depth) continue;
      // A schedule grid repeats beyond both faces. Look far enough to include
      // another rail at the pitch of either slot, even near the edge of the scan.
      const clearance = Math.max(b - a, d - c) + 1;
      if (top < clearance || bottom + clearance > rows) continue;
      let clear = true;
      for (let k = 0; k < clearance; k++) if (dark(top - k - 1) || dark(bottom + k)) { clear = false; break; }
      if (!clear) continue;
      // Both strips must terminate on masonry at approximately the same position.
      const margin = Math.ceil(0.15 * length);
      for (let y = row < b ? c : a; y < (row < b ? d : b); y++) {
        let l = cx, r = cx;
        while (l > left - margin && l >= JAMB && !bit(l - 1, y)) l--;
        while (r < right + margin && r <= across - JAMB && !bit(r, y)) r++;
        if (l < JAMB || r > across - JAMB || Math.abs(l - left) > margin || Math.abs(r - right) > margin ||
            !solid(l - 1, y, -1) || !solid(r, y, 1)) continue;
        const from = (left + l) / 2, to = (right + r) / 2;
        const x0 = from - depth / 2, x1 = to + depth / 2;
        if (x0 < 0 || x1 > across) continue;
        // Diagonal hatching can terminate both slots in a single dark stroke.
        // Require a solid jamb through the depth of the wall on *both* sides.
        const jamb = (x: number) => {
          let n = 0;
          for (let v = top; v < bottom; v++) for (let j = 0; j < JAMB; j++) n += bit(x + j, v);
          return n >= 0.7 * depth * JAMB;
        };
        if (!jamb(Math.floor(from) - JAMB) || !jamb(Math.ceil(to))) continue;
        const box = vertical ? { x0: top - 2, x1: bottom + 2, y0: x0, y1: x1 }
          : { x0, x1, y0: top - 2, y1: bottom + 2 };
        return { box, depth, span: to - from };
      }
    }
    return null;
  }

  function scan(y: number, visit: (hit: Opening) => boolean, x0 = 0, x1 = across) {
    let left = x0;
    for (let x = x0; x < x1; x++) {
      if (!bit(x, y)) continue;
      const length = x - left;
      if (length >= 16 && length <= MAX_SPAN && left >= JAMB && x <= across - JAMB &&
          solid(left - 1, y, -1) && solid(x, y, 1)) {
        const candidate = verify(left, x, y);
        if (candidate && visit(candidate)) return true;
      }
      left = x + 1;
    }
    return false;
  }
  return { scan, rows, across, vertical };
}

/** The page-wide pass is only reached after proving the local cross-section.
 * It reads the packed bitmap directly, without a second image or a page index. */
export async function wallOpenings(page: RasterPage, at: Point, stop: () => boolean) {
  const x = at.x * page.width, y = at.y * page.height;
  const axes = [openingRows(page, false), openingRows(page, true)];
  const found: Box[] = [];
  let model: Opening | undefined;
  for (const { scan, rows, across, vertical } of axes) {
    const col = Math.floor(vertical ? y : x), row = Math.floor(vertical ? x : y);
    for (let v = Math.max(0, row - MAX_DEPTH); v < Math.min(rows, row + MAX_DEPTH); v++) {
      if (stop()) return "limited";
      if (scan(v, candidate => {
        const { x0, x1, y0, y1 } = candidate.box;
        if (Math.abs(x - (x0 + x1) / 2) > 0.36 * (x1 - x0) ||
            Math.abs(y - (y0 + y1) / 2) > 0.36 * (y1 - y0)) return false;
        model = candidate;
        return true;
      }, Math.max(0, col - MAX_SPAN), Math.min(across, col + MAX_SPAN))) break;
    }
    if (model) break;
  }
  if (!model) return null;
  const { span, depth, box } = model;
  found.push(box);
  const visit = (hit: Opening) => {
    if (Math.abs(hit.span - span) > 0.15 * Math.max(hit.span, span) || Math.abs(hit.depth - depth) > 2) return false;
    const { x0, x1, y0, y1 } = hit.box;
    if (!found.some(b => Math.abs(x0 + x1 - b.x0 - b.x1) < depth && Math.abs(y0 + y1 - b.y0 - b.y1) < depth)) {
      found.push(hit.box);
    }
    return found.length >= IDENTICAL_SYMBOLS_LIMITS.occurrences;
  };
  for (const { scan, rows } of axes) {
    for (let row = 0; row < rows; row++) {
      if (row % 64 === 0) {
        await new Promise<void>(resolve => setImmediate(resolve));
        if (stop()) return "limited";
      }
      if (scan(row, visit)) return { found, limited: true };
    }
  }
  if (stop()) return "limited";
  return found.length > 1 ? { found, limited: false } : null;
}
