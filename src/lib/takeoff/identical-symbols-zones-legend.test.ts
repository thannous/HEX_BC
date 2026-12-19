import { expect, it } from "vitest";

import { installationOf } from "./count-marks-symbol-vector";
import { zoneInstallationOf } from "./identical-symbols-zones-legend";
import type { CompactVectorPage, VectorText } from "./vectors/extraction";

function text(str: string, x: number, y: number, angle = 0): VectorText {
  return { str, x, y, angle, width: 5 * str.length, height: 8 };
}

function page(texts: VectorText[], points: number[] | Float32Array, runs = [0, points.length / 4, 2, 0]): CompactVectorPage {
  let pathCount = 0;
  for (let i = 1; i < runs.length; i += 4) pathCount += runs[i];
  return {
    page: 1, pages: 1, width: 2000, height: 1000, userUnit: 1, rotate: 0,
    layers: [{ id: "water", name: "Eau", visible: true }],
    groups: [{ layer: "water", color: "#0000FF", width: 1, dash: null }],
    texts, points: points instanceof Float32Array ? points : new Float32Array(points), pathCount,
    pathRuns: Uint32Array.from(runs),
    counts: { operators: 0, strokePaths: pathCount, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

it("keeps the complete legend across zones, including samples before labels and rotated headings", async () => {
  const source = page([text("Eau froide", 1040, 60), text("EU", 1040, 84), text("Détail type", 800, 900, Math.PI / 2)],
    [968, 56, 1030, 56, 968, 80, 1030, 80]);
  const whole = installationOf({ ...source, paths: [0, 2].map(start => ({ start, count: 2, group: 0, closed: false })) }, Infinity);
  const zones = await zoneInstallationOf(source);
  const probes = [{ x: 975, y: 56 }, { x: 1041, y: 80 }, { x: 785, y: 920 }, { x: 1020, y: 200 }];
  expect(probes.map(whole)).toEqual([false, false, false, true]);
  expect(zones.limited).toBe(false);
  expect(probes.map(point => zones.onInstallation?.(point))).toEqual(probes.map(whole));
});

it("uses the original style and point offsets for a rotated sample at the end of a polyline", async () => {
  const source = page([text("EF", 60, 40, Math.PI / 2)], [1000, 700, 1010, 700, 1000, 900, 64, 60, 64, 100],
    [0, 1, 2, 0, 1, 1, 3, 0]);
  source.groups.unshift({ layer: null, color: "#777777", width: 1, dash: null });
  const sample = { x: 64, y: 80 };
  expect((await zoneInstallationOf(source)).onInstallation?.(sample)).toBe(false);
  source.layers[0].visible = false;
  expect((await zoneInstallationOf(source)).onInstallation?.(sample)).toBe(true);
  // Even a distant grey path on this layer makes the ink ambiguous.
  source.layers[0].visible = true;
  source.groups[0].layer = "water";
  expect((await zoneInstallationOf(source)).onInstallation?.(sample)).toBe(true);
});

it("keeps status labels split into fragments that are not network codes themselves", async () => {
  const source = page([text("Eau", 40, 60), text("froide", 56, 60), text("existante", 87, 60),
    text("Eaux", 40, 84), text("usées", 61, 84), text("existantes", 87, 84)],
    [150, 56, 190, 56, 150, 80, 190, 80]);
  const reading = await zoneInstallationOf(source);
  expect(reading.limited).toBe(false);
  for (const y of [56, 80]) expect(reading.onInstallation?.({ x: 170, y })).toBe(false);
});

it("keeps an untitled legend among hundreds of distant codes and flags a genuinely overloaded row", async () => {
  const texts = [text("EF", 70, 114)];
  for (let i = 0; i < 5000; i++) texts.push(text(i < 500 ? "EF" : "Salle", 500 + i % 100 * 20, 500 + Math.floor(i / 100) * 40));
  const source = page(texts, [90, 110, 130, 110]);
  source.width = source.height = 4000;
  const reading = await zoneInstallationOf(source);
  expect(reading.limited).toBe(false);
  expect(reading.onInstallation?.({ x: 110, y: 110 })).toBe(false);
  expect(reading.onInstallation?.({ x: 20, y: 20 })).toBe(true);
  // A non-code text between EF and its sample must still interrupt the sample.
  texts.push(text("Repère", 85, 114));
  expect((await zoneInstallationOf(source)).onInstallation?.({ x: 110, y: 110 })).toBe(true);
  for (let i = 0; i < 500; i++) texts.push(text("EF", 70, 114));
  expect((await zoneInstallationOf(source)).limited).toBe(true);
});

it("skips a dense hatch outside the row and falls back to headings for an oversized row", async () => {
  const points = new Float32Array(4 * 60_001);
  const stroke = [60, 56, 100, 56];
  for (let i = 0; i < points.length - 4; i += 4) points[i + 2] = 10;
  points.set(stroke, points.length - 4);
  const source = page([text("EF", 40, 60), text("Légende", 90, 700)], points);
  const sample = { x: 80, y: 56 };
  expect((await zoneInstallationOf(source)).onInstallation?.(sample)).toBe(false);
  for (let i = 0; i < points.length; i += 4) points.set(stroke, i);
  const fallback = await zoneInstallationOf(source);
  expect(fallback.limited).toBe(true);
  expect(fallback.onInstallation?.(sample)).toBe(true);
  expect(fallback.onInstallation?.({ x: 110, y: 714 })).toBe(false);
});

it("handles pages with no network code and refuses more than 20,000 texts", async () => {
  const source = page([text("Légende", 40, 60)], [60, 56, 100, 56]);
  expect((await zoneInstallationOf(source)).onInstallation?.({ x: 60, y: 78 })).toBe(false);
  source.texts = [];
  expect((await zoneInstallationOf(source)).onInstallation?.({ x: 60, y: 78 })).toBe(true);
  source.texts = Array(20_001).fill(text("EF", 40, 60));
  expect(await zoneInstallationOf(source)).toEqual({ onInstallation: null, limited: true });
});
