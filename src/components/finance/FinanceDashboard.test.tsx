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
  numbering: false,
  numbers: {},
};
const button = (name: string) => screen.getByRole("button", { name });

describe("Tableau Finance", () => {
  it("explique les entrées réelles du calcul, ferme au clavier et sépare l’exemple", async () => {
    const user = userEvent.setup();
    render(<FinanceDashboard data={data} />);
    expect(screen.getByText(/Les calculs restent à valider/)).toBeVisible();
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

  it("conserve la référence source et impute un avoir sans paiement", async () => {
    const user = userEvent.setup();
    const initial = emptyPlan(data.today);
    const id = crypto.randomUUID();
    initial.invoices = [
      {
        id,
        name: "Orme",
        reference: "ORI-19",
        state: "issued",
        due: "2026-11-01",
        expected: null,
        ht: 100000,
        vat: 0,
        retention: 0,
        paid: 0,
        release: "watch",
        releaseDay: null,
      },
    ];
    const numbers = { [id]: { SIT: "XYZ-SIT-2611-1", FAC: "XYZ-FAC-2612-1", project: "ORME" } };
    vi.mocked(saveFinance).mockResolvedValueOnce({ revision: "new", updated: "2026-12-11T12:00:00Z", numbers });
    render(<FinanceDashboard data={{ ...data, initial, numbers, numbering: true }} />);
    await user.click(screen.getByRole("tab", { name: "Facturation" }));
    expect(screen.getByText(/XYZ-SIT-2611-1.*XYZ-FAC-2612-1.*ORME/)).toBeVisible();
    await user.click(button("Ajouter un avoir · ORI-19"));
    await user.type(screen.getByLabelText("Référence de l’avoir"), "NC-1");
    await user.type(screen.getByLabelText(/Montant déduit/), "250");
    await user.click(button("Enregistrer"));
    expect(await screen.findByText("NC-1 · 250 €")).toBeVisible();
    expect(saveFinance).toHaveBeenCalledWith(
      data.tenantId,
      null,
      expect.objectContaining({
        credits: [expect.objectContaining({ invoiceId: id, reference: "NC-1", value: 25000 })],
      }),
    );
    expect(screen.getByRole("cell", { name: "750 €" })).toBeVisible();
  });
  it("simule le passage de situation à facture sans perdre la première référence", async () => {
    vi.clearAllMocks();
    const user = userEvent.setup();
    render(<FinanceDashboard data={data} />);
    await user.click(button("Essayer un exemple"));
    await user.click(screen.getByRole("tab", { name: "Facturation" }));
    await user.click(button("Atrium · S-08"));
    await user.selectOptions(screen.getByLabelText("État"), "issued");
    await user.type(screen.getByLabelText("Échéance contractuelle"), "2027-01-30");
    await user.click(button("Appliquer à l’exemple"));
    expect(await screen.findByText(/BRL-SIT-2612-1 · BRL-FAC-2612-3/)).toBeVisible();
    expect(saveFinance).not.toHaveBeenCalled();
  });
  it("ne substitue pas une feuille vide à une lecture défaillante", () => {
    render(<FinanceDashboard data={{ ...data, initial: null }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("indisponible");
    expect(screen.queryByRole("button", { name: "Données entreprise" })).not.toBeInTheDocument();
  });
});
