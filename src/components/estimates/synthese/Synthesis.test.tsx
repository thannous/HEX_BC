import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { Breakdown } from "./Breakdown";
import { Synthesis } from "./Synthesis";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/assistant/dock-context", () => ({ useAssistantScreen: vi.fn(), useDashboardAssistant: vi.fn() }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function show(changes: Partial<ComponentProps<typeof Synthesis>> = {}) {
  render(<Synthesis projectId="p" versionId="v" versionNumber={2} projectName="Atelier test"
    preliminary currency="EUR" total={2000000}
    lines={[{ id: "a", title: "Ouvrage" }]} review={{ owner: { tenantId: "t", userId: "u" }, token: "date", assistant: true }}
    checks={{ blocking: [{ key: "rule_violation", label: "Règles", description: "À étudier", count: 1,
      severity: "blocking", itemIds: [], details: { violations: [{ rule_type: "require_approval", message: "Seuil dépassé" }] } }],
      warnings: [{ key: "labor_split_incomplete", label: "Temps", description: "À vérifier",
        severity: "warning", itemIds: ["a"], count: 1 }] }}
    summary={{ roles: [
      { id: "one", label: "Pose", hours: 240, cents: 960000, rate: 4000 },
      { id: "two", label: "Études", hours: 80, cents: 400000, rate: 5000 }],
      net: 2000000, lineTotal: 2000000, missingRate: false, grossLines: false,
      lots: 1, hours: 320, labor: 1360000, supplies: 100000, lines: [
        { id: "a", title: "Ouvrage", lot: "Lot test", lotId: "lot", type: "Non renseigné",
          supplies: 100000, net: 2000000, hours: 320 },
      ] }}
    {...changes}>Historique</Synthesis>);
}

it("mène à la validation et à l’impression, sans déclencher d’envoi", () => {
  show();
  expect(screen.getByText("Seuil dépassé")).toBeVisible();
  expect(screen.getByRole("link", { name: /Ouvrir la validation/ })).toHaveAttribute("href", "/dashboard/estimates/v#approval");
  const print = screen.getByRole("link", { name: /Aperçu et impression/ });
  expect(print).toHaveAttribute("href", "/dashboard/estimates/v/print");
  expect(print).toHaveAttribute("target", "_blank");
  expect(screen.getByRole("link", { name: "Préchiffrage V2" })).toHaveAttribute("href", "/dashboard/estimates/v");
  expect(screen.getByRole("link", { name: "Éditer" })).toHaveAttribute("href", "/dashboard/estimates/v/edit");
  expect(screen.getByRole("button", { name: /Ouvrir la revue/ })).toBeEnabled();
  expect(screen.getByText("1 point bloquant")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Répartition atelier \/ chantier incomplète.*1 ligne/ }));
  expect(screen.getByText(/Une seule des deux parts/)).toBeVisible();
  expect(screen.queryByRole("button", { name: /Envoyer/ })).toBeNull();
  expect(router.push).not.toHaveBeenCalled();
});

it("affiche le seuil et le montant exact et préserve une demande en attente", () => {
  show({ checks: { warnings: [], blocking: [{
    key: "rule_violation", count: 1, label: "Règles", severity: "blocking", itemIds: [], description: "Seuil",
    details: { violations: [{ rule_type: "require_approval", metric_key: "total_ht_cents",
      actual_value: 2000001, threshold_value: 100000, approval_status: "pending" }] },
  }] } });
  expect(screen.getByText(/20 000,01 € HT dépasse le seuil de validation de 1 000,00 €.*en attente/)).toBeVisible();
});

it("filtre la charge et adapte le rythme sans modifier les prix", () => {
  show();
  const duration = screen.getByLabelText("Durée estimée");
  const effort = screen.getByLabelText("Charge individuelle cumulée");
  expect(effort).toHaveTextContent("40");
  fireEvent.change(screen.getByLabelText("Unité de durée"), { target: { value: "1" } });
  expect(duration).toHaveTextContent("≈ 2");
  fireEvent.click(screen.getByRole("button", { name: /^Pose/ }));
  expect(effort).toHaveTextContent("30");
  expect(duration).toHaveTextContent("≈ 6");
  fireEvent.click(screen.getByLabelText("Augmenter l’effectif"));
  fireEvent.change(screen.getByLabelText("Jours par semaine"), { target: { value: "4" } });
  fireEvent.change(screen.getByLabelText("Heures par jour"), { target: { value: "7,5" } });
  expect(screen.getByText("16,8 j/mois")).toBeVisible();
  expect(duration).toHaveTextContent("≈ 4");
  fireEvent.change(screen.getByLabelText("Heures par jour"), { target: { value: "0" } });
  expect(duration).toHaveTextContent("—");
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByText("20 000,00 € HT")).toBeVisible();
});

