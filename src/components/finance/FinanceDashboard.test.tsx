import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { saveFinance } from "@/app/dashboard/finance/actions";
import { emptyPlan } from "@/lib/finance/plan";
import { FinanceDashboard } from "./FinanceDashboard";

vi.mock("@/app/dashboard/finance/actions", () => ({ saveFinance: vi.fn() }));

const data = {
  tenantId: "company",
  name: "Essai",
  today: "2026-12-11",
  initial: emptyPlan("2026-12-11"),
  revision: null,
  updated: null,
  sources: [],
};
const button = (name: string) => screen.getByRole("button", { name });

describe("Tableau Finance", () => {
  it("explique les entrées réelles du calcul, ferme au clavier et sépare l’exemple", async () => {
    const user = userEvent.setup();
    render(<FinanceDashboard data={data} />);
    await user.click(button("Essayer un exemple"));
    const help = button("Comprendre · Marge perdue");
    await user.click(help);
    expect(await screen.findByText(/Atrium.*Les Rives.*Gains/)).toHaveTextContent(/48 000.*18 000.*20 000/);
    await user.keyboard("{Escape}");
    await user.click(button("Données entreprise"));
    const dialog = within(await screen.findByRole("dialog"));
    await user.clear(dialog.getByLabelText("Solde disponible (€)"));
    await user.type(dialog.getByLabelText("Solde disponible (€)"), "390000");
    await user.click(dialog.getByRole("button", { name: "Appliquer à l’exemple" }));
    expect(await screen.findByText(/Départ · 390 000/)).toBeVisible();
    await user.click(button("Quitter l’exemple"));
    expect(screen.queryByText(/Départ · 390 000/)).not.toBeInTheDocument();
    expect(saveFinance).not.toHaveBeenCalled();
  });

  it("distingue la retenue sur le TTC d’un règlement et indique les taux exacts", async () => {
    const user = userEvent.setup();
    const initial = emptyPlan(data.today);
    initial.invoices = [
      {
        id: "178d89c1-3a85-4fc7-8abe-82bc815847a0",
        reference: "S-92",
        name: "Jardin",
        state: "issued",
        due: "2026-11-01",
        expected: "2026-12-18",
        ht: 100000,
        vat: 855,
        paid: 5000,
        retention: 525,
        release: "watch",
        releaseDay: null,
      },
    ];
    render(<FinanceDashboard data={{ ...data, initial }} />);
    await user.click(screen.getByRole("tab", { name: "Facturation" }));
    await user.click(button("Comprendre · Net à payer · S-92"));
    expect(await screen.findByText(/8,55 %/)).toHaveTextContent(/5,25 %.*1 028,51.*50 €/);
  });

  it("ne substitue pas une feuille vide à une lecture défaillante", () => {
    render(<FinanceDashboard data={{ ...data, initial: null }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("indisponible");
    expect(screen.queryByRole("button", { name: "Données entreprise" })).not.toBeInTheDocument();
  });
});
