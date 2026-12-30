import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import { fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading, FIXTURE_ITEM_PROJECT } from "@/lib/takeoff/item-table.test-fixtures";

import { freePlanReviewsAction } from "@/app/dashboard/affaires/_actions/free-plan-reviews";
import type { AtelierReviewNavigation } from "../atelier-review-navigation";
import { AffaireReviewList, reviewRowActions } from "./AffaireReviewList";

vi.mock("@/app/dashboard/affaires/_actions/free-plan-reviews", () => ({ freePlanReviewsAction: vi.fn() }));

// Fictional posts of a fictional affaire: a measured pipe, a basin searched but not found, a sink nobody read yet.
function review(items = [fixturePoste(1, "Conduite cuivre Ø 22 mm"), fixturePoste(2, "Lavabo PMR"), fixturePoste(3, "Évier inox", { expectedUnit: "m" })], viewer?: string) {
  const data = { ...fixtureItemTable({ items, readings: [
    fixtureReading(1, "plan-rdc", fixtureAnswer("measured", 6)),
    fixtureReading(2, "plan-rdc", fixtureAnswer("not_found", null)),
  ].filter(reading => items.some(({ id }) => id === reading.itemId)) }), hasDpgfReference: false };
  const navigation = { open: vi.fn(), openCount: vi.fn(), filter: vi.fn(), paginate: vi.fn() };
  const sheetName = (_answerId: string, page: number) => `Plan RDC - p. ${page}`;
  render(<AffaireReviewList viewer={viewer} projectId={FIXTURE_ITEM_PROJECT} name="Résidence des Tilleuls" acceptedAmount={null} data={data} error={null}
    address={readItemTableAddress(new URLSearchParams(), "poste")} navigation={navigation as unknown as AtelierReviewNavigation}
    opener={{ itemId: null, ref: createRef() }} sheetName={sheetName} pilot={null} />);
  return { data, navigation, sheetName };
}

const row = (label: string) => screen.getByRole("row", { name: new RegExp(label) });

