import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { estimateLineDetail, type EstimateReading, type EstimateReadingAmounts } from "@/lib/assistant/estimate-reading";
import { isDocumentLineDetail } from "@/lib/assistant/line-card";

import { AssistantLineCard } from "./AssistantLineCard";

const versionId = "5b0c9f5e-8a0b-4b55-9f31-0d1f6f0a0001";
const lineId = "5b0c9f5e-8a0b-4b55-9f31-0d1f6f0a0002";

function reading(view: EstimateReading["view"], amounts: EstimateReadingAmounts | null, status = "draft"): EstimateReading {
  return {
    view,
    version: { id: versionId, label: "V1", title: "Chaufferie fictive", status, engine: 3, currency: "EUR", amountsBasis: "stored" },
    params: {}, warnings: [],
    totals: { grossHtCents: null, discountCents: null, roundingCents: null, totalHtCents: null, totalTaxCents: null, totalTtcCents: null, costHtCents: null },
    nodes: [{
      id: lineId, parentId: null, type: "line", title: "Tube cuivre 42×1,5", position: 1,
      line: {
        quantity: 120, unit: "m", pricingStatus: amounts ? null : "not_priced", description: null, source: null,
        inputs: { unitPriceHtCents: 1250, kFo: 1.3, hMoPerUnit: 0.2, hMo: 24, kMo: 1.1, taxRateBp: 2000 },
        amounts, foCostText: null,
      },
    }],
  };
}

const priced: EstimateReadingAmounts = {
  puHtCents: 2665, totalHtCents: 319_800, netHtCents: 310_206, costHtCents: 252_000, foHtCents: 195_000, moHtCents: 124_800, hours: "24",
};

function valueOf(label: string) {
  const row = screen.getByRole("rowheader", { name: new RegExp(`^${label}`) }).closest("tr")!;
  return within(row).getAllByRole("cell").at(-1)!.textContent;
}

it("shows the editor reading of a line, each amount as the reading wrote it", async () => {
  const detail = estimateLineDetail(reading("editor", priced), lineId);
  if (isDocumentLineDetail(detail) || !detail.calcul) throw new Error("editor reading expected");
  const compare = vi.fn();
  render(<AssistantLineCard detail={detail} versionId={versionId} compareSuppliers={compare} askCctp={null} />);

  const card = screen.getByRole("article", { name: "Calcul de la ligne Tube cuivre 42×1,5" });
  expect(within(card).getByRole("heading")).toHaveTextContent("Tube cuivre 42×1,5");
  expect(card).toHaveTextContent("120 m");
  expect(card).toHaveTextContent("Calcul enregistré · brouillon");
  expect(valueOf("Fourniture")).toBe(detail.calcul.part_fo_ht);
  expect(valueOf("Main-d’œuvre")).toBe(detail.calcul.part_mo_ht);
  expect(valueOf("Déboursé")).toBe(detail.calcul.debourse_ht);
  expect(valueOf("Prix unitaire")).toBe(detail.calcul.pu_ht);
  expect(valueOf("Total de la ligne")).toBe(detail.calcul.total_ht);
  expect(valueOf("Total net après remise")).toBe(detail.calcul.total_net_ht_apres_remise);
  expect(card).toHaveTextContent(`${detail.saisie.prix_base_fo_ht} × K FO 1,3`);
  expect(card).toHaveTextContent("0,2 h / u × K MO 1,1");
  expect(card).toHaveTextContent(`120 m × ${detail.calcul.pu_ht}`);
  expect(card).not.toHaveTextContent(/\/ h\b/);

  expect(within(card).getByRole("link", { name: "Ouvrir la ligne" }))
    .toHaveAttribute("href", `/dashboard/estimates/${versionId}/edit?focusItemId=${lineId}`);
  await userEvent.setup().click(within(card).getByRole("button", { name: "Comparer les fournisseurs" }));
  expect(compare).toHaveBeenCalledTimes(1);
  expect(within(card).getByRole("button", { name: "Que dit le CCTP ?" })).toBeDisabled();
  // The card only reads: none of its actions is the ink one.
  expect(card.querySelectorAll("[data-variant='primary']")).toHaveLength(0);
  // A long designation stays on one line, its whole text kept for the reader.
  expect(within(card).getByTitle("Tube cuivre 42×1,5")).toBeVisible();
});

it("shows a director only what the document reading returns, with its restriction", () => {
  const detail = estimateLineDetail(reading("document", priced, "sent"), lineId);
  if (!isDocumentLineDetail(detail) || !detail.calcul) throw new Error("document reading expected");
  render(<AssistantLineCard detail={detail} versionId={versionId} askCctp={vi.fn()} />);

  const card = screen.getByRole("article");
  expect(card).toHaveTextContent("Calcul enregistré · devis émis");
  expect(screen.getAllByRole("rowheader").map((cell) => cell.textContent?.split(/\d/)[0]))
    .toEqual(["Prix unitaire", "Total de la ligne", "Total net après remise", "Statut", "TVA"]);
  expect(valueOf("Prix unitaire")).toBe(detail.calcul.pu_ht);
  expect(valueOf("Total de la ligne")).toBe(detail.calcul.total_ht);
  expect(valueOf("TVA")).toBe(detail.taux_tva);
  expect(card).toHaveTextContent(detail.restriction);
  expect(card).not.toHaveTextContent(/Fourniture|Déboursé|Main-d’œuvre/);
  expect(within(card).queryByRole("button", { name: "Comparer les fournisseurs" })).not.toBeInTheDocument();
  expect(within(card).getByRole("button", { name: "Que dit le CCTP ?" })).toBeEnabled();
});

it("says that a line without amount has none, with its status", () => {
  const detail = estimateLineDetail(reading("editor", null), lineId);
  render(<AssistantLineCard detail={detail} versionId={versionId} askCctp={null} />);

  expect(screen.getAllByRole("rowheader").map((cell) => cell.textContent)).toEqual(["Statut"]);
  expect(valueOf("Statut")).toBe(detail.statut);
  expect(screen.getByRole("article")).toHaveTextContent("Cette ligne n’a pas de montant.");
});
