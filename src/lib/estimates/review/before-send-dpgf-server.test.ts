import { beforeEach, expect, it, vi } from "vitest";
import type { AffaireAccess } from "@/lib/affaires/access-server";
import { reviewDpgfHead, reviewDpgfRows } from "./before-send-dpgf-server";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/estimates/linked-dpgf-read-server", () => ({ loadLatestDpgfMappingForImport: load }));
const source = { id: "import", status: "completed", row_count: 2, dpgf_rows_raw: [{}] };
const raw = [{ id: "a", row_index: 2 }, { id: "b", row_index: 3 }];
const rows = [{ id: "l1", raw_row_id: "a", designation: "Conduite", quantity: 3 }, { id: "l2", raw_row_id: "b", designation: "Coude", quantity: 2 }];
const view = (data: unknown[]) => ({ select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), gte: vi.fn().mockReturnThis(),
  order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), range: vi.fn(async () => ({ data, count: data.length })) });
function context(mapped = rows, imports = [source]) {
  const tables = { dpgf_imports: view(imports), dpgf_rows_raw: view(raw), dpgf_rows_mapped: view(mapped) };
  const supabase = { from: (name: keyof typeof tables) => tables[name] };
  return { access: { project: { id: "projet" }, context: { tenantId: "tenant", supabase } } as unknown as AffaireAccess, tables };
}
beforeEach(() => {
  vi.clearAllMocks();
  load.mockResolvedValue({ id: "m", status: "validated", created_at: "2026-01-01" });
});

it("lit les seules lignes courantes et attestées du projet et de l’entreprise", async () => {
  const { access, tables } = context();
  const head = await reviewDpgfHead(access);
  expect(await reviewDpgfRows(access, head, null)).toHaveLength(2);
  expect(tables.dpgf_imports.eq).toHaveBeenCalledWith("project_id", "projet");
  for (const table of Object.values(tables)) expect(table.eq).toHaveBeenCalledWith("tenant_id", "tenant");
  expect(tables.dpgf_rows_mapped.eq).toHaveBeenCalledWith("status", "mapped");
  expect(tables.dpgf_rows_mapped.gte).toHaveBeenCalledWith("created_at", "2026-01-01");
  expect(await reviewDpgfRows(access, head, "document-remplacé")).toBeNull();
});
it("écarte imports multiples, générations incomplètes, lignes dupliquées et orphelines", async () => {
  const { access: multiple } = context(rows, [source, { ...source, id: "autre" }]);
  expect((await reviewDpgfHead(multiple)).source).toBeNull();
  expect((await reviewDpgfHead(multiple, "hors-projet")).source).toBeNull();
  expect((await reviewDpgfHead(context().access, "disparu")).source).toBeNull();
  expect(load).not.toHaveBeenCalled();
  expect((await reviewDpgfHead(multiple, "autre")).source?.id).toBe("autre");
  expect(load).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ importId: "autre", tenantId: "tenant" }));
  for (const candidates of [rows.slice(0, 1), [rows[0], { ...rows[1], raw_row_id: "a" }], [rows[0], { ...rows[1], raw_row_id: "x" }]]) {
    const { access } = context(candidates);
    expect(await reviewDpgfRows(access, await reviewDpgfHead(access), null)).toBeNull();
  }
});
