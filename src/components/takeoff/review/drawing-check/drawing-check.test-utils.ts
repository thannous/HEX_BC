import type { DrawingCheckView, DrawingDoubtView } from "@/lib/takeoff/sheet-look/check-contracts";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import type { DrawingFound } from "./drawing-check-model";

type Page = TakeoffVectorReadingResponse["pages"][number];
export const lineId = (n: number) => `8888888${n}-8888-4888-8888-888888888888`, sheetId = (n: number) => `7777777${n}-7777-4777-8777-777777777777`;
/** An invented sheet of 1000 × 500 points at 1/50, whose lines hold the strokes given, in metres, and measure 20 m.
 *  `zone`: the denominator of a part of the sheet drawn at another scale, which every line is measured in. */
export const invented = (n: number, lines: Array<{ id: string; network: string | null; segments: number[][] }>, zone?: number): Page => ({
  id: sheetId(n), plan_file_id: "55555555-5555-4555-8555-555555555555", source_file_name: "Plan fictif.pdf", source_page: n,
  reading: { schema_version: 1, reading_version: 4, mode: "layers", size_pt: [1000, 500], rotate: 0, location: { zone: null, level: null, source: null },
    scale: { status: "format", reason: null, denominator: 50, cartouche: null, format: { cartouche: "A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null, ...(zone && { zones: [{ denominator: zone }] }) },
    legend: [], detection: 1, groups: [], groups_total: 0, labels: null, surfaces: [], to_review: 0 },
  items: lines.map(({ id, network, segments }) => ({ takeoff_item_id: id, geometry: { schema_version: 1, kind: "network", network, material: null, dn: null, zone: null, level: null, groups: [],
    segments_m: segments, polygon_m: null, length_m: 20, area_m2: null, transform: null, ...(zone && { scale_zone: 0 }) } })),
}) as unknown as Page;

/** Point → metres at 1/50, as a reading stores its strokes. */
const M = (0.0254 / 72) * 50;
export const across = (y: number, from = 100, to = 900) => [from, y, to, y].map((value) => value * M);

export const doubt = (kind: DrawingDoubtView["kind"], more: Partial<DrawingDoubtView> = {}): DrawingDoubtView =>
  ({ kind, lines: [{ id: lineId(1), metres: kind === "repeated" ? null : 12.44, strokes: [0] }], ...more });
export const found = (doubts: DrawingDoubtView[] = [], more: Partial<DrawingFound> = {}): DrawingFound =>
  ({ doubts, tooMany: false, changed: 0, waiting: 0, others: { count: 0, metres: 0 }, lengths: { shown: 80, asked: 80, unsure: 0 }, ...more });
/** What was found before a check that is not done comes from an earlier one. */
export const check = (n: number, more: Partial<DrawingCheckView> = {}): DrawingCheckView => {
  const view = { id: `6666666${n}-6666-4666-8666-666666666666`, vectorPageId: sheetId(n), state: "done" as const, failure: null, costEuroCents: 42, found: found(), ...more };
  return { lastCheckId: view.found && (view.state === "done" ? view.id : `4444444${n}-4444-4444-8444-444444444444`), ...view };
};
