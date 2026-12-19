import { describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/catalogue/workbook-import/kits/route";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import type { CostingWorkbookKitsReport } from "@/lib/catalogue/costing-workbook-kits-contract";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedTenantContext: vi.fn() }));

const TENANT = "tenant-fictif";
const SOURCE = { kind: "costing_workbook_kit" };
const ASSEMBLY_ID = "ouvrage-existant";
const workbook = {
  kits: [["ID_kit", "Désignation", "U"], ["KIT.FICT.20", "Tuyauterie fictive DN20", "ml"]],
  kit_lines: [["ID_kit", "ID_comp", "Désignation", "Qte", "PR. FO"], ["KIT.FICT.20", null, "Tube fictif DN20", 1, 2]],
};

type Component = { id: string };

function existingAssembly(overrides: Record<string, unknown> = {}) {
  return {
    id: ASSEMBLY_ID, tenant_id: TENANT, name: "Tuyauterie fictive DN20", reference_code: "kit.fict.20",
    source_metadata: SOURCE, items: [] as Component[], members: [] as Component[], ...overrides,
  };
}

function mockDatabase(assembly: ReturnType<typeof existingAssembly> | null = existingAssembly()) {
  const insertLines = vi.fn(async (lines: Record<string, unknown>[]) => {
    if (assembly) assembly.items = lines.map((_, index) => ({ id: `ligne-${index}` }));
    return { error: null };
  });
  const insertHeader = vi.fn((header: Record<string, unknown>) => {
    if (assembly) throw new Error("Un nouvel en-tête doublerait l’ouvrage en attente.");
    return { select: () => ({ single: async () => ({ data: { id: ASSEMBLY_ID, ...header }, error: null }) }) };
  });
  const from = (table: string) => {
    const filters = new Map<string, unknown>();
    const rows = () => (table === "estimate_assemblies" && assembly ? [assembly] : []).filter((row) =>
      [...filters].every(([column, value]) => Reflect.get(row, column) === value));
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters.set(column, value); return query; },
      or: () => query,
      order: () => query,
      limit: () => query,
      range: async () => ({ data: rows(), error: null, count: rows().length }),
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      insert: table === "estimate_assemblies" ? insertHeader : insertLines,
    };
    return query;
  };
  vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
    tenantId: TENANT, userId: "user-fictif", tenantRole: "engineer", supabase: { from },
  } as never);
  return { insertHeader, insertLines };
}

async function postImport(previewToken?: string) {
  const response = await POST(new Request("http://localhost/api/catalogue/workbook-import/kits", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...workbook, confirm: Boolean(previewToken), preview_token: previewToken }),
  }));
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body.data as CostingWorkbookKitsReport;
}

describe("POST /api/catalogue/workbook-import/kits", () => {
  it("creates a new kit as a draft, to be validated before it enters an estimate", async () => {
    const { insertHeader, insertLines } = mockDatabase(null);

    const preview = await postImport();
    expect(preview).toMatchObject({ to_create: 1, already_in_library: 0 });
    expect(await postImport(preview.preview_token!)).toMatchObject({ created: 1, not_imported: [] });

    expect(insertHeader).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tenant_id: TENANT, reference_code: "KIT.FICT.20", review_state: "draft",
    }));
    expect(insertLines).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ assembly_id: ASSEMBLY_ID })]);
  });

  it("resumes an interrupted import on the same header and skips the finished kit on the next run", async () => {
    const { insertHeader, insertLines } = mockDatabase();

    const preview = await postImport();
    expect(preview).toMatchObject({ to_create: 1, already_in_library: 0 });
    expect(insertLines).not.toHaveBeenCalled();
    const confirmed = await postImport(preview.preview_token!);

    expect(confirmed).toMatchObject({ created: 1, already_in_library: 0, not_imported: [] });
    expect(insertHeader).not.toHaveBeenCalled();
    expect(insertLines).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({
      tenant_id: TENANT, assembly_id: ASSEMBLY_ID, position: 1, unit_cost_ht_cents: 200,
    })]);
    expect(await postImport()).toMatchObject({ to_create: 0, already_in_library: 1 });
  });

  it.each([
    { source_metadata: { kind: "manual" } },
    { items: [{ id: "ligne-existante" }] },
    { members: [{ id: "sous-ouvrage-existant" }] },
  ])("skips a header already in use or created outside the import (%j)", async (overrides) => {
    const { insertHeader, insertLines } = mockDatabase(existingAssembly(overrides));

    expect(await postImport()).toMatchObject({ to_create: 0, already_in_library: 1 });
    expect(insertHeader).not.toHaveBeenCalled();
    expect(insertLines).not.toHaveBeenCalled();
  });
});
