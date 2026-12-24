import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const { push, fetchDetails } = vi.hoisted(() => ({ push: vi.fn(), fetchDetails: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean }) => (
    <a data-prefetch={String(prefetch)} {...props} />
  ),
  useFeedbackRouter: () => ({ push }),
}));
vi.mock("@/app/dashboard/affaires/_actions/dense-table-expand", () => ({ fetchAffaireDenseExpandData: fetchDetails }));

import { AffairesCardList } from "./AffairesCardList";
import { AffairesDenseTable } from "./AffairesDenseTable";
import type { AffaireListItem } from "./types";

const draft: AffaireListItem = {
  projectId: "p-draft",
  projectName: "Résidence des Tilleuls",
  projectReference: "RT-2026-04",
  projectClient: "Bailleur fictif",
  isFavorite: false,
  versionCount: 1,
  hasCurrentVersion: true,
  currentVersionId: "v-draft",
  currentVersionNumber: 1,
  currentStatus: "draft",
  currentTotalHtCents: 123456,
  currentCurrency: "EUR",
  currentUpdatedAt: "2026-12-04T10:00:00.000Z",
  acceptedVersionId: null,
  acceptedVersionNumber: null,
  hasDpgf: false,
  currentApprovalStatus: null,
};

const sent: AffaireListItem = {
  ...draft,
  projectId: "p-sent",
  projectName: "Groupe scolaire du Parc",
  projectReference: null,
  projectClient: null,
  versionCount: 3,
  currentVersionId: "v-sent",
  currentVersionNumber: 3,
  currentStatus: "sent",
  currentTotalHtCents: 9900,
  currentCurrency: "USD",
  acceptedVersionId: "v-accepted",
  acceptedVersionNumber: 2,
  currentApprovalStatus: "required",
};

const handlers = { onToggleFavorite: vi.fn(), favoritePendingIds: [] as string[], onToggleProjectSelection: vi.fn() };

