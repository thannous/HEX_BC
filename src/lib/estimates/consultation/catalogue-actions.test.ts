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
/** What the user confirms when no existing tariff is replaced: the costs alone. */
const unchanged = JSON.stringify({ impact: [], replaced: [], kept: [] });
const costs = JSON.stringify({ impact, replaced: [], kept: [] });
/** What the user confirms after reading the review. */
const agreed = async (offers: Tariff[], validate = false) => JSON.stringify(await previewTariffs(scope, offers, validate));
const engineer = () => ({
  tenantId: "company",
  userId: "member",
  tenantRole: "engineer",
  isTenantAdmin: false,
  supabase: { from },
});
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
    // A short list is read without a page.
    get data() {
      return rows;
    },
    error: null,
    range() {
      // Copies, as a database gives them: a later edit does not reach what was read.
      return { data: rows.map((r) => ({ ...r })), count: rows.length, error: null };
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
    // supplier_pricebook_unique_window_idx: neither the price nor is_active is part of the key.
    const key = ["product_id", "supplier_id", "currency", "valid_from", "min_quantity"];
    if (db.supplier_pricebook.some((row) => key.every((k) => row[k] === input[k]))) throw new Error("23505");
    const item = {
      id: db.supplier_pricebook.length ? crypto.randomUUID() : id,
      estimate_unit_code: null,
      estimate_units_per_purchase_unit: null,
      purchase_rounding: null,
      transport_mode: null,
      updated_at: "r1",
      ...input,
      ...resolvePriceValidity(input.valid_from, input.valid_to),
      supplier_sku: db.supplier_catalog_items[0]?.supplier_sku ?? input.supplier_sku,
    };
    db.supplier_pricebook.push(item);
    const link = db.supplier_catalog_items.find((l) => l.product_id === input.product_id);
    if (!link)
      db.supplier_catalog_items.push({ ...input, id: crypto.randomUUID(), is_active: true });
    return { item };
  });
  api.transport.mockImplementation(async ({ id, item }, expected) => {
    const row = db.supplier_pricebook.find((r) => r.id === id)!;
    // update_supplier_offer compares the version under the lock of the row.
    if (expected && row.updated_at !== expected) throw new Error("SUPPLIER_OFFER_CHANGED");
    Object.assign(row, item, { updated_at: "r" + (Number(String(row.updated_at).slice(1)) + 1) });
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
  expect(await previewTariffs(scope, [offer], true)).toEqual({ impact, replaced: [], kept: [] });
  expect(api.write).not.toHaveBeenCalled();
  expect(api.validate).not.toHaveBeenCalled();
});
it("refuse un autre compte, un coût devenu obsolète et une correspondance désactivée", async () => {
  expect((await recordTariffs("else/member", [offer], false, unchanged)).ok).toBe(false);
  expect((await recordTariffs(scope, [offer], true, unchanged)).ok).toBe(false);
  db.supplier_catalog_items = [{ id, product_id: product, supplier_id: supplier, is_active: false }];
  expect((await recordTariffs(scope, [offer], false, unchanged)).ok).toBe(false);
  expect(api.write).not.toHaveBeenCalled();
});
it("réserve la validation au responsable, conserve le minimum et réutilise le tarif déjà archivé", async () => {
  api.user.mockResolvedValueOnce(engineer());
  expect((await recordTariffs(scope, [offer], true, costs)).ok).toBe(false);
  expect(await recordTariffs(scope, [offer], false, unchanged)).toEqual({ ok: true, applied: 0, archived: 1 });
  expect(api.write).toHaveBeenCalledWith(
    expect.objectContaining({ min_quantity: 5, unit_price_cents: 250, product_id: product }),
  );
  expect(api.validate).not.toHaveBeenCalled();
  const price = db.supplier_pricebook[0];
  expect(supplierOfferIneligibility(price, { unit: "u", currency: "EUR", quantity: 4 })).toMatch(/Minimum/);
  expect(supplierOfferIneligibility(price, { unit: "u", currency: "EUR", quantity: 6 })).toBeNull();
  expect(purchaseQuantity(price, 6)).toBe(6);
  expect(await recordTariffs(scope, [offer], true, costs)).toEqual({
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
  expect((await recordTariffs(scope, [lower], false, unchanged)).archived).toBe(1);
  expect((await recordTariffs(scope, [lower], false, unchanged)).archived).toBe(0);
  expect(await recordTariffs(scope, [lower], true, costs)).toEqual({
    ok: true,
    applied: 1,
    archived: 0,
  });
  expect(api.write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ supplier_sku: "A20" }));
  expect(api.validate).toHaveBeenCalledWith(expect.objectContaining({ justification: expect.stringContaining("A20") }));
  expect((await recordTariffs(scope, [{ ...lower, sku: "A21" }], false, unchanged)).ok).toBe(false);
  expect(db.supplier_pricebook).toHaveLength(1);
});

