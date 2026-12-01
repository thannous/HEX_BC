import { beforeEach, describe, expect, it, vi } from "vitest";

const member = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/lib/estimates/server-context", async (importOriginal) => ({
  ...await importOriginal<object>(), getAuthenticatedContext: vi.fn(async () => member.current),
}));
vi.mock("@/lib/estimates/gating", () => ({ evaluateEstimateSendGating: vi.fn() }));

import { AssistantToolError } from "@/lib/assistant/loop";
import { buildAssistantTools } from "@/lib/assistant/tools";
import { evaluateEstimateSendGating } from "@/lib/estimates/gating";
import type { AuthenticatedContext } from "@/lib/estimates/server-context";

import { SEND_BLOCKERS_REFUSED } from "./send-blockers-server";

const tenantId = "tenant-1";
const ownerId = "owner-1";
const versionId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const lineA = "33333333-3333-4333-8333-333333333331";
const lineB = "33333333-3333-4333-8333-333333333332";
const otherVersionLine = "33333333-3333-4333-8333-333333333339";

type Row = Record<string, unknown>;
type Filter = [op: "eq" | "in", column: string, value: unknown];

/**
 * A database that answers only the rows its table holds and the filters it receives say. The version's items come by
 * `read_estimate_version_items` alone, for the tenant and the version its parameters name; the table read is refused.
 */
function fakeDatabase(tables: Record<string, Row[]>) {
  const reads: { table: string; columns: string; filters: Filter[] }[] = [];
  const calls: { fn: string; params: Record<string, unknown> }[] = [];
  const builderFor = (source: () => Row[], read: { columns: string; filters: Filter[] }) => {
    let page: [number, number] | null = null;
    const matching = () => source().filter((row) => read.filters.every(([op, column, value]) =>
      op === "eq" ? row[column] === value : (value as unknown[]).includes(row[column])));
    const rows = () => page ? matching().slice(page[0], page[1] + 1) : matching();
    const project = (row: Row) => read.columns === "*" ? row
      : Object.fromEntries(read.columns.split(",").map((column) => [column.trim(), row[column.trim()]]));
    const builder = {
      select(columns: string) { read.columns = columns; return builder; },
      eq(column: string, value: unknown) { read.filters.push(["eq", column, value]); return builder; },
      in(column: string, value: unknown[]) { read.filters.push(["in", column, value]); return builder; },
      order() { return builder; },
      range(from: number, to: number) { page = [from, to]; return builder; },
      async single() {
        const [row] = rows();
        return row ? { data: row, error: null } : { data: null, error: { message: "No rows" } };
      },
      then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
        return Promise.resolve({ data: rows().map(project), error: null, count: matching().length }).then(resolve, reject);
      },
    };
    return builder;
  };
  const supabase = {
    from(table: string) {
      if (table === "estimate_items") throw new Error("estimate_items is read by read_estimate_version_items only");
      const read = { table, columns: "", filters: [] as Filter[] };
      reads.push(read);
      return builderFor(() => tables[table] ?? [], read);
    },
    rpc(fn: string, params: Record<string, unknown>) {
      calls.push({ fn, params });
      if (fn !== "read_estimate_version_items") throw new Error(`unexpected rpc ${fn}`);
      return builderFor(() => (tables.estimate_items ?? []).filter((row) =>
        row.tenant_id === params.p_tenant_id && row.version_id === params.p_version_id), { columns: "*", filters: [] });
    },
  };
  return { supabase, reads, calls };
}

