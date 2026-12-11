import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { PipePricingDraft } from "./PipePricingDraft";

it("achète la barre supplémentaire si la longueur physique dépasse 6 m avant l’arrondi du métré", () => {
  const reading = {
    sheet: "feuille",
    selection: "trace",
    page: 1,
    dn_demande: 20,
    dn_lu: 25,
    reseau: "EF",
    materiau: null,
    calorifuge_indique: true,
    longueur_en_plan_m: 6,
    reperes: 1,
    choix_requis: false,
    etat: "applique",
  } as const;
  const { rerender } = render(
    <PipePricingDraft metres={6.004} reading={reading} bar={6} />,
  );
  expect(screen.getByText("2 barres · 12,00 m à acheter")).toBeVisible();
  expect(screen.getByText(/épaisseur à vérifier au CCTP/)).toBeVisible();
  rerender(
    <PipePricingDraft metres={6.000000000000001} reading={reading} bar={6} />,
  );
  expect(screen.getByText("1 barre · 6,00 m à acheter")).toBeVisible();
});
