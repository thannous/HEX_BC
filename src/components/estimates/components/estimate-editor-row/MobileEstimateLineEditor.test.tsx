import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { EstimateSaveLabel } from "@/components/estimates/context/EstimateEditorContext";
import { EstimateV3GridProvider } from "@/components/estimates/v3/V3LineCells";
import { SENT_ENGINE_1_LINE } from "@/test/fixtures/sent-estimate";
import { MobileEstimateLineEditor } from "./MobileEstimateLineEditor";
import { mobileSale } from "./mobile-sale";
import type { EstimateItem } from "./shared";

const save = vi.hoisted(() => vi.fn());
vi.mock("@/components/estimates/context/EstimateEditorRowActionsContext", () => ({
  useEstimateEditorRowActions: () => ({ onPatchItem: save, onUnitChange: vi.fn(), onUnitCommit: vi.fn() }),
}));
beforeEach(() => { save.mockClear(); });

const line = {
  ...SENT_ENGINE_1_LINE, title: "Collecteur", quantity: 105, unit_code: "ml",
  unit_price_ht_cents: 800, pu_ht_cents: 1000, imposed_pu_ht_cents: null,
  pricing_status: "priced", line_total_ht_cents: 94500,
} as EstimateItem;

function openLine(isV3 = false, isReadOnly = false, amountsUnavailable = false) {
  const close = vi.fn(), next = vi.fn();
  render(
    <EstimateV3GridProvider value={isV3 ? { lines: new Map(), allowedTaxRatesBp: [2000], isFrozen: amountsUnavailable, amountsUnavailable } : null}>
      <EstimateSaveLabel.Provider value="En attente">
        <MobileEstimateLineEditor open item={line} itemNumber="2" unitValue="ml" estimateCurrency="EUR"
          supplyTypes={[]} laborRoles={[]} isReadOnly={isReadOnly} isLaborSplitEnabled={false}
          canGoPrevious={false} canGoNext onOpenChange={close} onGoPrevious={vi.fn()} onGoNext={next} />
      </EstimateSaveLabel.Provider>
    </EstimateV3GridProvider>,
  );
  return { close, next, quantity: screen.getByLabelText("Quantité pour Collecteur") };
}

it("shows the sold PU, the projected net after discount and the real save state", () => {
  openLine(true);
  const summary = screen.getByTestId("estimate-mobile-line-summary");
  expect(summary).toHaveTextContent("105 ml");
  expect(summary).toHaveTextContent("PU vendu HT 10,00");
  expect(summary).toHaveTextContent("Net HT 945,00");
  expect(screen.getByText("En attente")).toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
});

it("reads « - » for the unit price, the net and the hours of an issued line whose amounts are unavailable", () => {
  openLine(true, true, true);
  const summary = screen.getByTestId("estimate-mobile-line-summary");
  expect(summary).toHaveTextContent("Net HT -");
  expect(summary.textContent).not.toMatch(/\d,\d\d/);
  expect(screen.getByLabelText("PU de vente imposé HT pour Collecteur")).toHaveValue("-");
  expect(screen.getByLabelText("Heures de main-d’œuvre totales pour Collecteur")).toHaveTextContent(/^-$/);
});

it("distinguishes a missing PU from an explicit zero and non-priced statuses", () => {
  const zero = { ...line, pu_ht_cents: 0, line_total_ht_cents: 0 };
  expect(mobileSale(zero, true, "EUR")).toEqual({ price: "Prix à saisir", total: null });
  expect(mobileSale(zero, false, "EUR").price).toContain("0,00");
  expect(mobileSale({ ...line, pricing_status: "not_priced" }, true, "EUR")).toEqual({ price: null, total: null });
  expect(mobileSale({ ...line, imposed_pu_ht_cents: 1000 }, true, "EUR").price).toContain("PU imposé HT 10,00");
});

