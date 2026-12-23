import { boxOf } from "./boxes.mjs";

// The small closed fills the symbol reader asks for (includeFilledSymbols): what a fill rule shows of a compound path,
// its holes as negative geometry, and the outlines that keep only their stroke.

// A fill rule acts on a whole paint operation. Merge matching closed outlines first so
// they contribute their net parity or winding to both their own edge and nested contours.
const mergeCoincidentContours = (contours, even, compare) => {
  const byBounds = new Map();
  const groups = [];
  const snap = (value) => Math.round(value * 1e6);
  const samePoint = (a, b) => a && a[0] === b[0] && a[1] === b[1];
  const isSubdivision = (a, b, c) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const nextX = c[0] - b[0], nextY = c[1] - b[1];
    return dx * nextY === dy * nextX && dx * nextX + dy * nextY > 0;
  };
  const outline = (coords) => {
    const vertices = [];
    for (let k = 0; k < coords.length; k += 2) {
      const point = [snap(coords[k]), snap(coords[k + 1])];
      if (samePoint(vertices.at(-1), point)) continue;
      while (vertices.length >= 2 && isSubdivision(vertices.at(-2), vertices.at(-1), point)) vertices.pop();
      vertices.push(point);
    }
    if (samePoint(vertices.at(-1), vertices[0])) vertices.pop();
    // The contour can start in the middle of an edge, wherever the PDF moved first.
    let start = 0;
    while (vertices.length - start > 2) {
      if (isSubdivision(vertices.at(-2), vertices.at(-1), vertices[start])) vertices.pop();
      else if (isSubdivision(vertices.at(-1), vertices[start], vertices[start + 1])) start++;
      else break;
    }
    return vertices.slice(start).map(([x, y]) => x + ":" + y);
  };
  const orientation = (a, b) => {
    const length = a.length;
    if (length !== b.length) return 0;
    for (let start = 0; start < length; start++) {
      compare();
      if (a[0] !== b[start]) continue;
      for (const step of [1, -1]) {
        let at = 1;
        for (; at < length; at++) {
          compare();
          if (a[at] !== b[(start + step * at + length) % length]) break;
        }
        if (at === length) return step;
      }
    }
    return 0;
  };
  for (const contour of contours) {
    const key = contour.box.map(snap).join(":");
    const bucket = byBounds.get(key) || [];
    let relative = 0;
    const same = bucket.find((other) => {
      compare();
      contour.outline ??= outline(contour.coords);
      other.outline ??= outline(other.coords);
      relative = orientation(other.outline, contour.outline);
      return relative !== 0;
    });
    if (same) {
      same.winding += relative;
      same.copies += 1;
      if (!same.strokePath.closed && contour.strokePath.closed) same.strokePath = contour.strokePath;
    } else {
      contour.copies = 1;
      // The signed count is relative to the first contour's traversal.
      contour.winding = 1;
      bucket.push(contour);
      byBounds.set(key, bucket);
      groups.push(contour);
    }
  }
  const painted = [], cancelled = [];
  for (const contour of groups) {
    const weight = even ? contour.copies % 2 : contour.winding;
    if (weight === 0) cancelled.push(contour.strokePath);
    else painted.push({ ...contour, direction: contour.direction * weight });
  }
  return { painted, cancelled };
};

/**
 * What one paint fills. `coveringStroke`: its stroke is light, opaque and solid, so it hides a rectangle no wider than
 * itself. `stroked`: its stroke is drawn too, and an outline that fills nothing keeps it. Returns the subpaths left to
 * stroke and the fills to write.
 */
