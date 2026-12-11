/** A sheet's normalised points as an SVG `points` attribute on a drawing `width` × `height` pixels: « 12,34 56,78 ». */
export function svgPointsOf(points: readonly { x: number; y: number }[], width: number, height: number): string {
  return points.map((point) => `${point.x * width},${point.y * height}`).join(" ");
}
