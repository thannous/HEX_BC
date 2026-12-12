import { describe, expect, it } from "vitest";

import { orderDocument, type StoredOrder } from "./order-document";

const order: StoredOrder = {
  id: "order", reference: "BC-12", order_number: 12, status: "draft", order_date: "2026-12-11",
  edit_revision: 3, internal_validation_revision: null, document_template: null, document_filename: null,
  expected_delivery_date: null, notes: null, profiles: null, currency: "EUR",
  total_ht_cents: 1500, total_tax_cents: 300, total_ttc_cents: 1800,
  project_id: "project", estimate_projects: { name: "Atelier", site_address: null },
  manual_delivery: null, delivery_sites: null, delivery_mode: "site",
  suppliers: {
    name: "Comptoir", address: null, city: null, postal_code: null, country: "France", email: null,
    phone: null, contact_name: null, siret: "interne", vat_number: null, payment_terms: "30 jours",
  },
  purchase_order_items: [
    {
      id: "shipping", line_kind: "shipping", position: 2, designation: "Port", reference: null,
      unit: "forfait", price_unit: null, unit_price_ht_cents: 500, tax_rate_bp: 2000, quantity: 1, line_total_ht_cents: 500,
    },
    {
      id: "article", line_kind: "article", position: 1, designation: "Vis", reference: "V12",
      unit: "u", price_unit: "u", unit_price_ht_cents: 2000, tax_rate_bp: 2000, quantity: 50, price_per: 100,
      line_total_ht_cents: 1000, imputation: "overhead", overhead_category: "Atelier",
      material_request_lines: {
        position: 5, request_id: "request", material_requests: { project_id: "project", requested_on: "2026-12-10" },
      },
    },
  ],
};

describe("purchase order document", () => {
  it("keeps stored prices, totals and order on both copies, with request details only on screen", () => {
    const { documentProps: screen } = orderDocument(order, { onScreen: true });
    const { documentProps: print } = orderDocument(order, { onScreen: false });
    expect(screen.items[0]).toMatchObject({
      key: "article", pricePer: 100, unitPriceHtCents: 2000, lineTotalHtCents: 1000,
      origin: { label: "Demande du 10/12, ligne 5" }, imputation: "Frais généraux · Atelier",
    });
    expect(print).toEqual({ ...screen, items: [{ ...screen.items[0], origin: null, imputation: null }, screen.items[1]] });
    expect(print).toMatchObject({ totalHtCents: 1500, totalTaxCents: 300, totalTtcCents: 1800 });
    expect(print.supplier).not.toHaveProperty("siret");
    expect(print.supplier).not.toHaveProperty("payment_terms");
    expect(order.purchase_order_items[0].id).toBe("shipping");
  });

  it("uses the manual delivery without treating a manual purchase as a material request", () => {
    const manual = { address: "1 rue du Pont", contactName: "Camille", contactPhone: "" };
    const { documentProps, fromRequest } = orderDocument({ ...order, manual_delivery: manual }, { onScreen: true });
    expect(fromRequest).toBe(false);
    expect(documentProps.deliverySite).toMatchObject({ address: manual.address, contact_name: manual.contactName });
    expect(documentProps.items[0]).toMatchObject({ origin: null, imputation: null });
  });
});
