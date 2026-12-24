import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendFindDecision } from "@/lib/takeoff/item-table-client";
import type { FindsView, UnlistedFind } from "@/lib/takeoff/unlisted-finds";

vi.mock("@/lib/takeoff/item-table-client", () => ({ sendFindDecision: vi.fn() }));

import { UnlistedFinds } from "./UnlistedFinds";

const JOB = "00000000-0000-4000-8000-000000000001";
const PLAN = "00000000-0000-4000-8000-000000000002";
const FILE = "00000000-0000-4000-8000-000000000003";

const find = (index: number): UnlistedFind => ({ jobId: JOB, index, planKey: PLAN, fileId: FILE, documentId: null,
  planName: "Plan fictif niveau 1.pdf", page: index + 1, designation: `Ouvrage fictif ${index + 1}`,
  evidence: `Symbole repéré près de la gaine ${index + 1}` });

const view = (count: number, canWrite = true): FindsView => ({ canWrite, revisionId: null, revision: 1, originLine: null,
  sections: [], finds: Array.from({ length: count }, (_, index) => find(index)), decisions: [], notices: [] });

function renderFinds(count: number, canWrite = true) {
  return render(<UnlistedFinds view={view(count, canWrite)} projectId="project" planKey={null}
    refresh={async () => undefined} measure={() => undefined} />);
}

const items = () => within(screen.getByRole("region", { name: /Ouvrages vus sur le plan, hors liste/ })).getAllByRole("listitem");

