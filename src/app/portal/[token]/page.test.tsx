import { describe, expect, it, vi } from "vitest";

const {
  fromMock,
  redirectMock,
  tokenEqMock,
  tokenSelectMock,
  tokenSingleMock,
  tokenUpdateEqMock,
} = vi.hoisted(
  () => ({
    fromMock: vi.fn(),
    redirectMock: vi.fn((location: string) => {
      throw new Error(`redirect:${location}`);
    }),
    tokenEqMock: vi.fn(),
    tokenSelectMock: vi.fn(),
    tokenSingleMock: vi.fn(),
    tokenUpdateEqMock: vi.fn().mockResolvedValue({ error: null }),
  })
);

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("not-found");
  }),
  redirect: redirectMock,
}));

vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => ({
    from: fromMock.mockImplementation((table: string) => {
      if (table !== "portal_tokens") {
        throw new Error(`Unexpected table read after expired token: ${table}`);
      }

      return {
        select: vi.fn((columns: string) => {
          tokenSelectMock(columns);
          const builder = {
            eq: tokenEqMock,
            in: vi.fn((column: string, engines: number[]) => {
              expect([column, engines]).toEqual(["estimate_versions.calc_engine_version", [1, 3]]);
              return builder;
            }),
            single: tokenSingleMock,
          };
          tokenEqMock.mockReturnValue(builder);
          return builder;
        }),
        update: vi.fn(() => ({
          eq: tokenUpdateEqMock,
        })),
      };
    }),
  }),
}));

import { lookupPortalCapability } from "@/lib/estimates/portal-offer";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import PortalPage from "./page";

describe("portal capability read boundary", () => {
  it.each([["hydro-express", true], ["another-company", false], [null, false]] as const)(
    "chooses the presentation only from the tenant of the token (%s)", async (slug, expected) => {
      tokenSingleMock.mockResolvedValueOnce({
        data: { status: "pending", expires_at: "2099-01-01", capability_contract_version: 2,
          tenants: slug ? { slug, is_active: true } : null },
        error: null,
      });
      const capability = await lookupPortalCapability({ supabase: createServiceRoleClient(), token: "fixture" });
      expect(capability?.templateA).toBe(expected);
      expect(capability).not.toHaveProperty("tenants");
    }
  );

  it("hides a token owned by an inactive tenant before estimate reads", async () => {
    vi.clearAllMocks();
    tokenSingleMock.mockResolvedValueOnce({
      data: null,
      error: { code: "PGRST116" },
    });

    await expect(
      PortalPage({
        params: Promise.resolve({
          token: "44444444-4444-4444-8444-444444444444",
        }),
      })
    ).rejects.toThrow("not-found");

    expect(tokenSelectMock).toHaveBeenCalledWith(
      expect.stringContaining("tenants!inner(is_active,slug)")
    );
    expect(tokenEqMock).toHaveBeenCalledWith("tenants.is_active", true);
    expect(fromMock).toHaveBeenCalledOnce();
  });

  it.each(["accepted", "rejected"] as const)(
    "redirects an expired %s capability before loading estimate data",
    async (status) => {
      vi.clearAllMocks();
      tokenUpdateEqMock.mockResolvedValue({ error: null });
      tokenSingleMock.mockResolvedValueOnce({
        data: {
          id: "11111111-1111-4111-8111-111111111111",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          version_id: "33333333-3333-4333-8333-333333333333",
          status,
          expires_at: "2020-01-01T00:00:00.000Z",
          email: "client@example.com",
          capability_contract_version: 1,
          estimate_email_dispatch_id: null,
        },
        error: null,
      });

      await expect(
        PortalPage({
          params: Promise.resolve({
            token: "44444444-4444-4444-8444-444444444444",
          }),
        })
      ).rejects.toThrow(
        "redirect:/portal/44444444-4444-4444-8444-444444444444/expired"
      );

      expect(tokenUpdateEqMock).not.toHaveBeenCalled();
      expect(fromMock).toHaveBeenCalledOnce();
      expect(fromMock).toHaveBeenNthCalledWith(1, "portal_tokens");
      expect(redirectMock).toHaveBeenCalledOnce();
    }
  );

  it("redirects a sibling-invalidated token with a future date before estimate reads", async () => {
    vi.clearAllMocks();
    tokenSingleMock.mockResolvedValueOnce({
      data: {
        id: "11111111-1111-4111-8111-111111111111",
        tenant_id: "22222222-2222-4222-8222-222222222222",
        version_id: "33333333-3333-4333-8333-333333333333",
        status: "expired",
        expires_at: "2099-01-01T00:00:00.000Z",
        email: "client@example.com",
        capability_contract_version: 1,
        estimate_email_dispatch_id: null,
      },
      error: null,
    });

    await expect(
      PortalPage({
        params: Promise.resolve({
          token: "44444444-4444-4444-8444-444444444444",
        }),
      })
    ).rejects.toThrow(
      "redirect:/portal/44444444-4444-4444-8444-444444444444/expired"
    );

    expect(fromMock).toHaveBeenCalledOnce();
    expect(fromMock).toHaveBeenCalledWith("portal_tokens");
    expect(tokenUpdateEqMock).not.toHaveBeenCalled();
    expect(redirectMock).toHaveBeenCalledOnce();
  });
});
