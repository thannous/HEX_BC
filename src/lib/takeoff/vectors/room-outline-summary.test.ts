import { describe, expect, it } from "vitest";

import { readDxf } from "@/lib/cad/dxf";
import { QUANTITY_ENTRY_NOTE_MAX } from "@/lib/takeoff/quantity-entry";
import {
  buildRoomOutlineSummary,
  exportRoomOutlinesDxf,
  formatRoomOutlineProof,
  isSquareMetreUnit,
  roomOutlineCsvCell,
  roomOutlineExportFilename,
  roomOutlineSummaryCsv,
  UNTAGGED_FINISH_LABEL,
  type RoomOutlineSummaryItem,
} from "@/lib/takeoff/vectors/room-outline-summary";

function room(overrides: Partial<RoomOutlineSummaryItem> & { itemId: string; designation: string; areaM2: number }): RoomOutlineSummaryItem {
  return {
    finishTag: null,
    pageNumber: 1,
    sheetName: "A9.1-sols.pdf",
    sheetRevision: "B",
    polygonM: [0, 0, 4, 0, 4, 3, 0, 3],
    holesM: null,
    ...overrides,
  };
}

describe("isSquareMetreUnit", () => {
  it("accepts m², m2, empty or null units and rejects linear or count units", () => {
    expect(isSquareMetreUnit("m²")).toBe(true);
    expect(isSquareMetreUnit("m2")).toBe(true);
    expect(isSquareMetreUnit(" M² ")).toBe(true);
    expect(isSquareMetreUnit(null)).toBe(true);
    expect(isSquareMetreUnit("")).toBe(true);
    expect(isSquareMetreUnit("ml")).toBe(false);
    expect(isSquareMetreUnit("m")).toBe(false);
    expect(isSquareMetreUnit("u")).toBe(false);
    expect(isSquareMetreUnit("cm²")).toBe(false);
    expect(isSquareMetreUnit("m³")).toBe(false);
  });
});

describe("buildRoomOutlineSummary", () => {
  it("groups rooms by normalized finish_tag, keeps Sans repère last, and computes exact totals", () => {
    const summary = buildRoomOutlineSummary([
      room({ itemId: "3", designation: "Couloir", finishTag: null, areaM2: 16.7 }),
      room({ itemId: "2", designation: "Bureau 102", finishTag: " lvt-1 ", areaM2: 12.2 }),
      room({ itemId: "1", designation: "Bureau 101", finishTag: "LVT-1", areaM2: 12.1 }),
      room({ itemId: "4", designation: "Sanitaire", finishTag: "CAR-2", areaM2: 5.5 }),
      room({ itemId: "5", designation: "Local vide", finishTag: "   ", areaM2: 0 }),
      room({ itemId: "6", designation: "Micro éclat", finishTag: "ZERO-1", areaM2: 0.0004 }),
    ]);

    expect(summary.roomCount).toBe(4);
    expect(summary.totalAreaM2).toBe(46.5);
    expect(summary.groups.map((group) => ({
      label: group.label,
      count: group.roomCount,
      total: group.totalAreaM2,
      rooms: group.rooms.map((entry) => entry.designation),
    }))).toEqual([
      { label: "CAR-2", count: 1, total: 5.5, rooms: ["Sanitaire"] },
      { label: "lvt-1", count: 2, total: 24.3, rooms: ["Bureau 101", "Bureau 102"] },
      { label: UNTAGGED_FINISH_LABEL, count: 1, total: 16.7, rooms: ["Couloir"] },
    ]);
  });

  it("avoids floating point drift when summing tenths", () => {
    const summary = buildRoomOutlineSummary([
      room({ itemId: "a", designation: "P1", finishTag: "SOL-1", areaM2: 0.1 }),
      room({ itemId: "b", designation: "P2", finishTag: "SOL-1", areaM2: 0.2 }),
    ]);
    expect(summary.groups[0]!.totalAreaM2).toBe(0.3);
    expect(summary.totalAreaM2).toBe(0.3);
  });
});

