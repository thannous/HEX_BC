import { beforeEach, describe, expect, it, vi } from "vitest";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { orderDirectoryScope } from "@/lib/purchase-orders/directory-scope";
import { listOrdersPage } from "@/lib/purchase-orders/list";
import OrdersPage from "./page";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedTenantContext: vi.fn() }));
vi.mock("@/lib/purchase-orders/list", () => ({ listOrdersPage: vi.fn() }));
vi.mock("./OrdersPageClient", () => ({ default: () => null }));

describe("orders page bootstrap", () => {
  const context = { userId: "member", tenantId: "company", supabase: { rpc: vi.fn().mockResolvedValue({ data: false }) } } as unknown as Awaited<ReturnType<typeof getAuthenticatedTenantContext>>;
  beforeEach(() => {
    vi.mocked(listOrdersPage).mockReset();
    vi.mocked(getAuthenticatedTenantContext).mockReset().mockResolvedValue(context);
  });

  it("uses the authenticated first-page reader and isolates subsequent server snapshots", async () => {
    const response = { items: [], pagination: { page: 1, size: 50, totalItems: 0, totalPages: 1 } };
    vi.mocked(listOrdersPage).mockResolvedValue(response);
    const first = await OrdersPage();
    const second = await OrdersPage();

    expect(listOrdersPage).toHaveBeenCalledTimes(2);
    expect(listOrdersPage).toHaveBeenCalledWith(expect.objectContaining({
      view: "page", page: 1, size: 50, sort: "created_at", direction: "desc", q: "",
    }), context);
    expect(first.props.initialPage).toBe(response);
    expect(first.key).toBe(second.key);
    expect(first.props.directoryScope).toBe(orderDirectoryScope(context));
    expect(first.props.directoryScope).toBe(second.props.directoryScope);
    for (const change of [{ userId: "another" }, { tenantId: "another" }]) {
      vi.mocked(getAuthenticatedTenantContext).mockResolvedValueOnce({ ...context, ...change });
      const next = await OrdersPage();
      expect(next.key).not.toBe(first.key);
      expect(next.props.directoryScope).not.toBe(first.props.directoryScope);
    }
    expect(first.props.readId).not.toBe(second.props.readId);
  });

  it("does not read orders without a verified user and active company", async () => {
    vi.mocked(getAuthenticatedTenantContext).mockRejectedValue(new Error("unavailable"));
    const first = await OrdersPage();
    const next = await OrdersPage();
    expect(first.props.initialPage).toBeNull();
    expect(first.props.directoryScope).toBeUndefined();
    expect(first.key).not.toBe(next.key);
    expect(listOrdersPage).not.toHaveBeenCalled();
  });

  it("keeps the existing client read and error recovery available when the server read fails", async () => {
    vi.mocked(listOrdersPage).mockRejectedValue(new Error("temporarily unavailable"));
    expect((await OrdersPage()).props.initialPage).toBeNull();
  });
});
