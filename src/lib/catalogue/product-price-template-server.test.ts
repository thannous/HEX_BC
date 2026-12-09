import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedTenantContext: vi.fn() }));
vi.mock("@/lib/catalogue/supply-types-server", () => ({ listSupplyTypes: vi.fn() }));

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { listSupplyTypes } from "@/lib/catalogue/supply-types-server";
import {
  importProductPriceTemplate,
  previewProductPriceTemplate,
} from "@/lib/catalogue/product-price-template-server";
import { unauthorized } from "@/lib/http/api-error";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "66666666-6666-4666-8666-666666666666";
const OTHER_TENANT_ID = "77777777-7777-4777-8777-777777777777";
const PRODUCT_ID = "22222222-2222-4222-8222-222222222222";
const SUPPLIER_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_PRODUCT_ID = "88888888-8888-4888-8888-888888888888";
const OTHER_SUPPLIER_ID = "99999999-9999-4999-8999-999999999999";
const TUBE_ID = "44444444-4444-4444-8444-444444444444";
const UPDATED_AT = "2026-11-30T08:00:00+00:00";

const product = {
  reference: "TUB-INOX-15",
  designation: "Tube inox DN15",
  family: null,
  product_type: "Tube",
  material: "Inox",
  grade: "304L",
  dimensions: "DN15",
  standard: null,
  unit: "ml",
  unit_price_cents: 337,
  is_active: true as const,
};
const price = {
  product_reference: "tub-inox-15",
  supplier_name: "comptoir demo",
  supplier_sku: "DEMO-15",
  unit_price_cents: 338,
  unit: "ml",
  currency: "eur",
  valid_from: "2026-07-10",
  min_quantity: 1,
  source_url: "https://example.com/tube",
  comment: "Tarif catalogue",
};
const storedProduct = {
  ...product,
  id: PRODUCT_ID,
  tenant_id: TENANT_ID,
  updated_at: UPDATED_AT,
  supply_type_id: TUBE_ID,
};
const storedSupplier = {
  id: SUPPLIER_ID,
  tenant_id: TENANT_ID,
  name: "Comptoir Démo",
  is_active: true,
};

type Row = Record<string, unknown>;

function catalogue(products: Row[] = [], suppliers: Row[] = [], packagings: Row[] = [], items: Row[] = [], prices: Row[] = []) {
  const selected = { products, suppliers, product_packagings: packagings, supplier_catalog_items: items, supplier_pricebook: prices };
  const filters: Array<[string, string, unknown]> = [];
  const rpc = vi.fn().mockResolvedValue({
    data: { created_products: 0, updated_products: 0, created_prices: 0, skipped_prices: 0 },
    error: null,
  });
  const from = vi.fn((table: keyof typeof selected) => {
    if (!Object.hasOwn(selected, table)) throw new Error(`Unexpected table: ${table}`);
    return {
      select() {
        const checks: Array<(row: Row) => boolean> = [];
        const query = {
          eq(column: string, value: unknown) {
            filters.push([table, column, value]);
            checks.push((row) => row[column] === value);
            return query;
          },
          in(column: string, values: unknown[]) {
            filters.push([table, column, values]);
            checks.push((row) => values.includes(row[column]));
            return query;
          },
          then<TResult>(resolve: (result: { data: Row[]; error: null }) => TResult) {
            const data = selected[table].filter((row) => checks.every((check) => check(row)));
            return Promise.resolve({ data, error: null }).then(resolve);
          },
        };
        return query;
      },
    };
  });

  vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
    supabase: { from, rpc },
    userId: USER_ID,
    tenantId: TENANT_ID,
  } as never);
  return { rpc, filters, from };
}

