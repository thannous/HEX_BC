import { deflateSync } from "node:zlib";

/**
 * Heavy fictional plans for the plan viewer's bench (scripts/run-takeoff-plan-viewer-bench.ts): one-page PDFs written
 * from a seeded generator, as dense as the largest plans members open, with nothing taken from a real plan. A sheet is
 * drawn in "rooms": clusters of isolated segments (walls, lines), polylines (furniture, outlines), dashed runs (axes),
 * clipped hatch over a grey fill (poché), door arcs and circles, and text runs (names, areas, dimensions, some turned a
 * quarter), the line width or colour changing every 30 to 60 paths. A plan may lie on a scanned background: a large
 * image of paper, grain and drawn lines. The same spec gives the same bytes.
 */

export type HeavyPlanSpec = {
  /** What the plan stands for, in the bench's report. */
  label: string;
  /** The page, in points. */
  width: number;
  height: number;
  /** Stroked segments drawn (a curve counts as one per Bézier). */
  segments: number;
  texts: number;
  seed: number;
  /** A scanned background, in pixels: drawn under the vectors, over the whole page. */
  scan?: { width: number; height: number };
};

/** The bench's plans: an A1 of 150,000 segments, an A0 of 800,000, and the A1 over an 8,000 × 5,600 scan. */
export const HEAVY_PLANS = {
  a: { label: "A1, 150 000 segments, 5 000 textes", width: 2384, height: 1684, segments: 150_000, texts: 5_000, seed: 11 },
  b: { label: "A0, 800 000 segments, 20 000 textes", width: 3370, height: 2384, segments: 800_000, texts: 20_000, seed: 22 },
  c: { label: "A1 de a sur un fond scanné de 8 000 × 5 600", width: 2384, height: 1684, segments: 150_000, texts: 5_000, seed: 11,
    scan: { width: 8000, height: 5600 } },
} as const satisfies Record<string, HeavyPlanSpec>;
export type HeavyPlanName = keyof typeof HEAVY_PLANS;

export type HeavyPlanCounts = { isolated: number; polyline: number; dashed: number; hatch: number; curves: number; texts: number; paths: number };

/** A deterministic generator of numbers in [0, 1) (mulberry32). */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const n = (value: number) => (Math.round(value * 100) / 100).toString();

const WORDS = ["SÉJOUR", "CH.", "SDB", "WC", "DGT", "CUIS.", "LOCAL", "GAINE", "PALIER", "BUREAU", "RANGT", "HALL"];
const WIDTHS = [0.1, 0.18, 0.25, 0.35, 0.5, 0.7];

