import type { MeasurementShape, XY } from "./measurement-shapes";

export type SolidKind = "mur" | "plafond" | "retombée" | "gaine";
export type MeasuredSolid = {
  id: string;
  label: string;
  kind: SolidKind;
  shape: MeasurementShape;
  base: number;
  height: number;
  width: number;
};
export type Point3 = [number, number, number];
export type SceneFace = { id: string; kind: SolidKind; top: boolean; rings: Point3[][] };
function strip([x, y]: XY, [u, v]: XY, width: number): XY[] {
  const length = Math.hypot(u - x, v - y);
  if (!length) return [];
  const a = (-(v - y) * width) / (2 * length),
    b = ((u - x) * width) / (2 * length);
  return [
    [x + a, y + b],
    [u + a, v + b],
    [u - a, v - b],
    [x - a, y - b],
  ];
}
export function extrudeMeasurements(solids: MeasuredSolid[]) {
  const faces: SceneFace[] = [];
  for (const s of solids) {
    if (!Number.isFinite(s.base) || ![s.height, s.width].every((n) => Number.isFinite(n) && n > 0))
      throw new Error("Renseignez les dimensions en mètres.");
    const polygons = [...s.shape.polygons];
    for (const line of s.shape.lines)
      for (let i = 1; i < line.length; i++) {
        const ring = strip(line[i - 1], line[i], s.width);
        if (ring.length) polygons.push([ring]);
      }
    const bottom = s.kind === "retombée" ? s.base - s.height : s.base,
      top = bottom + s.height;
    for (const polygon of polygons) {
      for (const z of [bottom, top]) {
        faces.push({
          id: s.id,
          kind: s.kind,
          top: z === top,
          rings: polygon.map((ring) => ring.map(([x, y]) => [x, y, z])),
        });
      }
      for (const ring of polygon)
        for (let i = 0; i < ring.length; i++) {
          const [x, y] = ring[i],
            [u, v] = ring[(i + 1) % ring.length];
          if (x === u && y === v) continue;
          faces.push({
            id: s.id,
            kind: s.kind,
            top: false,
            rings: [
              [
                [x, y, bottom],
                [u, v, bottom],
                [u, v, top],
                [x, y, top],
              ],
            ],
          });
        }
    }
  }
  return faces;
}

export function projectScene(faces: SceneFace[], yaw: number, pitch: number) {
  const a = (yaw * Math.PI) / 180,
    b = (pitch * Math.PI) / 180,
    ca = Math.cos(a),
    sa = Math.sin(a),
    cb = Math.cos(b),
    sb = Math.sin(b);
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  const visible = faces
    .map((face) => {
      let depth = 0,
        count = 0;
      const paths = face.rings
        .map(
          (ring) =>
            ring
              .map(([x, y, z], i) => {
                const across = x * ca - y * sa,
                  away = x * sa + y * ca,
                  screen = away * sb - z * cb;
                depth += away * cb + z * sb;
                count++;
                x0 = Math.min(x0, across);
                x1 = Math.max(x1, across);
                y0 = Math.min(y0, screen);
                y1 = Math.max(y1, screen);
                return (i ? "L" : "M") + across + " " + screen;
              })
              .join(" ") + " Z",
        )
        .join(" ");
      return { ...face, paths, depth: depth / count };
    })
    .sort((p, q) => p.depth - q.depth);
  const margin = Math.max(x1 - x0, y1 - y0) * 0.035 || 1;
  return {
    faces: visible,
    viewBox: visible.length
      ? [x0 - margin, y0 - margin, x1 - x0 + 2 * margin, y1 - y0 + 2 * margin].join(" ")
      : "0 0 1 1",
  };
}
