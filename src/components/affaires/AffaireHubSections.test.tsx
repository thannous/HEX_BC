import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import type { AffaireHubSummaryResult } from "@/lib/affaires/server";
import { FinancialSummaryCard } from "./AffaireHubSections";

it("regroupe le total seulement quand la même version est à la fois courante et acceptée", () => {
  const accepted = {
    id: "version-1", projectId: "affaire", versionNumber: 1, status: "accepted" as const, totalHtCents: 5000,
    marginMultiplier: null, marginPercent: null, updatedAt: "2026-12-01T10:00:00Z",
  };
  const summary: AffaireHubSummaryResult = {
    project: { id: "affaire", name: "Annexe fictive", reference: null, clientName: null },
    currentVersion: accepted, acceptedVersion: accepted, versionsCount: 1, lineCount: 1, affaireHasLines: true,
  };
  const view = render(<FinancialSummaryCard summary={summary} canEditMargin={false} />);
  expect(screen.getByText(/50,00\s*€/)).toBeVisible();
  expect(screen.getByText("Dernière acceptée · V1")).toBeVisible();
  expect(screen.getByText("Indisponible")).toBeVisible();
  view.rerender(<FinancialSummaryCard canEditMargin={false} summary={{
    ...summary, versionsCount: 2, currentVersion: { ...accepted, id: "version-2", versionNumber: 2, status: "draft" },
  }} />);
  expect(screen.getByText("HT dernière acceptée")).toBeVisible();
  expect(screen.getAllByText(/50,00\s*€/)).toHaveLength(2);
});
