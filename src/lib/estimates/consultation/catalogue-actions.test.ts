import { beforeEach, expect, it, vi } from "vitest";
import { resolvePriceValidity } from "@/lib/catalogue/price-validity";
import { supplierOfferIneligibility } from "../supplier-offer-eligibility";
import { offerEstimateUnitPriceCents, purchaseQuantity } from "../supplier-offer-purchase-unit";
import { previewTariffs, recordTariffs } from "./catalogue-actions";
import type { Tariff } from "./net-prices";

const api = vi.hoisted(() => ({
  user: vi.fn(),
  proposal: vi.fn(),
  write: vi.fn(),
  transport: vi.fn(),
  validate: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedTenantContext: api.user }));
vi.mock("@/lib/catalogue/server", () => ({ createSupplierPrice: api.write, updateSupplierOffer: api.transport }));
vi.mock("@/lib/feature-flags", () => ({ getStalePriceDaysForTenant: async () => 90 }));
vi.mock("@/lib/catalogue/reference-price-server", () => ({
  getReferencePriceProposal: api.proposal,
  actOnReferencePrice: api.validate,
}));

const product = crypto.randomUUID(),
  supplier = crypto.randomUUID(),
  id = crypto.randomUUID();
const offer: Tariff = {
  product,
  supplier,
  sku: "A20",
  date: new Date().toISOString().slice(0, 10),
  label: "Raccord 20",
  unit: "u",
  pack: 5,
  lot: false,
  quantity: 10,
  net: 250,
  document: "D20",
  revision: "r1",
  reusable: true,
  gross: "",
  discount: "",
};
const scope = "company/member";
const line = {
  default_quantity: 2,
  unit_cost_ht_cents: 100,
  cost_type: "material",
  k_fo: 1,
  k_mo: 1,
  h_mo: 0,
  unit: "u",
};
const impact = [
  { id: "A", name: "Départ", before: 200, after: 500, direct: true },
  { id: "B", name: "Réseau", before: 670, after: 1570, direct: false },
];
type Row = Record<string, unknown>;
let db: Record<string, Row[]>;
function from(name: string) {
  let rows = db[name];
  return {
    select() {
      return this;
    },
    eq(k: string, v: unknown) {
      if (k === "tenant_id") expect(v).toBe("company");
      else rows = rows.filter((r) => r[k] === v);
      return this;
    },
    in(k: string, vs: unknown[]) {
      rows = rows.filter((r) => vs.includes(r[k]));
      return this;
    },
    order() {
      return this;
    },
    limit() {
      return this;
    },
    match(filters: Row) {
      for (const [k, v] of Object.entries(filters)) this.eq(k, v);
      return this;
    },
    is(k: string, v: null) {
      return this.eq(k, v);
    },
    range() {
      return { data: rows, count: rows.length, error: null };
    },
    maybeSingle() {
      return { data: rows[0] ?? null, error: null };
    },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  db = {
    suppliers: [{ id: supplier, name: "Atelier", is_active: true }],
    supplier_catalog_items: [],
    supplier_pricebook: [],
    products: [
      {
        id: product,
        unit: "u",
        is_active: true,
        catalogue_status: "validated",
        updated_at: "r1",
        reference_transport_mode: null,
        unit_price_cents: 100,
      },
    ],
    estimate_assembly_items: [{ ...line, id: "1", product_id: product, assembly_id: "A" }],
    estimate_assemblies: [
      { id: "A", name: "Départ", ds_cents: 200 },
      { id: "B", name: "Réseau", ds_cents: 670 },
      { id: "C", name: "Autre", ds_cents: 70 },
    ],
    estimate_assembly_members: [
      { id: "ab", child_assembly_id: "A", parent_assembly_id: "B", quantity: 3 },
      { id: "cb", child_assembly_id: "C", parent_assembly_id: "B", quantity: 1 },
    ],
  };
  api.user.mockResolvedValue({
    tenantId: "company",
    userId: "member",
    tenantRole: "admin",
    isTenantAdmin: true,
    supabase: { from },
  });
  api.write.mockImplementation(async (input) => {
    const item = {
      id,
      estimate_unit_code: null,
      transport_mode: null,
      ...input,
      ...resolvePriceValidity(input.valid_from, input.valid_to),
      supplier_sku: db.supplier_catalog_items[0]?.supplier_sku ?? input.supplier_sku,
    };
    db.supplier_pricebook.push(item);
    return { item };
  });
  api.transport.mockImplementation(async ({ item }) => {
    const row = db.supplier_pricebook[0];
    Object.assign(row, item, { updated_at: "r2" });
    return { item: row };
  });
  api.proposal.mockResolvedValue({
    proposal: {
      offers: [{ id, supplier_id: supplier, unit_price_cents: 250, transport_mode: null, exclusion: null }],
      fingerprint: "empreinte",
      product_updated_at: "r1",
    },
  });
});
it("projette les parents et conserve les autres enfants, sans rien écrire", async () => {
  expect(await previewTariffs(scope, [offer], true)).toEqual(impact);
  expect(api.write).not.toHaveBeenCalled();
  expect(api.validate).not.toHaveBeenCalled();
});
it("refuse un autre compte, un coût devenu obsolète et une correspondance désactivée", async () => {
  expect((await recordTariffs("else/member", [offer], false, "[]")).ok).toBe(false);
  expect((await recordTariffs(scope, [offer], true, "[]")).ok).toBe(false);
  db.supplier_catalog_items = [{ id, product_id: product, supplier_id: supplier, is_active: false }];
  expect((await recordTariffs(scope, [offer], false, "[]")).ok).toBe(false);
  expect(api.write).not.toHaveBeenCalled();
});
it("réserve la validation au responsable, conserve le minimum et réutilise le tarif déjà archivé", async () => {
  api.user.mockResolvedValueOnce({
    tenantId: "company",
    userId: "member",
    tenantRole: "engineer",
    isTenantAdmin: false,
    supabase: { from },
  });
  expect((await recordTariffs(scope, [offer], true, JSON.stringify(impact))).ok).toBe(false);
  expect(await recordTariffs(scope, [offer], false, "[]")).toEqual({ ok: true, applied: 0, archived: 1 });
  expect(api.write).toHaveBeenCalledWith(
    expect.objectContaining({ min_quantity: 5, unit_price_cents: 250, product_id: product }),
  );
  expect(api.validate).not.toHaveBeenCalled();
  const price = db.supplier_pricebook[0];
  expect(supplierOfferIneligibility(price, { unit: "u", currency: "EUR", quantity: 4 })).toMatch(/Minimum/);
  expect(supplierOfferIneligibility(price, { unit: "u", currency: "EUR", quantity: 6 })).toBeNull();
  expect(purchaseQuantity(price, 6)).toBe(6);
  expect(await recordTariffs(scope, [offer], true, JSON.stringify(impact))).toEqual({
    ok: true,
    applied: 1,
    archived: 0,
  });
  expect(api.write).toHaveBeenCalledTimes(1);
  expect(api.validate).toHaveBeenCalledWith(
    expect.objectContaining({ action: "validate", fingerprint: "empreinte", manual_price_cents: 250, quantity: 10 }),
  );
});
it("réutilise la graphie du catalogue pour archiver puis valider sans doublon", async () => {
  db.supplier_catalog_items = [
    { id, product_id: product, supplier_id: supplier, supplier_sku: "A20", is_active: true },
  ];
  const lower = { ...offer, sku: "a20" };
  expect((await recordTariffs(scope, [lower], false, "[]")).archived).toBe(1);
  expect((await recordTariffs(scope, [lower], false, "[]")).archived).toBe(0);
  expect(await recordTariffs(scope, [lower], true, JSON.stringify(impact))).toEqual({
    ok: true,
    applied: 1,
    archived: 0,
  });
  expect(api.write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ supplier_sku: "A20" }));
  expect(api.validate).toHaveBeenCalledWith(expect.objectContaining({ justification: expect.stringContaining("A20") }));
  expect((await recordTariffs(scope, [{ ...lower, sku: "A21" }], false, "[]")).ok).toBe(false);
  expect(db.supplier_pricebook).toHaveLength(1);
});

