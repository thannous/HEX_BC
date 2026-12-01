import { cleanup,fireEvent,render,screen,waitFor } from "@testing-library/react";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

const { mutateMock, globalMutateMock, swrMock } = vi.hoisted(() => ({
  mutateMock: vi.fn(),
  globalMutateMock: vi.fn(),
  swrMock: vi.fn(),
}));

vi.mock("swr", () => ({ default: swrMock, useSWRConfig: () => ({ mutate: globalMutateMock }) }));

import { FeatureFlagsAdminClient } from "@/app/dashboard/admin/flags/FeatureFlagsAdminClient";

const FLAGS = [
  {
    tenant_id: "tenant-1",
    flag_key: "ESTIMATE_GATING_BLOCKING_FLAGS",
    enabled: true,
    value: "missing_price",
  },
  {
    tenant_id: "tenant-1",
    flag_key: "STALE_PRICE_DAYS",
    enabled: false,
    value: "90",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mutateMock.mockResolvedValue(undefined);
  swrMock.mockReturnValue({
    data: { tenant_id: "tenant-1", flags: FLAGS },
    error: null,
    isLoading: false,
    isValidating: false,
    mutate: mutateMock,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FeatureFlagsAdminClient", () => {

  it("does not save a value draft when toggling a functionality", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({
        ok: true,
        data: {
          flag: { ...FLAGS[0], enabled: false },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<FeatureFlagsAdminClient tenantId="tenant-1" />);

    const valueInputs = screen.getAllByRole("textbox", {
      name: "Valeur de ESTIMATE_GATING_BLOCKING_FLAGS",
    });
    fireEvent.change(valueInputs[0], { target: { value: "missing_quantity" } });
    expect(screen.getByText(/1 modification non enregistrée/)).toBeInTheDocument();

    fireEvent.click(
      screen.getAllByRole("button", {
        name: "Désactiver ESTIMATE_GATING_BLOCKING_FLAGS",
      })[0]
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const request = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(request.body as string)).toEqual({
      tenant_id: "tenant-1",
      flag_key: "ESTIMATE_GATING_BLOCKING_FLAGS",
      enabled: false,
    });
    expect(valueInputs[0]).toHaveValue("missing_quantity");
    // The screens of this tab, which read the active flags at most every 5 minutes, read them again at once.
    await waitFor(() => expect(globalMutateMock).toHaveBeenCalledWith(["/api/feature-flags", "tenant-1"]));
  });
});
