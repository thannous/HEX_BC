import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import type { AffaireHubSummaryResult } from "@/lib/affaires/server";
import { FinancialSummaryCard } from "./AffaireHubSections";
import { MarginAnalysisWidget } from "./MarginAnalysisWidget";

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

it("gives an estimate without a line a dash, never a total of 0,00 €", () => {
  const summary: AffaireHubSummaryResult = {
    project: { id: "affaire", name: "Annexe fictive", reference: null, clientName: null },
    currentVersion: { id: "version-1", projectId: "affaire", versionNumber: 1, status: "draft", totalHtCents: 0,
      marginMultiplier: null, marginPercent: null, updatedAt: "2026-12-01T10:00:00Z" },
    acceptedVersion: null, versionsCount: 1, lineCount: 0, affaireHasLines: false,
  };
  const view = render(<FinancialSummaryCard summary={summary} canEditMargin={false} />);
  expect(screen.getByText("Aucune ligne chiffrée")).toBeVisible();
  expect(screen.queryByText(/0,00/)).toBeNull();
  // Lines that add up to nothing are a total.
  view.rerender(<FinancialSummaryCard summary={{ ...summary, lineCount: 2 }} canEditMargin={false} />);
  expect(screen.getByText(/0,00\s*€/)).toBeVisible();
  expect(screen.queryByText("Aucune ligne chiffrée")).toBeNull();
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
  // Nor its coefficient, which would read as a margin.
  expect(screen.queryByText(/1,300/)).toBeNull();
  expect(screen.getByRole("link", { name: "Modifier la marge" })).toBeVisible();
  view.rerender(<FinancialSummaryCard summary={summary} canEditMargin />);
  expect(screen.getByText(/27,4\s*%/)).toBeVisible();
  expect(screen.getByText(/1,300/)).toBeVisible();
});

it("leaves the margin and its coefficient out of the analysis while purchase prices are missing", () => {
  const data = { currentVersionId: "version-1", sections: [], versionEvolution: [], global: {
    marginPercent: 0, marginEurCents: 0, marginMultiplier: 1, globalCoefficient: 1, discountCents: 0, costCents: 5000, saleCents: 5000,
  } } as unknown as Parameters<typeof MarginAnalysisWidget>[0]["data"];
  const view = render(<MarginAnalysisWidget data={data} missingPrices={3} />);
  // « Résumé financier » says why, once: no empty figure repeats it here.
  expect(screen.queryByText("Marge globale")).toBeNull();
  expect(screen.queryByText("×1,000")).toBeNull();
  view.rerender(<MarginAnalysisWidget data={data} />);
  expect(screen.getByText("Marge globale")).toBeVisible();
  expect(screen.getByText("×1,000")).toBeVisible();
});
