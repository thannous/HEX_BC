import { rgb, type PDFPage, type RGB } from "pdf-lib";

// A fictional fixture drawn as a CAD export draws one: every chord a stroke of its own, more of them than the vertex
// matcher takes, the curves cut elsewhere on some copies, pipes and walls across.

export type FixtureCopy = { x: number; y: number; angle?: number; mirrored?: boolean; scale?: number; pen?: RGB; chords?: number;
  without?: "seat" | "tank"; filled?: boolean; extra?: boolean };

export function drawFixture(page: PDFPage, { x, y, angle = 0, mirrored = false, scale = 1, pen = rgb(0, 0, 0), chords = 120, without, filled, extra }: FixtureCopy) {
  const c = Math.cos((angle * Math.PI) / 180), s = Math.sin((angle * Math.PI) / 180);
  const at = (a: number, b: number) => {
    const m = mirrored ? -b : b;
    return { x: x + scale * (a * c - m * s), y: page.getHeight() - (y + scale * (a * s + m * c)) };
  };
  const line = (a: number, b: number, u: number, v: number) => page.drawLine({ start: at(a, b), end: at(u, v), thickness: 0.4, color: pen });
  const curve = (cx: number, cy: number, rx: number, ry: number, n: number) => {
    for (let i = 0; i < n; i++) {
      const p = (2 * Math.PI * i) / n, q = (2 * Math.PI * (i + 1)) / n;
      line(cx + rx * Math.cos(p), cy + ry * Math.sin(p), cx + rx * Math.cos(q), cy + ry * Math.sin(q));
    }
  };
  curve(4, 0, 10, 7, chords);
  if (without !== "seat") curve(4, 0.6, 6, 4, chords);
  curve(9, 3, 1.2, 1.2, 24);
  if (without !== "tank") {
    for (const [a, b, u, v] of [[-14, -8, -6, -8], [-6, -8, -6, 8], [-6, 8, -14, 8], [-14, 8, -14, -8], [-14, 4, -6, 6]]) line(a, b, u, v);
  }
  if (extra) curve(1, -0.5, 2.2, 1.8, 40);
  if (filled) {
    const corners = [[-14, -8], [-6, -8], [-6, 8], [-14, 8]].map(([a, b]) => at(a, b));
    page.drawSvgPath(corners.map((p, i) => (i ? "L" : "M") + p.x + " " + (page.getHeight() - p.y)).join(" ") + " Z", { x: 0, y: page.getHeight(), color: rgb(0.2, 0.2, 0.2) });
  }
}