it("commande deux lots de cinq pour six pièces et valide le net unitaire sans réarchiver", async () => {
  const lot = { ...offer, lot: true, transport: "included" as const };
  expect(await recordTariffs(scope, [lot], false, "[]")).toEqual({ ok: true, applied: 0, archived: 1 });
  expect(api.write).toHaveBeenCalledWith(expect.objectContaining({ is_active: false }));
  const price = db.supplier_pricebook[0];
  expect(price).toMatchObject({
    unit: "lot de 5 u",
    unit_price_cents: 1250,
    min_quantity: 1,
    estimate_unit_code: "u",
    estimate_units_per_purchase_unit: 5,
    purchase_rounding: "ceil",
    is_active: true,
    transport_mode: "included",
  });
  expect(supplierOfferIneligibility(price, { unit: "u", currency: "EUR", quantity: 6 })).toBeNull();
  expect(purchaseQuantity(price, 6)).toBe(2);
  expect(purchaseQuantity(price, 8)).toBe(2);
  expect(purchaseQuantity(price, 10)).toBe(2);
  expect(offerEstimateUnitPriceCents(price, Number(price.unit_price_cents))).toBe(250);
  const proposal = {
    offers: [{ ...price, exclusion: "unit" }],
    fingerprint: "empreinte",
    product_updated_at: "r1",
    transport_mode: "included",
  };
  api.proposal.mockResolvedValue({ proposal });
  expect(await recordTariffs(scope, [lot], true, JSON.stringify(impact))).toEqual({
    ok: true,
    applied: 1,
    archived: 0,
  });
  expect(api.write).toHaveBeenCalledTimes(1);
  expect(api.transport).toHaveBeenCalledTimes(1);
  expect(api.validate).toHaveBeenCalledWith(expect.objectContaining({ manual_price_cents: 250, quantity: 10 }));
  for (const mismatch of [{ updated_at: "r3" }, { exclusion: "expired" }, { currency: "USD" }, { unit: "u" }]) {
    api.proposal.mockResolvedValueOnce({ proposal: { ...proposal, offers: [{ ...proposal.offers[0], ...mismatch }] } });
    expect((await recordTariffs(scope, [lot], true, JSON.stringify(impact))).ok).toBe(false);
  }
  expect(api.validate).toHaveBeenCalledTimes(1);
});

