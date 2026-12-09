import { describe, expect, it } from "vitest";

import { DEFAULT_ESTIMATE_PDF_LAYOUT, ESTIMATE_PDF_PRESETS, applyEstimateTermsPolicy, estimateEstimatePdfPageCount, parseEstimatePdfLayoutSearchParams, writeEstimatePdfLayoutSearchParams } from "@/lib/estimates/pdf-layout";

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
