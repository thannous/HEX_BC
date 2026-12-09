import { describe, expect, it } from "vitest";

import { DEFAULT_ESTIMATE_PDF_LAYOUT, ESTIMATE_PDF_PRESETS, applyEstimateTermsPolicy, estimateEstimatePdfPageCount, parseEstimatePdfLayoutSearchParams, writeEstimatePdfLayoutSearchParams } from "@/lib/estimates/pdf-layout";
import { summarizeEstimateDocumentStructure, type EstimateItem } from "@/lib/estimates/prepare-estimate-document-data";

describe("estimate PDF layout", () => {

  it("counts the issued PDF as cover, table pages, conditions page and CGV, whatever the precisions placement", () => {
    const configuration = {
      lineCount: 40,
      sectionCountsByLevel: { 1: 3, 2: 9, 3: 0, 4: 0 },
      hasConditions: true,
      terms: { available: true, policy: "optional" as const, title: "CGV", version: 1 },
    };
    const detailed = { ...ESTIMATE_PDF_PRESETS.client_detailed, includeTerms: false };
    // 52 rows at 27 per standard page: 2 table pages.
    expect(estimateEstimatePdfPageCount(detailed, configuration)).toBe(4);
    expect(estimateEstimatePdfPageCount({ ...detailed, conditionsPlacement: "new_page" }, configuration)).toBe(4);
    expect(estimateEstimatePdfPageCount({ ...detailed, includeTerms: true }, configuration)).toBe(5);
    expect(estimateEstimatePdfPageCount(ESTIMATE_PDF_PRESETS.decision_summary, { ...configuration, hasConditions: false }))
      .toBe(3);
    expect(estimateEstimatePdfPageCount(detailed, null)).toBeNull();
  });

  // Revue de 2283fff9f : un kit de 108 composants annonçait 7 pages pour un PDF de 3.
  it("does not count the components of a kit, which neither the PDF nor the print shows", () => {
    const item = (id: string, parentId: string | null, itemType: "section" | "line", kit = false) =>
      ({ id, parent_id: parentId, item_type: itemType, position: 0, source_metadata: kit ? { kit_metier: true } : null });
    const items = [
      item("lot", null, "section"), item("ligne", "lot", "line"),
      item("kit", "lot", "section", true), item("sous-kit", "kit", "section"),
      ...Array.from({ length: 107 }, (_, index) => item(`composant-${index}`, index % 2 ? "kit" : "sous-kit", "line")),
    ] as unknown as EstimateItem[];
    const structure = summarizeEstimateDocumentStructure(items);
    expect(structure).toEqual({ lineCount: 1, sectionCountsByLevel: { 1: 1, 2: 1, 3: 0, 4: 0 } });
    const configuration = { ...structure, hasConditions: false,
      terms: { available: false, policy: "optional" as const, title: null, version: null } };
    expect(estimateEstimatePdfPageCount({ ...ESTIMATE_PDF_PRESETS.client_detailed, includeTerms: false }, configuration)).toBe(3);
  });

  it("keeps the printed page estimate, where the precisions may take their own page", () => {
    const configuration = {
      lineCount: 40,
      sectionCountsByLevel: { 1: 3, 2: 9, 3: 0, 4: 0 },
      hasConditions: true,
      terms: { available: false, policy: "optional" as const, title: null, version: null },
    };
    const detailed = { ...ESTIMATE_PDF_PRESETS.client_detailed, includeTerms: false };
    expect(estimateEstimatePdfPageCount(detailed, configuration, "print")).toBe(2);
    expect(estimateEstimatePdfPageCount({ ...detailed, conditionsPlacement: "new_page" }, configuration, "print")).toBe(3);
  });

  it("keeps legacy max_level links compatible", () => {
    expect(
      parseEstimatePdfLayoutSearchParams({ max_level: "2" }).detailLevel
    ).toBe(2);
    expect(
      parseEstimatePdfLayoutSearchParams({ max_level: "all" }).detailLevel
    ).toBe("lines");
  });

  it("round-trips layout options through print search params", () => {
    const source = {
      ...DEFAULT_ESTIMATE_PDF_LAYOUT,
      detailLevel: 3 as const,
      priceMode: "fo_mo_and_total" as const,
      density: "comfortable" as const,
      conditionsPlacement: "new_page" as const,
      includeTerms: true,
    };
    const params = writeEstimatePdfLayoutSearchParams(source);
    const parsed = parseEstimatePdfLayoutSearchParams(
      Object.fromEntries(params.entries())
    );

    expect(parsed).toEqual(source);
  });

  it("enforces tenant terms policy over user preferences", () => {
    expect(
      applyEstimateTermsPolicy(
        { ...DEFAULT_ESTIMATE_PDF_LAYOUT, includeTerms: false },
        {
          available: true,
          policy: "required",
          title: "CGV",
          version: 2,
        }
      ).includeTerms
    ).toBe(true);
    expect(
      applyEstimateTermsPolicy(
        { ...DEFAULT_ESTIMATE_PDF_LAYOUT, includeTerms: true },
        {
          available: false,
          policy: "optional",
          title: null,
          version: null,
        }
      ).includeTerms
    ).toBe(false);
  });
});
