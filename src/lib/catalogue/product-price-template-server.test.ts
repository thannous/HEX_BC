import { beforeEach, describe, expect, it, vi } from "vitest";

// The HTTP pagination contract is exercised with the real SDK in read-all.test.ts.
// These retained domain tests supply complete query results at the reader boundary.
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));


vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedTenantContext: vi.fn(),
}));
// The families of the active company, read through the tenant-scoped list.
vi.mock("@/lib/catalogue/supply-types-server", () => ({
  listSupplyTypes: vi.fn(),
}));

import { importProductPriceTemplate } from "@/lib/catalogue/product-price-template-server";
import { listSupplyTypes } from "@/lib/catalogue/supply-types-server";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { unauthorized } from "@/lib/http/api-error";

const USER_ID = "11111111-1111-4111-8111-111111111111";
// The active company of the member, and another company they also belong to.
const TENANT_ID = "66666666-6666-4666-8666-666666666666";
const OTHER_TENANT_ID = "77777777-7777-4777-8777-777777777777";
const PRODUCT_ID = "22222222-2222-4222-8222-222222222222";
const SUPPLIER_ID = "33333333-3333-4333-8333-333333333333";

const productRow = {
  reference: "TUB-I4L-SOUDE-15",
  designation: "Tube inox 304L soude DN15",
  family: null as string | null,
  product_type: "Tube",
  material: "Inox",
  grade: "304L",
  dimensions: "DN15 - 21,3x1,6",
  standard: "EN 10217-7",
  unit: "ml",
  unit_price_cents: 337,
  is_active: true as const,
};

const priceRow = {
  product_reference: "tub-i4l-soude-15",
  supplier_name: "arcus",
  supplier_sku: "TS304L 21.3X1.6",
  unit_price_cents: 338,
  unit: "ml",
  currency: "eur",
  valid_from: "2026-07-10",
  min_quantity: 1,
  source_url: "https://example.com/tube",
  comment: "Tarif catalogue",
};

type Row = Record<string, unknown>;

/**
 * A read as row policies answer it to a member of both companies: every row of both, narrowed only by the filters the
 * code adds. A row without tenant_id is one of the active company.
 */
function rowsQuery(rows: Row[]) {
  const filters: Array<(row: Row) => boolean> = [];
  const query = {
    eq(column: string, value: unknown) {
      filters.push((row) => (column === "tenant_id" ? (row.tenant_id ?? TENANT_ID) : row[column] ?? true) === value);
      return query;
    },
    in(column: string, values: unknown[]) {
      filters.push((row) => values.includes(row[column]));
      return query;
    },
    then<T>(resolve: (value: { data: Row[]; error: null }) => T) {
      return Promise.resolve({ data: rows.filter((row) => filters.every((keep) => keep(row))), error: null }).then(resolve);
    },
  };
  return query;
}

function signInWith(client: unknown) {
  vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
    supabase: client, userId: USER_ID, tenantId: TENANT_ID,
  } as never);
}

const TUBE_ID = "44444444-4444-4444-8444-444444444444";
const RACCORD_ID = "55555555-5555-4555-8555-555555555555";

/** A catalogue with one article and no supplier. */
function catalogueClient(writes: { upsert: ReturnType<typeof vi.fn>; insert: ReturnType<typeof vi.fn> }) {
  return {
    from: vi.fn((table: string) => {
      if (table === "products") {
        return {
          select: vi.fn(() => rowsQuery([{ id: PRODUCT_ID, reference: "COU-15", unit: "u" }])),
          ...writes,
        };
      }
      if (table === "suppliers") {
        return { select: vi.fn(() => rowsQuery([])) };
      }
      throw new Error(`Unexpected table: ${table}`);
    }),
    rpc: vi.fn(),
  };
}

