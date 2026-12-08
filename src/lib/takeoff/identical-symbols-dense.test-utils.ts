import { PDFDocument, PDFName } from "pdf-lib";

import type { VectorPageExtraction } from "./vectors/extraction";

/**
 * A fictional dense sheet: `strokes` short straight strokes (a hatch, as walls' and floors' hatching fill a real plan),
 * kept clear of a grid of identical valves (two triangles and a stem, each stroke its own subpath). Each stroke is a
 * two-vertex subpath, as each part of the valve: every one is an anchor the matcher must try.
 */
export async function denseFictionalSheet(strokes: number, size = { width: 3370, height: 2384 }) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const page = pdf.addPage([size.width, size.height]);
  const valves: Array<{ x: number; y: number }> = [];
  for (let row = 0; row < 2; row++) for (let column = 0; column < 3; column++) valves.push({ x: 400 + column * 1200, y: 500 + row * 1300 });
  const clear = (x: number, y: number) => valves.every((valve) => Math.abs(valve.x - x) > 40 || Math.abs(valve.y - y) > 40);
  let state = 4_242;
  const random = () => (state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0) / 4_294_967_296;
  const lines: string[] = ["0 0 0 RG 0.4 w"];
  for (let drawn = 0; drawn < strokes;) {
    const x = 20 + random() * (size.width - 60), y = 20 + random() * (size.height - 60);
    const length = 2 + random() * 8, angle = random() < 0.5 ? 0.785 : 2.356;
    const u = x + length * Math.cos(angle), v = y + length * Math.sin(angle);
    if (!clear(x, size.height - y) || !clear(u, size.height - v)) continue;
    lines.push(`${x.toFixed(2)} ${y.toFixed(2)} m ${u.toFixed(2)} ${v.toFixed(2)} l S`);
    drawn++;
  }
  const valve = [[[-12, -7], [-12, 7], [0, 0], [-12, -7]], [[12, -7], [12, 7], [0, 0], [12, -7]], [[0, 0], [0, -11], [5, -11], [5, -8]]];
  lines.push("1.25 w");
  for (const { x, y } of valves) {
    for (const part of valve) {
      for (let k = 1; k < part.length; k++) {
        lines.push(`${x + part[k - 1][0]} ${size.height - y - part[k - 1][1]} m ${x + part[k][0]} ${size.height - y - part[k][1]} l S`);
      }
    }
  }
  page.node.set(PDFName.of("Contents"), pdf.context.register(pdf.context.flateStream(lines.join("\n"))));
  return { bytes: await pdf.save(), size, valves };
}

/**
 * A fictional page of `count` separated identical rings, each one closed subpath of `vertices` points, already extracted:
 * every ring an anchor whose every orientation aligns, the matcher's heaviest case per anchor.
 */
export function fictionalRingsPage(count: number, vertices = 128, radius = 6) {
  const points = new Float32Array(count * vertices * 2);
  const paths = [];
  const columns = Math.ceil(Math.sqrt(count));
  for (let ring = 0; ring < count; ring++) {
    const cx = 30 + (ring % columns) * 40, cy = 30 + Math.floor(ring / columns) * 40;
    for (let k = 0; k < vertices; k++) {
      const angle = (2 * Math.PI * k) / vertices;
      points[2 * (ring * vertices + k)] = cx + radius * Math.cos(angle);
      points[2 * (ring * vertices + k) + 1] = cy + radius * Math.sin(angle);
    }
    paths.push({ group: 0, start: ring * vertices, count: vertices, closed: true });
  }
  const side = 60 + columns * 40;
  return { page: 1, pages: 1, width: side, height: side, userUnit: 1, rotate: 0, layers: [], texts: [],
    groups: [{ color: "#000000", fill: false, layer: null, width: 0.4 }], paths, points } as unknown as VectorPageExtraction;
}

/**
 * A fictional extracted page of strokes given as polylines (sheet points, one style): `closed` rings and open lines, for
 * a case built stroke by stroke.
 */
export function fictionalStrokesPage(strokes: ReadonlyArray<{ points: ReadonlyArray<[number, number]>; closed?: boolean }>,
  size = { width: 600, height: 600 }) {
  const points = new Float32Array(strokes.reduce((total, stroke) => total + stroke.points.length * 2, 0));
  const paths = [];
  let start = 0;
  for (const stroke of strokes) {
    stroke.points.forEach(([x, y], k) => points.set([x, y], 2 * (start + k)));
    paths.push({ group: 0, start, count: stroke.points.length, closed: Boolean(stroke.closed) });
    start += stroke.points.length;
  }
  return { page: 1, pages: 1, width: size.width, height: size.height, userUnit: 1, rotate: 0, layers: [], texts: [],
    groups: [{ color: "#000000", fill: false, layer: null, width: 0.4 }], paths, points } as unknown as VectorPageExtraction;
}