describe("the table of affaires", () => {
  it("gives each affaire one line: name and client, reference, state, version, total and change date", () => {
    render(<AffairesDenseTable items={[draft, sent]} emptyVariant="filtered" {...handlers} />);
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Détails", "Sélection", "Affaire", "Référence", "État", "Version", "Total HT", "Modifiée", "Actions",
    ]);

    const draftRow = within(table).getByRole("row", { name: /Résidence des Tilleuls/ });
    expect(within(draftRow).getByRole("link", { name: "Résidence des Tilleuls Bailleur fictif" }))
      .toHaveAttribute("href", "/dashboard/affaires/p-draft");
    expect(draftRow).toHaveTextContent("RT-2026-04");
    expect(draftRow).toHaveTextContent("Brouillon");
    expect(within(draftRow).getByRole("cell", { name: "V1" })).toBeVisible();
    expect(within(draftRow).getByRole("cell", { name: /1\s234,56\s€/ })).toBeVisible();

    const sentRow = within(table).getByRole("row", { name: /Groupe scolaire du Parc/ });
    expect(sentRow).toHaveTextContent("Envoyé");
    expect(sentRow).toHaveTextContent("À valider");
    expect(within(sentRow).getByRole("cell", { name: "V3 · V2 acceptée" })).toBeVisible();
    expect(within(sentRow).getByRole("cell", { name: "$99.00" })).toBeVisible();
  });

  it("selects drafts only, opens an affaire from its row and unfolds its details", async () => {
    fetchDetails.mockResolvedValue({
      summary: {
        currentVersion: { id: "v-draft", versionNumber: 1, status: "draft", totalHtCents: 123456, marginPercent: 18.5 },
        acceptedVersion: null,
        lineCount: 12,
      },
      dpgfSource: null,
    });
    render(<AffairesDenseTable items={[draft, sent]} emptyVariant="filtered" expert {...handlers} />);

    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    await userEvent.click(screen.getByRole("checkbox", { name: "Sélectionner l'affaire Résidence des Tilleuls" }));
    expect(handlers.onToggleProjectSelection).toHaveBeenCalledWith("p-draft");
    expect(push).not.toHaveBeenCalled();

    await userEvent.click(screen.getByText("RT-2026-04"));
    expect(push).toHaveBeenCalledWith("/dashboard/affaires/p-draft");

    const unfold = screen.getByRole("button", { name: "Déplier les détails de l’affaire Résidence des Tilleuls" });
    await userEvent.click(unfold);
    expect(fetchDetails).toHaveBeenCalledWith("p-draft");
    expect(await screen.findByText("18,5 %")).toBeVisible();
    expect(screen.queryByRole("term", { name: "Total HT" })).toBeNull();
    expect(screen.queryByText("Version courante")).toBeNull();
    expect(screen.getByText("Aucune DPGF importée")).toBeVisible();
    expect(screen.getByRole("link", { name: "Éditer le chiffrage de l’affaire Résidence des Tilleuls" })).toHaveAttribute("href", "/dashboard/estimates/v-draft/edit");
    expect(screen.getByRole("button", { name: "Replier les détails de l’affaire Résidence des Tilleuls" }))
      .toHaveAttribute("aria-expanded", "true");
  });

  it("keeps the margin, the line count, the accepted total and the DPGF file to the expert mode", async () => {
    fetchDetails.mockResolvedValue({
      summary: {
        currentVersion: { id: "v-sent", versionNumber: 3, status: "sent", totalHtCents: 9900, marginPercent: 18.5 },
        acceptedVersion: { id: "v-accepted", versionNumber: 2, totalHtCents: 8800 },
        lineCount: 12,
      },
      dpgfSource: { filename: "dpgf-fictive.xlsx", sourceFormat: "xlsx", rowCount: 40, importStatus: "done",
        mappingStatus: "partial", importedAt: "2026-12-01T10:00:00.000Z" },
    });
    const unfold = async () => {
      await userEvent.click(screen.getByRole("button", { name: "Déplier les détails de l’affaire Groupe scolaire du Parc" }));
      return screen.findAllByRole("term");
    };
    const terms = () => screen.getAllByRole("term").map((term) => term.textContent);

    const { unmount } = render(<AffairesDenseTable items={[draft, sent]} emptyVariant="filtered" {...handlers} />);
    await unfold();
    expect(terms()).toEqual(["Versions"]);
    expect(screen.getByRole("table")).not.toHaveTextContent(/18\.5|dpgf-fictive|Partielles|88,00/);
    expect(screen.getByText("V3 · V2 acceptée")).toBeVisible();
    expect(screen.queryByText(/99,00\s*€/)).toBeNull();
    expect(screen.getByText("DPGF importée")).toBeVisible();
    unmount();

    render(<AffairesDenseTable items={[draft, sent]} emptyVariant="filtered" expert {...handlers} />);
    await unfold();
    expect(terms()).toEqual(expect.arrayContaining(["Marge", "Lignes", "Fichier", "Import", "Colonnes"]));
    expect(screen.getByText("18,5 %")).toBeVisible();
    expect(screen.getByText("Partielles")).toBeVisible();
    expect(screen.getByText(/^V2 · 88,00/)).toBeVisible();
  });

  it("keeps a different version and amount returned when opening details", async () => {
    fetchDetails.mockResolvedValue({
      summary: {
        currentVersion: { id: "v-new", versionNumber: 2, status: "draft", totalHtCents: 5000, marginPercent: null },
        acceptedVersion: null, lineCount: 1,
      },
      dpgfSource: null,
    });
    render(<AffairesDenseTable items={[draft]} emptyVariant="filtered" {...handlers} />);
    await userEvent.click(screen.getByRole("button", { name: /Déplier les détails/ }));
    expect(await screen.findByText("V2 · Brouillon")).toBeVisible();
    expect(screen.getByText(/50,00\s*€/)).toBeVisible();
  });

  it("shows the manager's queue only when it is given, and filters with it", async () => {
    const { rerender } = render(<AffairesDenseTable items={[draft]} emptyVariant="filtered" {...handlers} />);
    expect(screen.queryByRole("group", { name: "Filtrer par relance manager" })).not.toBeInTheDocument();

    const onFilterChange = vi.fn();
    rerender(
      <AffairesDenseTable
        items={[draft]}
        emptyVariant="filtered"
        {...handlers}
        managerQueue={{
          filter: "all",
          onFilterChange,
          state: "ready",
          summary: { counts: { followUp: 2, reservations: 1, revalidation: 0 }, incompleteCount: 0 } as never,
        }}
      />,
    );
    const chips = await screen.findByRole("group", { name: "Filtrer par relance manager" });
    expect(within(chips).getByRole("button", { name: "Toutes" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(chips).getByRole("button", { name: /^À relancer\s*2$/ }));
    expect(onFilterChange).toHaveBeenCalledWith("follow_up");
  });

  it("selects the drafts shown from its header, and says when only some are", async () => {
    const onToggle = vi.fn();
    const ref = { current: null };
    const { rerender } = render(<AffairesDenseTable items={[draft, sent]} emptyVariant="filtered" {...handlers}
      draftSelection={{ ref, state: "some", onToggle }} />);
    const all = screen.getByRole("checkbox", { name: "Sélectionner les brouillons affichés" });
    expect(all).toBePartiallyChecked();
    await userEvent.click(all);
    expect(onToggle).toHaveBeenCalledTimes(1);
    rerender(<AffairesDenseTable items={[draft, sent]} emptyVariant="filtered" {...handlers} draftSelection={{ ref, state: "all", onToggle }} />);
    expect(all).toBeChecked();
  });

  it("offers to create the first affaire across the register", async () => {
    render(<AffairesDenseTable items={[]} emptyVariant="no-data" createHref="/dashboard/affaires/new" {...handlers} />);
    const title = await screen.findByRole("heading", { name: "Créez votre première affaire" });
    expect(title.closest("td")).toHaveAttribute("colspan", "9");
    expect(screen.getByRole("link", { name: "Nouvelle affaire" })).toHaveAttribute("href", "/dashboard/affaires/new");
  });
});

describe("the cards of affaires", () => {
  it("explains an empty search on narrow screens", async () => {
    render(<AffairesCardList items={[]} emptyVariant="filtered" createHref="/dashboard/affaires/new" {...handlers} />);
    expect(await screen.findByRole("heading", { name: "Aucune affaire trouvée" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Nouvelle affaire" })).not.toBeInTheDocument();
  });

  it("reads each affaire in the table's order, its total marked HT", () => {
    render(<AffairesCardList items={[draft, sent]} emptyVariant="filtered" {...handlers} />);
    const cards = within(screen.getByRole("list", { name: "Affaires" })).getAllByRole("listitem");
    expect(cards).toHaveLength(2);
    const first = within(cards[0]!);
    expect(first.getByRole("heading", { name: "Résidence des Tilleuls" })).toBeVisible();
    expect(cards[0]!.textContent).toMatch(/Bailleur fictif.*RT-2026-04.*Brouillon.*V1.*1\s234,56\s€ HT/);
    expect(first.getByRole("checkbox", { name: "Sélectionner l'affaire Résidence des Tilleuls" })).toBeVisible();
    expect(within(cards[1]!).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(cards[1]!).getByText("$99.00 HT")).toBeVisible();
  });
});
