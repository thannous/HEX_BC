import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { resolveBusinessTarget } from "./business-target-server";

const reads = vi.hoisted(() => ({
  access: vi.fn(), version: vi.fn(), reading: vi.fn(), right: vi.fn(), table: vi.fn(), quantity: vi.fn(),
}));
vi.mock("@/lib/affaires/access-server", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/affaires/access-server")>(), requireAffaireAccess: reads.access,
}));
vi.mock("@/lib/estimates/server-context", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/estimates/server-context")>(), getVersionAccessOrThrow: reads.version,
}));
vi.mock("./estimate-reading-server", () => ({ loadEstimateReading: reads.reading }));
vi.mock("./takeoff-review-server", () => ({ readAssistantTakeoffRight: reads.right, readAssistantTakeoffDpgf: reads.quantity }));
vi.mock("@/lib/takeoff/item-table-server", () => ({ readAffaireItemTable: reads.table }));

const project = { id: "p", name: "Orion", reference: "R-001", user_id: "member", tenant_id: "t1" };
const version = { id: "v", project_id: "p", version_number: 1, updated_at: "revision", status: "draft", tenant_id: "t1" };
const line = { itemId: "i", label: "Robinet DN 20", targets: { itemId: "i", entryRevision: 4, answers: [] },
  observed: { quantity: 105 }, reference: { quantity: 100 }, gap: { requiresReview: true } };

function context(tenantRole = "engineer") {
  const tables = {
    estimate_projects: [{ ...project, is_archived: false }, { ...project, id: "other", name: "Autre", user_id: "other", is_archived: false }],
    estimate_versions: [{ ...version }],
  };
  const queries: Array<{ table: string; filters: Map<string, unknown> }> = [];
  function from(table: keyof typeof tables) {
    const filters = new Map<string, unknown>();
    queries.push({ table, filters });
    const query = {
      select: () => query, order: () => query, limit: () => query,
      eq(key: string, value: unknown) { filters.set(key, value); return query; },
      ilike(key: string, value: unknown) { filters.set(key, value); return query; },
      then(resolve: (result: unknown) => void) {
        const data = (tables[table] as Record<string, unknown>[]).filter(row =>
          [...filters].every(([key, value]) => row[key] === value));
        resolve({ data: structuredClone(data), error: null });
      },
    };
    return query;
  }
  const member = { tenantRole, userId: "member", tenantId: "t1", supabase: { from } } as unknown as AuthenticatedTenantContext;
  reads.access.mockResolvedValue({ project, context: member });
  reads.version.mockResolvedValue({ version });
  return { member, tables, queries };
}

beforeEach(() => vi.resetAllMocks());