it("réutilise des barres de 6 mètres entières pour 4,5 m de métré", async () => {
  db.products[0].unit = "m";
  const bar = { ...offer, unit: "m", lot: true, pack: 6, quantity: 6 };
  expect((await recordTariffs(scope, [bar], false, "[]")).ok).toBe(true);
  const price = db.supplier_pricebook[0];
  expect(price).toMatchObject({
    estimate_unit_code: "ml",
    estimate_units_per_purchase_unit: 6,
    unit_price_cents: 1500,
  });
  expect(purchaseQuantity(price, 4.5)).toBe(1);
  expect(purchaseQuantity(price, 6.001)).toBe(2);
});

it("bloque les lots impossibles et laisse le tarif inactif si la conversion échoue", async () => {
  const lot = { ...offer, lot: true };
  for (const patch of [{ quantity: 6 }, { pack: 0.5, net: 251 }, { net: 500_000_000 }]) {
    expect((await recordTariffs(scope, [{ ...lot, ...patch }], false, "[]")).ok).toBe(false);
  }
  expect(api.write).not.toHaveBeenCalled();
  api.transport.mockRejectedValueOnce(new Error("conversion"));
  expect(await recordTariffs(scope, [lot], true, JSON.stringify(impact))).toEqual({
    ok: false,
    archived: 0,
    applied: 0,
  });
  expect(db.supplier_pricebook[0].is_active).toBe(false);
  expect(api.validate).not.toHaveBeenCalled();
});

it.each([true, false])("refuse le transport à un ingénieur avant toute création (lot %s)", async (lot) => {
  api.user.mockResolvedValueOnce({
    tenantId: "company",
    userId: "member",
    tenantRole: "engineer",
    isTenantAdmin: false,
    supabase: { from },
  });
  expect(await recordTariffs(scope, [{ ...offer, lot, transport: "included" }], false, "[]")).toEqual({
    ok: false,
    applied: 0,
    archived: 0,
  });
  expect(api.write).not.toHaveBeenCalled();
  expect(api.transport).not.toHaveBeenCalled();
  expect(api.validate).not.toHaveBeenCalled();
});
it("active le tarif sans conversion avec son transport pour le responsable", async () => {
  const withTransport = { ...offer, transport: "excluded" as const };
  expect((await recordTariffs(scope, [withTransport], false, "[]")).ok).toBe(true);
  expect(api.write).toHaveBeenCalledWith(expect.objectContaining({ is_active: false }));
  expect(api.transport).toHaveBeenCalledWith({
    action: "update-offer",
    id,
    item: { transport_mode: "excluded", is_active: true },
  });
  expect(api.validate).not.toHaveBeenCalled();
});
it("signale l’archivage partiel si une mise à jour concurrente rend le prix caduc", async () => {
  api.proposal.mockResolvedValueOnce({ proposal: { offers: [], product_updated_at: "r2" } });
  expect(await recordTariffs(scope, [offer], true, JSON.stringify(impact))).toEqual({
    ok: false,
    applied: 0,
    archived: 1,
  });
  expect(api.validate).not.toHaveBeenCalled();
});