describe("formatRoomOutlineProof", () => {
  it("formats a concise French geometric proof for a group and for the grand total", () => {
    const summary = buildRoomOutlineSummary([
      room({ itemId: "1", designation: "Bureau 101", finishTag: "LVT-1", areaM2: 12.5 }),
      room({ itemId: "2", designation: "Bureau 102", finishTag: "LVT-1", areaM2: 16 }),
      room({ itemId: "3", designation: "Couloir", finishTag: null, areaM2: 8.25 }),
    ]);

    const groupProof = formatRoomOutlineProof({ group: summary.groups[0]! });
    expect(groupProof).toContain("Repère LVT-1 (2 pièces · 28,5 m²)");
    expect(groupProof).toContain("A9.1-sols.pdf (ind. B, p. 1)");
    expect(groupProof).toContain("Bureau 101 (12,5 m²), Bureau 102 (16 m²)");

    const untaggedProof = formatRoomOutlineProof({ group: summary.groups[1]! });
    expect(untaggedProof).toContain("Pièces sans repère (1 pièce · 8,25 m²)");
    expect(untaggedProof).toContain("Couloir (8,25 m²)");

    const totalProof = formatRoomOutlineProof({ summary });
    expect(totalProof).toContain("Total pièces mesurées (3 pièces · 36,75 m²)");
    expect(totalProof).toContain("Bureau 101 [LVT-1] (12,5 m²)");
  });

  it("bounds very long room lists within QUANTITY_ENTRY_NOTE_MAX code points", () => {
    const rooms = Array.from({ length: 60 }, (_, index) =>
      room({
        itemId: `room-${index}`,
        designation: `Bureau administratif étage R+1 n°${index + 1}`,
        finishTag: "LVT-1",
        areaM2: 14.25,
      }),
    );
    const summary = buildRoomOutlineSummary(rooms);
    const proof = formatRoomOutlineProof({ group: summary.groups[0]! });
    expect([...proof].length).toBeLessThanOrEqual(QUANTITY_ENTRY_NOTE_MAX);
    expect(proof).toContain("autres pièces");
  });
});

describe("roomOutlineSummaryCsv", () => {
  it("writes a French Excel-friendly CSV with UTF-8 BOM, subtotals, grand total, and formula neutralization", () => {
    const summary = buildRoomOutlineSummary([
      room({ itemId: "1", designation: "=HYPERLINK(\"http://evil\")", finishTag: "LVT-1", areaM2: 12.5 }),
      room({ itemId: "2", designation: "Bureau; \"A\"", finishTag: "LVT-1", areaM2: 16.125 }),
      room({ itemId: "3", designation: "  +SUM(A1:A2)", finishTag: null, areaM2: 8 }),
    ]);

    const csv = roomOutlineSummaryCsv(summary);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    const lines = csv.slice(1).trimEnd().split("\r\n");
    expect(lines[0]).toBe("Repère de finition;Désignation;Feuille;Page;Surface (m²)");
    expect(lines).toContain("LVT-1;\"'=HYPERLINK(\"\"http://evil\"\")\";A9.1-sols.pdf;1;12,50");
    expect(lines).toContain("LVT-1;\"Bureau; \"\"A\"\"\";A9.1-sols.pdf;1;16,125");
    expect(lines).toContain("LVT-1;Sous-total LVT-1 (2 pièces);;;28,625");
    expect(lines).toContain("Sans repère;'+SUM(A1:A2);A9.1-sols.pdf;1;8,00");
    expect(lines).toContain("Total;3 pièces;;;36,625");
  });

  it("neutralizes all leading formula triggers including after whitespace", () => {
    expect(roomOutlineCsvCell("=1+1")).toBe("'=1+1");
    expect(roomOutlineCsvCell("+1")).toBe("'+1");
    expect(roomOutlineCsvCell("-1")).toBe("'-1");
    expect(roomOutlineCsvCell("@cmd")).toBe("'@cmd");
    expect(roomOutlineCsvCell("  =cmd")).toBe("'  =cmd");
    expect(roomOutlineCsvCell("\u200b-Local")).toBe("'\u200b-Local");
    expect(roomOutlineCsvCell("Local\u0007 A")).toBe("Local A");
  });
});

