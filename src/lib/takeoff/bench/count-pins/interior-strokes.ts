/** Only unassigned straight lines inside a matched outline, in the target sheet's points. */
export type InteriorStroke = { x: number; y: number; u: number; v: number; color: string };

function along(line: InteriorStroke) {
  const dx = line.u - line.x, dy = line.v - line.y;
  const length = Math.hypot(dx, dy);
  const a = dx / length, b = dy / length;
  return {
    length,
    distance: (x: number, y: number) => (y - line.y) * a - (x - line.x) * b,
    position: (x: number, y: number) => (x - line.x) * a + (y - line.y) * b,
  };
}

/** Four or more regularly spaced strokes, each crossing much of the outline. A few bars may be a digit. */
function hatching(lines: InteriorStroke[], span: number, eps: number) {
  if (lines.length < 4) return false;
  const { distance } = along(lines[0]);
  const offsets: number[] = [];
  for (const { x, y, u, v, color } of lines) {
    const start = distance(x, y), end = distance(u, v);
    if (color !== lines[0].color || Math.hypot(u - x, v - y) < 0.35 * span || Math.abs(start - end) > eps) return false;
    offsets.push((start + end) / 2);
  }
  offsets.sort((a, b) => a - b);
  const width = offsets[offsets.length - 1] - offsets[0];
  const pitch = width / (offsets.length - 1);
  return width >= 0.3 * span && pitch > 2 * eps &&
    offsets.every((offset, i) => Math.abs(offset - offsets[0] - i * pitch) <= eps);
}

/** No gaps, overlapping runs, branches or extrapolation across a missing end. */
function continuous(line: InteriorStroke, fragments: InteriorStroke[], eps: number) {
  const { length, position, distance } = along(line);
  const intervals = [];
  for (const { x, y, u, v, color } of fragments) {
    if (color !== line.color || Math.abs(distance(x, y)) > eps || Math.abs(distance(u, v)) > eps) return false;
    const a = position(x, y), b = position(u, v);
    intervals.push([Math.min(a, b), Math.max(a, b)]);
  }
  intervals.sort(([a], [b]) => a - b);
  let end = 0;
  for (const [left, right] of intervals) {
    if (Math.abs(left - end) > eps || right - left <= eps) return false;
    end = right;
  }
  return Math.abs(length - end) <= eps;
}

/** A reason to ask, never to accept. Leave mixed differences for manual measurement. */
export function comparableStrokes(model: InteriorStroke[], copy: InteriorStroke[], span: number, eps: number) {
  const [short, long] = model.length < copy.length ? [model, copy] : [copy, model];
  if (!short.length) return hatching(long, span, eps);
  return short.length === 1 && long.length > 1 && continuous(short[0], long, eps);
}
