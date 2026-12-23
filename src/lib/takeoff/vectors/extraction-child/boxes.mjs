export const round2 = (value) => Math.round(value * 100) / 100;

/** The bounding box [x0, y0, x1, y1] of x, y pairs. */
export function boxOf(coords, from = 0, to = coords.length) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let k = from; k < to; k += 2) {
    const x = coords[k], y = coords[k + 1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

export const intersect = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];

/** The matrix that applies `inner`, then `outer`. */
export const multiply = (outer, inner) => [
  outer[0] * inner[0] + outer[2] * inner[1], outer[1] * inner[0] + outer[3] * inner[1],
  outer[0] * inner[2] + outer[2] * inner[3], outer[1] * inner[2] + outer[3] * inner[3],
  outer[0] * inner[4] + outer[2] * inner[5] + outer[4], outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
];

/** A page's visible box, its size in points and the matrix to page space (origin top left, y down), as pdf.js's viewport gives them. */
export function pageSpace(file, page) {
  const box = (key) => {
    const value = file.get(page, key), sides = Array.isArray(value) && value.length === 4 ? value.map((side) => file.resolve(side)) : [];
    if (sides.length !== 4 || !sides.every((side) => typeof side === "number")) return null;
    const [x0, y0, x1, y1] = [Math.min(sides[0], sides[2]), Math.min(sides[1], sides[3]), Math.max(sides[0], sides[2]), Math.max(sides[1], sides[3])];
    return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null;
  };
  const media = box("MediaBox") ?? [0, 0, 612, 792], shown = intersect(box("CropBox") ?? media, media);
  const view = shown[2] > shown[0] && shown[3] > shown[1] ? shown : media;
  const unit = file.get(page, "UserUnit"), scale = typeof unit === "number" && unit > 0 ? unit : 1;
  const turn = file.get(page, "Rotate"), rotate = typeof turn === "number" && turn % 90 === 0 ? ((turn % 360) + 360) % 360 : 0;
  const [a, b, c, d] = { 0: [1, 0, 0, -1], 90: [0, 1, 1, 0], 180: [-1, 0, 0, 1], 270: [0, -1, -1, 0] }[rotate];
  const x = (view[0] + view[2]) / 2, y = (view[1] + view[3]) / 2, turned = a === 0;
  const width = (turned ? view[3] - view[1] : view[2] - view[0]) * scale, height = (turned ? view[2] - view[0] : view[3] - view[1]) * scale;
  const left = Math.abs(turned ? y - view[1] : x - view[0]) * scale, top = Math.abs(turned ? x - view[0] : y - view[1]) * scale;
  return { view, userUnit: scale, rotate, width, height,
    matrix: [a * scale, b * scale, c * scale, d * scale, left - a * scale * x - c * scale * y, top - b * scale * x - d * scale * y] };
}