function version(status = "draft", project = projectId): Row {
  return {
    id: versionId, tenant_id: tenantId, project_id: project, status, calc_engine_version: 3,
    estimate_projects: { id: project, tenant_id: tenantId, user_id: ownerId, is_archived: false },
  };
}
const sectionA = "55555555-5555-4555-8555-555555555551";
const sectionB = "55555555-5555-4555-8555-555555555552";
// In the grid, the second section comes first: line B before line A, whereas the control sorts their identifiers.
const items: Row[] = [
  { id: sectionA, tenant_id: tenantId, version_id: versionId, item_type: "section", parent_id: null, position: 2, title: "Lot 2" },
  { id: sectionB, tenant_id: tenantId, version_id: versionId, item_type: "section", parent_id: null, position: 1, title: "Lot 1" },
  { id: lineA, tenant_id: tenantId, version_id: versionId, item_type: "line", parent_id: sectionA, position: 1, title: "Tube cuivre" },
  { id: lineB, tenant_id: tenantId, version_id: versionId, item_type: "line", parent_id: sectionB, position: 1, title: "Vanne à sphère" },
  { id: otherVersionLine, tenant_id: tenantId, version_id: "another-version", item_type: "line", parent_id: null, position: 0, title: "Ligne d’un autre devis" },
];
const gating = {
  canSend: false, stalePriceDays: 30, checkedAt: "2026-12-01T13:05:00.000Z", warningFlags: [],
  blockingFlags: [
    { key: "missing_price", severity: "blocking", count: 3, item_ids: [lineA, otherVersionLine, lineB], label: "Prix manquant", description: "Une ligne sans prix." },
    { key: "no_pdf_generated", category: "pdf", severity: "blocking", count: 1, item_ids: [versionId], label: "PDF absent", description: "Aucun PDF." },
  ],
};

function signIn(role: string, userId = ownerId, rows: Row[] = [version()]) {
  const database = fakeDatabase({ estimate_versions: rows, estimate_items: items });
  member.current = { supabase: database.supabase, tenantId, userId, tenantRole: role };
  return database;
}
function tool() {
  const found = buildAssistantTools({ context: {} as AuthenticatedContext, projectId }).find(({ name }) => name === "lire_blocages_envoi");
  if (!found) throw new Error("lire_blocages_envoi is missing");
  return found;
}
const run = () => tool().run({ versionId }, new AbortController().signal);

describe("lire_blocages_envoi", () => {
  beforeEach(() => {
    vi.mocked(evaluateEstimateSendGating).mockReset().mockResolvedValue(gating as never);
  });

  it("reads the send check with the owner's own client and names only the lines of the version read, in the estimate's order, as citations", async () => {
    const database = signIn("engineer");
    await expect(run()).resolves.toEqual({
      brouillon: true, controle_le: "2026-12-01T13:05:00.000Z", envoi_possible: false, avertissements: [],
      bloquants: [
        { libelle: "Prix manquant", description: "Une ligne sans prix.", nombre: 3, forcage: "Peut être forcé par un administrateur",
          porte_sur: "lignes du devis", autres_lignes: 0,
          lignes: [`[[ligne:${versionId}/${lineB}|Vanne à sphère]]`, `[[ligne:${versionId}/${lineA}|Tube cuivre]]`] },
        { libelle: "PDF absent", description: "Aucun PDF.", nombre: 1, forcage: "Peut être forcé par un administrateur", porte_sur: "devis entier" },
      ],
    });
    expect(evaluateEstimateSendGating).toHaveBeenCalledWith(expect.objectContaining({
      supabase: database.supabase, tenantId, version: expect.objectContaining({ id: versionId }), project: expect.objectContaining({ id: projectId }),
    }));
    // The tree of the version comes by the control's own path, once, for this tenant and this version.
    expect(database.calls).toEqual([{ fn: "read_estimate_version_items", params: { p_tenant_id: tenantId, p_version_id: versionId } }]);
  });

  it("refuses a director who does not own the affaire, in one sentence, before any check", async () => {
    signIn("director", "director-1");
    await expect(run()).rejects.toThrow(new AssistantToolError(SEND_BLOCKERS_REFUSED));
    expect(evaluateEstimateSendGating).not.toHaveBeenCalled();
  });

  it("refuses an estimate of another affaire than the conversation's", async () => {
    signIn("admin", "admin-1", [version("draft", "44444444-4444-4444-8444-444444444444")]);
    await expect(run()).rejects.toThrow(new AssistantToolError("Ce devis n’appartient pas à l’affaire de cette conversation."));
    expect(evaluateEstimateSendGating).not.toHaveBeenCalled();
  });

  it("says an issued estimate is no longer checked, and names no flag", async () => {
    signIn("engineer", ownerId, [version("sent")]);
    await expect(run()).resolves.toEqual({
      brouillon: false, message: "Ce devis n’est plus un brouillon : le contrôle d’envoi ne concerne que les brouillons.",
    });
    expect(evaluateEstimateSendGating).not.toHaveBeenCalled();
  });
});
