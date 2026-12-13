import { describe, expect, it } from "vitest";

import { parseTakeoffDpgfComparisonResponse } from "@/lib/takeoff/dpgf-comparison-contracts";
import { comparisonFixture, IDENTITY } from "@/lib/takeoff/read-contracts.test-fixtures";

describe("DPGF comparison response contract", () => {
  it("preserves opaque cursors exactly and refuses the same cursor as the request", () => {
    const data = comparisonFixture();
    data.summary.total_lines = 2;
    data.pagination.total = 2;
    data.pagination.next_cursor = "opaque cursor/+?=version-2";
    expect(parseTakeoffDpgfComparisonResponse(data, IDENTITY).pagination.next_cursor).toBe(data.pagination.next_cursor);
    expect(() => parseTakeoffDpgfComparisonResponse(data, { ...IDENTITY, cursor: data.pagination.next_cursor })).toThrow();
  });

  it("keeps the larger quantity source private and checks its bound and references", () => {
    const data = comparisonFixture();
    data.pagination.page_size = 2000;
    expect(() => parseTakeoffDpgfComparisonResponse(data, IDENTITY)).toThrow();
    expect(parseTakeoffDpgfComparisonResponse(data, IDENTITY, "quantity_batch")).toEqual(data);
    data.pagination.page_size++;
    expect(() => parseTakeoffDpgfComparisonResponse(data, IDENTITY, "quantity_batch")).toThrow();
    data.pagination.page_size--;
    data.manual_link_candidates = [];
    expect(() => parseTakeoffDpgfComparisonResponse(data, IDENTITY, "quantity_batch")).toThrow();
  });

  it("accepts an empty exceptions view while retaining the full summary", () => {
    const data = comparisonFixture();
    data.view = "exceptions_only";
    data.rows = [];
    data.pagination.total = 0;
    expect(parseTakeoffDpgfComparisonResponse(data, { ...IDENTITY, view: "exceptions_only" })).toEqual(data);
  });
});