it("donne accès aux répartitions et aux lignes du chiffrage", async () => {
  const user = userEvent.setup();
  show();
  for (const [view, label] of [["Achats par lot", "Lot test"], ["Types de FO", "Non renseigné"], ["Vente HT", "Lot test"]]) {
    await user.click(screen.getByRole("tab", { name: view }));
    expect(screen.getByText(label)).toBeVisible();
  }
  fireEvent.click(screen.getByRole("button", { name: /Détail des lignes/ }));
  expect(screen.getByRole("link", { name: "Ouvrage" })).toHaveAttribute("href", "/dashboard/estimates/v/edit?focusItemId=a");
});

it.each([[5, false], [6, true]])("nomme le lot de chaque ligne seulement dans le groupe « Autres » (%i lots)", async (count, grouped) => {
  const lines = Array.from({ length: count }, (_, i) => ({ id: "l" + i, title: "Ligne " + i, lot: "Lot " + i, lotId: "lot" + i,
    type: "Tube", supplies: 1000 - i, net: 1000, hours: 1 }));
  render(<Breakdown base="/v" selected="" select={vi.fn()} money={String} data={{ roles: [], net: 1, lineTotal: 1,
    missingRate: false, grossLines: false, lots: count, hours: 1, labor: 1, supplies: 1000 * count, lines }} />);
  await userEvent.setup().click(screen.getByRole("tab", { name: "Achats par lot" }));
  fireEvent.click(screen.getByRole("button", { name: grouped ? /Autres \(2\)/ : /Lot 4/ }));
  expect(screen.getByText(grouped ? "Ligne 4 · Lot 4" : "Ligne 4")).toBeVisible();
});

it("ne laisse pas croire que le devis est prêt si les contrôles manquent", () => {
  show({ checks: null, summary: null, review: null });
  expect(screen.getByText("Contrôles indisponibles")).toBeVisible();
  expect(screen.queryByText("Aucun blocage détecté")).toBeNull();
  expect(screen.queryByText("Marge brute")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Actualiser" }));
  expect(router.refresh).toHaveBeenCalledOnce();
});

it("signale un taux interdit même sans autre blocage et donne accès à la ligne", () => {
  show({ checks: { blocking: [], warnings: [] }, taxIssues: [{ id: "a", title: "Essais", rateBp: 0 }] });
  expect(screen.getByText("Envoi bloqué")).toBeVisible();
  expect(screen.getByRole("link", { name: /Essais · 0 %/ })).toHaveAttribute("href", "/dashboard/estimates/v/edit?focusItemId=a");
  expect(screen.queryByText("Aucun blocage détecté")).toBeNull();
});

it("compte les points bloquants, pas les lignes, et ne donne ni déboursé ni marge tant que des prix d’achat manquent", () => {
  show({ checks: { warnings: [], blocking: [
    { key: "missing_price", label: "Prix manquant", description: "Prix à saisir", count: 3, severity: "blocking", itemIds: ["a"] },
    { key: "missing_quantity", label: "Quantité", description: "Quantité à saisir", count: 4, severity: "blocking", itemIds: ["a"] },
  ] } });
  expect(screen.getByText("2 points bloquants")).toBeVisible();
  const amount = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling;
  expect(amount("Déboursé total")).toHaveTextContent("—");
  expect(amount("Marge brute")).toHaveTextContent("—");
  expect(screen.getByText("3 prix d’achat manquants")).toBeVisible();
  expect(amount("Main-d’œuvre")).toHaveTextContent("13 600,00 €");
});

it("dit qu’aucune heure n’est renseignée au lieu d’une charge nulle, et ouvre la répartition sur les achats", () => {
  show({ summary: { roles: [], net: 100000, lineTotal: 100000, missingRate: false, grossLines: false, lots: 1, hours: 0, labor: 0,
    supplies: 100000, lines: [{ id: "a", title: "Ouvrage", lot: "Lot test", lotId: "lot", type: "Tube", supplies: 100000, net: 100000, hours: 0 }] } });
  expect(screen.getByText("Aucune heure de main-d’œuvre renseignée.")).toBeVisible();
  expect(screen.queryByLabelText("Durée estimée")).toBeNull();
  expect(screen.getByRole("tab", { name: "Achats par lot", selected: true })).toBeVisible();
  expect(screen.getByText("Lot test")).toBeVisible();
});
