import { createClient, type User } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/catalogue/route";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Database } from "@/types/database";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

/**
 * The catalogue page filtered on one import (« voir ces articles », « compléter les M sans prix » of the banner):
 * the import is handed to public.catalogue_products_page, which keeps the active company's articles of that import;
 * an identifier that is not a UUID is refused before any read.
 */

const BASE = "http://localhost:54321";
const USER = "11111111-1111-4111-8111-111111111111";
const ACTIVE = "22222222-2222-4222-8222-222222222222";
const BATCH = "b0000000-0000-4000-8000-000000000009";

function installClient() {
  const rpcBodies: Array<{ name: string; body: Record<string, unknown> }> = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === "/rest/v1/tenant_memberships") return Response.json([{ tenant_id: ACTIVE, role: "engineer" }]);
    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const name = url.pathname.slice("/rest/v1/rpc/".length);
      rpcBodies.push({ name, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      return Response.json(name === "catalogue_products_summary" ? [{ active: 0, covered: 0, without_supplier_price: 0, stale: 0 }] : []);
    }
    return Response.json([]);
  });
  const client = createClient<Database>(BASE, "fixture-key", { auth: { persistSession: false }, global: { fetch } });
  vi.spyOn(client.auth, "getUser").mockResolvedValue({ data: { user: { id: USER } as User }, error: null });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(client);
  return { rpcBodies, fetch };
}

describe("GET /api/catalogue?view=page&import_batch=…", () => {
  it("hands the import and the price state to the catalogue page", async () => {
    const { rpcBodies } = installClient();

    const response = await GET(new Request(`${BASE}/api/catalogue?view=page&import_batch=${BATCH}&price_status=none`));

    expect(response.status).toBe(200);
    expect(rpcBodies.find(({ name }) => name === "catalogue_products_page")?.body).toMatchObject({
      p_import_batch_id: BATCH, p_price_statuses: ["none"],
    });
  });

  it("keeps the whole catalogue without an import", async () => {
    const { rpcBodies } = installClient();

    await GET(new Request(`${BASE}/api/catalogue?view=page`));

    expect(rpcBodies.find(({ name }) => name === "catalogue_products_page")?.body).not.toHaveProperty("p_import_batch_id");
  });

  it("refuses an import that is not an identifier before reading anything", async () => {
    const { fetch } = installClient();

    const response = await GET(new Request(`${BASE}/api/catalogue?view=page&import_batch=lot-12`));

    expect(response.status).toBe(400);
    expect(fetch.mock.calls.some(([input]) => String(input).includes("/rpc/"))).toBe(false);
  });
});
