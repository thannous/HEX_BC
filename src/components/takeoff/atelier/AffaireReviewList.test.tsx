import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import { fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading, FIXTURE_ITEM_PROJECT } from "@/lib/takeoff/item-table.test-fixtures";

import type { AtelierReviewNavigation } from "../atelier-review-navigation";
import { AffaireReviewList, reviewRowActions } from "./AffaireReviewList";

// Fictional posts of a fictional affaire: a measured pipe, a basin searched but not found, a sink nobody read yet.
function review(items = [fixturePoste(1, "Conduite cuivre Ø 22 mm"), fixturePoste(2, "Lavabo PMR"), fixturePoste(3, "Évier inox", { expectedUnit: "m" })]) {
  const data = fixtureItemTable({ items, readings: [
    fixtureReading(1, "plan-rdc", fixtureAnswer("measured", 6)),
    fixtureReading(2, "plan-rdc", fixtureAnswer("not_found", null)),
  ].filter(reading => items.some(({ id }) => id === reading.itemId)) });
  const navigation = { open: vi.fn(), openCount: vi.fn(), filter: vi.fn(), paginate: vi.fn() };
  const sheetName = (_answerId: string, page: number) => `Plan RDC · p. ${page}`;
  render(<AffaireReviewList projectId={FIXTURE_ITEM_PROJECT} name="Résidence des Tilleuls" acceptedAmount={null} data={data} error={null}
    address={readItemTableAddress(new URLSearchParams(), "poste")} navigation={navigation as unknown as AtelierReviewNavigation}
    opener={{ itemId: null, ref: createRef() }} sheetName={sheetName} pilot={null} />);
  return { data, navigation, sheetName };
}

const row = (label: string) => screen.getByRole("row", { name: new RegExp(label) });

describe("the affaire's review list", () => {
  it("reads each post first and ends its row with the ways onto the plan it has", () => {
    const { data, sheetName } = review();
    expect(screen.getByRole("heading", { level: 1, name: "Revue de l’affaire" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Retour aux métrés" }).getAttribute("href")).toBe(`/dashboard/affaires/${FIXTURE_ITEM_PROJECT}/takeoff`);
    const pipe = within(row("Conduite cuivre"));
    expect(pipe.getByRole("rowheader").textContent).toBe("Conduite cuivre Ø 22 mm");
    expect(pipe.getByRole("button", { name: "Vue du plan" }).getAttribute("title")).toBe("Plan RDC · p. 1");
    expect(pipe.getByRole("button", { name: "Compter les symboles de « Conduite cuivre Ø 22 mm »" })).toBeTruthy();
    const basin = within(row("Lavabo PMR"));
    expect(basin.queryByRole("button", { name: "Vue du plan" })).toBeNull();
    expect(basin.getByRole("button", { name: "Compter les symboles de « Lavabo PMR »" }).textContent).toBe("Compter");
    expect(within(row("Évier inox")).queryAllByRole("button")).toEqual([]);
    const [pipeLine] = data.page.lines;
    expect(reviewRowActions(pipeLine, sheetName)).toMatchObject({ plan: { itemId: pipeLine.itemId, page: 1 }, sheets: ["Plan RDC · p. 1"] });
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

  it("offers no ink button when nothing on the page can be shown", () => {
    review([fixturePoste(3, "Évier inox", { expectedUnit: "m" })]);
    expect(screen.queryByRole("button", { name: "Ouvrir le prochain poste à décider" })).toBeNull();
  });
});
