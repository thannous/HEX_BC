import type { MetreDxfPage } from "./metre-dxf";

/** A 20 × 15 m sheet, with a 5 m pipe and a 10 × 10 m room. */
export function metreDxfFixture(): MetreDxfPage {
  const pipe: MetreDxfPage["items"][number]["geometry"] = {
    schema_version: 1, kind: "network", network: "EF", material: null, dn: null, zone: null, level: null, groups: [],
    segments_m: [[1, 2, 4, 6]], polygon_m: null, length_m: 5, area_m2: null, transform: null,
  };
  return {
    id: "00000000-0000-4000-8000-000000000001", plan_file_id: null, source_file_name: "Atelier.pdf", source_page: 2,
    surface_sheet: { name: "Atelier.pdf", index: "B", can_edit: true, retained: true, scale_usable: true },
    reading: { schema_version: 1, reading_version: 4, mode: "layers", size_pt: [400 * 72 / 25.4, 300 * 72 / 25.4], rotate: 90,
      location: { zone: null, level: null, source: null }, scale: { status: "verified", reason: null, denominator: 50,
        format: { cartouche: null, page_mm: [400, 300], matches: true }, cotes: [], cartouche: null, calibration: null },
      legend: [], detection: 1, groups: [], groups_total: 0, labels: null, surfaces: [] },
    items: [
      { takeoff_item_id: "00000000-0000-4000-8000-000000000002", dxf_label: "Eau froide", geometry: pipe },
      { takeoff_item_id: "00000000-0000-4000-8000-000000000003", geometry: pipe },
      { takeoff_item_id: "00000000-0000-4000-8000-000000000004", dxf_label: "Sol", geometry: {
        ...pipe, kind: "surface", network: null, length_m: null, segments_m: [], area_m2: 100, polygon_m: [0,0,10,0,10,10,0,10],
      }, surface_deductions: { revision: 1, gross_m2: 100, net_m2: 94, deducted_m2: 6, zones: [
        { id: "00000000-0000-4000-8000-000000000005", reason: "Trémie A", outline: [[1,1],[3,1],[3,3],[1,3]], inside_m2: 4, deducted_m2: 4 },
        { id: "00000000-0000-4000-8000-000000000006", reason: "Trémie B", outline: [[2,1],[4,1],[4,3],[2,3]], inside_m2: 4, deducted_m2: 2 },
      ] } },
    ],
  };
}
