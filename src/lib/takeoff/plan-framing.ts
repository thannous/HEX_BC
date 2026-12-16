/** A point on the whole displayed PDF page, after rotation. Never the browser viewport or a length scale. */
export type PlanFocus = { x: number; y: number; zoom: number };
type Point = { x: number; y: number };
type Size = { width: number; height: number };

export function planFrame(size: Size, centre: Point, origin: Point, scale: number, zoom: number) {
  return {
    zoom,
    x: (centre.x - origin.x) * 100 / (size.width * scale),
    y: (centre.y - origin.y) * 100 / (size.height * scale),
  };
}

// The PDF pane zooms from the middle, the vector viewer from the fitted top left.
// Return the shift between the target and the point already at the centre.
export function focusOffset(size: Size, fit: number, target: PlanFocus, anchor: "centre" | "corner") {
  const { x, y, zoom } = target;
  const middle = (anchor === "centre" ? zoom : 1) / 2;
  return { x: size.width * fit * (middle - zoom * x / 100), y: size.height * fit * (middle - zoom * y / 100) };
}
