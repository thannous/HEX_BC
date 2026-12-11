import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_PRODUCTS_TABLE_DENSITY,
  productsTableDensityKey,
  readProductsTableDensity,
  writeProductsTableDensity,
} from "@/components/products/products-table-density";

/**
 * Failure modes guarded here (products table density):
 *  1. a person's choice leaks to another person, or to another company, on a shared browser;
 *  2. an empty, blocked or corrupted storage breaks the page instead of falling back to the compact rows;
 *  3. a stored value from another version of the setting is read as a choice.
 */

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("products table density storage", () => {
  it("scopes the key to the person and the active company, under a version", () => {
    expect(productsTableDensityKey("user-1", "tenant-a")).toBe("mergeone:products-table-density:v1:user-1:tenant-a");
    expect(productsTableDensityKey("user-1", "tenant-b")).not.toBe(productsTableDensityKey("user-1", "tenant-a"));
    expect(productsTableDensityKey("user-2", "tenant-a")).not.toBe(productsTableDensityKey("user-1", "tenant-a"));
    expect(productsTableDensityKey(null, null)).toBe("mergeone:products-table-density:v1:guest:none");
  });

  it("defaults to the compact rows when nothing is stored", () => {
    expect(DEFAULT_PRODUCTS_TABLE_DENSITY).toBe("compact");
    expect(readProductsTableDensity(productsTableDensityKey("user-1", "tenant-a"))).toBe("compact");
  });

  it("remembers the comfortable rows for that person and company only", () => {
    const key = productsTableDensityKey("user-1", "tenant-a");
    writeProductsTableDensity(key, "comfortable");
    expect(readProductsTableDensity(key)).toBe("comfortable");
    expect(readProductsTableDensity(productsTableDensityKey("user-1", "tenant-b"))).toBe("compact");
  });

  it("ignores a corrupted value", () => {
    const key = productsTableDensityKey("user-1", "tenant-a");
    window.localStorage.setItem(key, "{\"density\":");
    expect(readProductsTableDensity(key)).toBe("compact");
    window.localStorage.setItem(key, "spacious");
    expect(readProductsTableDensity(key)).toBe("compact");
  });

  it("keeps working when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const key = productsTableDensityKey("user-1", "tenant-a");
    expect(readProductsTableDensity(key)).toBe("compact");
    expect(() => writeProductsTableDensity(key, "comfortable")).not.toThrow();
  });
});
