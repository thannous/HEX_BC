import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("@/test/react-request-cache")).reactRequestCacheMock,
}));

import { runInRequestScope } from "@/test/react-request-cache";
import type { Database } from "@/types/database";
import { readAllEstimateItems } from "./read-all-items-server";

type Row = Database["public"]["Functions"]["read_estimate_version_items"]["Returns"][number];
const id = (n: number) => `12345678-1000-4000-8000-${String(n).padStart(12, "0")}`;
const tenantId = id(900);
const versionId = id(901);
const revision = { content_revision: 2000, updated_at: "2026-10-20T00:00:00Z" };
const packed = "/rest/v1/rpc/read_estimate_version_item_blocks";
const original = "/rest/v1/rpc/read_estimate_version_items";

function row(i: number): Row {
  return {
    id: id(i), created_at: revision.updated_at, updated_at: revision.updated_at, tenant_id: tenantId,
    version_id: versionId, title: `Ligne ${i} — « 2 × 4,75 € »`, position: Math.floor(i / 2),
    item_type: "line", h_mo_majoration: 1, pricing_status: "priced", was_not_priced: false,
    source_metadata: { nested: [null, { empty: null }], index: i },
    parent_id: null, description: null, quantity: null, unit_price_ht_cents: null, tax_rate_bp: null,
    k_fo: null, h_mo: null, k_mo: null, pu_ht_cents: null, labor_role_id: null, category_id: null,
    line_total_ht_cents: null, line_tax_cents: null, line_total_ttc_cents: null, supply_type_id: null,
    h_mo_atelier: null, k_mo_atelier: null, labor_role_atelier_id: null, h_mo_chantier: null,
    k_mo_chantier: null, labor_role_chantier_id: null, selected_supplier_price_id: null, aid: null,
    source_provider: null, source_job_id: null, source_file_name: null, source_page: null,
    snapshot_pu_ht_cents: null, snapshot_fo_ht_cents: null, snapshot_mo_ht_cents: null,
    snapshot_mo_atelier_ht_cents: null, snapshot_mo_chantier_ht_cents: null, line_nature: null,
    product_id: null, unit_code: null, h_mo_per_unit: null, h_mo_atelier_per_unit: null,
    h_mo_chantier_per_unit: null, snapshot_gross_ht_cents: null, snapshot_gross_fo_ht_cents: null,
    fo_provision: null, fo_price_origin: null, status_reason: null, offer_choice: null, k_fo_manual: null,
    imposed_pu_ht_cents: null,
  };
}

function block(part: number, rows: Row[], total: number) {
  const columns: Record<string, unknown[]> = {};
  for (const key of Object.keys(rows[0]) as (keyof Row)[]) {
    const values = rows.map(r => r[key]);
    const full = ["id", "title", "position", "source_metadata"].includes(key);
    columns[key] = !full && values.every(v => v === values[0]) ? [values[0]] : values;
  }
  return { part, n: rows.length, total, columns };
}

function answer(rows: unknown[], count = rows.length) {
  return new Response(JSON.stringify(rows), { headers: {
    "content-type": "application/json", "content-range": rows.length ? `0-${rows.length - 1}/${count}` : "*/0",
  } });
}

function fixture(reply: () => Response) {
  const requests: URL[] = [];
  const supabase = createClient<Database>("https://example.test", "test-anon", { global: { fetch: async input => {
    const url = new URL(String(input));
    requests.push(url);
    return url.pathname === original ? answer([row(1)]) : reply();
  } } });
  return { input: { supabase, tenantId, versionId, revision }, requests };
}

