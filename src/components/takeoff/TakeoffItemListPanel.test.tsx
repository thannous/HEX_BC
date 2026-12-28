import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AffaireItemListView } from "@/lib/takeoff/item-list-server";

import { TakeoffPageStepClaims } from "./TakeoffActivityCenterStep";
import { TakeoffItemListPanel } from "./TakeoffItemListPanel";

// Fictional affaire, fictional postes.
const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/takeoff/item-list-server", () => ({ loadAffaireItemList: load }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-dossier-item-list", () => ({ prepareDossierItemListAction: vi.fn() }));
vi.mock("@/components/takeoff/ApplyItemTemplateDialog", () => ({
  ApplyItemTemplateDialog: () => <button type="button" className="outline">Appliquer un gabarit</button>,
  ItemTemplatesUnavailable: () => null,
}));

const PROJECT = "7f0c1a52-4b8e-4c4f-9d0e-2f6b1c3a5e70";
const MEMBER = "member-1";

function poste(id: string, label: string, origin: Record<string, unknown> = { kind: "template", version: 2 }) {
  return { id, label, sections: [{ title: "Plomberie" }, { title: "Réseaux" }], expectedUnit: "m", referenceQuantity: null, origin };
}

const POSTES = [
  poste("p1", "Distribution eau froide multicouche Ø 20 mm"),
  poste("p2", "Distribution eau froide multicouche Ø 26 mm"),
  poste("p3", "Robinet de puisage", { kind: "manual", addedBy: MEMBER, addedAt: "2026-11-20T09:00:00.000Z" }),
];

function view(overrides: Partial<AffaireItemListView> = {}): AffaireItemListView {
  return {
    projectId: PROJECT, canProposeFromPlans: true, fallbackConfirmed: false, canWrite: true, templateOptions: [],
    originLine: "Liste issue du gabarit Plomberie, version 2 (3 postes).",
    current: { id: "rev-2", revision: 2, created_at: "2026-11-21T10:00:00.000Z", created_by: MEMBER, items: POSTES,
      omissions: null, templateApplication: null, personalTemplate: null },
    history: [
      { id: "rev-1", revision: 1, cause: "initial", item_count: 2, created_at: "2026-11-20T08:00:00.000Z", created_by: MEMBER,
        omissions: null, templateApplication: null, personalTemplate: null },
      { id: "rev-2", revision: 2, cause: "item_added", item_count: 3, created_at: "2026-11-21T10:00:00.000Z", created_by: MEMBER,
        omissions: null, templateApplication: null, personalTemplate: null },
    ],
    continuities: [],
    sources: { kind: "template", template: { key: "plomberie", version: 2, publicationId: null, publishedAt: null, publishedBy: null,
      title: "Plomberie" } },
    proposal: null,
    names: { [MEMBER]: "Camille Martin" },
    ...overrides,
  } as unknown as AffaireItemListView;
}

const PLAN_SETS = [{ id: "set-1", name: "Jeu de plans fictif" }];

// The states the server can return (item-list-server.ts, item-list-sources-server.ts): without a stored list the sources
// always propose a first list when they give drafts (the template's, or a DPGF's), and the plans can propose exactly
// when no usable DPGF does (canProposeFromPlans = !hasUsableDpgf); the template options are offered only then.
const firstList = (items: unknown[]) => ({ cause: "initial", basedOnRevision: 0, digest: "d".repeat(64), items, added: items,
  removed: [], changes: [], continuities: [] });
const dpgf = (useful: number) => ({ kind: "dpgf", filename: "dpgf-fictive.xlsx", decisions: { status: "applied" }, sourceFormat: "xlsx",
  projection: { counts: { source: useful + 1, useful, ambiguous: 0, missing: 0, omitted: 1, orphaned: 0 }, issues: [] } });
/** No DPGF in the dossier: the template gives the sources and proposes its list. */
const NO_DPGF = { current: null, history: [], originLine: null, proposal: firstList(POSTES.slice(0, 2)) };
/** A DPGF that provides the list: its items are proposed, the plans and the templates are not offered. */
const USABLE_DPGF = { current: null, history: [], originLine: null, canProposeFromPlans: false, templateOptions: undefined,
  sources: dpgf(2), proposal: firstList(POSTES.slice(0, 2).map((item) => ({ ...item, origin: { kind: "dpgf", rowIndex: 0 } }))) };
