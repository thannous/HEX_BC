import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EstimateChecklist } from "@/components/estimates/EstimateChecklist";
import { computeEstimateChecklist } from "@/lib/estimates/checklist";
import type { EstimateQualityFlagsByItemId } from "@/lib/estimate-quality";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

afterEach(() => cleanup());

const ITEMS = Array.from({ length: 5 }, (_, index) => ({ id: `line-${index + 1}`, item_type: "line" }) as EstimateItem);
const SETTINGS = { margin_multiplier: 1.3, date_devis: "2026-12-09", validite_jours: 30 };

function renderChecklist(options: { flags?: EstimateQualityFlagsByItemId; sendBlockerCount?: number } = {}) {
  render(
    <EstimateChecklist
      checklist={computeEstimateChecklist({ items: ITEMS, qualityFlagsByItemId: options.flags ?? {}, settings: SETTINGS })}
      isCollapsed={false}
      anomalyCount={0}
      affectedLineCount={0}
      sendBlockerCount={options.sendBlockerCount ?? 0}
      onToggleCollapsed={vi.fn()}
      onCriterionClick={vi.fn()}
      onShowAnomalies={vi.fn()}
    />
  );
  return within(screen.getByTestId("estimate-checklist"));
}

const criterion = (label: string) => {
  const list = document.getElementById("estimate-finalization-criteria") as HTMLElement;
  return within(list).getByText(label, { selector: "p" }).closest("div.rounded-control") as HTMLElement;
};

describe("EstimateChecklist", () => {
  it("counts the lines in order out of the total, on a met criterion and on an unmet one alike", () => {
    renderChecklist({ flags: { "line-1": ["missing_price"], "line-2": ["missing_price"] } });

    expect(within(criterion("Quantités")).getByText("5/5")).toBeTruthy();
    const prices = within(criterion("Prix"));
    expect(prices.getByText("3/5")).toBeTruthy();
    expect(prices.getByText("2 lignes sur 5 n’ont pas de prix FO valide.")).toBeTruthy();
    expect(prices.queryByText("Toutes les lignes ont un prix FO valide.")).toBeNull();
  });

  it("names the unmet criterion in « Priorité » by what is missing", () => {
    const panel = renderChecklist({ flags: { "line-4": ["missing_quantity"] } });

    const priority = panel.getByText("Priorité").parentElement as HTMLElement;
    expect(within(priority).getByText("1 ligne sur 5 n’a pas de quantité valide.")).toBeTruthy();
  });

  it("does not read « Critères complétés » while the send is blocked by something else", () => {
    const panel = renderChecklist({ sendBlockerCount: 2 });

    expect(panel.getByText("5/5 critères validés")).toBeTruthy();
    expect(panel.queryByText("Critères complétés")).toBeNull();
    expect(panel.getByText("Envoi bloqué")).toBeTruthy();
    expect(panel.getByTestId("estimate-checklist-send-blockers").textContent).toBe(
      "Envoi bloqué par 2 points bloquants, détaillés dans l’alerte en haut de la page."
    );
  });

  it("writes a single blocker in the singular", () => {
    const panel = renderChecklist({ sendBlockerCount: 1 });

    expect(panel.getByTestId("estimate-checklist-send-blockers").textContent).toBe(
      "Envoi bloqué par un point bloquant, détaillé dans l’alerte en haut de la page."
    );
  });

  it("reads « Critères complétés » when every criterion is met and nothing blocks the send", () => {
    const panel = renderChecklist();

    expect(panel.getByText("Critères complétés")).toBeTruthy();
    expect(panel.queryByTestId("estimate-checklist-send-blockers")).toBeNull();
  });
});