export function filledSymbols({ bounded, m, width, even, coveringStroke, stroked, isSmallFill }) {
  const strokes = [];
  const det = m[0] * m[3] - m[1] * m[2];
  const canCover = coveringStroke && det !== 0;
  const strokeCoversFill = (sub) => {
    if (!canCover || !sub.strokePath.closed || sub.coords.length !== 10) return false;
    // The stroke width is in the path's own coordinates. Check closed rectangles there,
    // where inward strokes from the two long sides meet once width reaches the short side.
    const coords = [];
    for (let k = 0; k < sub.coords.length; k += 2) {
      const dx = sub.coords[k] - m[4], dy = sub.coords[k + 1] - m[5];
      coords.push((m[3] * dx - m[2] * dy) / det, (m[0] * dy - m[1] * dx) / det);
    }
    const [x0, y0, x1, y1] = boxOf(coords);
    const w = x1 - x0, h = y1 - y0, epsilon = 1e-7;
    if (Math.min(w, h) > width + epsilon) return false;
    for (let k = 2; k < coords.length; k += 2) {
      const dx = Math.abs(coords[k] - coords[k - 2]), dy = Math.abs(coords[k + 1] - coords[k - 1]);
      const horizontal = dy <= epsilon && Math.abs(dx - w) <= epsilon;
      const vertical = dx <= epsilon && Math.abs(dy - h) <= epsilon;
      if (!horizontal && !vertical) return false;
    }
    return true;
  };
  let comparisonBudget = 2_000_000;
  const compare = () => {
    if (--comparisonBudget < 0) throw new Error("filled contour budget");
  };
  const boundedContours = [];
  for (const sub of bounded) {
    const coords = sub.closed ? sub.coords : [...sub.coords, sub.coords[0], sub.coords[1]];
    let area = 0;
    for (let k = 2; k < coords.length; k += 2) {
      area += coords[k - 2] * coords[k + 1] - coords[k] * coords[k - 1];
    }
    // A crossed bow-tie can be filled even when the two loops' signed areas cancel.
    let direction = Math.sign(area);
    for (let k = 4; k < coords.length && direction === 0; k += 2) {
      const dx1 = coords[k - 2] - coords[0], dy1 = coords[k - 1] - coords[1];
      const dx2 = coords[k] - coords[0], dy2 = coords[k + 1] - coords[1];
      if (dx1 * dy2 !== dx2 * dy1) direction = 1;
    }
    if (direction !== 0) boundedContours.push({ ...sub, coords, strokePath: sub, direction });
    // A line has no fill. Keep the stroke's actual geometry without the fill's implicit closure.
    else if (stroked) strokes.push(sub);
  }
  const { painted: contours, cancelled } = mergeCoincidentContours(boundedContours, even, compare);
  // The fill rule acts on fills alone. A combined paint still strokes a cancelled outline.
  if (stroked) strokes.push(...cancelled);
  const covered = new Set(contours.filter(strokeCoversFill));
  const bins = new Map(), large = [], cell = 64;
  for (const outer of contours) {
    const b = outer.box;
    if (b[2] - b[0] > cell || b[3] - b[1] > cell) { large.push(outer); continue; }
    for (let x = Math.floor(b[0] / cell); x <= Math.floor(b[2] / cell); x++) {
      for (let y = Math.floor(b[1] / cell); y <= Math.floor(b[3] / cell); y++) {
        const key = x + ":" + y;
        const bucket = bins.get(key) || [];
        bucket.push(outer);
        bins.set(key, bucket);
      }
    }
  }
  const cross = (x1, y1, x2, y2) => x1 * y2 - y1 * x2;
  const selfIntersects = (coords) => {
    for (let k = 2; k < coords.length; k += 2) {
      const dx = coords[k] - coords[k - 2], dy = coords[k + 1] - coords[k - 1];
      if (dx === 0 && dy === 0) continue;
      for (let j = k + 4; j < coords.length; j += 2) {
        if (k === 2 && j === coords.length - 2) continue;
        compare();
        const ex = coords[j] - coords[j - 2], ey = coords[j + 1] - coords[j - 1];
        const x = coords[j - 2] - coords[k - 2], y = coords[j - 1] - coords[k - 1];
        const determinant = cross(dx, dy, ex, ey);
        if (determinant !== 0) {
          const alongFirst = cross(x, y, ex, ey) / determinant;
          const alongSecond = cross(x, y, dx, dy) / determinant;
          const insideFirst = alongFirst > 0 && alongFirst < 1;
          const insideSecond = alongSecond > 0 && alongSecond < 1;
          if ((insideFirst && alongSecond >= 0 && alongSecond <= 1)
            || (insideSecond && alongFirst >= 0 && alongFirst <= 1)) return true;
        } else if (cross(dx, dy, x, y) === 0) {
          const useX = Math.abs(dx) >= Math.abs(dy);
          const start = useX ? x / dx : y / dy;
          const end = start + (useX ? ex / dx : ey / dy);
          if (Math.max(0, Math.min(start, end)) < Math.min(1, Math.max(start, end))) return true;
        }
      }
    }
    return false;
  };
  const OUTSIDE = 1, ON_BOUNDARY = 2, INSIDE = 4;
  const pointPosition = (coords, x, y) => {
    const edgeEpsilon = 1e-7;
    let inside = false;
    for (let k = 2; k < coords.length; k += 2) {
      compare();
      const x1 = coords[k - 2], y1 = coords[k - 1], x2 = coords[k], y2 = coords[k + 1];
      const dx = x2 - x1, dy = y2 - y1;
      if (x >= Math.min(x1, x2) - edgeEpsilon && x <= Math.max(x1, x2) + edgeEpsilon
        && y >= Math.min(y1, y2) - edgeEpsilon && y <= Math.max(y1, y2) + edgeEpsilon
        && Math.abs(cross(dx, dy, x - x1, y - y1)) <= edgeEpsilon * Math.hypot(dx, dy)) return ON_BOUNDARY;
      if ((y1 > y) !== (y2 > y) && x < x1 + dx * (y - y1) / dy) inside = !inside;
    }
    return inside ? INSIDE : OUTSIDE;
  };
  const outlinePosition = (candidate, boundary) => {
    let position = 0;
    for (let k = 2; k < candidate.length; k += 2) {
      const x = candidate[k - 2], y = candidate[k - 1];
      const dx = candidate[k] - x, dy = candidate[k + 1] - y;
      if (dx === 0 && dy === 0) continue;
      const cuts = [0, 1];
      // A segment can leave a concave outline even when both its ends are inside.
      for (let j = 2; j < boundary.length; j += 2) {
        compare();
        const bx = boundary[j - 2], by = boundary[j - 1];
        const ex = boundary[j] - bx, ey = boundary[j + 1] - by;
        const determinant = cross(dx, dy, ex, ey);
        if (determinant === 0) continue;
        const alongInner = cross(bx - x, by - y, ex, ey) / determinant;
        const alongOuter = cross(bx - x, by - y, dx, dy) / determinant;
        if (alongInner > 0 && alongInner < 1 && alongOuter >= 0 && alongOuter <= 1) cuts.push(alongInner);
      }
      cuts.sort((left, right) => left - right);
      for (let j = 1; j < cuts.length; j++) {
        if (cuts[j] - cuts[j - 1] <= 1e-9) continue;
        const middle = (cuts[j - 1] + cuts[j]) / 2;
        position |= pointPosition(boundary, x + middle * dx, y + middle * dy);
      }
      if (position === (OUTSIDE | ON_BOUNDARY | INSIDE)) break;
    }
    return position;
  };
  const includes = (a, b) => a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];
  const ambiguous = new Set(), visible = [];
  for (const sub of contours) {
    if (covered.has(sub) || !isSmallFill(sub.box)) continue;
    const b = sub.box;
    const candidates = new Set(large);
    for (let x = Math.floor(b[0] / cell); x <= Math.floor(b[2] / cell); x++) {
      for (let y = Math.floor(b[1] / cell); y <= Math.floor(b[3] / cell); y++) {
        for (const candidate of bins.get(x + ":" + y) || []) candidates.add(candidate);
      }
    }
    const parents = [], sharedEdges = [];
    for (const other of candidates) {
      compare();
      if (other === sub) continue;
      const a = other.box;
      const overlapX = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
      const overlapY = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
      if (overlapX < 0 || overlapY < 0 || (overlapX === 0 && overlapY === 0)) continue;
      const position = outlinePosition(sub.coords, other.coords);
      if (includes(a, b) && !(position & OUTSIDE)) {
        parents.push(other);
        if (position & ON_BOUNDARY) sharedEdges.push(other);
      } else if (position & (ON_BOUNDARY | INSIDE)) {
        const containsOther = includes(b, a) && !(outlinePosition(other.coords, sub.coords) & OUTSIDE);
        if (!containsOther) {
          ambiguous.add(sub);
          ambiguous.add(other);
        }
      }
    }
    if (parents.some((other) => covered.has(other))) continue;
    const winding = parents.reduce((total, other) => total + other.direction, 0);
    const outsideFilled = even ? parents.length % 2 !== 0 : winding !== 0;
    const insideFilled = even ? !outsideFilled : winding + sub.direction !== 0;
    if (outsideFilled === insideFilled) continue;
    // Keep holes of a small symbol as negative geometry; a hole of a large field is never a symbol.
    if (outsideFilled && !parents.some((other) => isSmallFill(other.box))) continue;
    // A fill transition along a shared edge changes both original outlines.
    if (sharedEdges.length) {
      ambiguous.add(sub);
      for (const parent of sharedEdges) ambiguous.add(parent);
    }
    visible.push({ sub, knockout: outsideFilled });
  }
  const fills = visible.map(({ sub, knockout }) => ({ coords: sub.coords, knockout, ambiguous: ambiguous.has(sub),
    // Both rules paint the same interior of a simple ring. At crossings they can differ.
    fillRule: selfIntersects(sub.coords) ? (even ? "even_odd" : "nonzero") : null }));
  return { strokes, fills };
}
