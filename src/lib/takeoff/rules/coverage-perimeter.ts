import { lengthWithin, perimeterOf, type Centreline, type Perimeter } from "@/lib/takeoff/rules/zone-overlap";

type Point = [number, number];

/**
 * An orthogonal outline encloses the drawing only if it is closed, simple
 * and contains the building strokes used for registration. A room or part of
 * the drawing cannot stand in for the outline of the sheet.
 */
export function buildingPerimeter(lines: readonly Centreline[]): Perimeter[] | null {
  const box = perimeterOf(lines);
  if (!box || box[0] === box[2] || box[1] === box[3]) return null;

  // Registration already snaps the endpoints of every building stroke to millimetres.
  const neighbours = new Map<string, Point[]>();
  const add = (point: Point, next: Point) => {
    const key = point.join(",");
    const adjacent = neighbours.get(key);
    if (adjacent) adjacent.push(next);
    else neighbours.set(key, [next]);
  };
  for (const [x0, y0, x1, y1] of lines) {
    if ((x0 === x1) === (y0 === y1)) continue;
    add([x0, y0], [x1, y1]);
    add([x1, y1], [x0, y0]);
  }

  // An enclosing outline must have a vertex on the left edge of the building.
  const visited = new Set<string>();
  let footprint: Perimeter[] | null = null;
  for (const start of neighbours.keys()) {
    if (visited.has(start) || Number(start.split(",")[0]) !== box[0]) continue;
    const ring: Centreline[] = [];
    let previous: string | null = null;
    let current = start;
    let point = start.split(",").map(Number) as Point;
    while (!visited.has(current)) {
      visited.add(current);
      const adjacent = neighbours.get(current);
      if (adjacent?.length !== 2) break;
      const next = adjacent[0].join(",") === previous ? adjacent[1] : adjacent[0];
      ring.push([...point, ...next]);
      previous = current;
      current = next.join(",");
      point = next;
    }
    if (current !== start || ring.length < 4 || ring.length > 128) continue;
    const bounds = perimeterOf(ring);
    if (!bounds?.every((value, index) => value === box[index])) continue;
    if (hasCrossing(ring)) continue;
    const strips = horizontalStrips(ring);
    if (strips.length === 0 || lines.some((axis) =>
      lengthWithin({ segments: [axis] }, strips, 0) + 0.001 < Math.hypot(axis[2] - axis[0], axis[3] - axis[1]))) continue;
    if (footprint) return null;
    footprint = strips;
  }
  return footprint;
}

function hasCrossing(ring: readonly Centreline[]): boolean {
  // For orthogonal segments, two nonadjacent edges intersect exactly when their boxes touch.
  const boxes = ring.map(([x0, y0, x1, y1]) => [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)]);
  return boxes.some(([left, top, right, bottom], index) =>
    boxes.slice(index + 2, index === 0 ? -1 : undefined).some(([x0, y0, x1, y1]) =>
      x0 <= right && x1 >= left && y0 <= bottom && y1 >= top));
}

/** Decompose the interior of a closed ring into rectangles without filling its concavities. */
function horizontalStrips(ring: readonly Centreline[]): Perimeter[] {
  const levels = [...new Set(ring.map((edge) => edge[1]))].sort((a, b) => a - b);
  const strips: Perimeter[] = [];
  for (const [index, top] of levels.slice(0, -1).entries()) {
    const bottom = levels[index + 1];
    const sides = ring.filter(([x0, y0, x1, y1]) =>
      x0 === x1 && Math.min(y0, y1) <= top && Math.max(y0, y1) >= bottom)
      .map(([x]) => x).sort((a, b) => a - b);
    if (sides.length % 2 !== 0) return [];
    for (let side = 0; side < sides.length; side += 2) strips.push([sides[side], top, sides[side + 1], bottom]);
  }
  return strips;
}
