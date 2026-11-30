import { act,renderHook,waitFor } from "@testing-library/react";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

const fetchApiMock = vi.hoisted(() => vi.fn());
const supabaseFromMock = vi.hoisted(() => vi.fn<(table: string) => unknown>());
const ACTIVE_TENANT_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_TENANT_ID = "55555555-5555-4555-8555-555555555555";
const context = vi.hoisted(() => ({ tenantId: null as string | null }));

vi.mock("@/components/catalogue/api", () => ({ fetchApi: fetchApiMock }));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({ from: supabaseFromMock }),
}));
vi.mock("@/lib/auth/user-context", () => ({
  useUserContext: () => ({ tenantId: context.tenantId }),
}));

import { usePriceLookups } from "@/components/catalogue/prices-manager/usePriceLookups";

type LookupPage = { data: unknown[] | null; error: { message: string } | null };

describe("usePriceLookups import lookups", () => {
  // One resolver per `from(table)` call, that is per lookup page, settled by the test.
  let pages: Record<string, Array<(page: LookupPage) => void>>;
  const rows = (data: unknown[]): LookupPage => ({ data, error: null });

  beforeEach(() => {
    context.tenantId = ACTIVE_TENANT_ID;
    pages = { suppliers: [], products: [] };
    supabaseFromMock.mockImplementation((table: string) => {
      const page = new Promise<LookupPage>((resolve) => pages[table].push(resolve));
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        range: () => query,
        abortSignal: () => query,
        then: (onFulfilled: (value: LookupPage) => unknown, onRejected?: (reason: unknown) => unknown) =>
          page.then(onFulfilled, onRejected),
      };
      return query;
    });
  });

  afterEach(() => {
    supabaseFromMock.mockReset();
  });

  it("lets only the latest import lookup load settle the status and the lookups", async () => {
    const { result } = renderHook(() => usePriceLookups({ formOpen: false, importOpen: true }));
    await waitFor(() => expect(pages.suppliers).toHaveLength(1));
    let latest!: Promise<unknown>;
    act(() => {
      latest = result.current.reloadLookups();
    });
    expect(pages.suppliers).toHaveLength(2);

    // The superseded load settles first while the latest one is still reading.
    await act(async () => {
      pages.suppliers[0](rows([{ id: "supplier-a", name: "Supplier A" }]));
      pages.products[0](rows([]));
    });
    expect(result.current.importLookupsStatus).toBe("loading");
    expect(result.current.lookups.suppliers).toEqual([]);

    await act(async () => {
      pages.suppliers[1](rows([{ id: "supplier-b", name: "Supplier B" }]));
      pages.products[1](rows([]));
      await latest;
    });
    expect(result.current.importLookupsStatus).toBe("ready");
    expect(result.current.lookups.suppliers).toEqual([{ id: "supplier-b", name: "Supplier B" }]);

    // A superseded load that fails after the latest one succeeded leaves the lookups ready.
    let superseded!: Promise<unknown>;
    act(() => {
      superseded = result.current.reloadLookups();
      latest = result.current.reloadLookups();
    });
    await act(async () => {
      pages.suppliers[3](rows([{ id: "supplier-d", name: "Supplier D" }]));
      pages.products[3](rows([]));
      await latest;
    });
    await act(async () => {
      pages.suppliers[2]({ data: null, error: { message: "Stale lookup failure" } });
      pages.products[2](rows([]));
      await expect(superseded).rejects.toThrow("Stale lookup failure");
    });
    expect(result.current.importLookupsStatus).toBe("ready");
    expect(result.current.lookups.suppliers).toEqual([{ id: "supplier-d", name: "Supplier D" }]);
  });
});

/**
 * #620: row policies show a member of several companies the suppliers and articles of each. Failure mode: the price
 * import matches a name to another company's supplier or article, or finds it ambiguous because of a homonym there.
 */
describe("usePriceLookups import lookups for a member of two companies", () => {
  const stored: Record<string, Array<Record<string, unknown>>> = {
    suppliers: [
      { tenant_id: OTHER_TENANT_ID, id: "a0a0a0a0-a0a0-4a0a-8a0a-a0a0a0a0a0a0", name: "Comptoir Bêta" },
      { tenant_id: ACTIVE_TENANT_ID, id: "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2", name: "Comptoir Bêta" },
    ],
    products: [
      { tenant_id: OTHER_TENANT_ID, id: "b0b0b0b0-b0b0-4b0b-8b0b-b0b0b0b0b0b0", designation: "Coude 90°", reference: "CO-90" },
      { tenant_id: ACTIVE_TENANT_ID, id: "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1", designation: "Coude 90°", reference: "CO-90" },
    ],
  };
  const filters: Record<string, Array<[string, unknown]>> = {};

  beforeEach(() => {
    for (const table of Object.keys(filters)) delete filters[table];
    supabaseFromMock.mockImplementation((table: string) => {
      const sent: Array<[string, unknown]> = [];
      filters[table] = sent;
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          sent.push([column, value]);
          return query;
        },
        order: () => query,
        range: () => query,
        abortSignal: () => query,
        then: (onFulfilled: (value: LookupPage) => unknown) => Promise.resolve({
          data: stored[table]
            .filter((row) => sent.every(([column, value]) => row[column] === value))
            .map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => column !== "tenant_id"))),
          error: null,
        }).then(onFulfilled),
      };
      return query;
    });
  });

  afterEach(() => {
    supabaseFromMock.mockReset();
  });

  it("reads the suppliers and articles of the active company only", async () => {
    context.tenantId = ACTIVE_TENANT_ID;
    const { result } = renderHook(() => usePriceLookups({ formOpen: false, importOpen: true }));

    await waitFor(() => expect(result.current.importLookupsStatus).toBe("ready"));
    expect(result.current.lookups).toEqual({
      suppliers: [{ id: "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2", name: "Comptoir Bêta" }],
      products: [{ id: "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1", designation: "Coude 90°", reference: "CO-90" }],
    });
    expect(filters).toEqual({ suppliers: [["tenant_id", ACTIVE_TENANT_ID]], products: [["tenant_id", ACTIVE_TENANT_ID]] });
  });

  it("reads nothing and reports an error while the member has no active company", async () => {
    context.tenantId = null;
    const { result } = renderHook(() => usePriceLookups({ formOpen: false, importOpen: true }));

    await waitFor(() => expect(result.current.importLookupsStatus).toBe("error"));
    expect(result.current.lookups).toEqual({ suppliers: [], products: [] });
    expect(supabaseFromMock).not.toHaveBeenCalled();
  });
});
