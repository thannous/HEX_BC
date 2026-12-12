import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it, expect, vi } from "vitest";
import PlanningPage from "@/app/dashboard/planning/page";
const context = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/server", () => ({ getUserContext: context }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
}));
vi.mock("@/components/navigation/NavigationFeedback", () => ({ NavigationLink: "a" }));

it.each(["engineer", "viewer", "director", null])(
  "rejects direct requests from %s even with a legacy admin profile",
  async (tenant_role) => {
    context.mockResolvedValue({ tenantId: "test", profile: { tenant_role, role: "admin" } });
    await expect(PlanningPage()).rejects.toThrow("not found");
  },
);
it("requires an active tenant", async () => {
  context.mockResolvedValue({ tenantId: null, profile: { tenant_role: "admin" } });
  await expect(PlanningPage()).rejects.toThrow("not found");
});
it("offers an admin a simulated review and rejects multiple allocations in a single duration field", async () => {
  context.mockResolvedValue({ tenantId: "test", profile: { tenant_role: "admin" } });
  const user = userEvent.setup();
  render(await PlanningPage());
  expect(screen.getByText(/Données fictives/)).toBeVisible();
  await user.click(screen.getByRole("tab", { name: /Contrôle/ }));
  await user.click(screen.getByRole("button", { name: "Compléter" }));
  const field = screen.getByLabelText("Heures 1");
  await user.clear(field);
  await user.type(field, "4R 3");
  expect(screen.getByRole("alert")).toHaveTextContent("durée numérique");
  expect(screen.getByRole("button", { name: "Transmettre au contrôle" })).toBeDisabled();
});
