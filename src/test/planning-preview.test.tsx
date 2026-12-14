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
it("explains overlaps and unassigned hours, and refuses a plan while it still overlaps", async () => {
  context.mockResolvedValue({ tenantId: "test", profile: { tenant_role: "admin" } });
  const user = userEvent.setup();
  render(await PlanningPage());
  await user.click(screen.getByRole("button", { name: "7 h non affectées" }));
  const overlap = "Clinique du Parc et La Verrière se chevauchent de 11 h à 12 h (1 h).";
  expect(screen.getByText(overlap)).toBeVisible();
  expect(screen.getByText("Aucun créneau prévu de 15 h à 16 h (1 h).")).toBeVisible();
  expect(screen.getByText("Intervention annulée, 7 h hors bon de régie.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Corriger le planning · Robin Faure · Mar. 8" }));
  expect(screen.getByRole("alert")).toHaveTextContent(overlap);
  expect(screen.getByRole("button", { name: "Modifier le planning" })).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("Début 2"), "10 h");
  expect(screen.getByRole("alert")).toHaveTextContent("de 10 h à 12 h (2 h)");
  await user.selectOptions(screen.getByLabelText("Début 2"), "13 h");
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Modifier le planning" }));
  expect(screen.queryByText(overlap)).toBeNull();
  expect(screen.queryByText("Aucun créneau prévu de 15 h à 16 h (1 h).")).toBeNull();
  expect(screen.getByText("École des Pins et l’absence se chevauchent de 13 h à 16 h (3 h).")).toBeVisible();
});

it("keeps the start chosen for a slot when its duration is retyped in the grid", async () => {
  context.mockResolvedValue({ tenantId: "test", profile: { tenant_role: "admin" } });
  const user = userEvent.setup();
  render(await PlanningPage());
  await user.click(screen.getByRole("button", { name: "Prévu" }));
  await user.click(screen.getByRole("button", { name: "Personnes" }));
  const cell = () => screen.getByLabelText("Robin Faure · Mar. 8");
  await user.clear(cell());
  await user.type(cell(), "4C 2V{Enter}");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Robin Faure · Mar. 8 · Clinique du Parc et La Verrière se chevauchent de 11 h à 12 h (1 h).",
  );
  expect(cell()).toHaveValue("4C 3V");
  await user.clear(cell());
  await user.type(cell(), "2C 3V{Enter}");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(cell()).toHaveValue("2C 3V");
  expect(
    screen.getByRole("button", {
      name: "Robin Faure · Mar. 8 · 2C 3V · Aucun créneau prévu de 10 h à 11 h (1 h). · Aucun créneau prévu de 15 h à 16 h (1 h).",
    }),
  ).toBeVisible();
});
