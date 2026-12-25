import { expect } from "vitest";

import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { pointsToGeometryMetres } from "@/lib/takeoff/vectors/geometry";
import type { VectorItemGeometry, VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import type { CountedLine } from "./pieces";

/** Invented lines of a takeoff, given in points of the sheet and stored as the reader stores them, in metres. */
export type Stroke = [x0: number, y0: number, x1: number, y1: number];
export const SCALE = 50;

export function counted(id: string, network: NetworkCode | null, strokes: readonly Stroke[], geometry: Partial<VectorItemGeometry> = {}, denominator = SCALE): CountedLine {
  return { id, item: { designation: `Tuyau ${id}`, quantity: strokes.length, unit: "ml" }, geometry: { schema_version: 1, kind: "network", network, material: null, dn: null, zone: null, level: null, groups: [], polygon_m: null, length_m: null, area_m2: null, transform: null,
    segments_m: strokes.map(([x0, y0, x1, y1]) => [x0, y0, x1, y1].map((value) => pointsToGeometryMetres(value, denominator)) as Stroke), ...geometry } };
}

/** A sheet at 1/50, or with details at their own scales. */
export const page = (zones?: number[], size: [number, number] = [1191, 842]): Pick<VectorPageRecord, "scale" | "size_pt"> => ({ size_pt: size,
  scale: { status: zones ? "zoned" : "calibrated", reason: null, denominator: zones ? null : SCALE, cartouche: null, format: { cartouche: null, page_mm: [420, 297], matches: null }, cotes: [], calibration: null,
    ...(zones && { zones: zones.map((denominator, index) => ({ title: `Détail ${index + 1}`, bounds_pt: null, denominator, status: "verified" as const, cotes: [] })) }) } });

/** The metres of a length in points, at a scale. */
export const m = (points: number, denominator = SCALE) => expect.closeTo((points * 0.0254 * denominator) / 72, 2);