it("commande deux lots de cinq pour six pièces et valide le net unitaire sans réarchiver", async () => {
  const lot = { ...offer, lot: true, transport: "included" as const };
  expect(await recordTariffs(scope, [lot], false, unchanged)).toEqual({ ok: true, applied: 0, archived: 1 });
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
  expect(await recordTariffs(scope, [lot], true, costs)).toEqual({
    ok: true,
    applied: 1,
    archived: 0,
  });
  expect(api.write).toHaveBeenCalledTimes(1);
  expect(api.transport).toHaveBeenCalledTimes(1);
  expect(api.validate).toHaveBeenCalledWith(expect.objectContaining({ manual_price_cents: 250, quantity: 10 }));
  for (const mismatch of [{ updated_at: "r3" }, { exclusion: "expired" }, { currency: "USD" }, { unit: "u" }]) {
    api.proposal.mockResolvedValueOnce({ proposal: { ...proposal, offers: [{ ...proposal.offers[0], ...mismatch }] } });
    expect((await recordTariffs(scope, [lot], true, costs)).ok).toBe(false);
  }
  expect(api.validate).toHaveBeenCalledTimes(1);
});

it("réutilise des barres de 6 mètres entières pour 4,5 m de métré", async () => {
  db.products[0].unit = "m";
  const bar = { ...offer, unit: "m", lot: true, pack: 6, quantity: 6 };
  expect((await recordTariffs(scope, [bar], false, unchanged)).ok).toBe(true);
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
    expect((await recordTariffs(scope, [{ ...lot, ...patch }], false, unchanged)).ok).toBe(false);
  }
  expect(api.write).not.toHaveBeenCalled();
  api.transport.mockRejectedValueOnce(new Error("conversion"));
  expect(await recordTariffs(scope, [lot], true, costs)).toEqual({
    ok: false,
    archived: 0,
    applied: 0,
    product,
  });
  expect(db.supplier_pricebook[0].is_active).toBe(false);
  expect(api.validate).not.toHaveBeenCalled();
  // The inactive tariff already holds the unique key: a second attempt completes it, and says so.
  expect((await previewTariffs(scope, [lot], false)).replaced).toEqual([expect.objectContaining({ active: false })]);
  expect(await recordTariffs(scope, [lot], false, await agreed([lot]))).toEqual({ ok: true, archived: 1, applied: 0 });
  expect(db.supplier_pricebook).toEqual([expect.objectContaining({ is_active: true, estimate_unit_code: "u" })]);
});

