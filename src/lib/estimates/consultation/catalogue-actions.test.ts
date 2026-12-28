import { beforeEach, expect, it, vi } from "vitest";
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
  lot: true,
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
    match() {
      return this;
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
  api.write.mockResolvedValue({ item: { id } });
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
  db.supplier_pricebook = [{ id }];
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
it("archive le transport de l’offre créée par un ingénieur sans modifier de référence", async () => {
  api.user.mockResolvedValueOnce({
    tenantId: "company",
    userId: "member",
    tenantRole: "engineer",
    isTenantAdmin: false,
    supabase: { from },
  });
  expect(await recordTariffs(scope, [{ ...offer, transport: "included" }], false, "[]")).toEqual({
    ok: true,
    applied: 0,
    archived: 1,
  });
  expect(api.transport).toHaveBeenCalledWith({ action: "update-offer", id, item: { transport_mode: "included" } });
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