describe("product price template", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(listSupplyTypes).mockResolvedValue({
      items: [{ id: TUBE_ID, code: "tube", name: "Tube", preferred_supplier_id: null, preferred_supplier_name: null }],
    });
  });

  it("sends the new product and its resolved supplier price in one request", async () => {
    const { rpc, filters } = catalogue([], [storedSupplier]);

    await importProductPriceTemplate({ products: [{ ...product, family: "tubes" }], prices: [price] });

    const id = rpc.mock.calls[0]?.[1].product_rows[0].id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("apply_product_price_template", {
      product_rows: [expect.objectContaining({
        id, is_new: true, reference: "TUB-INOX-15", supply_type_id: TUBE_ID, unit_price_cents: 337,
      })],
      price_rows: [expect.objectContaining({
        product_id: id, product_reference: "TUB-INOX-15", supplier_id: SUPPLIER_ID,
        supplier_name: "Comptoir Démo", supplier_sku: "DEMO-15", currency: "EUR",
        product_url: "https://example.com/tube", valid_to: "2027-01-10",
      })],
      target_tenant_id: TENANT_ID,
      expected_created_prices: 1,
      expected_retained_prices: [],
    });
    expect(filters).toContainEqual(["products", "tenant_id", TENANT_ID]);
    expect(filters).toContainEqual(["suppliers", "tenant_id", TENANT_ID]);
    expect(filters).toContainEqual(["suppliers", "is_active", true]);
  });

  it("matches existing products and suppliers in the active company even with homonyms", async () => {
    const { rpc } = catalogue(
      [{ ...storedProduct, tenant_id: OTHER_TENANT_ID, id: OTHER_PRODUCT_ID }, storedProduct],
      [{ ...storedSupplier, tenant_id: OTHER_TENANT_ID, id: OTHER_SUPPLIER_ID }, storedSupplier],
    );

    await importProductPriceTemplate({
      products: [{ ...product, reference: "tub-inox-15", designation: "Tube modifié" }],
      prices: [price],
    });

    expect(rpc).toHaveBeenCalledExactlyOnceWith("apply_product_price_template", {
      product_rows: [expect.objectContaining({
        id: PRODUCT_ID, reference: "TUB-INOX-15", expected_updated_at: UPDATED_AT,
      })],
      price_rows: [expect.objectContaining({ product_id: PRODUCT_ID, supplier_id: SUPPLIER_ID })],
      target_tenant_id: TENANT_ID,
      expected_created_prices: 1,
      expected_retained_prices: [],
    });
    expect(listSupplyTypes).not.toHaveBeenCalled();
  });

  it("previews only effective changes, showing the incoming price for review without writing", async () => {
    const { rpc } = catalogue([storedProduct]);
    const preview = await previewProductPriceTemplate({
      products: [{ ...product, designation: "Tube modifié", unit: null, material: null, unit_price_cents: 925 }],
      prices: [],
    });

    expect(preview.products).toEqual([{
      reference: "TUB-INOX-15",
      designation: "Tube modifié",
      kind: "update",
      changes: [{ field: "Désignation", before: "Tube inox DN15", after: "Tube modifié" }],
      price_proposal: { current_cents: 337, proposed_cents: 925 },
    }]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects confirmation after the catalogue changed since comparison", async () => {
    catalogue([storedProduct]);
    const input = { products: [{ ...product, designation: "Tube modifié" }], prices: [] };
    const preview = await previewProductPriceTemplate(input);
    const { rpc } = catalogue([{ ...storedProduct, updated_at: "2026-11-30T08:01:00+00:00" }]);

    await expect(importProductPriceTemplate({ ...input, preview_fingerprint: preview.fingerprint }))
      .rejects.toMatchObject({ status: 409, code: "TEMPLATE_REFERENCE_LOST" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("keeps an existing supplier tier, adds a distinct threshold and rejects changes since preview", async () => {
    const item = {
      id: "supplier-item", tenant_id: TENANT_ID, product_id: PRODUCT_ID, supplier_id: SUPPLIER_ID,
      supplier_sku: price.supplier_sku, product_url: price.source_url, reference_needs_review: false,
    };
    const tier = {
      id: "tier-1", supplier_catalog_item_id: item.id, tenant_id: TENANT_ID, currency: "EUR",
      valid_from: price.valid_from, min_quantity: 1, unit_price_cents: 330, unit: "barre",
    };
    const { filters, rpc: write } = catalogue([storedProduct], [storedSupplier], [], [item], [tier]);
    const input = { products: [], prices: [price, { ...price, min_quantity: 5 }] };
    const preview = await previewProductPriceTemplate(input);

    expect(preview.prices).toEqual([
      { kind: "skip", current_cents: 330, current_unit: "barre", message: expect.any(String) },
      { kind: "create", current_cents: null, current_unit: null, message: null },
    ]);
    expect(filters).toEqual(expect.arrayContaining([
      ["supplier_catalog_items", "tenant_id", TENANT_ID],
      ["supplier_catalog_items", "product_id", [PRODUCT_ID]],
      ["supplier_pricebook", "tenant_id", TENANT_ID],
      ["supplier_pricebook", "supplier_catalog_item_id", [item.id]],
    ]));
    write.mockResolvedValue({ data: { created_products: 0, updated_products: 0, created_prices: 1, skipped_prices: 0 }, error: null });
    await expect(importProductPriceTemplate({ ...input, preview_fingerprint: preview.fingerprint })).resolves.toMatchObject({
      created_prices: 1, skipped_prices: 1,
    });
    expect(write).toHaveBeenCalledExactlyOnceWith("apply_product_price_template", expect.objectContaining({
      price_rows: [expect.objectContaining({ min_quantity: 5 })],
      expected_retained_prices: [tier],
    }));
    const { rpc } = catalogue([storedProduct], [storedSupplier], [], [{ ...item, reference_needs_review: true }], [tier]);
    expect((await previewProductPriceTemplate(input)).prices[1]).toMatchObject({ kind: "blocked" });
    await expect(importProductPriceTemplate({ ...input, preview_fingerprint: preview.fingerprint }))
      .rejects.toMatchObject({ status: 409, code: "TEMPLATE_REFERENCE_LOST" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("maps supplier reference review failures to a rolled back import", async () => {
    const { rpc } = catalogue([], [storedSupplier]);
    rpc.mockResolvedValue({
      data: null,
      error: { code: "23514", message: "supplier_catalog_item_pending_reference_check" },
    });
    await expect(importProductPriceTemplate({ products: [product], prices: [price] })).rejects.toMatchObject({
      status: 409,
      code: "SUPPLIER_REFERENCE_REVIEW_REQUIRED",
      message: expect.stringContaining("Aucune ligne n'a été enregistrée."),
    });
  });

  it("names the products that must keep their units because they have packagings", async () => {
    const { rpc, filters } = catalogue([storedProduct], [], [{ id: "pack-1", product_id: PRODUCT_ID }]);

    await expect(importProductPriceTemplate({ products: [{ ...product, unit: "kg" }], prices: [] }))
      .rejects.toMatchObject({
        status: 409,
        code: "PRODUCT_UNIT_HAS_PACKAGINGS",
        details: { references: [product.reference] },
      });
    expect(filters).toContainEqual(["product_packagings", "product_id", [PRODUCT_ID]]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("maps a packaging added after the preflight check to the same rule", async () => {
    const { rpc } = catalogue([storedProduct]);
    rpc.mockResolvedValue({
      data: null,
      error: {
        code: "23503",
        message: 'update on table "products" violates foreign key constraint "product_packagings_article_unit_fkey"',
      },
    });

    await expect(importProductPriceTemplate({ products: [{ ...product, unit: "kg" }], prices: [] }))
      .rejects.toMatchObject({ status: 409, code: "PRODUCT_UNIT_HAS_PACKAGINGS" });
  });

  it("rejects the supplier that belongs only to the other company", async () => {
    const { rpc } = catalogue([], [{ ...storedSupplier, tenant_id: OTHER_TENANT_ID }]);

    await expect(importProductPriceTemplate({ products: [product], prices: [price] }))
      .rejects.toMatchObject({ code: "TEMPLATE_REFERENCES_UNRESOLVED", message: expect.stringContaining("Fournisseurs inconnus") });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects a family that the active company does not have", async () => {
    const { rpc } = catalogue();

    await expect(importProductPriceTemplate({ products: [{ ...product, family: "Pompes" }], prices: [] }))
      .rejects.toMatchObject({ code: "TEMPLATE_REFERENCES_UNRESOLVED", message: "Familles inconnues du catalogue: Pompes" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("names every unresolved reference, not only the first five", async () => {
    const { rpc } = catalogue([], [storedSupplier]);
    const references = ["A-1", "A-2", "A-3", "A-4", "A-5", "A-6", "A-7"];

    await expect(importProductPriceTemplate({
      products: [],
      prices: references.map((reference) => ({ ...price, product_reference: reference })),
    })).rejects.toMatchObject({
      code: "TEMPLATE_REFERENCES_UNRESOLVED",
      message: "Produits inconnus: A-1, A-2, A-3, A-4, A-5, A-6, A-7",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects conflicting references even without supplier prices", async () => {
    const { rpc } = catalogue();

    await expect(importProductPriceTemplate({
      products: [product, { ...product, reference: "tub-inox-15" }],
      prices: [],
    })).rejects.toMatchObject({ code: "TEMPLATE_REFERENCES_UNRESOLVED", message: expect.stringContaining("Produits ambigus") });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects a product price above the storage range before contacting the database", async () => {
    const { from, rpc } = catalogue();

    await expect(importProductPriceTemplate({
      products: [{ ...product, unit_price_cents: 3_000_000_000 }],
      prices: [],
    })).rejects.toThrow();
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("asks for a session in French", async () => {
    vi.mocked(getAuthenticatedTenantContext).mockRejectedValue(unauthorized());

    await expect(importProductPriceTemplate({ products: [product], prices: [] })).rejects.toMatchObject({
      status: 401, code: "UNAUTHORIZED", message: "Authentification requise.",
    });
  });
});