/** A DPGF whose rows give no item (only titles): no usable DPGF, so the plans can propose; its empty list is proposed. */
const EMPTY_DPGF = { current: null, history: [], originLine: null, sources: dpgf(0), proposal: firstList([]) };

async function renderPanel(list: AffaireItemListView, options: { dossierOrder?: boolean; query?: Record<string, string> } = {}) {
  load.mockResolvedValue(list);
  const claims = vi.fn();
  render(
    <TakeoffPageStepClaims value={claims}>
      {await TakeoffItemListPanel({ projectId: PROJECT, query: { postes: "liste", ...options.query }, planSets: PLAN_SETS,
        dossierOrder: options.dossierOrder ?? true })}
    </TakeoffPageStepClaims>,
  );
  return Object.assign(screen.getByRole("region", { name: "Postes à mesurer" }), { claimsStep: () => claims.mock.calls.length > 0 });
}

/** The ink buttons of the card: the primary variant draws them on the brand's ink. */
const inkButtons = (card: HTMLElement) => within(card).queryAllByRole("button")
  .filter((button) => !button.hidden && !button.closest("[hidden]") && button.className.includes("bg-action-primary"));

beforeEach(() => load.mockReset());

describe("TakeoffItemListPanel", () => {
  it("affiche l'origine du gabarit avec une ponctuation simple", async () => {
    const card = await renderPanel(view({ originLine: "Gabarit d’entreprise appliqué · Sanitaires · version 2." }));
    expect(within(card).getByText("Gabarit d'entreprise appliqué - Sanitaires - version 2.")).toBeVisible();
  });

  it("shows a template line's changed reference in the costing bible before the proposal is accepted", async () => {
    const before = poste("p1", "Lavabo céramique", { kind: "template", version: 2, reference: "Car.bri.250" });
    const after = poste("p1", "Lavabo céramique", { kind: "template", version: 3, reference: "K_LavCer_60" });
    const added = poste("p2", "Vasque", { kind: "template", version: 3, reference: "K_Vasque" });
    const dropped = poste("p3", "Bidet", { kind: "template", version: 3 });
    const card = await renderPanel(view({ proposal: { cause: "proposal", basedOnRevision: 2, digest: "e".repeat(64),
      items: [after, added], added: [], removed: [], continuities: [], changes: [
        { previous: before, current: after, moved: false, measurementChanged: false, referenceChanged: false, targetChanged: true, notesChanged: false },
        { previous: { ...added, origin: { kind: "template", version: 2 } }, current: added, moved: false, measurementChanged: false,
          referenceChanged: false, targetChanged: true, notesChanged: false },
        { previous: { ...dropped, origin: { kind: "template", version: 2, reference: "Bid.01" } }, current: dropped, moved: false,
          measurementChanged: false, referenceChanged: false, targetChanged: true, notesChanged: false },
      ] } } as never));
    const proposal = within(card).getByRole("region", { name: "Révision proposée" });
    expect(within(proposal).getByText(/3 modifiés/)).toBeVisible();
    expect(within(proposal).getByText("Référence : Car.bri.250 → K_LavCer_60")).toBeVisible();
    expect(within(proposal).getByText("Référence ajoutée : K_Vasque")).toBeVisible();
    expect(within(proposal).getByText("Référence retirée : Bid.01")).toBeVisible();
  });

  it("says the revision and the count beside the title, and who saved the list on one line", async () => {
    const card = await renderPanel(view());
    expect(within(card).getByText("3 postes - révision 2")).toBeVisible();
    const saved = within(card).getByText(/^Enregistrée le .* par Camille Martin$/);
    // Cut to one line when the card is narrow: the whole sentence stays readable in its title.
    expect(saved).toHaveAttribute("title", saved.textContent);
  });

  it("lists the postes, the designation whole, each origin in the words of the list", async () => {
    const card = await renderPanel(view());
    const table = within(card).getByRole("table", { name: "Postes à mesurer" });
    expect(within(table).getByRole("rowheader", { name: "Distribution eau froide multicouche Ø 26 mm" })).toBeVisible();
    expect(within(table).getByRole("row", { name: /^Robinet de puisage/ })).toHaveTextContent(/Ajouté par Camille Martin le /);
    expect(within(table).getByRole("row", { name: /Ø 20 mm/ })).toHaveTextContent("Gabarit, version 2");
    expect(within(card).getByRole("region", { name: "Liste des postes à mesurer" })).toContainElement(table);
  });

  // The register's rule for columns, read over the whole list: a column that says nothing, or only what the line above
  // the table says, is not shown; a mixed list keeps it.
  it("shows « Référence quantitative » and « Origine » only when they tell the list's items apart", async () => {
    const headers = (card: HTMLElement) => within(within(card).getByRole("table", { name: "Postes à mesurer" }))
      .getAllByRole("columnheader").map((header) => header.textContent);
    // No item carries a reference; a template's items and one added by hand.
    let card = await renderPanel(view());
    expect(headers(card)).toEqual(["Poste", "Section", "Unité", "Origine"]);
    cleanup();
    // Every item from the template version the line above names, one of them with a reference past the first page.
    const fromTemplate = Array.from({ length: 30 }, (_, index) => ({ ...poste(`t${index}`, `Poste fictif ${index + 1}`),
      referenceQuantity: index === 28 ? 4 : null }));
    card = await renderPanel(view({ current: { ...view().current!, items: fromTemplate } as unknown as AffaireItemListView["current"] }));
    expect(within(card).getByText("Liste issue du gabarit Plomberie, version 2 (3 postes).")).toBeVisible();
    expect(headers(card)).toEqual(["Poste", "Section", "Unité", "Référence quantitative"]);
    expect(within(card).queryByText("Gabarit, version 2")).toBeNull();
    cleanup();
    // The same items under a line that names another version: the column says something the line does not.
    card = await renderPanel(view({ originLine: "Liste issue du gabarit Plomberie, version 3 (30 postes).",
      current: { ...view().current!, items: fromTemplate } as unknown as AffaireItemListView["current"],
      sources: { kind: "template", template: { key: "plomberie", version: 3, publicationId: null, publishedAt: null,
        publishedBy: null, title: "Plomberie" } } as AffaireItemListView["sources"] }));
    expect(headers(card)).toContain("Origine");
    cleanup();
    // A line naming version 20 does not say version 2: the whole number counts, not its first figures.
    card = await renderPanel(view({ originLine: "Liste issue du gabarit Plomberie, version 20 (30 postes).",
      current: { ...view().current!, items: fromTemplate } as unknown as AffaireItemListView["current"],
      sources: { kind: "template", template: { key: "plomberie", version: 20, publicationId: null, publishedAt: null,
        publishedBy: null, title: "Plomberie" } } as AffaireItemListView["sources"] }));
    expect(headers(card)).toContain("Origine");
  });

  it("keeps every action of a saved list in outline: the page's next step is the reading's", async () => {
    const card = await renderPanel(view());
    expect(inkButtons(card)).toEqual([]);
    expect(card.claimsStep()).toBe(false);
    fireEvent.click(within(card).getByRole("button", { name: "Proposer depuis les plans" }));
    expect(within(card).getByRole("button", { name: "Proposer les postes depuis les plans" })).toBeVisible();
    expect(inkButtons(card)).toEqual([]);
  });

  it("opens the plans' form when the address names the dossier's plans, a list saved or not, without ink", async () => {
    const card = await renderPanel(view(), { query: { dossierPlans: "set-1" } });
    expect(within(card).getByRole("button", { name: "Proposer depuis les plans" })).toHaveAttribute("aria-expanded", "true");
    expect(within(card).getByRole("button", { name: "Proposer les postes depuis les plans" })).toBeVisible();
    expect(within(card).getByRole("combobox", { name: "Jeu de plans pour la proposition" })).toHaveValue("set-1");
    expect(inkButtons(card)).toEqual([]);
  });

  it("without a DPGF, gives the ink to proposing from the plans, open in place, the template beside it in outline", async () => {
    const card = await renderPanel(view(NO_DPGF as Partial<AffaireItemListView>));
    expect(within(card).getByRole("button", { name: "Proposer depuis les plans" })).toHaveAttribute("aria-expanded", "true");
    expect(inkButtons(card).map((button) => button.textContent)).toEqual(["Proposer les postes depuis les plans"]);
    expect(within(card).getByRole("button", { name: "Appliquer un gabarit" })).toBeVisible();
    // In the dossier's order the template's own list is not recorded as it is: it is applied, or the plans propose.
    expect(within(card).queryByRole("button", { name: "Enregistrer la liste proposée" })).toBeNull();
    expect(card.claimsStep()).toBe(true);
  });

  it("with a DPGF that gives no item, still gives the ink to the plans and keeps recording its list quiet beside it", async () => {
    const card = await renderPanel(view(EMPTY_DPGF as unknown as Partial<AffaireItemListView>));
    expect(within(card).getByRole("button", { name: "Proposer les postes depuis les plans" })).toBeVisible();
    expect(within(card).getByRole("button", { name: "Enregistrer la liste proposée" })).toBeVisible();
    expect(inkButtons(card).map((button) => button.textContent)).toEqual(["Proposer les postes depuis les plans"]);
  });

  it("gives the ink to recording the list a usable DPGF proposes: the plans do not propose then", async () => {
    const card = await renderPanel(view(USABLE_DPGF as unknown as Partial<AffaireItemListView>));
    expect(within(card).queryByRole("button", { name: "Proposer depuis les plans" })).toBeNull();
    expect(inkButtons(card).map((button) => button.textContent)).toEqual(["Enregistrer la liste proposée"]);
    expect(card.claimsStep()).toBe(true);
    const row = within(card).getByRole("row", { name: /Ø 20 mm/ });
    expect(row).toHaveTextContent("Ligne importée 1");
    expect(row).not.toHaveTextContent("Proposé");
  });

  it("outside the dossier's order, gives the ink to recording the template's list: the plans do not propose", async () => {
    const card = await renderPanel(view(NO_DPGF as Partial<AffaireItemListView>), { dossierOrder: false });
    expect(within(card).queryByRole("button", { name: "Proposer depuis les plans" })).toBeNull();
    expect(inkButtons(card).map((button) => button.textContent)).toEqual(["Enregistrer la liste proposée"]);
    expect(within(card).getByText("Gabarit indicatif de plomberie - 2 postes, non enregistrée")).toBeVisible();
  });

  it("opens the form that adds a poste in place, its confirm in outline, and closes it back to its button", async () => {
    const card = await renderPanel(view());
    const toggle = within(card).getByRole("button", { name: "Ajouter un poste" });
    expect(within(card).queryByRole("form", { name: "Ajouter un poste" })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const form = within(card).getByRole("form", { name: "Ajouter un poste" });
    expect(within(form).getByRole("textbox", { name: "Désignation" })).toBeRequired();
    expect(within(form).getByRole("button", { name: "Ajouter le poste" })).not.toHaveClass("bg-action-primary");
    fireEvent.click(within(form).getByRole("button", { name: "Annuler" }));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
    expect(within(card).queryByRole("form", { name: "Ajouter un poste" })).toBeNull();
  });

  it("offers no form to a reader who cannot write the list", async () => {
    const card = await renderPanel(view({ canWrite: false }));
    expect(within(card).queryByRole("button", { name: "Ajouter un poste" })).toBeNull();
    expect(within(card).queryByRole("button", { name: "Proposer depuis les plans" })).toBeNull();
  });

  it("folds the history behind the page's disclosure row, with its count", async () => {
    const card = await renderPanel(view());
    const history = within(card).getByRole("button", { name: "Historique de la liste 2 révisions" });
    expect(history).toHaveAttribute("aria-expanded", "false");
    expect(within(card).getByText(/Révision 2 - Poste ajouté - 3 postes/)).not.toBeVisible();
    fireEvent.click(history);
    expect(within(card).getByText(/Révision 2 - Poste ajouté - 3 postes/)).toBeVisible();
  });
});
