import { afterEach, expect, it, vi } from "vitest";

const { context } = vi.hoisted(() => ({ context: { tenantRole: "admin", count: 7 as number | null, error: null as unknown, filters: [] as unknown[] } }));
vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedTenantContext: async () => ({
    tenantId: "9a500000-0000-4000-8000-000000000001", tenantRole: context.tenantRole,
    supabase: { from: (table: string) => ({ select: (columns: string, options: unknown) => ({ eq: (column: string, value: string) => ({
      in: async (field: string, values: string[]) => {
        context.filters.push([table, columns, options, column, value, field, values]);
        return { count: context.count, error: context.error };
      } }) }) }) },
  }),
}));

import { countAssembliesAwaitingReview } from "@/lib/estimates/assembly-review-server";

afterEach(() => {
  Object.assign(context, { tenantRole: "admin", count: 7, error: null, filters: [] });
  vi.restoreAllMocks();
});

it.each(["admin", "engineer"])("counts the active company's drafts and ouvrages under review for an %s", async (role) => {
  context.tenantRole = role;
  expect(await countAssembliesAwaitingReview()).toBe(7);
  expect(context.filters).toEqual([["estimate_assemblies", "id", { count: "exact", head: true },
    "tenant_id", "9a500000-0000-4000-8000-000000000001", "review_state", ["draft", "review"]]]);
});

it.each(["director", "viewer"])("tells a %s nothing, without reading", async (role) => {
  context.tenantRole = role;
  expect(await countAssembliesAwaitingReview()).toBe(0);
  expect(context.filters).toEqual([]);
});

it("shows no notice when the count fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  Object.assign(context, { count: null, error: { code: "57014" } });
  expect(await countAssembliesAwaitingReview()).toBe(0);
});