describe("résolution serveur d’une action depuis le tableau de bord", () => {
  it("applique les filtres de société, d’archive et de propriétaire aux deux recherches", async () => {
    const { member, queries } = context();
    await expect(resolveBusinessTarget(member, { action: "ouvrir_affaire", affaire: "Autre" }, {})).rejects.toMatchObject({ status: 404 });
    expect(reads.access).not.toHaveBeenCalled();
    expect(queries).toHaveLength(2);
    for (const { filters } of queries) {
      expect(Object.fromEntries(filters)).toMatchObject({ tenant_id: "t1", is_archived: false, user_id: "member" });
    }
    await expect(resolveBusinessTarget(member, { action: "ouvrir_plans", affaire: "R-001" }, {}))
      .resolves.toMatchObject({ projectId: "p", page: "plans" });
    expect(reads.access).toHaveBeenCalledWith("p", "read");
  });

  it("refuse les homonymes, une session changée et les versions concurrentes", async () => {
    const { member, tables } = context("admin");
    tables.estimate_projects[1].reference = "Orion";
    await expect(resolveBusinessTarget(member, { action: "ouvrir_metre", affaire: "Orion" }, {})).rejects.toThrow("Plusieurs affaires");
    reads.access.mockResolvedValueOnce({ project, context: { ...member, tenantId: "t2" } });
    await expect(resolveBusinessTarget(member, { action: "ouvrir_prix" }, { projectId: "p" })).rejects.toMatchObject({ status: 409 });
    tables.estimate_versions.push({ ...version, id: "v2", version_number: 2 });
    await expect(resolveBusinessTarget(member, { action: "simuler_prix" }, { projectId: "p" })).rejects.toThrow("Plusieurs devis");
    await expect(resolveBusinessTarget(member, { action: "simuler_prix", version: 1 }, { projectId: "p" }))
      .resolves.toMatchObject({ versionId: "v", revision: "revision" });
  });

  it.each(["viewer", "director"])("bloque les propositions de décision et de prix pour %s", async role => {
    const { member } = context(role);
    reads.right.mockResolvedValue(false);
    await expect(resolveBusinessTarget(member, { action: "simuler_prix" }, { projectId: "p" })).rejects.toThrow("brouillon");
    await expect(resolveBusinessTarget(member, { action: "proposer_dpgf" }, { projectId: "p" })).rejects.toThrow("droits");
    expect(reads.table).not.toHaveBeenCalled();
  });

  it("réserve la simulation à un brouillon stable et le menu au bon lot", async () => {
    const { member } = context();
    reads.version.mockResolvedValueOnce({ version: { ...version, status: "sent" } });
    await expect(resolveBusinessTarget(member, { action: "simuler_prix" }, { projectId: "p" })).rejects.toThrow("brouillon");
    reads.version.mockResolvedValueOnce({ version: { ...version, updated_at: "other" } });
    await expect(resolveBusinessTarget(member, { action: "menu_ligne" }, { projectId: "p" })).rejects.toMatchObject({ status: 409 });
    await expect(resolveBusinessTarget(member, { action: "lire_total_devis", lot: "Eau" }, { projectId: "p" })).rejects.toThrow("entier");
  });

  it("transmet les totaux autorisés et leurs avertissements, jamais le coût ni une somme plafonnée", async () => {
    const { member, tables } = context("director");
    const reading = {
      version: { currency: "EUR", amountsBasis: "stored" }, warnings: ["1 ligne non chiffrée."],
      totals: { totalHtCents: 4875, totalTtcCents: 5850, costHtCents: 3750 },
    };
    const read = () => resolveBusinessTarget(member, { action: "lire_total_devis" }, { projectId: "p" });
    reads.reading.mockResolvedValueOnce(reading);
    const target = await read();
    expect(target).toMatchObject({ totals: { ht: expect.stringContaining("48,75"), ttc: expect.stringContaining("58,50"),
      warnings: reading.warnings, basis: "stored" } });
    expect(JSON.stringify(target)).not.toContain("3750");
    reads.reading.mockResolvedValueOnce({ ...reading, capped: true });
    await expect(read()).rejects.toThrow("plafond");
    reads.reading.mockImplementationOnce(async () => { tables.estimate_versions[0].updated_at = "other"; return reading; });
    await expect(read()).rejects.toMatchObject({ status: 409 });
  });

  it("vérifie lot, filtre, désignation, unicité et révisions du poste", async () => {
    const { member } = context();
    reads.right.mockResolvedValue(true);
    reads.table.mockResolvedValueOnce({ facets: { sections: [{ value: "Eau" }] } })
      .mockResolvedValueOnce({ page: { lines: [line], total: 1 } });
    await expect(resolveBusinessTarget(member, { action: "preparer_mesure", lot: "eau",
      libelle: "Robinet DN20", ecartAVerifier: true }, { projectId: "p" })).resolves.toMatchObject({
      page: "metre", item: { id: "i", section: "Eau", observed: 105, reference: 100, gap: true },
    });
    expect(reads.table.mock.calls[1][1].filter).toEqual({ sections: ["Eau"], gap: "review" });
    reads.table.mockResolvedValueOnce({ page: { lines: [line, { ...line, itemId: "b" }], total: 2 } });
    await expect(resolveBusinessTarget(member, { action: "proposer_dpgf", libelle: "Robinet" }, { projectId: "p" }))
      .rejects.toThrow("Plusieurs postes");
    expect(reads.quantity).not.toHaveBeenCalled();
  });
});
