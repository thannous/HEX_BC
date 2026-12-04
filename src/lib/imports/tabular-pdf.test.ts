import { describe, expect, it } from "vitest";

import {
  buildApprovedTabularPdfRows,
  buildTabularPdfImportReview,
} from "@/lib/imports/tabular-pdf";

describe("tabular pdf import review", () => {
  it("withholds a compressed row whose missing quantity would put its unit price in the quantity column", () => {
    const body = { tables: [{ page: 2, headers: ["Libellé", "Unité", "Quantité", "PU HT", "Total HT"],
      rows: [{ cells: ["Poste fictif", "m²", "7,25", "9,40"] }] }] };
    const review = buildTabularPdfImportReview(body);
    expect(review.suggested_approved_tables).toEqual([]);
    expect(review.tables[0]).toMatchObject({ decision: "reject", sample_rows: [] });
    expect(() => buildApprovedTabularPdfRows({ body, approvedTables: new Set(["2:0"]) })).toThrow();
  });

  it.each(["Prix fourniture", "Prix HT", "PUHT", "Tarif négocié"])(
    "requires a zone review of a compressed DPGF row below %s", priceHeader => {
      const body = { tables: [{ page: 1, headers: ["Désignation", "Unité", "Quantité", priceHeader],
        rows: [{ cells: ["Tube", "ml", "7,25"] }] }] };
      expect(buildTabularPdfImportReview(body).suggested_approved_tables).toEqual([]);
      expect(() => buildApprovedTabularPdfRows({ body, approvedTables: new Set(["1:0"]) })).toThrow();
    },
  );

  it("marks degraded tables as manual_required and blocks rejected approvals", () => {
    const review = buildTabularPdfImportReview({
      sourceFileName: "lot-cfo.pdf",
      tables: [
        {
          page: 4,
          headers: [""],
          rows: [{ cells: [""] }],
        },
      ],
    });

    expect(review.review_state).toBe("manual_required");
    expect(review.tables[0]?.decision).toBe("reject");

    expect(() =>
      buildApprovedTabularPdfRows({
        body: {
          sourceFileName: "lot-cfo.pdf",
          tables: [
            {
              page: 4,
              headers: [""],
              rows: [{ cells: [""] }],
            },
          ],
        },
        approvedTables: new Set(["4:0"]),
      })
    ).toThrow(/trop degrade/i);
  });

  it("preserves overflow cells with synthetic columns on width-mismatched rows", () => {
    const result = buildApprovedTabularPdfRows({
      body: {
        sourceFileName: "lot-cfo.pdf",
        sourceDocumentId: "doc-2",
        tables: [
          {
            page: 6,
            headers: ["Code article", "Description"],
            rows: [
              { cells: ["A-001", "Cable cuivre", "12", "450.00"] },
            ],
          },
        ],
      },
      approvedTables: new Set(["6:0"]),
    });

    expect(result).toEqual([
      {
        "Code article": "A-001",
        Description: "Cable cuivre",
        column_3: "12",
        column_4: "450.00",
        _timax_provenance: {
          source_page: 6,
          table_index: 0,
          source_file_name: "lot-cfo.pdf",
          source_document_id: "doc-2",
        },
      },
    ]);
  });

  it("drops blank extracted rows before attaching provenance", () => {
    const result = buildApprovedTabularPdfRows({
      body: {
        sourceFileName: "lot-cfo.pdf",
        tables: [
          {
            page: 7,
            headers: ["Code article", "Description", "Qt"],
            rows: [
              { cells: ["", " ", ""] },
              { cells: ["A-001", "Cable cuivre", "12"] },
            ],
          },
        ],
      },
      approvedTables: new Set(["7:0"]),
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      "Code article": "A-001",
      Description: "Cable cuivre",
      Qt: "12",
      _timax_provenance: {
        source_page: 7,
        table_index: 0,
      },
    });
  });
});
