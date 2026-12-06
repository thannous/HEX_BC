import type { XY } from "./measurement-shapes";
import type { WallType } from "../cad/wall-checks";

/** Project the third mark perpendicular to the centreline. All three are in display pixels. */
export function wallStrip(a: XY, b: XY, c: XY): XY[] {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    length = Math.hypot(dx, dy);
  if (length < 3) throw new Error("Éloignez les deux extrémités de l’axe.");
  const nx = -dy / length,
    ny = dx / length,
    w = Math.abs((c[0] - a[0]) * nx + (c[1] - a[1]) * ny);
  if (w < 1) throw new Error("Indiquez le bord de l’ouvrage.");
  return [
    [a[0] + nx * w, a[1] + ny * w],
    [b[0] + nx * w, b[1] + ny * w],
    [b[0] - nx * w, b[1] - ny * w],
    [a[0] - nx * w, a[1] - ny * w],
  ];
}
/** Interior colour, density and gradient directions of a hatched sample. Under-resolved strips stay unclassified. */
export function sampleHatch(
  image: Pick<ImageData, "width" | "height" | "data">,
  ring: XY[],
): number[] | null {
  const [a, b, , d] = ring,
    vector = (p: XY): XY => [p[0] - a[0], p[1] - a[1]];
  const u = vector(b),
    v = vector(d),
    cols = Math.min(192, Math.floor(Math.hypot(...u))),
    rows = Math.min(192, Math.floor(Math.hypot(...v)));
  if (cols < 5 || rows < 5) return null;
  const h = new Array<number>(8).fill(0);
  let n = 0,
    edges = 0;
  const luminance = (i: number) => (image.data[i] + 2 * image.data[i + 1] + image.data[i + 2]) / 4;
  for (let i = 1; i < cols - 1; i++)
    for (let j = 1; j < rows - 1; j++) {
      const x = Math.round(a[0] + (u[0] * i) / cols + (v[0] * j) / rows),
        y = Math.round(a[1] + (u[1] * i) / cols + (v[1] * j) / rows);
      if (x < 1 || y < 1 || x >= image.width - 1 || y >= image.height - 1) continue;
      const at = (y * image.width + x) * 4;
      for (let k = 0; k < 3; k++) h[k] += image.data[at + k] / 255;
      if (luminance(at) < 168) h[3]++;
      const dx = luminance(at + 4) - luminance(at - 4),
        dy = luminance(at + 4 * image.width) - luminance(at - 4 * image.width);
      if (Math.hypot(dx, dy) > 42) {
        const axis = ((Math.round((Math.atan2(dy, dx) * 4) / Math.PI) % 4) + 4) % 4;
        h[4 + axis]++;
        edges++;
      }
      n++;
    }
  if (n < 12) return null;
  return h.map((s, i) => s / (i < 4 ? n : Math.max(1, edges)));
}
export function matchHatch(
  sample: number[] | null,
  legend: { kind: WallType; sample: number[] | null }[],
): WallType {
  if (!sample || !legend.length) return "à revoir";
  const distances = new Map<WallType, number>();
  for (const entry of legend) {
    if (!entry.sample || entry.kind === "à revoir") continue;
    const distance = Math.sqrt(
      sample.reduce((n, x, i) => n + (x - entry.sample![i]) ** 2, 0) / sample.length,
    );
    distances.set(entry.kind, Math.min(distance, distances.get(entry.kind) ?? Infinity));
  }
  const [first, second] = [...distances].sort((a, b) => a[1] - b[1]);
  return first && first[1] < 0.16 && (!second || second[1] - first[1] > 0.04) ? first[0] : "à revoir";
}
