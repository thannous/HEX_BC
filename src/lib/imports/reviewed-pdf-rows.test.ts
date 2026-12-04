import { describe, expect, it } from "vitest";
import { reviewedPdfSelectionSchema, type ReviewedDpgfZone } from "./pdf-zone-contract";
import { buildReviewedPdfRows } from "./reviewed-pdf-rows";

const zone: ReviewedDpgfZone = {
  page: 1, method: "ocr", box: { x: 0.1, y: 0.2, width: 0.7, height: 0.4 },
  headers: ["Libellé", "Unité", "Quantité", "PU HT"],
  rows: [["Poste fictif", "m²", "", "7,77"]],
};
const selection = { approvedTables: [], reviewedZones: [zone], sourceSha256: "1".repeat(64) };
const source = { pageCount: 1, fileName: "lot.pdf", sourceDocumentId: "piece", nativeTables: [] };

describe("transcription validée d’une zone de DPGF", () => {
  it("conserve la quantité vide, la colonne du prix et la provenance de relecture", () => {
    expect(buildReviewedPdfRows({ selection, ...source })).toEqual([{
      "Libellé": "Poste fictif", "Unité": "m²", "Quantité": null, "PU HT": "7,77",
      _timax_provenance: {
        source_document_id: "piece", source_file_name: "lot.pdf", source_sha256: selection.sourceSha256,
        origin: "user_reviewed_region", reading_method: "ocr", source_page: 1, table_index: 0, box: zone.box,
      },
    }]);
  });
  it("inscrit les lignes dans l’ordre des pages et des rectangles même sélectionnés à rebours", () => {
    const nativeTables = [{ source_page: 2, table_index: 0, headers: zone.headers, title: null,
      rows: [{ row_index: 0, cells: ["Poste 3", "m²", "2", "7,77"] }] }];
    const upper = { ...zone, box: { ...zone.box, y: 0 }, rows: [["Poste 1", "m²", "", "7,77"]] };
    const lower = { ...zone, box: { ...zone.box, y: 0.5 }, rows: [["Poste 2", "m²", "", "7,77"]] };
    const rows = buildReviewedPdfRows({ ...source, pageCount: 2, nativeTables,
      selection: { ...selection, approvedTables: [{ sourcePage: 2, tableIndex: 0 }], reviewedZones: [lower, upper] },
    });
    expect(rows.map(row => row["Libellé"])).toEqual(["Poste 1", "Poste 2", "Poste 3"]);
  });
  it("préserve chaque prix avec des titres en double et un suffixe déjà imprimé", () => {
    const prices = { ...zone, headers: ["Libellé", "PU", "PU", "PU_2"],
      rows: [["Poste", "10", "20", "30"]] };
    const [row] = buildReviewedPdfRows({ ...source, selection: { ...selection, reviewedZones: [prices] } });
    expect(row).toMatchObject({ "Libellé": "Poste", PU: "10", PU_3: "20", PU_2: "30" });
  });
  it("refuse la page absente de l’original", () => {
    expect(() => buildReviewedPdfRows({ ...source,
      selection: { ...selection, reviewedZones: [{ ...zone, page: 2 }] },
    })).toThrow("page");
  });
  it("refuse deux transcriptions du même rectangle", () => {
    expect(() => buildReviewedPdfRows({ ...source,
      selection: { ...selection, reviewedZones: [zone, zone] },
    })).toThrow("deux fois");
  });
  it("refuse une ligne qui a perdu sa cellule de quantité", () => {
    expect(reviewedPdfSelectionSchema.safeParse({
      ...selection, reviewedZones: [{ ...zone, rows: [["Poste fictif", "m²", "7,77"]] }],
    }).success).toBe(false);
  });
});

const nativeOnFirstPage = {
  source_page: 1, table_index: 3, title: "Tableau natif du lot", headers: zone.headers,
  rows: [{ row_index: 0, cells: ["Poste natif", "m²", "2", "7,77"] }],
};

describe("ordre d’une page qui contient aussi un tableau natif", () => {
  const mixed = {
    ...source, nativeTables: [nativeOnFirstPage],
    selection: { ...selection, approvedTables: [{ sourcePage: 1, tableIndex: 3 }] },
  };

  it.each([
    { side: "before", y: 0.1, order: ["Poste fictif", "Poste natif"] },
    { side: "after", y: 0.55, order: ["Poste natif", "Poste fictif"] },
  ] as const)("place le relevé $side sans changer les deux index", ({ side, y, order }) => {
    const placed = { ...zone, box: { ...zone.box, y }, nativePlacement: { side, tableIndex: 3 } };
    const parsedSelection = reviewedPdfSelectionSchema.parse({ ...mixed.selection, reviewedZones: [placed] });
    const rows = buildReviewedPdfRows({ ...mixed, selection: parsedSelection });
    expect(rows.map(row => row["Libellé"])).toEqual(order);
    expect(rows.find(row => row["Libellé"] === "Poste natif")).toMatchObject({
      _timax_provenance: { source_page: 1, table_index: 3 },
    });
    expect(rows.find(row => row["Libellé"] === "Poste fictif")).toMatchObject({
      _timax_provenance: { source_page: 1, table_index: 4, box: placed.box, origin: "user_reviewed_region" },
    });
  });

  it.each([undefined, { side: "before", tableIndex: 4 }] as const)(
    "requiert une position liée à un tableau natif effectivement retenu : %j", (nativePlacement) => {
      const current = { ...zone, nativePlacement };
      expect(() => buildReviewedPdfRows({ ...mixed, selection: { ...mixed.selection, reviewedZones: [current] } }))
        .toThrow(/position/i);
      const rows = buildReviewedPdfRows({ ...mixed, selection: { ...selection, reviewedZones: [current] } });
      expect(rows).toMatchObject([{ "Libellé": "Poste fictif", _timax_provenance: { table_index: 4 } }]);
    },
  );

  it("garde les rectangles dans leur ordre physique entre deux tableaux natifs", () => {
    const second = { ...nativeOnFirstPage, table_index: 7,
      rows: [{ row_index: 0, cells: ["Second poste natif", "m²", "2", "7,77"] }] };
    const upper = { ...zone, box: { ...zone.box, y: 0 }, nativePlacement: { side: "before" as const, tableIndex: 7 } };
    const lower = { ...zone, box: { ...zone.box, y: 0.5 }, nativePlacement: { side: "after" as const, tableIndex: 3 },
      rows: [["Poste relu plus bas", "m²", "1", "3,00"]] };
    const rows = buildReviewedPdfRows({
      ...mixed, nativeTables: [second, nativeOnFirstPage],
      selection: { ...mixed.selection, approvedTables: [{ sourcePage: 1, tableIndex: 7 }, ...mixed.selection.approvedTables],
        reviewedZones: [lower, upper] },
    });
    expect(rows.map(row => row["Libellé"])).toEqual([
      "Poste natif", "Poste fictif", "Poste relu plus bas", "Second poste natif",
    ]);
  });

  it("refuse des positions qui inverseraient deux rectangles de la même page", () => {
    const upper = { ...zone, box: { ...zone.box, y: 0 }, nativePlacement: { side: "after" as const, tableIndex: 3 } };
    const lower = { ...zone, box: { ...zone.box, y: 0.5 }, nativePlacement: { side: "before" as const, tableIndex: 3 } };
    expect(() => buildReviewedPdfRows({ ...mixed, selection: { ...mixed.selection, reviewedZones: [lower, upper] } }))
      .toThrow(/ordre.*zone/i);
  });
});
