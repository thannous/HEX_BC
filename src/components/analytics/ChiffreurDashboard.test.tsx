import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { AnalyticsPayload } from "@/lib/analytics/server";
import { ChiffreurDashboard } from "./ChiffreurDashboard";

const replace = vi.fn();
const ownerUserId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  usePathname: () => "/dashboard/analytics",
  useSearchParams: () => new URLSearchParams({ owner: ownerUserId.toUpperCase() }),
}));

afterEach(cleanup);
const data: AnalyticsPayload = {
  generatedAt: "2026-12-01T10:00:00Z",
  scope: { isAdmin: true, mode: "owner", ownerUserId, viewerRole: "admin" },
  owners: [{ ownerUserId, ownerName: "Camille", ownerRole: "engineer", activeAffairesCount: 2 }],
  kpis: { activeAffaires: 2, acceptedRevenueCents: 0, acceptedVersions: 0, sentVersions: 0, acceptanceRate: 0, avgDaysToFirstAcceptance: null },
  trend: [], topAffaires: [],
};

it("names the effective scope only in the selector, even with a non-normalized URL", () => {
  render(<ChiffreurDashboard initialData={data} />);
  expect(screen.getByRole("combobox", { name: "Filtrer par chiffreur" })).toHaveDisplayValue("Camille (2)");
  expect(screen.queryByText("Camille")).toBeNull();
});

it("keeps a filtered scope distinct from all owners after the owner has left the list", () => {
  render(<ChiffreurDashboard initialData={{ ...data, owners: [] }} />);
  const select = screen.getByRole("combobox");
  expect(select).toHaveDisplayValue("Chiffreur hors liste");
  fireEvent.change(select, { target: { value: "all" } });
  expect(replace).toHaveBeenCalledWith("/dashboard/analytics?owner=all", { scroll: false });
});

it("keeps the scope visible without a selector for personal figures", () => {
  render(<ChiffreurDashboard initialData={{ ...data, owners: [], scope: { ...data.scope, isAdmin: false, viewerRole: "engineer" } }} />);
  expect(screen.getByText("Mon activité")).toBeVisible();
  expect(screen.queryByRole("combobox")).toBeNull();
});