function addOne() {
  fireEvent.click(screen.getByRole("button", { name: "Ajouter à la liste" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Unité"), { target: { value: "u" } });
  fireEvent.click(dialog.getByRole("button", { name: "Confirmer l’ajout" }));
}

afterEach(cleanup);

describe("UnlistedFinds", () => {
  it("ignore la réponse du premier ajout quand le second est déjà confirmé", async () => {
    const measure = vi.fn();
    const first = Promise.withResolvers<{ itemIds: string[] }>();
    const ids = ["00000000-0000-4000-8000-000000000021", "00000000-0000-4000-8000-000000000022"];
    vi.mocked(sendFindDecision).mockReturnValueOnce(first.promise).mockResolvedValueOnce({ itemIds: [ids[1]] });
    const panel = (data?: FindsView) => <UnlistedFinds view={data} projectId="project" planKey={PLAN}
      refresh={async () => undefined} measure={measure} />;
    const decisions = ids.map((itemId, index) => ({ ...find(index), id: itemId, itemId, author: "Camille",
      date: "2026-03-03T11:00:00Z", reason: null, detail: null }));
    const { rerender } = render(panel(view(1)));
    addOne();
    rerender(panel());
    rerender(panel({ ...view(0), revision: 2, revisionId: FILE, finds: [find(1)], decisions: [decisions[0]] }));
    addOne();
    await screen.findByText("Un poste ajouté à la liste. Aucune mesure lancée.");
    rerender(panel({ ...view(0), revision: 3, revisionId: JOB, decisions }));
    await act(async () => first.resolve({ itemIds: [ids[0]] }));
    fireEvent.click(screen.getByRole("button", { name: /Mesurer les postes ajoutés/ }));
    expect(measure).toHaveBeenCalledWith(PLAN, decisions[1].planName, [ids[1]]);
  });

  it("propose uniquement les ajouts confirmés par la lecture courante et autorisés sur ce plan", async () => {
    const measure = vi.fn();
    const item = "00000000-0000-4000-8000-000000000005";
    vi.mocked(sendFindDecision).mockResolvedValueOnce({ itemIds: [item] });
    const panel = (data?: FindsView, member = "premier") =>
      <UnlistedFinds key={member} view={data} projectId="project" planKey={PLAN} refresh={async () => undefined} measure={measure} />;
    const { rerender } = render(panel(view(1)));
    addOne();
    await screen.findByText("Un poste ajouté à la liste. Aucune mesure lancée.");
    const decision = { ...find(0), id: JOB, itemId: item, date: "2026-03-03T11:00:00Z", author: "Camille", reason: null, detail: null };
    const accepted = { ...view(0), revisionId: FILE, revision: 2, decisions: [decision] };
    const action = { name: /Mesurer les postes ajoutés/ };
    for (const reading of [undefined, { ...accepted, canWrite: false }, { ...accepted, revisionId: null },
      { ...accepted, decisions: [{ ...decision, itemId: FILE }] }, { ...accepted, decisions: [{ ...decision, planKey: FILE }] }]) {
      rerender(panel(reading));
      expect(screen.queryByRole("button", action)).toBeNull();
    }
    rerender(panel(accepted));
    expect(measure).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", action));
    expect(measure).toHaveBeenCalledWith(PLAN, decision.planName, [item]);
    rerender(panel(accepted, "autre"));
    expect(screen.queryByRole("button", action)).toBeNull();
  });

  it("shows the first five finds and unfolds the rest on demand", () => {
    renderFinds(8);
    expect(screen.getByRole("heading", { name: "Ouvrages vus sur le plan, hors liste (8)" })).toBeInTheDocument();
    expect(items()).toHaveLength(5);
    expect(screen.queryByText("Ouvrage fictif 6")).toBeNull();

    const more = screen.getByRole("button", { name: "Afficher les 3 autres ouvrages" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(more);
    expect(items()).toHaveLength(8);
    const fold = screen.getByRole("button", { name: "Replier la liste des ouvrages" });
    expect(fold).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(fold);
    expect(items()).toHaveLength(5);
  });

  it("never folds away a ticked find, so the bulk gesture acts only on finds in sight", () => {
    renderFinds(7);
    fireEvent.click(screen.getByRole("button", { name: "Afficher les 2 autres ouvrages" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Sélectionner l’ouvrage « Ouvrage fictif 7 »" }));
    fireEvent.click(screen.getByRole("button", { name: "Replier la liste des ouvrages" }));
    expect(screen.getByText("Ouvrage fictif 7")).toBeInTheDocument();
    expect(screen.queryByText("Ouvrage fictif 6")).toBeNull();
    expect(screen.getByRole("button", { name: "Afficher l’autre ouvrage" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ajouter les 1 ouvrages à la liste" })).toBeInTheDocument();
  });

  it("leaves out the plan's name when every find comes from the one plan the page shows, keeping its page", () => {
    render(<UnlistedFinds view={view(2)} projectId="project" planKey={null} onePlanShown
      refresh={async () => undefined} measure={() => undefined} />);
    const [first] = items();
    expect(first).not.toHaveTextContent("Plan fictif niveau 1.pdf");
    expect(within(first).getByText("page 1")).toBeInTheDocument();
    expect(within(first).getByRole("link", { name: "Voir le plan — page 1" })).toBeInTheDocument();
    cleanup();
    // Finds from two plans: each says which.
    const other = { ...find(1), planKey: "00000000-0000-4000-8000-000000000004", planName: "Plan fictif niveau 2.pdf" };
    render(<UnlistedFinds view={{ ...view(1), finds: [find(0), other] }} projectId="project" planKey={null} onePlanShown
      refresh={async () => undefined} measure={() => undefined} />);
    expect(items()[1]).toHaveTextContent("Plan fictif niveau 2.pdf · page 2");
  });

  it("offers no fold for five finds or fewer, and keeps the plan, its page and what was seen reachable", () => {
    renderFinds(5);
    expect(items()).toHaveLength(5);
    expect(screen.queryByRole("button", { name: /Afficher|Replier/ })).toBeNull();
    const first = items()[0];
    // Read on the line itself, whole: nothing waits in a title a pen cannot hover.
    expect(within(first).getByText("Plan fictif niveau 1.pdf · page 1")).toBeVisible();
    expect(within(first).getByText("Symbole repéré près de la gaine 1")).toBeVisible();
    expect(first.querySelector("[title]")).toBeNull();
    expect(within(first).getByRole("link", { name: "Voir le plan — Plan fictif niveau 1.pdf · page 1" }).getAttribute("href"))
      .toBe(`/api/takeoff/jobs/${JOB}/vector-plans/${FILE}#page=1`);
  });

  it.each([
    ["Ajouter à la liste", "Ajouter à la liste"],
    ["Écarter", "Écarter l’ouvrage"],
  ])("repeats where the find was seen and what was read in the « %s » dialog", async (gesture, title) => {
    const long = { ...find(0), evidence: "Symbole fictif repéré près de la gaine technique du palier, au droit de la trémie, avec un repère de légende illisible" };
    render(<UnlistedFinds view={{ ...view(1), finds: [long] }} projectId="project" planKey={null}
      refresh={async () => undefined} measure={() => undefined} />);
    if (gesture === "Écarter") {
      await userEvent.click(within(items()[0]).getByRole("button", { name: `Actions pour ${long.designation}` }));
      await userEvent.click(await screen.findByRole("menuitem", { name: gesture }));
    } else fireEvent.click(within(items()[0]).getByRole("button", { name: gesture }));
    const dialog = await screen.findByRole("dialog", { name: title });
    expect(within(dialog).getByText("Plan fictif niveau 1.pdf · page 1")).toBeVisible();
    expect(within(dialog).getByText(long.evidence)).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
