import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { createSupabaseFake, servedRows, type FakeTableHandler } from "@/lib/takeoff/metre-m3.test-utils";
import { sha256Hex } from "@/lib/takeoff/sha256";
import { keptCardsOfJob } from "./kept-cards-server";

// The cards a job reads its plans with, without a database. What the reading makes of them, and that it stays the same without
// them, is proved on a real one (takeoff-sheet-looks.integration.test.ts).

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));

const id = (n: number) => `c4000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const [TENANT, PROJECT, JOB, PLAN, OTHER] = [1, 2, 3, 4, 5].map(id);
const BLUE = "c:#00a0ff|w:1.2|d:", RED = "c:#e00000|w:1.2|d:";
const bytes = new TextEncoder().encode("%PDF fictif").buffer as ArrayBuffer;
const source = { originalPdfSources: [{ document: { kind: "plan_file" as const, plan_file_id: PLAN }, fileName: "plan-fictif.pdf", bytes, pages: [1, 2] }] };
const row = (n: number, network: string, over: Record<string, unknown> = {}) => ({ id: id(100 + n), tenant_id: TENANT, project_id: PROJECT, kind: "card", state: "done", plan_file_id: PLAN, page: 1,
  plan_content_sha256: sha256Hex(new Uint8Array(bytes)), finished_at: `2026-12-24T10:0${n}:00.5+00:00`,
  result: { schema_version: 1, pens: [{ id: n % 2 ? BLUE : RED, network }], nothing_to_count: [], counts: { asked: 2, named: 1, held: 0, nothing_to_count: 0, unsure: 1 } }, ...over });

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => { logged = vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { logged.mockRestore(); });

async function read(looks: FakeTableHandler, { open = true, of = source as Parameters<typeof keptCardsOfJob>[2] } = {}) {
  const fake = createSupabaseFake({ tables: { takeoff_sheet_looks: looks }, rpc: { takeoff_sheet_look_is_active: () => ({ data: open, error: null }) } });
  vi.mocked(createServiceRoleClient).mockReturnValue(fake.client as never);
  const { cards } = await keptCardsOfJob(fake.client as never, { id: JOB, tenant_id: TENANT, project_id: PROJECT }, of);
  return { fake, cards: cards && [...cards].map(([plan, pages]) => [plan, [...pages].map(([page, pens]) => [page, Object.fromEntries(pens)])]) };
}
const rows = (...all: Array<Record<string, unknown>>): FakeTableHandler => (query) => servedRows(all, query);

describe("the cards of a job", () => {
  it("are the last of each page made from the bytes it reads, in its own affaire", async () => {
    const { cards, fake } = await read(rows(row(3, "EU", { page: 2 }), row(2, "ECS"), row(1, "EF"), row(4, "EP", { plan_content_sha256: "0".repeat(64) }), row(5, "EP", { state: "failed", result: null }),
      row(6, "EP", { kind: "check" }), row(7, "EP", { project_id: OTHER }), row(8, "EP", { tenant_id: OTHER }), row(9, "EP", { plan_file_id: OTHER })));
    expect(cards).toEqual([[PLAN, [[1, { [RED]: "ECS" }], [2, { [BLUE]: "EU" }]]]]);
    expect(fake.rpcCalls).toEqual([{ fn: "takeoff_sheet_look_is_active", args: { p_tenant: TENANT, p_kind: "card" } }]);
    expect(logged).not.toHaveBeenCalled();
  });

  it("are not looked for without a plan file, nor when the company has no card", async () => {
    const upload = { originalPdfSources: [{ ...source.originalPdfSources[0], document: { kind: "job_upload" as const, job_id: JOB } }] };
    for (const [options, asked] of [[{ of: upload }, 0], [{ of: {} }, 0], [{ open: false }, 1]] as const) {
      const { cards, fake } = await read(rows(row(1, "EF")), options as never);
      expect([cards, fake.rpcCalls.length, fake.tablesTouched]).toEqual([undefined, asked, []]);
    }
  });

  it("are left out when they cannot be read, and the log says it without what the database quotes", async () => {
    const { cards } = await read(() => ({ data: null, error: { code: "57014", message: "canceling statement", details: "Failing row contains (jeton fictif)" } }));
    expect(cards).toBeUndefined();
    expect(logged.mock.calls).toEqual([["takeoff.vector.cards_unread", { job_id: JOB, tenant_id: TENANT, code: "57014" }]]);
  });
});