describe("the affaire's review list", () => {
  it("opens each free reading at its plan without an empty post register", async () => {
    vi.mocked(freePlanReviewsAction).mockResolvedValueOnce({ ok: true, data: [
      { id: "ground", name: "RDC.pdf", total: 8, version: null, pending: 2 },
      { id: "upstairs", name: "Étage.pdf", total: 6, version: null, pending: 0 },
    ] });
    review([], "viewer");
    const plan = await screen.findByRole("link", { name: /RDC.pdf.*8 ouvrages.*2 à vérifier/ });
    expect(plan.getAttribute("href")).toBe(`/dashboard/affaires/${FIXTURE_ITEM_PROJECT}/takeoff/ground/review`);
    expect(screen.getByRole("link", { name: /Étage.pdf.*6 ouvrages.*Revu/ })).toBeTruthy();
    expect(screen.queryByText("Postes de la liste")).toBeNull();
  });

  it("reads each post first and ends its row with the ways onto the plan it has", () => {
    const { data, sheetName } = review();
    expect(screen.getByRole("heading", { level: 1, name: "Revue de l'affaire" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Retour aux métrés" }).getAttribute("href")).toBe(`/dashboard/affaires/${FIXTURE_ITEM_PROJECT}/takeoff`);
    const pipe = within(row("Conduite cuivre"));
    expect(pipe.getByRole("rowheader").textContent).toBe("Conduite cuivre Ø 22 mm");
    expect(pipe.getByRole("button", { name: "Vue du plan" }).getAttribute("title")).toBe("Plan RDC - p. 1");
    expect(pipe.getByRole("button", { name: "Compter les symboles de « Conduite cuivre Ø 22 mm »" })).toBeTruthy();
    const basin = within(row("Lavabo PMR"));
    expect(basin.queryByRole("button", { name: "Vue du plan" })).toBeNull();
    expect(basin.getByRole("button", { name: "Compter les symboles de « Lavabo PMR »" }).textContent).toBe("Compter");
    expect(within(row("Évier inox")).queryAllByRole("button")).toEqual([]);
    const [pipeLine] = data.page.lines;
    expect(reviewRowActions(pipeLine, sheetName)).toMatchObject({ plan: { itemId: pipeLine.itemId, page: 1 }, sheets: ["Plan RDC - p. 1"] });
  });

  it("opens the plan from a row and counts from another", async () => {
    const { data, navigation } = review();
    const user = userEvent.setup();
    await user.click(within(row("Conduite cuivre")).getByRole("button", { name: "Vue du plan" }));
    expect(navigation.open).toHaveBeenCalledWith(expect.objectContaining({ itemId: data.page.lines[0].itemId, page: 1 }));
    await user.click(within(row("Lavabo PMR")).getByRole("button", { name: /Compter/ }));
    expect(navigation.openCount).toHaveBeenCalledWith(expect.objectContaining({ itemId: data.page.lines[1].itemId }));
  });

  it("gives the page one ink button, to the first post to decide that the plan or a count shows", async () => {
    const { data, navigation } = review();
    await userEvent.setup().click(screen.getByRole("button", { name: "Ouvrir le prochain poste à décider" }));
    expect(navigation.open).toHaveBeenCalledWith(expect.objectContaining({ itemId: data.page.lines[0].itemId }));
  });

  // TI-854: 10 m planned, 9 m measured; the plan's panel shows the same figure for the same post.
  function gaps(filter = "") {
    const items = [fixturePoste(1, "Calorifuge EF", { expectedUnit: "m", referenceQuantity: 10, origin: "dpgf" }),
      fixturePoste(2, "Conduite EF", { expectedUnit: "m", referenceQuantity: 6, origin: "dpgf" }),
      fixturePoste(3, "Vanne d’arrêt", { origin: "dpgf" }), fixturePoste(4, "Siphon de sol", { referenceQuantity: 3, origin: "dpgf" })];
    const metres = (quantity: number) => fixtureAnswer("measured", quantity, { quantity: { quantity, unit: "m" } });
    const data = { ...fixtureItemTable({ items, listOrigin: "dpgf", readings: [fixtureReading(1, "plan-rdc", metres(9)),
      fixtureReading(2, "plan-rdc", metres(6)), fixtureReading(3, "plan-rdc", fixtureAnswer("measured", 2))] }), hasDpgfReference: true };
    render(<AffaireReviewList projectId={FIXTURE_ITEM_PROJECT} name="Résidence des Tilleuls" acceptedAmount={null} data={data} error={null}
      address={readItemTableAddress(new URLSearchParams(filter), "poste")} navigation={null}
      opener={{ itemId: null, ref: createRef() }} sheetName={() => "Plan RDC - p. 1"} pilot={null} />);
  }
  const gapOf = (label: string) => within(row(label)).getAllByRole("cell")[3].textContent;

  it("shows each post's gap to the DPGF, and the reason where none can be computed", () => {
    gaps();
    expect(screen.getByRole("columnheader", { name: "Écart" })).toBeTruthy();
    expect(gapOf("Calorifuge EF")).toBe("Écart1 m de moins, soit -10 %");
    // No gap and no comparison are two answers.
    expect(gapOf("Conduite EF")).toBe("ÉcartAucun écart");
    expect(gapOf("Vanne d’arrêt")).toBe("ÉcartDPGF sans quantité");
    expect(gapOf("Siphon de sol")).toBe("ÉcartNon mesuré");
  });

  it("leaves the gap's column out of a list that has no DPGF quantity", () => {
    review();
    expect(screen.queryByRole("columnheader", { name: "Écart" })).toBeNull();
  });

  it("tells an empty gap filter from a list with nothing to compare", () => {
    const empty = (hasDpgfReference: boolean) => render(<AffaireReviewList projectId={FIXTURE_ITEM_PROJECT} name="Résidence des Tilleuls"
      acceptedAmount={null} data={{ ...fixtureItemTable({ items: [] }), hasDpgfReference }} error={null}
      address={readItemTableAddress(new URLSearchParams("posteGap=review"), "poste")} navigation={null}
      opener={{ itemId: null, ref: createRef() }} sheetName={() => ""} pilot={null} />);
    const { unmount } = empty(true);
    expect(screen.getByText("Aucun écart à arbitrer pour ces filtres.")).toBeTruthy();
    unmount();
    empty(false);
    expect(screen.getByText("Aucune comparaison possible : aucun poste ne porte de quantité DPGF.")).toBeTruthy();
  });

  it("offers no ink button when nothing on the page can be shown", () => {
    review([fixturePoste(3, "Évier inox", { expectedUnit: "m" })]);
    expect(screen.queryByRole("button", { name: "Ouvrir le prochain poste à décider" })).toBeNull();
  });
});
