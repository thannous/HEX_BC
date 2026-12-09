import { describe, expect, it } from "vitest";

import type { VectorPlaces } from "@/components/takeoff/item-detail/ItemDetailPlanAim";
import type { ItemDetailObservation } from "@/lib/takeoff/item-detail";
import { sharedBandSheetKey, type SharedBand } from "@/lib/takeoff/shared-bands/bands";
import { rectangleOutline } from "@/lib/takeoff/shared-bands/geometry";

import { readingInBands, readingInBandsSentence, readingRuns } from "./useReadingBandSignal";

// A fictional plan: digest, copy and a 1000 × 500 point page at 1/50 (one point is 0,0176 m on the ground).
const SHA = "e".repeat(64);
const FILE = "b0000000-0000-4000-8000-000000000009";
const POINT_M = (0.0254 / 72) * 50;
const band: SharedBand = { id: "6f1c1c55-4b7a-4a43-9a3c-2d3c3d4e5f61", counted: 1, createdAt: "2026-12-09T10:00:00.000Z",
  sides: [{ name: "Z2", key: sharedBandSheetKey(SHA, 1), outline: rectangleOutline({ x: 0.4, y: 0 }, { x: 0.6, y: 1 }) },
    { name: "Z1", key: null, outline: null }] };
const observation = (id: string, vectorItemId: string, quantity: number, page = 1) => ({ observationId: id, vectorItemId, takeoffItemId: null,
  method: "vector_reading", page, unit: "m", quantity }) as unknown as ItemDetailObservation;
// Run « v1 » crosses the page at mid-height (a quarter of it in the band); run « v2 » stays left of it.
const places = [{ plan_file_id: FILE, source_page: 1, items: [],
  reading: { size_pt: [1000, 500], scale: { status: "verified", denominator: 50, reason: null, calibration: null } },
  located: [
    { takeoff_item_id: "v1", geometry: { segments_m: [[100 * POINT_M, 250 * POINT_M, 900 * POINT_M, 250 * POINT_M]], polygon_m: null } },
    { takeoff_item_id: "v2", geometry: { segments_m: [[50 * POINT_M, 100 * POINT_M, 300 * POINT_M, 100 * POINT_M]], polygon_m: null } },
  ] }] as unknown as VectorPlaces;

describe("the automatic reading inside a shared band", () => {
  it("finds the poste's vector lengths that cross a band the sheet does not count, and says it without recalculating", () => {
    const runs = readingRuns([observation("o1", "v1", 20), observation("o2", "v2", 6), { ...observation("o3", "v3", 4), unit: "u" } as ItemDetailObservation]);
    expect(runs.map((run) => run.vectorItemId)).toEqual(["v1", "v2"]);
    const found = readingInBands(runs, places, FILE, [band], SHA);
    expect(found).toMatchObject({ count: 1, countedOn: ["Z1"] });
    expect(found!.metres).toBeCloseTo(5);
    expect(readingInBandsSentence(found!)).toBe("Lecture automatique : 1 longueur du poste passe par la bande commune comptée sur Z1 "
      + "(5,00 m dedans). Sa quantité n’est pas recalculée : vérifiez-la ou mesurez à la main.");
  });

  it("says nothing on the sheet that counts the band, or for another copy", () => {
    const runs = readingRuns([observation("o1", "v1", 20)]);
    expect(readingInBands(runs, places, FILE, [{ ...band, counted: 0 }], SHA)).toBeNull();
    expect(readingInBands(runs, places, "b0000000-0000-4000-8000-000000000010", [band], SHA)).toBeNull();
  });
});
