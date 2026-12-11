import { describe, expect, it } from "vitest";

import { parseColumns, serializeColumns } from "@/components/data-table/table-columns";
import {
  DEFAULT_PRODUCT_COLUMNS,
  PRODUCT_COLUMNS,
  PRODUCT_COLUMNS_CONFIG,
  isDefaultProductColumns,
  legacyProductColumnsStorageKey,
  migrateLegacyProductColumns,
  productColumnsStorageKey,
} from "@/components/products/product-columns";

/**
 * Failure modes guarded here (products table, column chooser):
 *  1. someone who never opens the chooser sees another table than before;
 *  2. a corrupted, foreign or outdated stored value breaks the table or shows columns that no longer exist;
 *  3. Référence or Désignation can be hidden;
 *  4. one person's choice is read by another person, or in another company;
 *  5. a choice saved before the page was refocused on the reference price (v1) hides « Prix de référence » or
 *     « État du prix », or loses the person's other columns.
 */

describe("product columns", () => {
  it("shows Caractéristiques, Prix de référence and État du prix by default (1)", () => {
    expect([...DEFAULT_PRODUCT_COLUMNS]).toEqual(["characteristics", "price", "freshness"]);
    expect(DEFAULT_PRODUCT_COLUMNS.map((id) => PRODUCT_COLUMNS.find((column) => column.id === id)?.label))
      .toEqual(["Caractéristiques", "Prix de référence", "État du prix"]);
    expect(isDefaultProductColumns(new Set(DEFAULT_PRODUCT_COLUMNS))).toBe(true);
    expect(isDefaultProductColumns(new Set(["characteristics", "price"]))).toBe(false);
  });

  it("offers every requested column, Référence and Désignation fixed (3)", () => {
    expect(PRODUCT_COLUMNS.map((column) => column.label)).toEqual([
      "Référence", "Désignation", "Caractéristiques", "Famille", "Type", "Matière", "Nuance", "Dimensions", "Norme",
      "Unité", "Prix de référence", "État du prix", "Fournisseurs", "Validation", "Statut",
      "Dernière mise à jour",
    ]);
    expect(PRODUCT_COLUMNS.filter((column) => column.fixed).map((column) => column.id)).toEqual(["reference", "designation"]);
  });

  it.each([
    ["nothing stored", null],
    ["unreadable JSON", "{oops"],
    ["a bare list", JSON.stringify(["material"])],
    ["columns that are not a list", JSON.stringify({ columns: "material" })],
    ["a number", "42"],
  ])("falls back to the default columns for %s (2)", (_case, raw) => {
    expect([...parseColumns(PRODUCT_COLUMNS_CONFIG, raw)]).toEqual([...DEFAULT_PRODUCT_COLUMNS]);
  });

  it("ignores unknown, fixed and repeated ids and keeps the table order (2, 3)", () => {
    const parsed = parseColumns(PRODUCT_COLUMNS_CONFIG, JSON.stringify({
      columns: ["updatedAt", "ghost", "material", "reference", "designation", "material", 7, null],
    }));
    expect([...parsed]).toEqual(["material", "updatedAt"]);
  });

  it("keeps an empty choice: only the fixed columns", () => {
    expect([...parseColumns(PRODUCT_COLUMNS_CONFIG, JSON.stringify({ columns: [] }))]).toEqual([]);
  });

  it("stores nothing for the default set and round-trips a custom one", () => {
    expect(serializeColumns(PRODUCT_COLUMNS_CONFIG, new Set(DEFAULT_PRODUCT_COLUMNS))).toBeNull();
    const custom = new Set(["material", "price", "grade"] as const);
    const raw = serializeColumns(PRODUCT_COLUMNS_CONFIG, custom);
    expect(JSON.parse(raw!)).toEqual({ columns: ["material", "grade", "price"] });
    expect([...parseColumns(PRODUCT_COLUMNS_CONFIG, raw)]).toEqual(["material", "grade", "price"]);
  });

  it("keys the choice by version, person and company (4)", () => {
    expect(productColumnsStorageKey("user-1", "tenant-1")).toBe("mergeone:products-columns:v2:user-1:tenant-1");
    expect(productColumnsStorageKey("user-1", null)).toBe("mergeone:products-columns:v2:user-1:none");
    expect(legacyProductColumnsStorageKey("user-1", "tenant-1")).toBe("mergeone:products-columns:v1:user-1:tenant-1");
    expect(legacyProductColumnsStorageKey()).toBe("mergeone:products-columns:v1");
    expect(productColumnsStorageKey("user-1", "tenant-2")).not.toBe(productColumnsStorageKey("user-1", "tenant-1"));
  });

  it("keeps a v1 choice where its columns still exist and shows the default ones again (5)", () => {
    // v1: the plain « Prix de référence » column (referencePrice) beside a hidden « Prix », État hidden.
    const migrated = migrateLegacyProductColumns(JSON.stringify({ columns: ["material", "referencePrice", "updatedAt", "ghost"] }));
    expect([...migrated]).toEqual(["characteristics", "material", "price", "freshness", "updatedAt"]);
    expect([...migrateLegacyProductColumns(null)]).toEqual([...DEFAULT_PRODUCT_COLUMNS]);
    expect([...migrateLegacyProductColumns("{oops")]).toEqual([...DEFAULT_PRODUCT_COLUMNS]);
  });
});
