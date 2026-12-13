import { readFileSync } from "node:fs";

import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import type { Database } from "@/types/database";

import { GET } from "./route";

vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedTenantContext: vi.fn(),
}));

const TENANT = "10000000-0000-4000-8000-000000000001";
const AUTHOR = "20000000-0000-4000-8000-000000000001";
const CREATED_AT = "2026-11-25T10:00:00.123456+00:00";
const ENDPOINT = "http://localhost/api/catalogue/import-batches";
const batchId = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("GET /api/catalogue/import-batches", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    "",
    "2026-11-25T10:00:00Z",
    `2026-02-30T10:00:00Z,${batchId(1)}`,
    `${CREATED_AT},not-a-uuid`,
    `${CREATED_AT},${batchId(1)},id.not.is.null`,
  ])("rejects a malformed cursor before querying: %j", async (cursor) => {
    const response = await GET(new Request(`${ENDPOINT}?${new URLSearchParams({ cursor })}`));

    expect(response.status).toBe(400);
    expect(getAuthenticatedTenantContext).not.toHaveBeenCalled();
  });

  it("publishes the cursor syntax the route accepts, for the parameter and for next_cursor", () => {
    type Schema = { $ref?: string; pattern?: string; anyOf?: Schema[]; properties?: Record<string, Schema> };
    const spec = JSON.parse(readFileSync("openapi.json", "utf8")) as {
      paths: Record<string, { get: { parameters: Array<{ name: string; schema: Schema }> } }>;
      components: { schemas: Record<string, Schema> };
    };
    const resolve = (schema: Schema): Schema => (schema.$ref ? resolve(spec.components.schemas[schema.$ref.split("/").at(-1)!]) : schema);
    const patternOf = (schema: Schema): RegExp => {
      const resolved = resolve(schema);
      const found = resolved.pattern ?? resolved.anyOf?.map(resolve).find((entry) => entry.pattern)?.pattern;
      return new RegExp(found ?? "(?!)");
    };
    const parameter = spec.paths["/api/catalogue/import-batches"].get.parameters.find(({ name }) => name === "cursor")!;
    const nextCursors: Schema[] = [];
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      for (const [key, value] of Object.entries(node)) {
        if (key === "next_cursor" && value && typeof value === "object") nextCursors.push(value as Schema);
        walk(value);
      }
    };
    walk(spec.components.schemas.ApiCatalogueImportBatchPage);
    expect(nextCursors.length).toBeGreaterThan(0);
    for (const pattern of [patternOf(parameter.schema), ...nextCursors.map(patternOf)]) {
      expect(pattern.test(`${CREATED_AT},${batchId(1)}`)).toBe(true);
      expect(["abc", "2026-11-25T10:00:00Z", `${CREATED_AT},not-a-uuid`, `${CREATED_AT},${batchId(1)},x`]
        .filter((cursor) => pattern.test(cursor))).toEqual([]);
    }
  });

  function signIn(respond: (url: URL) => Response) {
    const supabase = createClient<Database>("http://supabase.example", "fictional-key", {
      auth: { persistSession: false },
      global: { fetch: async (input) => respond(new URL(String(input))) },
    });
    vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
      supabase,
      tenantId: TENANT,
      tenantRole: "engineer",
      userId: AUTHOR,
      isTenantAdmin: false,
      membership: { id: AUTHOR, tenant_id: TENANT, user_id: AUTHOR, role: "engineer", is_default: true, created_at: CREATED_AT, updated_at: CREATED_AT },
    });
  }

  function batch(n: number, kind = "workbook_articles") {
    return {
      id: batchId(n), kind, source_name: "classeur-exemple.xlsx", created_at: CREATED_AT,
      undo_started_at: null, undone_at: null, created_by: AUTHOR,
    };
  }

  function counts(id: string, total: number, open: number) {
    return { id, total: [{ count: total }], open: [{ count: open }] };
  }

  it("pages through equal timestamps with tenant scope, visibility filtering and exact counts", async () => {
    const batches = Array.from({ length: 11 }, (_, i) => batch(11 - i));
    const listRequests: URLSearchParams[] = [];
    const countRequests: URLSearchParams[] = [];
    signIn(({ pathname, searchParams }) => {
      if (!pathname.endsWith("/catalogue_import_batches")) return new Response(null, { status: 400 });
      if (searchParams.has("id")) {
        countRequests.push(searchParams);
        const page = listRequests.length === 1 ? batches.slice(0, 10) : batches.slice(10);
        return Response.json(page.map(({ id }, index) => counts(id, index + 3, 2)).reverse());
      }
      listRequests.push(searchParams);
      return Response.json(listRequests.length === 1 ? batches : batches.slice(10));
    });

    const first = await GET(new Request(ENDPOINT));
    expect(first.status).toBe(200);
    const { data: firstPage } = await first.json();
    expect(firstPage.items.map(({ id }: { id: string }) => id)).toEqual(batches.slice(0, 10).map(({ id }) => id));
    expect(firstPage.items[0]).toMatchObject({ total: 3, open: 2, can_undo: true });
    expect(firstPage.next_cursor).toBe(`${CREATED_AT},${batchId(2)}`);
    expect(firstPage.items[9]).toMatchObject({ total: 12, open: 2 });
    expect(countRequests).toHaveLength(1);
    expect(countRequests[0].get("id")).toBe(`in.(${batches.slice(0, 10).map(({ id }) => id).join(",")})`);

    const second = await GET(new Request(`${ENDPOINT}?${new URLSearchParams({ cursor: firstPage.next_cursor })}`));
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ data: { items: [{ id: batchId(1), total: 3, open: 2, can_undo: true }], next_cursor: null } });
    expect(countRequests).toHaveLength(2);
    expect(countRequests[1].get("id")).toBe(`in.(${batchId(1)})`);
    for (const params of countRequests) {
      expect(params.get("select")).toBe("id,total:products!products_import_batch_fkey(count),open:products!products_import_batch_fkey(count)");
      expect(params.get("open.catalogue_status")).toBe("eq.draft");
    }
    for (const params of [...listRequests, ...countRequests]) {
      expect(params.get("tenant_id")).toBe(`eq.${TENANT}`);
    }
    for (const params of listRequests) {
      expect(params.get("order")).toBe("created_at.desc,id.desc");
      expect(params.get("limit")).toBe("11");
      expect(params.get("select")).toContain("products!products_import_batch_fkey()");
      expect(params.getAll("or")[0]).toBe("(kind.neq.workbook_articles,undo_started_at.not.is.null,undone_at.not.is.null,products.not.is.null)");
      expect(params.getAll("or")[1]).toBe("(kind.neq.product_price_template,template_counts.not.is.null)");
      expect(params.getAll("or")[2]).toBe("(kind.neq.mergeone_workbook,template_counts.not.is.null)");
    }
    expect(listRequests[1].getAll("or")[3]).toBe(
      `(created_at.lt.${CREATED_AT},and(created_at.eq.${CREATED_AT},id.lt.${batchId(2)}))`,
    );
  });

  it("counts supplier references separately and keeps an empty undo resumable until it finishes", async () => {
    const started = "2026-11-25T11:00:00.000Z";
    const requests: URLSearchParams[] = [];
    signIn(({ searchParams }) => {
      if (!searchParams.has("id")) return Response.json([
        { ...batch(3), undo_started_at: started },
        batch(2, "workbook_supplier_references"),
        { ...batch(1), undo_started_at: started, undone_at: started },
      ]);
      requests.push(searchParams);
      return Response.json(searchParams.has("open.reference_needs_review")
        ? [counts(batchId(2), 8, 3)]
        : [counts(batchId(1), 0, 0), counts(batchId(3), 0, 0)]);
    });

    const response = await GET(new Request(ENDPOINT));
    expect(response.status).toBe(200);
    expect((await response.json()).data.items).toMatchObject([
      { id: batchId(3), undo_started_at: started, undone_at: null, total: 0, open: 0, can_undo: true },
      { id: batchId(2), total: 8, open: 3, can_undo: true },
      { id: batchId(1), undo_started_at: started, undone_at: started, total: 0, open: 0, can_undo: false },
    ]);
    expect(requests).toHaveLength(2);
    const refs = requests.find(params => params.has("open.reference_needs_review"))!;
    expect(refs.get("tenant_id")).toBe(`eq.${TENANT}`);
    expect(refs.get("select")).toBe("id,total:supplier_catalog_items!supplier_catalog_items_import_batch_fkey(count),open:supplier_catalog_items!supplier_catalog_items_import_batch_fkey(count)");
    expect(refs.get("open.reference_needs_review")).toBe("eq.true");
    expect(refs.get("id")).toBe(`in.(${batchId(2)})`);
    expect(requests.find(params => params !== refs)!.get("id")).toBe(`in.(${batchId(3)},${batchId(1)})`);
  });

  it.each([
    { reason: "a missing batch", data: [] },
    { reason: "a missing count", data: [{ ...counts(batchId(1), 2, 1), open: [] }] },
    { reason: "more open than total", data: [counts(batchId(1), 0, 1)] },
    { reason: "a repeated batch", data: [counts(batchId(1), 2, 1), counts(batchId(1), 2, 1)] },
  ])("rejects $reason instead of displaying false counts", async ({ data }) => {
    signIn(({ searchParams }) => Response.json(searchParams.has("id") ? data : [batch(1)]));
    expect((await GET(new Request(ENDPOINT))).status).toBe(500);
  });
});
