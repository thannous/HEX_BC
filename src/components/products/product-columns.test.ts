import { describe, expect, it } from "vitest";

import {
  DEFAULT_PRODUCT_COLUMNS,
  PRODUCT_COLUMNS,
  isDefaultProductColumns,
  parseProductColumns,
  productColumnsStorageKey,
  serializeProductColumns,
} from "@/components/products/product-columns";

/**
 * Failure modes guarded here (products table, column chooser):
 *  1. someone who never opens the chooser sees another table than before;
 *  2. a corrupted, foreign or outdated stored value breaks the table or shows columns that no longer exist;
 *  3. Référence or Désignation can be hidden;
 *  4. one person's choice is read by another person, or in another company.
 */

describe("product columns", () => {
  it("shows today's columns by default (1)", () => {
    expect([...DEFAULT_PRODUCT_COLUMNS]).toEqual(["characteristics", "price", "freshness"]);
    expect(isDefaultProductColumns(new Set(DEFAULT_PRODUCT_COLUMNS))).toBe(true);
    expect(isDefaultProductColumns(new Set(["characteristics", "price"]))).toBe(false);
  });

  it("offers every requested column, Référence and Désignation fixed (3)", () => {
    expect(PRODUCT_COLUMNS.map((column) => column.label)).toEqual([
      "Référence", "Désignation", "Caractéristiques", "Famille", "Type", "Matière", "Nuance", "Dimensions", "Norme",
      "Unité", "Prix de référence", "Prix", "Tarifs fournisseurs", "État", "Validation", "Statut",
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
    expect([...parseProductColumns(raw)]).toEqual([...DEFAULT_PRODUCT_COLUMNS]);
  });

  it("ignores unknown, fixed and repeated ids and keeps the table order (2, 3)", () => {
    const parsed = parseProductColumns(JSON.stringify({
      columns: ["updatedAt", "ghost", "material", "reference", "designation", "material", 7, null],
    }));
    expect([...parsed]).toEqual(["material", "updatedAt"]);
  });

  it("keeps an empty choice: only the fixed columns", () => {
    expect([...parseProductColumns(JSON.stringify({ columns: [] }))]).toEqual([]);
  });

  it("stores nothing for the default set and round-trips a custom one", () => {
    expect(serializeProductColumns(new Set(DEFAULT_PRODUCT_COLUMNS))).toBeNull();
    const custom = new Set(["material", "price", "grade"] as const);
    const raw = serializeProductColumns(custom);
    expect(JSON.parse(raw!)).toEqual({ columns: ["material", "grade", "price"] });
    expect([...parseProductColumns(raw)]).toEqual(["material", "grade", "price"]);
  });

  it("keys the choice by version, person and company (4)", () => {
    expect(productColumnsStorageKey("user-1", "tenant-1")).toBe("mergeone:products-columns:v1:user-1:tenant-1");
    expect(productColumnsStorageKey("user-1", null)).toBe("mergeone:products-columns:v1:user-1:none");
    expect(productColumnsStorageKey("user-1", "tenant-2")).not.toBe(productColumnsStorageKey("user-1", "tenant-1"));
  });
});
