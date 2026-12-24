import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it, expect, vi } from "vitest";
import { AnomalyHistoryClient } from "@/app/dashboard/admin/anomaly-history/AnomalyHistoryClient";
import AdminRulesPage from "@/app/dashboard/admin/rules/page";

vi.mock("swr", () => ({ default: () => ({ isLoading: true }) }));
vi.mock("@/lib/auth/server", () => ({ getUserContext: async () => ({ tenantId: "demo", profile: { tenant_role: "admin" } }) }));
vi.mock("@/lib/estimates/rules-admin-server", () => ({ listEstimateRulesForCurrentTenant: async () => ({ rules: [] }) }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({}) }));

it("offers nature and imposed price flags in the anomaly filter", async () => {
  const user = userEvent.setup();
  render(<AnomalyHistoryClient tenantId="demo" />);
  await user.click(screen.getByRole("button", { name: "Filtrer par Types d’anomalies" }));
  for (const label of ["Nature de ligne incohérente", "PU imposé sous le PU calculé", "PU imposé sous le déboursé"]) {
    expect(screen.getByText(label)).toBeVisible();
  }
});

it("names the scope that matches the project id in new rules", async () => {
  const user = userEvent.setup();
  render(await AdminRulesPage());
  await user.click(screen.getByRole("button", { name: "Nouvelle règle" }));
  const scope = screen.getByRole("combobox", { name: "Portée" });
  expect(within(scope).getByRole("option", { name: "Affaire" })).toHaveValue("client");
});
