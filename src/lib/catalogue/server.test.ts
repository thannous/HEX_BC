import { beforeEach, describe, expect, it, vi } from "vitest";

// The HTTP pagination contract is exercised with the real SDK in read-all.test.ts.
// These retained domain tests supply complete query results at the reader boundary.
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));


vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

import { POST as postPrices } from "@/app/api/prices/route";
import {
  bulkCreateSupplierPricesAtomic,
  createCatalogueItem,
  createMissingPriceImportEntities,
  deleteCatalogueItem,
  deleteMaterialIndex,
  deleteSupplierPrice,
  linkMappedRowsToCatalogue,
  updateCatalogueItem,
  updateMaterialIndex,
} from "@/lib/catalogue/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const IMPORT_ID = "44444444-4444-4444-8444-444444444444";
const USER_ID = "55555555-5555-4555-8555-555555555555";
const PRODUCT_ID = "66666666-6666-4666-8666-666666666666";
const SUPPLIER_ID = "77777777-7777-4777-8777-777777777777";

function createAuthenticatedSupabaseBase() {
  return {
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: {
          user: {
            id: USER_ID,
          },
        },
        error: null,
      }),
    },
  };
}

describe("catalogue server regressions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("answers 404 when an update of a supplier catalogue item returns no_data_found", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "P0002", message: "Supplier catalogue item not found." },
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ ...createAuthenticatedSupabaseBase(), rpc } as never);
    const id = "88888888-8888-4888-8888-888888888888";

    const response = await postPrices(new Request("http://localhost/api/prices", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "update-supplier-item", id, supplier_sku: "TEST-1" }),
    }));

    expect(rpc).toHaveBeenCalledWith("update_supplier_catalog_item", expect.objectContaining({ p_item_id: id }));
    expect(response.status).toBe(404);
    expect((await response.json()).error.message).toBe("Fiche article-fournisseur introuvable.");
  });

  it("escapes ilike wildcard characters when checking missing suppliers/products", async () => {
    const supplierIlikeCalls: Array<{ column: string; pattern: string }> = [];
    const productIlikeCalls: Array<{ column: string; pattern: string }> = [];

    const supplierInsertMock = vi.fn();
    const productInsertMock = vi.fn();

    const supabase = {
      ...createAuthenticatedSupabaseBase(),
      from: vi.fn((table: string) => {
        if (table === "suppliers") {
          return {
            select: vi.fn(() => ({
              ilike: vi.fn((column: string, pattern: string) => {
                supplierIlikeCalls.push({ column, pattern });
                return {
                  limit: vi.fn().mockResolvedValue({
                    data: [{ id: "supplier-existing", name: "ACME_100%" }],
                    error: null,
                  }),
                };
              }),
            })),
            insert: supplierInsertMock,
          };
        }

        if (table === "products") {
          return {
            select: vi.fn(() => ({
              ilike: vi.fn((column: string, pattern: string) => {
                productIlikeCalls.push({ column, pattern });
                return {
                  limit: vi.fn().mockResolvedValue({
                    data: [{ id: "product-existing", reference: "ABC_123%" }],
                    error: null,
                  }),
                };
              }),
            })),
            insert: productInsertMock,
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
    };

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    const result = await createMissingPriceImportEntities({
      suppliersToCreate: [" ACME_100% "],
      productsToCreate: [" ABC_123% "],
    });

    expect(supplierIlikeCalls).toEqual([
      {
        column: "name",
        pattern: "ACME\\_100\\%",
      },
    ]);
    expect(productIlikeCalls).toEqual([
      {
        column: "reference",
        pattern: "ABC\\_123\\%",
      },
    ]);
    expect(supplierInsertMock).not.toHaveBeenCalled();
    expect(productInsertMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      createdSuppliers: [],
      createdProducts: [],
    });
  });

  it("deduplicates created catalogue rows by reference during mapped-row linking", async () => {
    const insertedPayloads: unknown[] = [];

    const mappedRows = [
      {
        id: "row-1",
        payload: {
          reference: "REF-001",
          designation: "Designation A",
        },
      },
      {
        id: "row-2",
        payload: {
          reference: "REF-001",
          designation: "Designation B",
        },
      },
    ];

    const supabase = {
      ...createAuthenticatedSupabaseBase(),
      from: vi.fn((table: string) => {
        if (table === "dpgf_rows_mapped") {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                order: vi.fn(() => ({
                  limit: vi.fn().mockResolvedValue({
                    data: mappedRows,
                    error: null,
                  }),
                })),
              })),
            })),
          };
        }

        if (table === "products") {
          return {
            select: vi.fn(() => ({
              in: vi.fn().mockResolvedValue({
                data: [],
                error: null,
              }),
            })),
            insert: vi.fn((rows: unknown) => {
              insertedPayloads.push(rows);
              return {
                select: vi.fn().mockResolvedValue({
                  data: [
                    {
                      id: PRODUCT_ID,
                      reference: "REF-001",
                      designation: "Designation A",
                    },
                  ],
                  error: null,
                }),
              };
            }),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
      rpc: vi.fn().mockResolvedValue({
        data: null,
        error: null,
      }),
    };

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    const result = await linkMappedRowsToCatalogue({
      action: "link-mapped-rows",
      import_id: IMPORT_ID,
      limit: 1000,
      create_missing: true,
      update_payload: false,
      dry_run: false,
    });

    expect(insertedPayloads).toHaveLength(1);

    const firstInsert = insertedPayloads[0];
    expect(Array.isArray(firstInsert)).toBe(true);
    if (!Array.isArray(firstInsert)) return;

    expect(firstInsert).toHaveLength(1);
    expect(result.created_catalogue_count).toBe(1);
    expect(result.linked_count).toBe(2);
  });

  it("matches an existing product whose reference differs only by case", async () => {
    const referenceFilters: Array<{ column: string; values: unknown }> = [];
    const insertedPayloads: unknown[] = [];

    const supabase = {
      ...createAuthenticatedSupabaseBase(),
      from: vi.fn((table: string) => {
        if (table === "dpgf_rows_mapped") {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                order: vi.fn(() => ({
                  limit: vi.fn().mockResolvedValue({
                    data: [
                      {
                        id: "row-1",
                        payload: {
                          reference: "  BOU.M8.40 ",
                          designation: " Boulon M8x40 ",
                        },
                      },
                    ],
                    error: null,
                  }),
                })),
              })),
            })),
          };
        }

        if (table === "products") {
          return {
            select: vi.fn(() => ({
              in: vi.fn((column: string, values: unknown) => {
                referenceFilters.push({ column, values });
                return Promise.resolve({
                  data:
                    column === "reference_normalized"
                      ? [
                          {
                            id: PRODUCT_ID,
                            reference: "bou.M8.40",
                            designation: "Boulon M8x40 inox",
                          },
                        ]
                      : [],
                  error: null,
                });
              }),
            })),
            insert: vi.fn((rows: unknown) => {
              insertedPayloads.push(rows);
              return {
                select: vi.fn().mockResolvedValue({ data: [], error: null }),
              };
            }),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
      rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
    };

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    const result = await linkMappedRowsToCatalogue({
      action: "link-mapped-rows",
      import_id: IMPORT_ID,
      limit: 1000,
      create_missing: true,
      update_payload: false,
      dry_run: false,
    });

    expect(referenceFilters).toContainEqual({
      column: "reference_normalized",
      values: ["bou.m8.40"],
    });
    expect(referenceFilters).toContainEqual({
      column: "designation_normalized",
      values: ["boulon m8x40"],
    });
    expect(insertedPayloads).toEqual([]);
    expect(result.created_catalogue_count).toBe(0);
    expect(result.linked_count).toBe(1);
  });

  /** One table that answers a write as PostgREST does: a column it lacks and an emptied required date are refused. */
  function stubTable(missing: string) {
    const stored: unknown[] = [];
    const write = (payload: Record<string, unknown>) => {
      const error = missing in payload
        ? { code: "PGRST204", message: `Could not find the '${missing}' column of 'products' in the schema cache` }
        : payload.index_date === null
          ? { code: "23502", message: 'null value in column "index_date" of relation "material_indices" violates not-null constraint' }
          : null;
      if (!error) stored.push({ ...payload });
      const result = Promise.resolve({ data: error ? null : { id: PRODUCT_ID, ...payload }, error });
      return { select: () => ({ single: () => result, maybeSingle: () => result }) };
    };
    vi.mocked(createSupabaseServerClient).mockResolvedValue({
      ...createAuthenticatedSupabaseBase(),
      from: () => ({ insert: write, update: (payload: Record<string, unknown>) => ({ eq: () => write(payload) }) }),
    } as never);
    return stored;
  }

  it("keeps the stored date of a material index whose date is emptied", async () => {
    const stored = stubTable("tax_rate_bp");
    await updateMaterialIndex({ action: "update", id: PRODUCT_ID, item: { label: "Inox 304L", index_date: null } });
    expect(stored).toEqual([{ label: "Inox 304L" }]);

    await expect(updateMaterialIndex({ action: "update", id: PRODUCT_ID, item: { index_date: null } }))
      .rejects.toMatchObject({ status: 400, message: "Aucun champ de mise à jour valide." });
  });

  it("writes an article sent with the VAT rate articles no longer carry", async () => {
    const stored = stubTable("tax_rate_bp");
    await createCatalogueItem({ reference: "TUB-1", hex_code: null, designation: "Tube", tax_rate_bp: 2000, unit: null, notes: null, is_active: true });
    await updateCatalogueItem({ action: "update", id: PRODUCT_ID, item: { designation: "Tube inox", tax_rate_bp: 1000 } });
    expect(stored).toEqual([
      { reference: "TUB-1", designation: "Tube", unit_price_cents: 0, is_active: true },
      { designation: "Tube inox" },
    ]);
  });

  it.each([
    [deleteCatalogueItem, "products", "Ligne catalogue introuvable.", "Impossible de supprimer la ligne catalogue."],
    [deleteSupplierPrice, "supplier_pricebook", "Prix fournisseur introuvable.", "Impossible de supprimer le prix fournisseur."],
    [deleteMaterialIndex, "material_indices", "Indice matière introuvable.", "Impossible de supprimer l'indice matière."],
  ])("deletes one row, or says it is missing or held (%o)", async (remove, table, missing, refused) => {
    const answer = vi.fn();
    const from = vi.fn(() => ({ delete: () => ({ eq: () => ({ select: () => ({ maybeSingle: answer }) }) }) }));
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ ...createAuthenticatedSupabaseBase(), from } as never);

    answer.mockResolvedValueOnce({ data: { id: PRODUCT_ID }, error: null });
    await expect(remove(PRODUCT_ID)).resolves.toEqual({ deleted_id: PRODUCT_ID });
    expect(from).toHaveBeenCalledWith(table);
    answer.mockResolvedValueOnce({ data: null, error: null });
    await expect(remove(PRODUCT_ID)).rejects.toMatchObject({ status: 404, message: missing });
    answer.mockResolvedValueOnce({ data: null, error: { code: "23503", message: "still referenced" } });
    await expect(remove(PRODUCT_ID)).rejects.toMatchObject({ status: 400, message: refused });
  });

  it("sends an atomic price import in one transactional RPC", async () => {
    const atomicItemTemplate = {
      supplier_id: SUPPLIER_ID,
      product_id: PRODUCT_ID,
      catalogue_item_id: undefined,
      supplier_sku: null,
      unit: null,
      min_quantity: null,
      currency: "EUR",
      valid_from: "2026-08-31",
      valid_to: null,
      source_import_id: null,
      source_mapped_row_id: null,
      source: null,
      notes: null,
      external_ref: null,
    };

    const supabase = {
      ...createAuthenticatedSupabaseBase(),
      rpc: vi.fn().mockResolvedValue({ data: 2, error: null }),
    };

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    const result = await bulkCreateSupplierPricesAtomic({
      action: "bulk-create-atomic",
      batch_size: 1,
      items: [
        {
          ...atomicItemTemplate,
          unit_price_cents: 100,
        },
        {
          ...atomicItemTemplate,
          unit_price_cents: 200,
        },
      ],
    });

    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith("bulk_create_supplier_prices", {
      price_rows: [
        expect.objectContaining({ unit_price_cents: 100, valid_to: "2027-02-28" }),
        expect.objectContaining({ unit_price_cents: 200, valid_to: "2027-02-28" }),
      ],
    });
    expect(result).toEqual({
      created_count: 2,
      mode: "atomic-rpc",
    });
  });
});
