import { Children, isValidElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import ProcurementResetPage from "./page";

const { rpc, redirect } = vi.hoisted(() => ({
  rpc: vi.fn(),
  redirect: vi.fn((url: string) => { throw new Error("NEXT_REDIRECT " + url); }),
}));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ getUserContext: async () => ({ tenantId: "demo", profile: { tenant_role: "admin" } }) }));
vi.mock("@/lib/procurement/storage-cleanup-outbox", () => ({
  drainProcurementStorageCleanupOutbox: async () => ({ removed: 1, failed: 0, skipped: false }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    rpc,
    from: () => ({
      select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return this; },
      data: [], count: 2, error: null,
    }),
  }),
}));

type Action = (form: FormData) => Promise<void>;
function formAction(tree: ReactNode): Action | undefined {
  for (const node of Children.toArray(tree)) {
    if (!isValidElement<{ action?: Action; children?: ReactNode }>(node)) continue;
    if (node.type === "form") return node.props.action;
    const action = formAction(node.props.children);
    if (action) return action;
  }
}

it.each([false, true])("redirects once with the actual reset outcome (failure: %s)", async failed => {
  redirect.mockClear();
  rpc.mockReset().mockResolvedValue({ error: failed ? {} : null, data: {
    orders_deleted: 2, suppliers_deleted: 3, supplier_prices_deleted: 4, supplier_catalog_items_deleted: 0, storage_cleanup_queued: 1,
  } });
  const submit = formAction(await ProcurementResetPage({ searchParams: Promise.resolve({}) }))!;
  const form = new FormData();
  form.set("confirmation", "SUPPRIMER");
  await expect(submit(form)).rejects.toThrow("NEXT_REDIRECT");
  expect(rpc).toHaveBeenCalledExactlyOnceWith("reset_tenant_procurement_data", { p_tenant_id: "demo" });
  expect(redirect).toHaveBeenCalledOnce();
  const params = new URL(redirect.mock.calls[0]![0], "http://localhost").searchParams;
  expect(params.has("error")).toBe(failed);
  expect(params.get("done")).toBe(failed ? null : "1");
  if (!failed) expect(params.get("orders")).toBe("2");
});