describe("packed estimate reads", () => {
  it("uses one call and restores position/id order across blocks, with identical nulls, origin and amounts", async () => {
    const rows = Array.from({ length: 405 }, (_, i) => ({
      ...row(i), quantity: i % 2 ? i / 3 : null, unit_price_ht_cents: i, k_fo_manual: i % 3 === 0,
    }));
    const reversed = rows.slice().reverse();
    const parts = [0, 1, 2].map(part => block(part, reversed.slice(part * 200, part * 200 + 200), rows.length));
    const { input, requests } = fixture(() => answer(parts));
    expect(await readAllEstimateItems(input)).toStrictEqual(rows);
    expect(requests.map(r => r.pathname)).toEqual([packed]);
    const query = requests[0].searchParams;
    expect(query.get("p_tenant_id")).toBe(tenantId);
    expect(query.get("p_version_id")).toBe(versionId);
    expect(query.get("order")).toBe("part.asc");
  });

  it("keeps the send gate's evidence of an unreadable offer choice", async () => {
    const { input } = fixture(() => answer([block(0, [{ ...row(1), offer_choice: { kind: "future" } }], 1)]));
    const unreadableOfferChoiceIds = new Set<string>();
    expect(await readAllEstimateItems({ ...input, unreadableOfferChoiceIds })).toEqual([row(1)]);
    expect([...unreadableOfferChoiceIds]).toEqual([id(1)]);
  });

  it.each([
    ["no migration", () => new Response(JSON.stringify({ code: "PGRST202" }), { status: 404 })],
    ["paged fallback", () => answer([{ part: -1, total: 12001, n: 0, columns: null }])],
  ] as const)("uses the original query for %s", async (_, reply) => {
    const { input, requests } = fixture(reply);
    expect(await readAllEstimateItems(input)).toStrictEqual([row(1)]);
    expect(requests.map(r => r.pathname)).toEqual([packed, original]);
  });

  it("uses the ordinary reader when a large revision is not known", async () => {
    const { input, requests } = fixture(() => answer([]));
    expect(await readAllEstimateItems({ ...input, revision: { content_revision: 8 } })).toStrictEqual([row(1)]);
    expect(requests.map(r => r.pathname)).toEqual([original]);
  });

  it.each([
    [{ content_revision: 2000 }, packed],
    [{ content_revision: 999 }, original],
    [null, original],
  ] as const)("picks the reader of a document from its size hint %j", async (sizeHint, reader) => {
    const { input: { supabase }, requests } = fixture(() => answer([block(0, [row(1)], 1)]));
    expect(await readAllEstimateItems({ supabase, tenantId, versionId, sizeHint })).toStrictEqual([row(1)]);
    expect(requests.map(r => r.pathname)).toEqual([reader]);
  });

  it("keeps the size hint beside a revision that carries no content revision", async () => {
    const { input: { revision, ...scope }, requests } = fixture(() => answer([block(0, [row(1)], 1)]));
    expect(await readAllEstimateItems({ ...scope, revision: { updated_at: revision.updated_at }, sizeHint: revision }))
      .toStrictEqual([row(1)]);
    expect(requests.map(r => r.pathname)).toEqual([packed]);
  });

  it("lets the later readers of a document join the read its size hint started", async () => {
    const { input: { revision: observed, ...scope }, requests } = fixture(() => answer([block(0, [row(1), row(2)], 2)]));
    await runInRequestScope(async () => {
      const hinted = await readAllEstimateItems({ ...scope, sizeHint: observed });
      expect(hinted).toStrictEqual([row(1), row(2)]);
      // The print page verifies the issued copy and its seal with readers that know no revision.
      expect(await readAllEstimateItems(scope)).toStrictEqual(hinted);
      expect(requests.map(r => r.pathname)).toEqual([packed]);
      // A hint is not an observed revision: a reader that names one still reads for itself.
      expect(await readAllEstimateItems({ ...scope, revision: observed })).toStrictEqual(hinted);
      expect(requests.map(r => r.pathname)).toEqual([packed, packed]);
    });
  });

  it("keeps an empty authorized result and never retries a refusal with another reader", async () => {
    const empty = fixture(() => answer([]));
    expect(await readAllEstimateItems(empty.input)).toEqual([]);
    const denied = fixture(() => new Response(JSON.stringify({ code: "42501" }), { status: 403 }));
    await expect(readAllEstimateItems(denied.input)).rejects.toThrow();
    expect([empty, denied].map(x => x.requests.map(r => r.pathname))).toEqual([[packed], [packed]]);
  });

  it.each([
    "count", "part", "missing", "unknown", "short", "position", "title", "cents", "unsafe",
    "wrong type", "kind", "status", "nature", "duplicate", "version", "tenant", "object", "total",
  ])("rejects a bad %s without returning partial items", async problem => {
    const value = block(0, [row(1), row(2)], 2);
    const c = value.columns;
    if (problem === "part") value.part = 1;
    if (problem === "missing") delete c.k_fo_manual;
    if (problem === "unknown") c.extra = [1];
    if (problem === "short") c.title = [];
    if (problem === "position") c.position = [4];
    if (problem === "title") c.title = ["Commun"];
    if (problem === "cents") c.pu_ht_cents = [1.01];
    if (problem === "unsafe") c.line_tax_cents = [Number.MAX_SAFE_INTEGER + 1];
    if (problem === "kind") c.item_type = ["future"];
    if (problem === "status") c.pricing_status = ["future"];
    if (problem === "nature") c.line_nature = ["future"];
    if (problem === "wrong type") c.quantity = ["4"];
    if (problem === "duplicate") c.id = [id(1), id(1)];
    if (problem === "version") c.version_id = [id(902)];
    if (problem === "tenant") c.tenant_id = [id(903)];
    if (problem === "object") c.status_reason = [{ shared: true }];
    if (problem === "total") value.total++;
    const { input, requests } = fixture(() => answer([value], problem === "count" ? 2 : 1));
    await expect(readAllEstimateItems(input)).rejects.toThrow();
    expect(requests.map(r => r.pathname)).toEqual([packed]);
  });
});
