import { expect, it, vi } from "vitest";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { getFreshAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { readPersonalItemTemplate, savePersonalItemTemplate } from "./personal-item-template-server";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/tenant-context", () => ({ getFreshAuthenticatedTenantContext: vi.fn() }));
vi.mock("./feature-flags", () => ({ assertTakeoffEnabled: vi.fn() }));

const intent = "a61f33d4-fa79-4d7b-b6aa-08cf66f63162";
const definition = { contract: 1, title: "Postes d’essai", families: [{ id: "sol", title: "Sol",
  lines: [{ id: "chape", label: "Chape", expectedUnit: "m²", measurementBasis: null, qualifiers: {}, synonyms: [] }] }] };
const unicodeDefinition = {
  ...definition,
  title: "😀".repeat(120),
  families: [{ ...definition.families[0], lines: [{ ...definition.families[0].lines[0], label: "😀".repeat(300) }] }],
};

function withReceipt(result: { data?: boolean; error: { code: string; message: string } | null }) {
  const rpc = vi.fn().mockResolvedValue(result);
  vi.mocked(getFreshAuthenticatedTenantContext).mockResolvedValue({
    supabase: { rpc }, tenantId: "company", userId: "member",
  } as unknown as AuthenticatedTenantContext);
  return rpc;
}

it("sends the original creation intent through the authenticated RPC and accepts an already recorded gesture", async () => {
  const rpc = withReceipt({ data: false, error: null });
  await savePersonalItemTemplate("company", null, definition, intent);
  expect(rpc).toHaveBeenCalledWith("create_takeoff_personal_item_template", {
    p_tenant_id: "company", p_creation_intent: intent, p_definition: definition,
  });
});

it("reports a conflict when the creation intent was already used for a different definition", async () => {
  withReceipt({ error: { code: "23505", message: "TAKEOFF_PERSONAL_ITEM_TEMPLATE_CREATION_CONFLICT" } });
  await expect(savePersonalItemTemplate("company", null, definition, intent)).rejects.toMatchObject({
    status: 409, message: expect.stringContaining("autre contenu"),
  });
});

it("reads personal template text persisted within the PostgreSQL character limits", async () => {
  const filters: Record<string, string> = {};
  const query = {
    eq(field: string, value: string) {
      filters[field] = value;
      return query;
    },
    async maybeSingle() {
      expect(filters).toEqual({ tenant_id: "company", owner_id: "member", id: intent });
      return { data: { id: intent, revision: 1, definition: unicodeDefinition }, error: null };
    },
  };
  const supabase = {
    from(table: string) {
      expect(table).toBe("takeoff_personal_item_templates");
      return {
        select(fields: string) {
          expect(fields).toBe("id, revision, definition");
          return query;
        },
      };
    },
  } as unknown as AuthenticatedTenantContext["supabase"];

  await expect(readPersonalItemTemplate({ supabase, tenantId: "company", userId: "member" }, intent))
    .resolves.toEqual({ id: intent, revision: 1, definition: unicodeDefinition });
});
