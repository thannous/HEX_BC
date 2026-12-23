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
  expect(screen.getByText("Total HT · V1")).toBeVisible();
  expect(screen.getByText("Dernière acceptée")).toBeVisible();
  expect(screen.getByText("Indisponible")).toBeVisible();
  view.rerender(<FinancialSummaryCard canEditMargin={false} summary={{
    ...summary, versionsCount: 2, currentVersion: { ...accepted, id: "version-2", versionNumber: 2, status: "draft" },
  }} />);
  expect(screen.getByText("Total HT · V2")).toBeVisible();
  expect(screen.getByText("Dernière acceptée")).toBeVisible();
  expect(screen.getAllByText(/50,00\s*€/)).toHaveLength(2);
});

it("shows no margin while purchase prices are missing, and says how many", () => {
  const current = {
    id: "version-1", projectId: "affaire", versionNumber: 1, status: "draft" as const, totalHtCents: 5000,
    marginMultiplier: 1.3, marginPercent: 27.4, updatedAt: "2026-12-01T10:00:00Z",
  };
  const summary: AffaireHubSummaryResult = {
    project: { id: "affaire", name: "Annexe fictive", reference: null, clientName: null },
    currentVersion: current, acceptedVersion: null, versionsCount: 1, lineCount: 8, affaireHasLines: true,
  };
  const view = render(<FinancialSummaryCard summary={summary} canEditMargin missingPrices={3} />);
  expect(screen.queryByText(/27,4/)).toBeNull();
  expect(screen.getByText(/3 prix d’achat manquants/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Modifier la marge" })).toBeVisible();
  view.rerender(<FinancialSummaryCard summary={summary} canEditMargin />);
  expect(screen.getByText(/27,4\s*%/)).toBeVisible();
});