/** The page's content stream. */
export function heavyPlanContent(spec: HeavyPlanSpec): { content: string; counts: HeavyPlanCounts } {
  const { width, height, texts, seed } = spec;
  const r = random(seed);
  const out: string[] = [];
  const counts: HeavyPlanCounts = { isolated: 0, polyline: 0, dashed: 0, hatch: 0, curves: 0, texts: 0, paths: 0 };
  const margin = 30, blockWidth = 520, blockHeight = 260;
  if (spec.scan) out.push(`q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`);
  // The sheet's frame and its title block.
  out.push(`1.2 w 0 G ${margin} ${margin} ${width - 2 * margin} ${height - 2 * margin} re S`);
  out.push(`${width - margin - blockWidth} ${margin} ${blockWidth} ${blockHeight} re S`);
  const anyX = () => margin + 10 + r() * (width - 2 * margin - 20);
  const anyY = () => margin + 10 + r() * (height - 2 * margin - 20);
  const near = (centre: number, spread: number) => centre + (r() - 0.5) * spread;
  let budget = spec.segments;
  let pathsSinceState = 0;
  const state = () => {
    if (++pathsSinceState < 30 + Math.floor(r() * 30)) return;
    pathsSinceState = 0;
    const colour = r();
    const rgb = colour < 0.6 ? "0 0 0" : colour < 0.75 ? "0.5 0.5 0.5" : colour < 0.85 ? "0.8 0 0" : colour < 0.93 ? "0 0 0.7" : "0 0.55 0.2";
    out.push(`${WIDTHS[Math.floor(r() * WIDTHS.length)]} w ${rgb} RG`);
  };
  while (budget > 0) {
    const cx = anyX(), cy = anyY();
    const room = 40 + r() * 120;
    const kind = r();
    if (kind < 0.45) {
      // Walls and lines, mostly square to the sheet.
      const count = 20 + Math.floor(r() * 40);
      for (let index = 0; index < count && budget > 0; index++, budget--) {
        state();
        const x = near(cx, room), y = near(cy, room);
        const length = 2 + r() * 80;
        const turn = r();
        const [dx, dy] = turn < 0.45 ? [length, 0] : turn < 0.9 ? [0, length] : [length * Math.cos(turn * 9), length * Math.sin(turn * 9)];
        out.push(`${n(x)} ${n(y)} m ${n(x + dx)} ${n(y + dy)} l S`);
        counts.isolated++;
        counts.paths++;
      }
    } else if (kind < 0.7) {
      // Furniture and outlines.
      const count = 3 + Math.floor(r() * 6);
      for (let path = 0; path < count && budget > 0; path++) {
        state();
        const vertices = 4 + Math.floor(r() * 9);
        let x = near(cx, room), y = near(cy, room);
        const parts = [`${n(x)} ${n(y)} m`];
        for (let index = 0; index < vertices && budget > 0; index++, budget--) {
          if (index % 2) x += (r() - 0.5) * 30;
          else y += (r() - 0.5) * 30;
          parts.push(`${n(x)} ${n(y)} l`);
          counts.polyline++;
        }
        out.push(parts.join(" ") + (r() < 0.4 ? " h S" : " S"));
        counts.paths++;
      }
    } else if (kind < 0.8) {
      // Axes and hidden lines.
      out.push(r() < 0.5 ? "[6 3] 0 d" : "[12 3 2 3] 0 d");
      const count = 10 + Math.floor(r() * 30);
      for (let index = 0; index < count && budget > 0; index++, budget--) {
        const x = near(cx, room * 2), y = near(cy, room * 2);
        const length = 20 + r() * 200;
        out.push(r() < 0.5 ? `${n(x)} ${n(y)} m ${n(x + length)} ${n(y)} l S` : `${n(x)} ${n(y)} m ${n(x)} ${n(y + length)} l S`);
        counts.dashed++;
        counts.paths++;
      }
      out.push("[] 0 d");
    } else if (kind < 0.95) {
      // A wall's poché: a grey fill under a clipped hatch.
      const w = 20 + r() * 120, h = 6 + r() * 60;
      const x0 = near(cx, room), y0 = near(cy, room);
      const count = 15 + Math.floor(r() * 45);
      const parts = [`q ${r() < 0.5 ? "0.85" : "0.7"} g ${n(x0)} ${n(y0)} ${n(w)} ${n(h)} re f`, `${n(x0)} ${n(y0)} ${n(w)} ${n(h)} re W n 0.15 w 0 G`];
      const step = (w + h) / count;
      for (let index = 0; index < count && budget > 0; index++, budget--) {
        const d = index * step;
        parts.push(`${n(x0 + d - h)} ${n(y0)} m ${n(x0 + d)} ${n(y0 + h)} l`);
        counts.hatch++;
      }
      parts.push("S Q");
      out.push(parts.join(" "));
      counts.paths++;
      // Q restored the state: the next path sets one again.
      pathsSinceState = 1000;
      state();
    } else {
      // Door swings (a leaf and a quarter arc) and circles (columns, fixtures).
      const count = 2 + Math.floor(r() * 6);
      for (let index = 0; index < count && budget > 0; index++) {
        state();
        const x = near(cx, room), y = near(cy, room), radius = 4 + r() * 30, k = 0.5523 * radius;
        if (r() < 0.6) {
          out.push(`${n(x)} ${n(y)} m ${n(x + radius)} ${n(y)} l S ${n(x + radius)} ${n(y)} m ${n(x + radius)} ${n(y + k)} ${n(x + k)} ${n(y + radius)} ${n(x)} ${n(y + radius)} c S`);
          budget -= 2;
          counts.curves += 1;
          counts.isolated += 1;
          counts.paths += 2;
        } else {
          out.push(`${n(x + radius)} ${n(y)} m ${n(x + radius)} ${n(y + k)} ${n(x + k)} ${n(y + radius)} ${n(x)} ${n(y + radius)} c `
            + `${n(x - k)} ${n(y + radius)} ${n(x - radius)} ${n(y + k)} ${n(x - radius)} ${n(y)} c `
            + `${n(x - radius)} ${n(y - k)} ${n(x - k)} ${n(y - radius)} ${n(x)} ${n(y - radius)} c `
            + `${n(x + k)} ${n(y - radius)} ${n(x + radius)} ${n(y - k)} ${n(x + radius)} ${n(y)} c S`);
          budget -= 4;
          counts.curves += 4;
          counts.paths++;
        }
      }
    }
  }
  // Names of rooms, areas, dimensions (some vertical).
  out.push("0 g");
  for (let index = 0; index < texts; index++) {
    const font = r() < 0.2 ? "/F2" : "/F1";
    const size = n(3 + r() * 6);
    const x = anyX(), y = anyY();
    const kind = r();
    const text = kind < 0.4 ? `${WORDS[Math.floor(r() * WORDS.length)]} ${Math.floor(r() * 400)}`
      : kind < 0.8 ? `${Math.floor(50 + r() * 900)}` : `${n(5 + r() * 60)} m2`;
    const matrix = r() < 0.15 ? `0 1 -1 0 ${n(x)} ${n(y)}` : `1 0 0 1 ${n(x)} ${n(y)}`;
    out.push(`BT ${font} ${size} Tf ${matrix} Tm (${text}) Tj ET`);
    counts.texts++;
  }
  out.push(`BT /F2 18 Tf 1 0 0 1 ${width - margin - blockWidth + 20} ${margin + blockHeight - 40} Tm (PROJET FICTIF - LOGEMENTS A) Tj ET`);
  out.push(`BT /F1 10 Tf 1 0 0 1 ${width - margin - blockWidth + 20} ${margin + blockHeight - 70} Tm (PLAN DE NIVEAU R+1 - ECHELLE 1/50) Tj ET`);
  return { content: out.join("\n"), counts };
}