describe("exportRoomOutlinesDxf", () => {
  it("exports valid meters DXF with closed LWPOLYLINEs on finish-tag layers and TEXT labels readable by readDxf", () => {
    const summary = buildRoomOutlineSummary([
      room({
        itemId: "1",
        designation: "Bureau 101\n0\nEOF",
        finishTag: "LVT-1",
        areaM2: 12,
        polygonM: [1, 2, 5, 2, 5, 5, 1, 5],
        holesM: [[2, 3, 3, 3, 3, 4, 2, 4]],
      }),
      room({
        itemId: "2",
        designation: "Couloir",
        finishTag: null,
        areaM2: 6,
        polygonM: [5, 2, 7, 2, 7, 5, 5, 5],
      }),
    ]);

    const result = exportRoomOutlinesDxf(summary, {
      pageHeightM: 20,
      sheetName: "A9.1 Sols RDC.pdf",
      revision: "B",
      pageNumber: 2,
    });

    expect(result.filename).toBe("A9.1-Sols-RDC-ind-B-p2-pieces.dxf");
    expect(result.missing).toBe(0);
    // 2 outer polylines + 2 texts + 1 hole polyline = 5 entities
    expect(result.entities).toBe(5);
    // Newline injection in designation must never produce a standalone EOF group code inside ENTITIES
    expect(result.text.match(/\r?\n0\r?\nEOF/g)?.length).toBe(1);

    const parsed = readDxf(new TextEncoder().encode(result.text));
    expect(parsed.units).toMatchObject({ code: 6, metresPerUnit: 1 }); // Meters ($INSUNITS = 6)
    const layerNames = parsed.layers.map((layer) => layer.name);
    expect(layerNames).toEqual(expect.arrayContaining(["PIECES-LVT-1", "VIDES-LVT-1", "PIECES-SANS-REPERE"]));
    expect(parsed.paths.count).toBe(3);
    for (let index = 0; index < parsed.paths.count; index += 1) {
      expect(parsed.paths.flags[index]! & 1).toBe(1); // CAD_PATH_CLOSED
    }
    expect(Array.from(parsed.paths.area).map((area) => Math.round(area * 100) / 100)).toEqual([12, 1, 6]);
    // First path Y coordinates flipped to bottom-left origin (pageHeightM = 20, y in [2, 5] -> [15, 18])
    const start0 = parsed.paths.start[0]!;
    const size0 = parsed.paths.size[0]!;
    const ys = Array.from({ length: size0 }, (_, vertex) => parsed.points[2 * (start0 + vertex) + 1]!);
    expect(Math.min(...ys)).toBeCloseTo(15, 4);
    expect(Math.max(...ys)).toBeCloseTo(18, 4);
    expect(parsed.texts.map((text) => text.text)).toEqual(
      expect.arrayContaining(["Bureau 101 0 EOF (12 m²)", "Couloir (6 m²)"]),
    );
  });

  it("clips saved manual deduction zones out of exported DXF polygons so CAD net area matches net_m2", () => {
    const summary = buildRoomOutlineSummary([
      room({
        itemId: "1",
        designation: "Open space",
        finishTag: "LVT-1",
        areaM2: 86,
        grossAreaM2: 100,
        deductedAreaM2: 14,
        // 10m x 10m room = 100 m²
        polygonM: [0, 0, 10, 0, 10, 10, 0, 10],
        // Interior 2m x 5m reservation (10 m²) + edge 2m x 2m notch (4 m²) = 14 m² deducted -> 86 m² net
        deductionsM: [
          [2, 2, 4, 2, 4, 7, 2, 7],
          [8, 0, 10, 0, 10, 2, 8, 2],
        ],
      }),
    ]);

    const result = exportRoomOutlinesDxf(summary, {
      pageHeightM: 20,
      sheetName: "A9.1.pdf",
      pageNumber: 1,
    });
    const parsed = readDxf(new TextEncoder().encode(result.text));
    let outerArea = 0;
    let holeArea = 0;
    for (let index = 0; index < parsed.paths.count; index += 1) {
      const layer = parsed.layers[parsed.paths.layer[index]!]?.name;
      if (layer === "PIECES-LVT-1") outerArea += parsed.paths.area[index]!;
      if (layer === "VIDES-LVT-1") holeArea += parsed.paths.area[index]!;
    }
    // Outer polygon has the 4 m² edge notch cut out (96 m²), interior 10 m² deduction is on VIDES-LVT-1 -> 86 m² net
    expect(outerArea).toBeCloseTo(96, 3);
    expect(holeArea).toBeCloseTo(10, 3);
    expect(outerArea - holeArea).toBeCloseTo(86, 3);
    expect(parsed.texts.map((text) => text.text)).toContain("Open space (86 m²)");
  });

  it("throws clear French errors when scale height is missing or no exportable polygons exist", () => {
    const summary = buildRoomOutlineSummary([
      room({ itemId: "1", designation: "Sans polygone", finishTag: "LVT-1", areaM2: 10, polygonM: null }),
    ]);

    expect(() =>
      exportRoomOutlinesDxf(summary, { pageHeightM: 0, sheetName: "Plan.pdf", pageNumber: 1 }),
    ).toThrow(/échelle/i);

    expect(() =>
      exportRoomOutlinesDxf(summary, { pageHeightM: 20, sheetName: "Plan.pdf", pageNumber: 1 }),
    ).toThrow(/Aucun contour de pièce exportable/i);
  });

  it("builds safe export filenames", () => {
    expect(roomOutlineExportFilename("Plan Étage R+1.pdf", "Ind C", 3, "csv")).toBe(
      "Plan-Etage-R-1-ind-Ind-C-p3-pieces.csv",
    );
  });
});
