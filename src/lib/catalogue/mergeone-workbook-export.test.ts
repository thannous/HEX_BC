import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { GET as exportWorkbook } from "@/app/api/catalogue/mergeone-workbook/route";
import { mergeOneExportRequestFromSearchParams, mergeOneExportUrl } from "@/lib/catalogue/mergeone-workbook-contract";
import { EMPTY_ARTICLE_LAYING } from "@/lib/catalogue/mergeone-workbook.test-fixtures";
import {
  articleExportRow,
  kitLineExportRow,
  tariffExportRow,
} from "@/lib/catalogue/mergeone-workbook-export-server";

const product = {
  id: "11111111-1111-4111-8111-111111111111", reference: "DEMO-1", designation: "Article démo", supply_type_id: null,
  product_type: null, material: "Acier", grade: null, dimensions: null, standard: null, unit: "u",
  unit_price_cents: 0, reference_price_validation_id: null, is_active: true,
  ...EMPTY_ARTICLE_LAYING,
};

describe("MergeOne export rows", () => {
  it("writes a reference price never validated as empty, and a validated 0 € as 0", () => {
    expect(articleExportRow(product, null, null).reference_price).toBeNull();
    expect(articleExportRow({ ...product, reference_price_validation_id: "v" }, null, null).reference_price).toBe(0);
    expect(articleExportRow({ ...product, unit_price_cents: 190 }, "Démo Tube", null)).toMatchObject({
      reference_price: 190, family: "Démo Tube", archived: false,
    });
    expect(articleExportRow({ ...product, is_active: false }, null, null).archived).toBe(true);
  });

  it("writes the laying values, displaying the role by name and preserving zero", () => {
    const withLaying = { ...product, labor_hours_per_unit: 0, labor_role_id: "r", default_k_fo: 1.123456, default_k_mo: 1.001 };
    expect(articleExportRow(withLaying, null, "Monteur")).toMatchObject({
      labor_hours_per_unit: 0, labor_role: "Monteur", default_k_fo: 1.123456, default_k_mo: 1.001,
    });
    expect(articleExportRow(product, null, null)).toMatchObject({
      labor_hours_per_unit: null, labor_role: null, default_k_fo: null, default_k_mo: null,
    });
    expect(articleExportRow(withLaying, null, null).labor_role).toBe("Rôle actuel (hors de votre liste)");
  });

  it("writes a tariff with its state label and its supplier reference", () => {
    expect(tariffExportRow({
      id: "t", supplier_name: "Comptoir Démo", product_reference: "DEMO-1", product_name: "Article démo",
      supplier_reference: "CD-1", unit_price_cents: 175, unit: "u", currency: "EUR", min_quantity: "1.000",
      valid_from: "2026-11-01", valid_to: "2027-04-30", notes: null, validity_state: "watch", is_active: true,
    })).toMatchObject({ supplier: "Comptoir Démo", supplier_sku: "CD-1", min_quantity: 1, state: "À surveiller", archived: false });
  });

  it("leaves the cost of a linked kit line to its article, and names the line type", () => {
    const kit = { id: "k", name: "Kit démo", reference_code: "KIT-1", unit: "u", description: null, ds_cents: 0 };
    const item = {
      assembly_id: "k", position: 3, cost_type: "material", product_id: "p", title: "Tube", default_quantity: 2,
      unit: "ml", k_fo: 1, h_mo: 0.5, labor_role_id: null, unit_cost_ht_cents: 190,
    };
    expect(kitLineExportRow(kit, item, "DEMO-1", null)).toMatchObject({
      kit_id: "k", kit_code: "KIT-1", position: 3, line_type: "Fourniture", product_reference: "DEMO-1", unit_cost: null,
    });
    expect(kitLineExportRow(kit, { ...item, product_id: null, cost_type: "labor" }, null, "Monteur démo")).toMatchObject({
      line_type: "Main-d’œuvre", product_reference: null, unit_cost: 190, labor_role: "Monteur démo",
    });
  });
});

describe("MergeOne export URLs", () => {
  it("keeps the page's filters and drops its paging", () => {
    expect(mergeOneExportUrl("articles", "view=page&page=3&size=50&sort=reference&dir=asc&q=tube&unit=ml&unit=u"))
      .toBe("/api/catalogue/mergeone-workbook?scope=articles&sort=reference&dir=asc&q=tube&unit=ml&unit=u");
  });

  it("rejects an invalid catalogue status before generating the Excel file", async () => {
    const response = await exportWorkbook(new Request("http://localhost/api/catalogue/mergeone-workbook?scope=articles&catalogue_status=active"));
    expect(response.status).toBe(400);
    expect((await response.json()).ok).toBe(false);
  });

  it("parses the filters with each page's own schema", () => {
    const articles = mergeOneExportRequestFromSearchParams(new URLSearchParams("scope=articles&q=tube&status=archived"));
    expect(articles).toMatchObject({ scope: "articles", query: { q: "tube", status: ["archived"], page: 1 } });
    const tariffs = mergeOneExportRequestFromSearchParams(new URLSearchParams("scope=tariffs&state=expired&missing_supplier_reference=1"));
    expect(tariffs).toMatchObject({ scope: "tariffs", query: { state: ["expired"], missing_supplier_reference: true } });
    expect(mergeOneExportRequestFromSearchParams(new URLSearchParams("scope=kits&search=réseau"))).toEqual({ scope: "kits", search: "réseau" });
    expect(() => mergeOneExportRequestFromSearchParams(new URLSearchParams("scope=everything"))).toThrow();
  });
});