/**
 * A scanned sheet's pixels (RGB, 8 bits), deflated: off-white paper shaded by rows, a grain that repeats along each row
 * (so that the file stays a few megabytes) and dark drawn lines. pdf.js decodes it to its full size, as a scan's JPEG.
 */
export function heavyPlanScan({ width, height }: { width: number; height: number }, seed: number): Buffer {
  const r = random(seed);
  const period = 61;
  const grain = Array.from({ length: period * 3 }, () => Math.floor(r() * 7) - 3);
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const shade = 236 + Math.round(6 * Math.sin(y / 700));
    const phase = (y * 7) % period;
    const row = y * width * 3;
    for (let x = 0; x < width; x++) {
      const at = row + x * 3, g = ((x + phase) % period) * 3;
      pixels[at] = shade + 4 + grain[g]!;
      pixels[at + 1] = shade + 3 + grain[g + 1]!;
      pixels[at + 2] = shade - 2 + grain[g + 2]!;
    }
  }
  const dark = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const at = (y * width + x) * 3, value = 40 + Math.floor(r() * 50);
    pixels[at] = value;
    pixels[at + 1] = value;
    pixels[at + 2] = value + 5;
  };
  for (let line = 0; line < 9000; line++) {
    const x = Math.floor(r() * width), y = Math.floor(r() * height), length = 20 + Math.floor(r() * 600);
    const thickness = 2 + Math.floor(r() * 4), horizontal = r() < 0.5;
    for (let along = 0; along < length; along++) {
      for (let across = 0; across < thickness; across++) {
        if (horizontal) dark(x + along, y + across);
        else dark(x + across, y + along);
      }
    }
  }
  return deflateSync(pixels, { level: 6 });
}

/** The plan as a one-page PDF, with what its content counts. */
export function heavyPlanPdf(spec: HeavyPlanSpec): { bytes: Buffer; counts: HeavyPlanCounts } {
  const { content, counts } = heavyPlanContent(spec);
  const objects: Buffer[] = [];
  const add = (body: Buffer) => objects.push(body);
  const stream = (dictionary: string, data: Buffer) =>
    Buffer.concat([Buffer.from(`<< ${dictionary} /Length ${data.length} >>\nstream\n`), data, Buffer.from("\nendstream")]);
  // 1 catalog, 2 pages, 3 page, 4–5 fonts, 6 content, 7 the scan.
  add(Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"));
  add(Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"));
  const scan = spec.scan ? " /XObject << /Im0 7 0 R >>" : "";
  add(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${spec.width} ${spec.height}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >>${scan} >> /Contents 6 0 R >>`));
  add(Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"));
  add(Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"));
  add(stream("/Filter /FlateDecode", deflateSync(Buffer.from(content, "latin1"), { level: 6 })));
  if (spec.scan) {
    add(stream(`/Type /XObject /Subtype /Image /Width ${spec.scan.width} /Height ${spec.scan.height} /ColorSpace /DeviceRGB `
      + "/BitsPerComponent 8 /Filter /FlateDecode", heavyPlanScan(spec.scan, spec.seed + 1)));
  }
  // The header's second line, four bytes past 127, tells readers the file is binary.
  const chunks = [Buffer.concat([Buffer.from("%PDF-1.7\n%"), Buffer.of(0xe2, 0xe3, 0xcf, 0xd3, 0x0a)])];
  let offset = chunks[0]!.length;
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(offset);
    const object = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), body, Buffer.from("\nendobj\n")]);
    chunks.push(object);
    offset += object.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`));
  return { bytes: Buffer.concat(chunks), counts };
}