it.each([true, false])("refuse le transport à un ingénieur avant toute création (lot %s)", async (lot) => {
  api.user.mockResolvedValueOnce(engineer());
  expect(await recordTariffs(scope, [{ ...offer, lot, transport: "included" }], false, unchanged)).toEqual({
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
  expect((await recordTariffs(scope, [withTransport], false, unchanged)).ok).toBe(true);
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
  expect(await recordTariffs(scope, [offer], true, costs)).toEqual({
    ok: false,
    applied: 0,
    archived: 1,
    product,
  });
  expect(api.validate).not.toHaveBeenCalled();
});

it.each([
  { net: 205 },
  { document: "D21" },
  { quantity: 20 },
  { lot: true, pack: 5 },
  { transport: "included" as const },
])("remplace après accord le tarif du même fournisseur, article et date (%o)", async (change) => {
  const first = { ...offer, pack: 1 };
  expect((await recordTariffs(scope, [first], false, unchanged)).ok).toBe(true);
  const next: Tariff = { ...first, ...change };
  // The amount shown before writing is part of what the user confirms.
  expect(await recordTariffs(scope, [next], false, unchanged)).toMatchObject({ ok: false, archived: 0 });
  expect(await previewTariffs(scope, [next], false)).toEqual({
    impact: [],
    replaced: [
      { product, supplier, version: "r1", cents: 250, unit: "u", active: true, transport: null, until: null },
    ],
    kept: [],
  });
  expect(await recordTariffs(scope, [next], false, await agreed([next]))).toEqual({
    ok: true,
    archived: 1,
    applied: 0,
  });
  expect(await recordTariffs(scope, [next], false, unchanged)).toEqual({ ok: true, archived: 0, applied: 0 });
  const price = change.lot ? { unit: "lot de 5 u", unit_price_cents: 1250 } : { unit: "u", unit_price_cents: next.net };
  expect(db.supplier_pricebook).toEqual([
    expect.objectContaining({ ...price, is_active: true, transport_mode: change.transport ?? null }),
  ]);
});
it("complète un tarif importé sans référence, par un ingénieur aussi, sans toucher à son transport", async () => {
  db.supplier_catalog_items = [{ id, product_id: product, supplier_id: supplier, supplier_sku: null, is_active: true }];
  const imported = {
    id: crypto.randomUUID(),
    product_id: product,
    supplier_id: supplier,
    currency: "EUR",
    min_quantity: 5,
    unit: "u",
    unit_price_cents: 300,
    transport_mode: "included",
    is_active: true,
    updated_at: "r1",
    ...resolvePriceValidity(offer.date),
  };
  db.supplier_pricebook = [imported];
  api.user.mockResolvedValue(engineer());
  expect(await recordTariffs(scope, [offer], false, await agreed([offer]))).toEqual({
    ok: true,
    archived: 1,
    applied: 0,
  });
  expect(api.write).not.toHaveBeenCalled();
  expect(api.transport).toHaveBeenCalledExactlyOnceWith({
    action: "update-offer",
    id: imported.id,
    item: expect.objectContaining({ supplier_sku: "A20", unit_price_cents: 250, transport_mode: "included" }),
  }, "r1");
});
it("garde le transport et la fin de validité précisés depuis, et annonce ceux que l'offre change", async () => {
  expect((await recordTariffs(scope, [offer], false, unchanged)).ok).toBe(true);
  const tariff = db.supplier_pricebook[0];
  const end = tariff.valid_to as string;
  Object.assign(tariff, { transport_mode: "included", valid_to: offer.date, updated_at: "r2" });
  // The same offer again: what it leaves open is not a change.
  expect(await recordTariffs(scope, [offer], false, await agreed([offer]))).toEqual({ ok: true, archived: 0, applied: 0 });
  const lower = { ...offer, net: 205 };
  expect(await previewTariffs(scope, [lower], false)).toMatchObject({
    replaced: [{ transport: null, until: null }],
    kept: [{ product, supplier, transport: "included", until: offer.date }],
  });
  expect((await recordTariffs(scope, [lower], false, await agreed([lower]))).archived).toBe(1);
  expect(tariff).toMatchObject({ unit_price_cents: 205, transport_mode: "included", valid_to: offer.date });
  const stated: Tariff = { ...lower, transport: "excluded", until: end };
  expect(await previewTariffs(scope, [stated], false)).toMatchObject({
    replaced: [{ transport: "included", until: offer.date }],
    kept: [],
  });
});
it("n'enregistre jamais un nouveau prix sur un tarif déjà terminé, sauf si l'offre donne sa date de fin", async () => {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const past = { ...offer, date: day(-10) };
  await recordTariffs(scope, [past], false, unchanged);
  Object.assign(db.supplier_pricebook[0], { valid_to: day(-1) });
  const lower = { ...past, net: 205 };
  for (const validate of [true, false]) await expect(previewTariffs(scope, [lower], validate)).rejects.toThrow(/validité/);
  // The same offer changes nothing when it is archived again, but cannot become the reference.
  expect(await previewTariffs(scope, [past], false)).toMatchObject({ replaced: [], kept: [{ until: day(-1) }] });
  await expect(previewTariffs(scope, [past], true)).rejects.toThrow(/validité/);
  const stated = { ...lower, until: day(30) };
  expect((await recordTariffs(scope, [stated], false, await agreed([stated]))).archived).toBe(1);
  expect(db.supplier_pricebook[0]).toMatchObject({ unit_price_cents: 205, valid_to: day(30) });
});
it("valide la référence avec le transport que porte déjà le tarif", async () => {
  await recordTariffs(scope, [offer], false, unchanged);
  Object.assign(db.supplier_pricebook[0], { transport_mode: "included" });
  api.proposal.mockResolvedValue({
    proposal: {
      offers: [{ id, supplier_id: supplier, unit_price_cents: 250, transport_mode: "included", exclusion: null }],
      fingerprint: "empreinte",
      product_updated_at: "r1",
    },
  });
  // The supply provision depends on it: the costs announced are those of the same offer with its transport stated.
  db.supply_types = [{ id: "tube", code: "tube", default_fo_provision: 1.05, transport_fo_coefficient: 1.01 }];
  Object.assign(db.estimate_assembly_items[0], { k_fo: 1.05, supply_type_id: "tube", source_metadata: { k_fo_manual: false } });
  const stated: Tariff = { ...offer, transport: "included" };
  const announced = await previewTariffs(scope, [offer], true);
  expect(announced.impact).toEqual((await previewTariffs(scope, [stated], true)).impact);
  expect(announced.impact[0].after).toBe(505);
  expect(announced.kept).toEqual([{ product, supplier, transport: "included", until: null }]);
  expect(await recordTariffs(scope, [offer], true, JSON.stringify(announced))).toEqual({ ok: true, archived: 0, applied: 1 });
  expect(api.validate).toHaveBeenCalledWith(expect.objectContaining({ transport_mode: "included" }));
  // Once the reference has this transport, the same offer still suits it. Another transport does not.
  db.products[0].reference_transport_mode = "included";
  expect((await previewTariffs(scope, [offer], true)).kept).toHaveLength(1);
  db.products[0].reference_transport_mode = "excluded";
  await expect(previewTariffs(scope, [offer], true)).rejects.toThrow(/correspondance/);
});
it("n'écrase jamais un tarif modifié par un collègue après l'aperçu ou pendant l'archivage", async () => {
  await recordTariffs(scope, [offer], false, unchanged);
  const lower = { ...offer, net: 205 };
  const seen = await agreed([lower]);
  Object.assign(db.supplier_pricebook[0], { notes: "Précision d'un collègue", updated_at: "r2" });
  expect(await recordTariffs(scope, [lower], false, seen)).toEqual({ ok: false, archived: 0, applied: 0 });

  // The second tariff of the batch is corrected while the first one is written.
  const other = crypto.randomUUID();
  db.products.push({ ...db.products[0], id: other });
  db.supplier_catalog_items.push({ ...db.supplier_catalog_items[0], id: crypto.randomUUID(), product_id: other });
  const second: Row = { ...db.supplier_pricebook[0], id: crypto.randomUUID(), product_id: other, updated_at: "r1" };
  db.supplier_pricebook.push(second);
  const batch = [lower, { ...lower, product: other }];
  const both = await agreed(batch);
  const update = api.transport.getMockImplementation()!;
  api.transport.mockImplementationOnce(async (input, expected) => {
    Object.assign(second, { unit_price_cents: 999, updated_at: "r2" });
    return update(input, expected);
  });
  expect(await recordTariffs(scope, batch, false, both)).toEqual({ ok: false, archived: 1, applied: 0, product: other });
  expect(second.unit_price_cents).toBe(999);
});
it("valide un devis plus ancien que le dernier tarif du fournisseur, jamais un tarif expiré ou inactif", async () => {
  const excluded = (exclusion: string) => ({
    proposal: {
      offers: [{ id, supplier_id: supplier, unit_price_cents: 250, transport_mode: null, exclusion }],
      fingerprint: "empreinte",
      product_updated_at: "r1",
    },
  });
  for (const exclusion of ["expired", "inactive"]) {
    api.proposal.mockResolvedValueOnce(excluded(exclusion));
    expect((await recordTariffs(scope, [offer], true, costs)).ok).toBe(false);
  }
  expect(api.validate).not.toHaveBeenCalled();
  api.proposal.mockResolvedValueOnce(excluded("older_supplier_offer"));
  expect(await recordTariffs(scope, [offer], true, costs)).toEqual({ ok: true, applied: 1, archived: 0 });
});
