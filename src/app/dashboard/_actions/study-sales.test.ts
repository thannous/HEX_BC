import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordSaleReference, readSaleReferences } from "./sale-references";
import { readStudySales } from "./study-sales";

const mock = vi.hoisted(() => ({
  auth: vi.fn(), access: vi.fn(), list: vi.fn(), read: vi.fn(), assertFresh: vi.fn(),
}));
vi.mock("@/lib/estimates/server-context", () => ({ getAuthenticatedContext: mock.auth }));
vi.mock("@/lib/estimates/review/server", () => ({ reviewVersionFor: mock.access }));
vi.mock("@/lib/estimates/section-copy-read-server", () => ({ listEstimateImportSources: mock.list }));
vi.mock("@/lib/estimates/read-all-items-server", () => ({
  readAllEstimateItems: mock.read, assertEstimateVersionUnchanged: mock.assertFresh,
}));

const owner = { userId: crypto.randomUUID(), tenantId: crypto.randomUUID() };
const request = { projectId: crypto.randomUUID(), versionId: crypto.randomUUID(), subjectId: crypto.randomUUID(),
  owner, status: "accepted", token: "2026-12-16T10:00:00.000000Z" };
const current = { project: { name: "Cible" }, version: { id: request.versionId, project_id: request.projectId,
  currency: "EUR", calc_engine_version: 3, status: "draft", updated_at: request.token } };
const previous = { ...current.version, id: crypto.randomUUID(), status: "accepted", project_id: crypto.randomUUID(),
  date_devis: "2025-01-06", calc_snapshot_content_revision: 7, content_revision: 7, calc_snapshot_context: {} };
const product = { id: request.subjectId, parent_id: null, item_type: "line", title: "Robinet", quantity: 2,
  unit_code: "u", line_nature: "supply_only", pricing_status: "priced", product_id: crypto.randomUUID(), pu_ht_cents: 2500 };
const reference = { ...product, id: crypto.randomUUID(), pu_ht_cents: 2300, snapshot_pu_ht_cents: 2300, snapshot_gross_ht_cents: 4600 };
beforeEach(() => {
  vi.resetAllMocks();
  mock.auth.mockResolvedValue({ ...owner, tenantRole: "engineer" });
  mock.access.mockResolvedValueOnce(current);
  mock.list.mockResolvedValue({ items: [{ ...previous, project_name: "Ancienne affaire", version_number: 2 }] });
  mock.read.mockResolvedValueOnce([product]);
});

describe("Historique commercial privé", () => {
  it("refuse une signature imposée par le client, une session changée et un brouillon obsolète", async () => {
    expect(await readStudySales({ ...request, key: "fourni" })).toBeNull();
    expect(await readStudySales({ ...request, owner: { ...owner, tenantId: crypto.randomUUID() } })).toBeNull();
    expect(await readStudySales({ ...request, token: "2025-02-10T08:00:00.000Z" })).toBeNull();
    expect(mock.read).not.toHaveBeenCalled();
  });
  it("relit chaque version autorisée et limite le résultat aux données commerciales", async () => {
    mock.access.mockResolvedValueOnce({ project: { name: "Ancienne affaire" }, version: previous });
    mock.read.mockResolvedValueOnce([reference]);
    const result = await readStudySales(request);
    expect(result).toEqual({ comparable: true, partial: false, references: [{
      project: "Ancienne affaire", number: 2, date: "2025-01-06", version: previous.id, quantity: 2, cents: 2300,
      occurrences: 1, lineId: reference.id,
    }] });
    expect(mock.access).toHaveBeenCalledTimes(2);
    expect(mock.assertFresh).toHaveBeenCalledTimes(2);
  });
  it.each([{ currency: "USD" }, { currency: null }, { status: "sent" }, { calc_snapshot_content_revision: 6 }, { variant_label: "Option" }])(
    "exclut les versions incompatibles avant de lire les lignes (%j)", async difference => {
      mock.access.mockResolvedValueOnce({ project: { name: "Ancienne affaire" }, version: { ...previous, ...difference } });
      expect(await readStudySales(request)).toEqual({ comparable: true, partial: false, references: [] });
      expect(mock.read).toHaveBeenCalledTimes(1);
    });
  it("évite une médiane présentée comme complète lors d’une panne de lecture", async () => {
    mock.access.mockRejectedValueOnce(new Error("lecture interrompue"));
    expect(await readStudySales(request)).toEqual({ comparable: true, partial: true, references: [] });
  });
  it("écarte les lignes des kits dont le statut commercial est illisible", async () => {
    mock.access.mockResolvedValueOnce({ project: { name: "Ancienne affaire" }, version: previous });
    mock.read.mockImplementationOnce(async ({ unreadableOfferChoiceIds }) => {
      unreadableOfferChoiceIds.add(reference.id);
      return [reference];
    });
    expect((await readStudySales(request))?.references).toEqual([]);
  });
});

describe("Prix de vente saisis", () => {
  const query = { owner, versionId: request.versionId, projectId: request.projectId, subjectId: request.subjectId, token: request.token };
  const draft = { ...query, status: "internal", project: "Site", source: "D1", visibility: "personal",
    cents: 2500, date: "2025-11-01", quantity: 8, note: "Sans isolation", confirmed: true };
  it("déduit cible, devise et signature côté serveur, refuse les signatures fournies et les changements de compte", async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });
    const from = vi.fn().mockReturnValue({ insert });
    mock.auth.mockResolvedValue({ ...owner, tenantRole: "engineer", supabase: { from } });
    expect(await recordSaleReference({ ...draft, subject_id: crypto.randomUUID() })).toBe(false);
    expect(await recordSaleReference({ ...draft, cents: 1.5 })).toBe(false);
    expect(await recordSaleReference({ ...draft, owner: { ...owner, userId: crypto.randomUUID() } })).toBe(false);
    expect(await recordSaleReference(draft)).toBe(true);
    expect(from).toHaveBeenCalledWith("estimate_sale_references");
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      tenant_id: owner.tenantId, subject_kind: "product", subject_id: product.product_id, unit: "u", currency: "EUR",
      scope_hash: expect.stringMatching(/^[a-f0-9]{64}$/), scope_confirmed: true, pu_ht_cents: 2500,
    }));
  });
  it("trie ensemble les sources, sans permettre la reprise d’un autre périmètre", async () => {
    const chain = { select: vi.fn().mockReturnThis(), match: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ error: null, data: [{ id: "saisie", project_label: "Chantier", sale_date: "2025-12-23",
        scope_hash: "different", scope_confirmed: true, unit: "u", visibility: "personal", pu_ht_cents: 1600 }] }) };
    mock.auth.mockResolvedValue({ ...owner, tenantRole: "engineer", supabase: { from: () => chain } });
    mock.access.mockResolvedValueOnce({ project: { name: "Site" }, version: previous });
    mock.read.mockResolvedValueOnce([reference]);
    const result = await readSaleReferences(query);
    expect(result?.rows.map(r => [r.id, r.comparable])).toEqual([["saisie", false], [previous.id, true]]);
  });
});
