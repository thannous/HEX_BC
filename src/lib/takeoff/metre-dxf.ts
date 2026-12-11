import Drawing, { type Point2D } from "dxf-writer";
import { difference } from "polyclip-ts";

import type { SurfaceDeductionReport } from "./surface-deduction-contracts";
import { activeCalibrationChecks } from "./vectors/calibration-check";
import { pointsToMetres } from "./vectors/geometry";
import type { TakeoffVectorReadingResponse } from "./vectors/read-contracts";
import { surfacePolygon } from "./vectors/surface-deductions";

export type MetreDxfPage = TakeoffVectorReadingResponse["pages"][number];
type CountPoint = { x: number; y: number };
type Options = {
  reports?: ReadonlyMap<string, SurfaceDeductionReport>;
  excluded?: ReadonlySet<string>;
  /** A verified count on this same sheet, in normalized visible-page coordinates. */
  count?: { label: string; points: readonly CountPoint[] };
};

export function safeName(value: string, max = 100) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "").slice(0, max) || "Plan";
}

export function metreDxfScale(page: MetreDxfPage) {
  const { scale, size_pt: [width, height] } = page.reading;
  if (!scale.denominator || width <= 0 || height <= 0 || scale.status === "zoned" || scale.status === "unverified"
      || scale.calibration?.multiple_scales || scale.reason === "ambiguous_scale" || (scale.zones?.length ?? 0) > 1
      || activeCalibrationChecks(scale.calibration?.checks).some(check => !check.comparison.consistent)) {
    throw new Error("Vérifiez une échelle unique sur cette feuille avant l’export DXF.");
  }
  if (page.surface_sheet?.retained === false || page.pipe_trace_sheet?.retained === false) {
    throw new Error("Cette révision a été remplacée. Ouvrez la feuille retenue pour exporter le métré.");
  }
  return scale.denominator;
}

/** One drawing unit is one site metre. The origin is the bottom-left of the attested visible page. */
export function exportMetreDxf(page: MetreDxfPage, options: Options = {}) {
  const denominator = metreDxfScale(page);
  const [width, height] = page.reading.size_pt.map(value => pointsToMetres(value, denominator));
  const drawing = new Drawing();
  drawing.setUnits("Meters").header("MEASUREMENT", [[70, 1]]);
  const layers = new Map<string, string>();
  const used = new Set<string>();
  const setLayer = (kind: string, label: string, color: number) => {
    const key = kind + "/" + label;
    let name = layers.get(key);
    if (!name) {
      const base = kind + "-" + safeName(label);
      name = base;
      for (let suffix = 2; used.has(name.toUpperCase()); suffix++) name = base + "-" + suffix;
      used.add(name.toUpperCase());
      layers.set(key, name);
      drawing.addLayer(name, color, "CONTINUOUS");
    }
    drawing.setActiveLayer(name);
  };
  const cadPoint = ([x, y]: Point2D): Point2D => [x, Math.round((height - y) * 1e6) / 1e6];
  let entities = 0, missing = 0;
  const drawRing = (ring: Point2D[]) => {
    const vertices = ring.map(cadPoint);
    if (vertices.length > 1 && vertices[0][0] === vertices.at(-1)![0] && vertices[0][1] === vertices.at(-1)![1]) vertices.pop();
    drawing.drawPolyline(vertices, true);
    entities++;
  };
  for (const item of options.count ? [] : page.items) {
    const label = item.bound_surface_label ?? item.dxf_label;
    if (label === undefined || item.pipe_trace_excluded || options.excluded?.has(item.takeoff_item_id)) continue;
    const geometry = item.geometry;
    if (geometry.kind === "surface") {
      const floor = surfacePolygon(geometry);
      if (!floor || item.surface_scale_usable === false) { missing++; continue; }
      const zones = (options.reports?.get(item.takeoff_item_id) ?? item.surface_deductions)?.zones ?? [];
      // Subtract the union in the actual floor. A deduction crossing an edge or another deduction is counted once.
      const polygons = zones.length ? difference(floor, ...zones.map(zone => [zone.outline])) : [floor];
      for (const polygon of polygons) {
        polygon.forEach((ring, index) => {
          setLayer(index === 0 ? "SURFACE" : "VIDE", label, index === 0 ? 3 : 1);
          drawRing(ring);
        });
      }
      for (const zone of zones) {
        setLayer("DEDUCTION", label + "-" + zone.reason, 30);
        drawRing(zone.outline);
      }
    } else {
      setLayer(geometry.kind === "insulation" ? "CALORIFUGE" : "RESEAU", label, geometry.kind === "insulation" ? 6 : 5);
      for (const [x0, y0, x1, y1] of geometry.segments_m) {
        drawing.drawPolyline([cadPoint([x0, y0]), cadPoint([x1, y1])]);
        entities++;
      }
    }
  }
  if (options.count) {
    setLayer("REPERES", options.count.label, 2);
    drawing.header("PDMODE", [[70, 35]]).header("PDSIZE", [[40, -1]]);
    for (const point of options.count.points) {
      drawing.drawPoint(...cadPoint([point.x * width, point.y * height]));
      entities++;
    }
  }
  if (!entities) throw new Error("Aucune géométrie retenue et exportable sur cette feuille.");
  const source = page.surface_sheet ?? page.pipe_trace_sheet;
  const base = safeName((source?.name ?? page.source_file_name ?? "Plan").replace(/\.[^.]+$/, ""));
  const index = source?.index ? "-ind-" + safeName(source.index) : "";
  const part = options.count ? "-reperes-" + safeName(options.count.label) : "-metre";
  return { text: drawing.toDxfString(), filename: base + index + "-p" + page.source_page + part + ".dxf", entities, missing };
}
