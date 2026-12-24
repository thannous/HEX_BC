import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { AffaireDashboardWorkspaceResult } from "@/lib/affaires/server";
import { DashboardAffaires } from "./DashboardAffaires";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", async () => ({ default: (await import("@/components/navigation/ClientLink.test-utils")).ClientLink }));
afterEach(cleanup);

const data: AffaireDashboardWorkspaceResult = {
  affaires: [{
    projectId: "demo", projectName: "Atelier fictif", projectReference: "A1", projectClient: "Client fictif",
    currentUpdatedAt: "2026-12-01T12:00:00Z", currentStatus: "sent",
  }],
  counters: {
    totalCount: 21, filteredCount: 21,
    statusCounts: { draft: 20, sent: 1, sending: 0, accepted: 0, archived: 0 },
  },
  previousCursor: null,
  nextCursor: null,
};

it("shows the count on the selected filter, with no second count or pagination on a single page", () => {
  render(<DashboardAffaires data={data} query={{ view: "sent", cursor: null, direction: "next" }} />);
  expect(screen.getByRole("link", { name: "Envoyées 1" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("status")).toHaveClass("sr-only");
  expect(screen.getByRole("status")).toHaveTextContent("1 affaire affichée");
  expect(screen.queryByRole("navigation", { name: "Pagination des affaires" })).toBeNull();
});

it("distinguishes the last page size from the total and keeps the way back", () => {
  render(<DashboardAffaires data={{ ...data, previousCursor: "first" }}
    query={{ view: "all", cursor: "last", direction: "next" }} />);
  expect(screen.getByRole("status")).not.toHaveClass("sr-only");
  expect(screen.getByRole("link", { name: "Toutes 21" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Précédente" })).toHaveAttribute("href", "/dashboard?view=all&before=first");
});

it("says an affaire without an estimate as the affaires list does, never as a draft", () => {
  render(<DashboardAffaires data={{ ...data, affaires: [{ ...data.affaires[0], currentStatus: null }] }}
    query={{ view: "recent", cursor: null, direction: "next" }} />);
  expect(screen.getByRole("cell", { name: "Aucun chiffrage" })).toBeVisible();
  expect(screen.queryByText("Brouillon")).toBeNull();
});
