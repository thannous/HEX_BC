import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_TABLE_DENSITY,
  readTableDensity,
  tableDensityKey,
  writeTableDensity,
} from "@/components/data-table/table-density";
import { PRODUCTS_TABLE_ID } from "@/components/products/product-columns";

/**
 * Failure modes guarded here (table density, on the products table):
 *  1. a person's choice leaks to another person, or to another company, on a shared browser;
 *  2. an empty, blocked or corrupted storage breaks the page instead of falling back to the compact rows;
 *  3. a stored value from another version of the setting is read as a choice.
 */

const productsKey = (userId: string | null, tenantId: string | null) => tableDensityKey(PRODUCTS_TABLE_ID, userId, tenantId);

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("products table density storage", () => {
  it("scopes the key to the person and the active company, under a version", () => {
    expect(productsKey("user-1", "tenant-a")).toBe("mergeone:products-table-density:v1:user-1:tenant-a");
    expect(productsKey("user-1", "tenant-b")).not.toBe(productsKey("user-1", "tenant-a"));
    expect(productsKey("user-2", "tenant-a")).not.toBe(productsKey("user-1", "tenant-a"));
    expect(productsKey(null, null)).toBe("mergeone:products-table-density:v1:guest:none");
  });

  it("defaults to the compact rows when nothing is stored", () => {
    expect(DEFAULT_TABLE_DENSITY).toBe("compact");
    expect(readTableDensity(productsKey("user-1", "tenant-a"))).toBe("compact");
  });

  it("remembers the comfortable rows for that person and company only", () => {
    const key = productsKey("user-1", "tenant-a");
    writeTableDensity(key, "comfortable");
    expect(readTableDensity(key)).toBe("comfortable");
    expect(readTableDensity(productsKey("user-1", "tenant-b"))).toBe("compact");
  });

  it("ignores a corrupted value", () => {
    const key = productsKey("user-1", "tenant-a");
    window.localStorage.setItem(key, "{\"density\":");
    expect(readTableDensity(key)).toBe("compact");
    window.localStorage.setItem(key, "spacious");
    expect(readTableDensity(key)).toBe("compact");
  });

  it("keeps working when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const key = productsKey("user-1", "tenant-a");
    expect(readTableDensity(key)).toBe("compact");
    expect(() => writeTableDensity(key, "comfortable")).not.toThrow();
  });
});
