import { describe, expect, it } from "vitest";

import { cataloguePageQuerySchema, createSupplierPriceSchema, updateCatalogueItemSchema, updateSupplierOfferSchema, updateSupplierPriceSchema } from "@/lib/catalogue/schemas";

const ID = "11111111-1111-4111-8111-111111111111";
const SUPPLIER_ID = "22222222-2222-4222-8222-222222222222";
const PRODUCT_ID = "33333333-3333-4333-8333-333333333333";

describe("catalogue update schemas", () => {
  it("does not materialize is_active default when updating catalogue item", () => {
    const parsed = updateCatalogueItemSchema.safeParse({
      action: "update",
      id: ID,
      item: {
        designation: "Article revise",
      },
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.item).not.toHaveProperty("is_active");
  });
});

describe("supplier price update schemas", () => {
  it("does not materialize currency default when updating supplier price", () => {
    const parsed = updateSupplierPriceSchema.safeParse({
      action: "update",
      id: ID,
      item: {
        unit_price_cents: 1299,
      },
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.item).not.toHaveProperty("currency");
  });
});

describe("supplier catalogue item price creation", () => {
  it("rejects non HTTP(S) supplier URLs", () => {
    const parsed = createSupplierPriceSchema.safeParse({
      action: "create",
      item: {
        supplier_id: SUPPLIER_ID,
        product_id: PRODUCT_ID,
        product_url: "javascript:alert(1)",
        unit_price_cents: 1299,
      },
    });

    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(
      parsed.error.issues.some((issue) => issue.path.includes("product_url")),
    ).toBe(true);
  });

  it("keeps supplier identity fields out of price updates", () => {
    const parsed = updateSupplierPriceSchema.parse({
      action: "update",
      id: ID,
      item: {
        unit_price_cents: 1299,
        supplier_id: SUPPLIER_ID,
        product_id: PRODUCT_ID,
      },
    });

    expect(parsed.item).not.toHaveProperty("supplier_id");
    expect(parsed.item).not.toHaveProperty("product_id");
  });
});

// Review of 2.9 (finding 7): the factor is numeric(14,6); a seventh decimal must be refused, not rounded
// silently by the database.
describe("supplier offer conversion", () => {
  const conversion = (factor: number) => updateSupplierOfferSchema.safeParse({
    action: "update-offer",
    id: ID,
    item: { estimate_unit_code: "ml", estimate_units_per_purchase_unit: factor, purchase_rounding: "ceil" },
  }).success;

  it("accepts a factor with at most six decimals", () => {
    expect(conversion(3)).toBe(true);
    expect(conversion(0.333333)).toBe(true);
    expect(conversion(99_999_999.999999)).toBe(true);
  });

  it("refuses a factor with a seventh decimal", () => {
    expect(conversion(0.3333333)).toBe(false);
    expect(conversion(0.0000001)).toBe(false);
  });
});

describe("catalogue page sorts", () => {
  it.each(["reference", "supply_type_name", "designation", "unit_price_cents", "updated_at"])(
    "accepts the header sort %s",
    (sort) => {
      expect(cataloguePageQuerySchema.parse({ sort, dir: "desc" })).toMatchObject({ sort, dir: "desc" });
    },
  );

  it("refuses a sort outside the whitelist, so no column name reaches the database from the URL", () => {
    expect(cataloguePageQuerySchema.safeParse({ sort: "tenant_id" }).success).toBe(false);
    expect(cataloguePageQuerySchema.safeParse({ sort: "reference; drop table products" }).success).toBe(false);
  });
});
