import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { TenantMembershipManager } from "@/components/tenants/TenantMembershipManager";
import { MembershipsManager } from "./MembershipsManager";

const user = { profile: { tenant_role: "admin" }, tenantId: "demo" };
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => user }));
vi.mock("@/components/feedback/confirm-provider", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({}) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  user.profile.tenant_role = "admin";
});

it.each([MembershipsManager, TenantMembershipManager])("shows a member’s role once in the named selector (%s)", async (Manager) => {
  vi.stubGlobal("fetch", async () => Response.json({
    tenant: { name: "Atelier fictif" }, current_user_id: "admin", candidates: [],
    memberships: [{ id: "m", user_id: "other", user_full_name: "Camille", role: "engineer", created_at: "2026-03-15" }],
  }));
  render(<Manager />);
  const table = within(await screen.findByRole("table"));
  const role = table.getByRole("combobox", { name: "Rôle de Camille" });
  expect(role).toHaveDisplayValue("Ingénieur");
  expect(role).toBeEnabled();
  expect(table.getByText("Ingénieur").tagName).toBe("OPTION");
  expect(screen.getByText("Atelier fictif")).toBeVisible();
});

it.each([MembershipsManager, TenantMembershipManager])("keeps a single access warning without loading any members (%s)", (Manager) => {
  user.profile.tenant_role = "viewer";
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  render(<Manager />);
  expect(screen.getByText(/administrateur/)).toHaveTextContent("Vous n’avez pas les droits administrateur");
  expect(screen.queryByRole("table")).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});