it("accepte le clavier complet et les formules sur PR FO, quantité et heures", () => {
  const { quantity } = openLine(true);
  const price = screen.getByLabelText("Prix d’achat unitaire HT pour Collecteur");
  expect(price).toHaveAttribute("inputmode", "text");
  expect(quantity).toHaveAttribute("inputmode", "text");
  const hours = screen.getByLabelText("Heures de main-d’œuvre par unité pour Collecteur");
  expect(hours).toHaveAttribute("inputmode", "text");
  act(() => price.focus());
  fireEvent.input(price, { target: { value: "=48*3+" } });
  expect(price).toBeInvalid();
  expect(screen.getByText("Montants avant saisie")).toBeInTheDocument();
  fireEvent.input(price, { target: { value: "=48*3+0,70" } });
  expect(save).not.toHaveBeenCalled();
  act(() => price.blur());
  expect(save).toHaveBeenLastCalledWith(line.id, { unit_price_ht_cents: 14470 }, { persist: true });
  save.mockClear();
  act(() => quantity.focus());
  fireEvent.input(quantity, { target: { value: "=11*3" } });
  act(() => quantity.blur());
  expect(save).toHaveBeenLastCalledWith(line.id, { quantity: 33 }, { persist: true });
  save.mockClear();
  act(() => hours.focus());
  fireEvent.input(hours, { target: { value: "=1/3" } });
  act(() => hours.blur());
  expect(save).toHaveBeenLastCalledWith(line.id, { h_mo_per_unit: 0.3333 }, { persist: true });
  expect(save.mock.calls.filter(([, , options]) => options.persist)).toHaveLength(1);
});

it("commits once before overlay dismissal, even when the input still has focus", () => {
  const { close, quantity } = openLine();
  act(() => quantity.focus());
  fireEvent.input(quantity, { target: { value: "2,5" } });
  expect(screen.getByText("Montants avant saisie")).toBeInTheDocument();
  fireEvent.mouseDown(document.querySelector("[data-ui-modal-overlay]")!);
  expect(save).toHaveBeenLastCalledWith(line.id, { quantity: 2.5 }, { persist: true });
  expect(save.mock.calls.filter(([, , options]) => options.persist)).toHaveLength(1);
  expect(close).toHaveBeenCalledWith(false);
  expect(save).toHaveBeenCalledBefore(close);
});

it("keeps a refused value through navigation and lets the user correct it", () => {
  const { close, next, quantity } = openLine();
  act(() => quantity.focus());
  fireEvent.input(quantity, { target: { value: "2oops" } });
  fireEvent.click(screen.getByRole("button", { name: "Suivante" }));
  fireEvent.mouseDown(document.querySelector("[data-ui-modal-overlay]")!);
  expect(screen.getByText("Saisie à corriger")).toBeInTheDocument();
  expect(quantity).toHaveValue("2oops");
  expect(close).not.toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  fireEvent.input(quantity, { target: { value: "2,5" } });
  fireEvent.click(screen.getByRole("button", { name: "Suivante" }));
  expect(save).toHaveBeenLastCalledWith(line.id, { quantity: 2.5 }, { persist: true });
  expect(next).toHaveBeenCalledOnce();
});

it("explains an invalid imposed PU and only discards it on explicit dismissal", () => {
  const { close } = openLine(true);
  const pu = screen.getByLabelText("PU de vente imposé HT pour Collecteur");
  act(() => pu.focus());
  fireEvent.input(pu, { target: { value: "12,345" } });
  act(() => pu.blur());
  fireEvent.click(screen.getByRole("button", { name: "Terminer" }));
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByText(/12,345/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Abandonner la saisie invalide" }));
  expect(close).toHaveBeenCalledWith(false);
  expect(save).not.toHaveBeenCalled();
});

it("checks an unknown V3 unit before the overlay closes in the same event", () => {
  const { close } = openLine(true);
  const unit = screen.getByLabelText("Unité pour Collecteur");
  act(() => unit.focus());
  fireEvent.input(unit, { target: { value: "inconnue" } });
  fireEvent.mouseDown(document.querySelector("[data-ui-modal-overlay]")!);
  expect(unit).toBeInvalid();
  expect(close).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  fireEvent.input(unit, { target: { value: "ml" } });
  fireEvent.click(screen.getByRole("button", { name: "Terminer" }));
  expect(unit).toBeValid();
  expect(close).toHaveBeenCalledWith(false);
});

it("reveals the refused field even when advanced settings were collapsed", () => {
  const { close } = openLine();
  const field = screen.getByLabelText("Coefficient fourniture K FO pour Collecteur");
  const section = field.closest("details")!;
  section.open = true;
  act(() => field.focus());
  fireEvent.input(field, { target: { value: "erreur" } });
  act(() => field.blur());
  section.open = false;
  fireEvent.click(screen.getByRole("button", { name: "Terminer" }));
  expect(close).not.toHaveBeenCalled();
  expect(section.open).toBe(true);
  expect(field).toHaveFocus();
});

it("leaves a read-only line untouched", () => {
  const { quantity } = openLine(false, true);
  expect(quantity).toBeDisabled();
  expect(screen.getByText("Lecture seule")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Fermer" }));
  expect(save).not.toHaveBeenCalled();
});
