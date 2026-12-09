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

  // A CCTP printed before its DPGF: the reader takes any run of lines with wide gaps for a table (a table of contents,
  // a bulleted list). 64 such runs were proposed, ticked, and 177 lines of prose went to the mapping.
  it("proposes only the tables under a DPGF heading, and leaves the other runs of lines to tick", () => {
    const prose = { page: 2, headers: ["I. · PRESCRIPTIONS GENERALES", "2"], rows: [{ cells: ["II. · DESCRIPTION DES OUVRAGES", "14"] }] };
    const dpgf = { page: 42, tableIndex: 0, headers: ["N°", "Désignation", "U", "Q", "PU", "Total"],
      rows: [{ cells: ["1", "Lavabo", "u", "3", "11,15", "33,45"] }, { cells: ["2", "Évier", "u", "1", "20,00", "20,00"] }] };
    const review = buildTabularPdfImportReview({ tables: [prose, dpgf] });
    expect(review.suggested_approved_tables).toEqual([{ sourcePage: 42, tableIndex: 0 }]);
    expect(review.tables[0]).toMatchObject({ decision: "review", issues: [{ code: "no_dpgf_heading", severity: "warning" }] });
    expect(review.tables[1]).toMatchObject({ decision: "approve", issues: [] });
    expect(review.summary).toEqual({ total_tables: 2, approvable_tables: 1, rejected_tables: 0, total_rows: 3, approvable_rows: 2 });
    expect(review.review_state).toBe("reinforced_validation");
  });

  it("proposes nothing when no table has a DPGF heading, and still imports the one the member ticks", () => {
    const body = { tables: [{ page: 3, headers: ["Code", "Description"], rows: [{ cells: ["A-001", "Câble"] }] }] };
    const review = buildTabularPdfImportReview(body);
    expect(review.suggested_approved_tables).toEqual([]);
    expect(review.summary).toMatchObject({ approvable_tables: 0, rejected_tables: 0, approvable_rows: 0 });
    expect(review.review_state).toBe("manual_required");
    expect(review.tables[0].decision).toBe("review");
    expect(buildApprovedTabularPdfRows({ body, approvedTables: new Set(["3:0"]) })).toHaveLength(1);
    // A rejected run cannot be ticked: it keeps its own reason, without the invitation to tick it.
    const rejected = buildTabularPdfImportReview({ tables: [{ page: 2, headers: ["Sommaire", "Page"], rows: [{ cells: ["I."] }] }] });
    expect(rejected.tables[0]).toMatchObject({ decision: "reject" });
    expect(rejected.tables[0].issues.map(({ code }) => code)).not.toContain("no_dpgf_heading");
  });

  it.each([
    ["Ouvrages", "Unité", "Quantités", "P.U. H.T.", "Montant H.T."],
    ["Désignations", "U", "Qté", "PU", "Total"],
    ["Nature des ouvrages", "U", "Quantité"],
    ["Descriptif", "Unité", "Qté"],
    ["Prestations", "Quantité", "Prix unitaire"],
  ])("proposes a table under the heading %s | %s | %s", (...headers) => {
    const review = buildTabularPdfImportReview({ tables: [{ page: 1, headers, rows: [{ cells: headers.map((_, i) => `v${i}`) }] }] });
    expect(review.suggested_approved_tables).toEqual([{ sourcePage: 1, tableIndex: 0 }]);
  });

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
