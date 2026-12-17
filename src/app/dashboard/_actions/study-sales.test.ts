import { beforeEach, describe, expect, it, vi } from "vitest";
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
