import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AffaireItemListView } from "@/lib/takeoff/item-list-server";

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

async function renderPanel(list: AffaireItemListView, options: { dossierOrder?: boolean } = {}) {
  load.mockResolvedValue(list);
  render(await TakeoffItemListPanel({ projectId: PROJECT, query: { postes: "liste" }, planSets: PLAN_SETS, dossierOrder: options.dossierOrder ?? true }));
  return screen.getByRole("region", { name: "Postes à mesurer" });
}

/** The ink buttons of the card: the primary variant draws them on the brand's ink. */
const inkButtons = (card: HTMLElement) => within(card).queryAllByRole("button")
  .filter((button) => !button.hidden && !button.closest("[hidden]") && button.className.includes("bg-action-primary"));

beforeEach(() => load.mockReset());

describe("TakeoffItemListPanel", () => {
  it("says the revision and the count beside the title, and who saved the list on one line", async () => {
    const card = await renderPanel(view());
    expect(within(card).getByText("3 postes · révision 2")).toBeVisible();
    const saved = within(card).getByText(/^Enregistrée le .* par Camille Martin$/);
    expect(saved).toHaveAttribute("data-slot", "one-line");
    expect(saved).toHaveAttribute("title", saved.textContent);
  });

  it("lists the postes on the register table, the designation whole, the origin as a sign when it tells a state", async () => {
    const card = await renderPanel(view());
    const table = within(card).getByRole("table", { name: "Postes à mesurer" });
    expect(table).toHaveClass("register-table");
    expect(table).toHaveAttribute("data-register", "synthese");
    expect(within(table).getByRole("rowheader", { name: "Distribution eau froide multicouche Ø 26 mm" })).toBeVisible();
    const manual = within(table).getByRole("row", { name: /^Robinet de puisage/ });
    expect(manual.querySelector("[data-slot='state-sign'][data-kind='manual']")).not.toBeNull();
    expect(manual).toHaveTextContent("Saisi à la main par Camille Martin");
    const fromTemplate = within(table).getByRole("row", { name: /Ø 20 mm/ });
    expect(fromTemplate.querySelector("[data-slot='state-sign']")).toBeNull();
    expect(fromTemplate).toHaveTextContent("Gabarit, version 2");
  });

  it("keeps every action of a saved list in outline: the page's next step is the reading's", async () => {
    const card = await renderPanel(view());
    expect(inkButtons(card)).toEqual([]);
    fireEvent.click(within(card).getByRole("button", { name: "Proposer depuis les plans" }));
    expect(within(card).getByRole("button", { name: "Proposer les postes depuis les plans" })).toBeVisible();
    expect(inkButtons(card)).toEqual([]);
  });

  it("gives the ink to proposing from the plans, open in place, when the affaire has no list yet", async () => {
    const card = await renderPanel(view({ current: null, history: [], originLine: null }));
    const propose = within(card).getByRole("button", { name: "Proposer depuis les plans" });
    expect(propose).toHaveAttribute("aria-expanded", "true");
    expect(inkButtons(card).map((button) => button.textContent)).toEqual(["Proposer les postes depuis les plans"]);
  });

  it("gives the ink to recording the proposed list rather than to the plans: one creating step, not both", async () => {
    const proposal = { cause: "initial", basedOnRevision: 0, digest: "d".repeat(64), items: POSTES.slice(0, 2), added: [],
      removed: [], changes: [], continuities: [] };
    const card = await renderPanel(view({ current: null, history: [], originLine: null, proposal,
      sources: { kind: "dpgf", filename: "dpgf-fictive.xlsx", decisions: { status: "applied" }, sourceFormat: "xlsx",
        projection: { counts: { source: 2, useful: 2, ambiguous: 0, missing: 0, omitted: 0, orphaned: 0 }, issues: [] } },
    } as unknown as Partial<AffaireItemListView>));
    expect(inkButtons(card).map((button) => button.textContent)).toEqual(["Enregistrer la liste proposée"]);
    expect(within(card).getByRole("button", { name: "Proposer depuis les plans" })).toHaveAttribute("aria-expanded", "false");
    // Items of a list not saved yet are proposed: the kit's sign says it.
    const row = within(card).getByRole("row", { name: /Ø 20 mm/ });
    expect(row.querySelector("[data-slot='state-sign'][data-kind='proposed']")).not.toBeNull();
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
    expect(card.querySelector("details")).toBeNull();
    fireEvent.click(history);
    expect(within(card).getByText(/Révision 2 · Poste ajouté · 3 postes/)).toBeVisible();
  });
});