describe("product price template server", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listSupplyTypes).mockResolvedValue({
      items: [
        { id: TUBE_ID, code: "tube", name: "Tube", preferred_supplier_id: null, preferred_supplier_name: null },
        { id: RACCORD_ID, code: "raccord", name: "Raccord", preferred_supplier_id: null, preferred_supplier_name: null },
      ],
    });
  });

  it("files an article under the family its row names, and leaves the family of an article whose row names none untouched", async () => {
    const writes = { upsert: vi.fn().mockResolvedValue({ error: null }), insert: vi.fn().mockResolvedValue({ error: null }) };
    signInWith(catalogueClient(writes) as never);

    await importProductPriceTemplate({
      products: [
        // « tubes » is the company's « Tube »: case and a final « s » do not make another family.
        { ...productRow, family: "tubes" },
        { ...productRow, reference: "cou-15", designation: "Coude 90° DN15", unit: "u", family: null },
      ],
      prices: [],
    });

    expect(writes.insert).toHaveBeenCalledWith([expect.objectContaining({ reference: "TUB-I4L-SOUDE-15", supply_type_id: TUBE_ID })]);
    // The update does not name the column: a family given in the catalogue since the file was read stays.
    expect(writes.upsert).toHaveBeenCalledTimes(1);
    expect(writes.upsert.mock.calls[0][0]).toEqual([expect.objectContaining({ id: PRODUCT_ID, designation: "Coude 90° DN15" })]);
    expect(writes.upsert.mock.calls[0][0][0]).not.toHaveProperty("supply_type_id");
    // The former free-text family is never written.
    expect(writes.insert.mock.calls[0][0][0]).not.toHaveProperty("category");
    expect(writes.insert.mock.calls[0][0][0]).not.toHaveProperty("family");
  });

  it("gives an existing article the family its row names, in a statement of its own", async () => {
    const writes = { upsert: vi.fn().mockResolvedValue({ error: null }), insert: vi.fn().mockResolvedValue({ error: null }) };
    signInWith(catalogueClient(writes) as never);

    await importProductPriceTemplate({
      products: [{ ...productRow, reference: "COU-15", designation: "Coude 90° DN15", unit: "u", family: "Raccord" }],
      prices: [],
    });

    expect(writes.insert).not.toHaveBeenCalled();
    expect(writes.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ id: PRODUCT_ID, supply_type_id: RACCORD_ID })],
      { onConflict: "id" },
    );
  });

  it("refuses a price the database cannot hold before any write, so that no part of the file is applied", async () => {
    const writes = { upsert: vi.fn(), insert: vi.fn() };
    signInWith(catalogueClient(writes) as never);

    await expect(
      importProductPriceTemplate({
        products: [
          { ...productRow, reference: "COU-15", unit: "u", family: null },
          { ...productRow, family: "Tube", unit_price_cents: 3_000_000_000 },
        ],
        prices: [],
      }),
    ).rejects.toThrow();
    expect(writes.insert).not.toHaveBeenCalled();
    expect(writes.upsert).not.toHaveBeenCalled();
  });

  it("refuses the whole file, before any write, when a row names a family the catalogue does not have", async () => {
    const writes = { upsert: vi.fn(), insert: vi.fn() };
    signInWith(catalogueClient(writes) as never);

    await expect(
      importProductPriceTemplate({ products: [{ ...productRow, family: "Pompes" }], prices: [] }),
    ).rejects.toMatchObject({
      status: 400,
      code: "TEMPLATE_REFERENCES_UNRESOLVED",
      message: "Familles inconnues du catalogue: Pompes",
    });
    expect(writes.insert).not.toHaveBeenCalled();
    expect(writes.upsert).not.toHaveBeenCalled();
  });

  it("does not read the families when no row names one", async () => {
    const writes = { upsert: vi.fn().mockResolvedValue({ error: null }), insert: vi.fn().mockResolvedValue({ error: null }) };
    signInWith(catalogueClient(writes) as never);

    await importProductPriceTemplate({ products: [productRow], prices: [] });

    expect(listSupplyTypes).not.toHaveBeenCalled();
    expect(writes.insert).toHaveBeenCalledWith([expect.objectContaining({ supply_type_id: null })]);
  });

  it("upserts products with their existing reference casing and imports resolved prices", async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    const insert = vi.fn().mockResolvedValue({ error: null });
    const rpc = vi.fn().mockResolvedValue({ data: 1, error: null });

    const supabase = {
      from: vi.fn((table: string) => {
        if (table === "products") {
          return {
            select: vi.fn(() => rowsQuery([
                {
                  id: PRODUCT_ID,
                  reference: "TUB-I4L-SOUDE-15",
                  unit: "ml",
                },
              ])),
            upsert,
            insert,
          };
        }

        if (table === "suppliers") {
          return {
            select: vi.fn(() => rowsQuery([{ id: SUPPLIER_ID, name: "Arcus" }])),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
      rpc,
    };

    signInWith(supabase as never);

    const result = await importProductPriceTemplate({
      products: [{ ...productRow, reference: "tub-i4l-soude-15" }],
      prices: [priceRow],
    });

    expect(upsert).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          id: PRODUCT_ID,
          reference: "TUB-I4L-SOUDE-15",
        }),
      ],
      { onConflict: "id" },
    );
    expect(insert).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith("bulk_create_supplier_prices", {
      price_rows: [
        expect.objectContaining({
          product_id: PRODUCT_ID,
          supplier_id: SUPPLIER_ID,
          supplier_sku: "TS304L 21.3X1.6",
          product_url: "https://example.com/tube",
          currency: "EUR",
          valid_from: "2026-07-10",
          valid_to: "2027-01-10",
          notes: "Tarif catalogue",
        }),
      ],
      target_tenant_id: TENANT_ID,
    });
    expect(result).toEqual({
      created_products: 0,
      updated_products: 1,
      created_prices: 1,
      skipped_prices: 0,
    });
  });

  // Sale packagings carry their article's unit (foreign key ON UPDATE RESTRICT). Failure mode: a packaging added
  // between the check below and the write makes the file fail with « Impossible d'actualiser les produits du
  // fichier. » and no reason.
  it("says which rule refused a file whose unit change met a packaging added meanwhile", async () => {
    const upsert = vi.fn().mockResolvedValue({
      error: {
        code: "23503",
        message: 'update or delete on table "products" violates foreign key constraint "product_packagings_article_unit_fkey" on table "product_packagings"',
        details: null,
        hint: null,
      },
    });
    const insert = vi.fn().mockResolvedValue({ error: null });
    const supabase = {
      from: vi.fn((table: string) => {
        if (table === "products") {
          return {
            select: vi.fn(() => rowsQuery([{ id: PRODUCT_ID, reference: "TUB-I4L-SOUDE-15", unit: "ml" }])),
            upsert,
            insert,
          };
        }
        if (table === "suppliers") {
          return { select: vi.fn(() => rowsQuery([])) };
        }
        if (table === "product_packagings") {
          return { select: vi.fn(() => ({ in: vi.fn().mockResolvedValue({ data: [], error: null }) })) };
        }
        throw new Error(`Unexpected table: ${table}`);
      }),
      rpc: vi.fn(),
    };
    signInWith(supabase as never);

    await expect(importProductPriceTemplate({ products: [{ ...productRow, unit: "kg" }], prices: [] })).rejects.toMatchObject({
      status: 409,
      code: "PRODUCT_UNIT_HAS_PACKAGINGS",
      message:
        "Un article du fichier a des conditionnements de vente : retirez-les avant de changer son unité, leurs quantités sont exprimées dans l’unité actuelle.",
    });
    expect(insert).not.toHaveBeenCalled();
  });

  // Failure mode: a file that changes the unit of articles with packagings is refused without naming them, or after
  // some products of the file were written.
  it("refuses, before any write, a file that changes the unit of articles with packagings, and names them", async () => {
    const references = ["TUB-A", "TUB-B", "TUB-C", "TUB-D", "TUB-E", "TUB-F", "TUB-G"];
    const stored = references.map((reference, index) => ({
      id: `22222222-2222-4222-8222-22222222220${index}`, reference, unit: "ml",
    }));
    const packagingsIn = vi.fn().mockResolvedValue({
      data: stored.slice(0, 6).map((product) => ({ id: `p-${product.id}`, product_id: product.id })),
      error: null,
    });
    const upsert = vi.fn().mockResolvedValue({ error: null });
    const insert = vi.fn().mockResolvedValue({ error: null });
    const supabase = {
      from: vi.fn((table: string) => {
        if (table === "products") return { select: vi.fn(() => rowsQuery(stored)), upsert, insert };
        if (table === "suppliers") {
          return { select: vi.fn(() => rowsQuery([])) };
        }
        if (table === "product_packagings") return { select: vi.fn(() => ({ in: packagingsIn })) };
        throw new Error(`Unexpected table: ${table}`);
      }),
      rpc: vi.fn(),
    };
    signInWith(supabase as never);

    await expect(importProductPriceTemplate({
      // TUB-G changes unit without packagings; a product whose unit stays is not checked.
      products: [...references.map((reference) => ({ ...productRow, reference, unit: "kg" })), { ...productRow, reference: "NEW-1" }],
      prices: [],
    })).rejects.toMatchObject({
      status: 409,
      code: "PRODUCT_UNIT_HAS_PACKAGINGS",
      message:
        "Retirez les conditionnements de vente avant de changer l’unité de ces articles : TUB-A, TUB-B, TUB-C, TUB-D, TUB-E et 1 autre.",
    });
    expect(packagingsIn).toHaveBeenCalledWith("product_id", stored.map((product) => product.id));
    expect(upsert).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it("inserts new products without relying on the partial reference index", async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });
    const upsert = vi.fn();
    let productSelectCount = 0;
    const supabase = {
      from: vi.fn((table: string) => {
        if (table === "products") {
          return {
            select: vi.fn(() => {
              productSelectCount += 1;
              return rowsQuery(productSelectCount === 1 ? [] : [{ id: PRODUCT_ID, reference: productRow.reference }]);
            }),
            insert,
            upsert,
          };
        }

        if (table === "suppliers") {
          return {
            select: vi.fn(() => rowsQuery([])),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
      rpc: vi.fn(),
    };

    signInWith(supabase as never);

    const result = await importProductPriceTemplate({
      products: [productRow],
      prices: [],
    });

    expect(insert).toHaveBeenCalledWith([
      expect.objectContaining({
        reference: productRow.reference,
        designation: productRow.designation,
      }),
    ]);
    expect(upsert).not.toHaveBeenCalled();
    expect(result).toEqual({
      created_products: 1,
      updated_products: 0,
      created_prices: 0,
      skipped_prices: 0,
    });
  });

  it("blocks unknown suppliers before writing products", async () => {
    const upsert = vi.fn();
    const rpc = vi.fn();
    const supabase = {
      from: vi.fn((table: string) => {
        if (table === "products") {
          return {
            select: vi.fn(() => rowsQuery([])),
            upsert,
          };
        }

        if (table === "suppliers") {
          return {
            select: vi.fn(() => rowsQuery([])),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
      rpc,
    };

    signInWith(supabase as never);

    await expect(
      importProductPriceTemplate({
        products: [productRow],
        prices: [priceRow],
      }),
    ).rejects.toMatchObject({
      code: "TEMPLATE_REFERENCES_UNRESOLVED",
      status: 400,
      message: expect.stringContaining("Fournisseurs inconnus: arcus"),
    });

    expect(upsert).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  // #620: row policies show a member of two companies the articles and suppliers of both. Failure mode: a homonym in
  // the other company makes a unique match ambiguous, or becomes the match, and the price lands on its row.
  describe("for a member of two companies", () => {
    const OTHER_PRODUCT_ID = "88888888-8888-4888-8888-888888888888";
    const OTHER_SUPPLIER_ID = "99999999-9999-4999-8999-999999999999";

    function twoCompanies(suppliers: Row[]) {
      const upsert = vi.fn().mockResolvedValue({ error: null });
      const insert = vi.fn().mockResolvedValue({ error: null });
      const rpc = vi.fn().mockResolvedValue({ data: 1, error: null });
      // The other company's homonym first: a read without the company filter would keep it (first row wins).
      const products = [
        { id: OTHER_PRODUCT_ID, tenant_id: OTHER_TENANT_ID, reference: "tub-i4l-soude-15", unit: "ml" },
        { id: PRODUCT_ID, tenant_id: TENANT_ID, reference: "TUB-I4L-SOUDE-15", unit: "ml" },
      ];
      const client = {
        from: vi.fn((table: string) => {
          if (table === "products") return { select: vi.fn(() => rowsQuery(products)), upsert, insert };
          if (table === "suppliers") return { select: vi.fn(() => rowsQuery(suppliers)) };
          throw new Error(`Unexpected table: ${table}`);
        }),
        rpc,
      };
      signInWith(client);
      return { upsert, insert, rpc };
    }

    it("matches the article and the supplier of the active company only, and writes them in it", async () => {
      const { upsert, insert, rpc } = twoCompanies([
        { id: OTHER_SUPPLIER_ID, tenant_id: OTHER_TENANT_ID, name: "ARCUS", is_active: true },
        { id: SUPPLIER_ID, tenant_id: TENANT_ID, name: "Arcus", is_active: true },
      ]);

      const result = await importProductPriceTemplate({
        products: [{ ...productRow, reference: "tub-i4l-soude-15" }, { ...productRow, reference: "NEW-1" }],
        prices: [priceRow],
      });

      expect(upsert).toHaveBeenCalledWith(
        [expect.objectContaining({ id: PRODUCT_ID, tenant_id: TENANT_ID, reference: "TUB-I4L-SOUDE-15" })],
        { onConflict: "id" },
      );
      expect(insert).toHaveBeenCalledWith([expect.objectContaining({ tenant_id: TENANT_ID, reference: "NEW-1" })]);
      const written = [...upsert.mock.calls, ...insert.mock.calls].flatMap(([rows]) => rows as Row[]);
      expect(written.map((row) => row.tenant_id)).toEqual([TENANT_ID, TENANT_ID]);
      expect(written.some((row) => row.id === OTHER_PRODUCT_ID)).toBe(false);
      expect(rpc).toHaveBeenCalledWith("bulk_create_supplier_prices", {
        price_rows: [expect.objectContaining({ product_id: PRODUCT_ID, supplier_id: SUPPLIER_ID })],
        target_tenant_id: TENANT_ID,
      });
      expect(result).toMatchObject({ created_products: 1, updated_products: 1, created_prices: 1 });
    });

    it("does not find a supplier that only the other company has", async () => {
      const { upsert, insert, rpc } = twoCompanies([
        { id: OTHER_SUPPLIER_ID, tenant_id: OTHER_TENANT_ID, name: "Arcus", is_active: true },
      ]);

      await expect(importProductPriceTemplate({ products: [], prices: [priceRow] })).rejects.toMatchObject({
        status: 400,
        code: "TEMPLATE_REFERENCES_UNRESOLVED",
        message: "Fournisseurs inconnus: arcus",
      });
      expect(upsert).not.toHaveBeenCalled();
      expect(insert).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
    });
  });

  it("asks for a session in French when there is none", async () => {
    vi.mocked(getAuthenticatedTenantContext).mockRejectedValue(unauthorized());

    await expect(importProductPriceTemplate({ products: [productRow], prices: [] })).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHORIZED",
      message: "Authentification requise.",
    });
  });

  it("blocks case-insensitive product collisions even without prices", async () => {
    const upsert = vi.fn();
    const supabase = {
      from: vi.fn((table: string) => {
        if (table === "products") {
          return {
            select: vi.fn(() => rowsQuery([])),
            upsert,
          };
        }

        if (table === "suppliers") {
          return {
            select: vi.fn(() => rowsQuery([])),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
    };

    signInWith(supabase as never);

    await expect(
      importProductPriceTemplate({
        products: [
          productRow,
          { ...productRow, reference: "tub-i4l-soude-15" },
        ],
        prices: [],
      }),
    ).rejects.toMatchObject({
      code: "TEMPLATE_REFERENCES_UNRESOLVED",
      status: 400,
      message: expect.stringContaining("Produits ambigus"),
    });

    expect(upsert).not.toHaveBeenCalled();
  });
});
