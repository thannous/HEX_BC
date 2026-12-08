import { useEffect, type PropsWithChildren } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fixtureItemId, FIXTURE_ITEM_PROJECT } from "@/lib/takeoff/item-table.test-fixtures";
import type { FindsView, UnlistedFind } from "@/lib/takeoff/unlisted-finds";

import { AnalysisReviewFindings } from "./AnalysisReviewFindings";
import { PlanPageTurnerContext } from "./planPageTurner";
import type { FindMeasureSelection } from "../item-table/FindMeasureDialog";

const client = vi.hoisted(() => ({ fetchUnlistedFinds: vi.fn(), sendFindDecision: vi.fn() }));
const view = vi.hoisted(() => ({ refresh: vi.fn(), measure: vi.fn() }));
vi.mock("@/lib/takeoff/item-table-client", () => client);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: view.refresh }) }));
vi.mock("./SaveFindsTemplate", () => ({ SaveFindsTemplate: () => null }));
vi.mock("../item-table/FindMeasureDialog", () => ({
  FindMeasureDialog: function MockFindMeasureDialog({ projectId, selection, onClose }: {
    projectId: string; selection: FindMeasureSelection; onClose: () => void;
  }) {
    useEffect(() => { view.measure(projectId, selection); }, [projectId, selection]);
    return <section role="dialog" aria-label="Mesure des ouvrages ajoutés">
      <button type="button" onClick={onClose}>Fermer la mesure</button>
    </section>;
  },
}));

const JOB = "10000000-0000-4000-8000-000000000001";
const PLAN = "10000000-0000-4000-8000-000000000002";
const FILE = "10000000-0000-4000-8000-000000000003";
const FIRST_REVISION = "10000000-0000-4000-8000-000000000004";
const NEW_REVISION = "10000000-0000-4000-8000-000000000005";
const PLAN_NAME = "Plan fictif du rez-de-chaussée.pdf";

function finding(index: number, designation: string): UnlistedFind {
  return { jobId: JOB, index, planKey: PLAN, fileId: FILE, documentId: null, planName: PLAN_NAME, page: index,
    designation, evidence: "Repéré sur le plan fictif." };
}

const FIRST = finding(3, "Siphon de sol");
const SECOND = finding(7, "Conduite secondaire");
const OTHER_PLAN = { ...finding(8, "Robinet d’un autre plan"), planKey: "10000000-0000-4000-8000-000000000006" };
const OTHER_JOB = { ...finding(9, "Vanne d’une autre analyse"), jobId: "10000000-0000-4000-8000-000000000007" };
const ITEM_IDS = [fixtureItemId(1), fixtureItemId(2)];
const FOUND: FindsView = { canWrite: true, revisionId: FIRST_REVISION, revision: 4, originLine: null, sections: [],
  finds: [FIRST, SECOND, OTHER_PLAN, OTHER_JOB], decisions: [], notices: [] };

beforeEach(() => {
  client.fetchUnlistedFinds.mockReset().mockResolvedValueOnce(FOUND)
    .mockResolvedValue({ ...FOUND, revisionId: NEW_REVISION, revision: 5 });
  client.sendFindDecision.mockReset().mockResolvedValue({ itemIds: ITEM_IDS });
  view.refresh.mockClear();
  view.measure.mockClear();
});
afterEach(cleanup);

function FreshCache({ children }: PropsWithChildren) {
  return <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;
}

async function openFindings() {
  const user = userEvent.setup();
  const analysis = (planKey: string) => (
    <AnalysisReviewFindings projectId={FIXTURE_ITEM_PROJECT} viewerKey="fixture:member" jobId={JOB} planKey={planKey}>
      {(findings) => findings}
    </AnalysisReviewFindings>
  );
  const { rerender } = render(analysis(PLAN), { wrapper: FreshCache });
  await user.click(await screen.findByRole("button", { name: "Autres ouvrages repérés" }));
  return { user, showPlan: (planKey: string) => rerender(analysis(planKey)) };
}

describe("AnalysisReviewFindings", () => {
  it("keeps a reducer with two connected diameters as one article", async () => {
    const source = finding(12, "Réduction DN 125/DN 100");
    client.fetchUnlistedFinds.mockReset().mockResolvedValue({ ...FOUND, finds: [source] });
    const { user } = await openFindings();
    await user.click(screen.getByRole("button", { name: "Ajouter et mesurer" }));
    const dialog = within(screen.getByRole("dialog", { name: "Ajouter et mesurer" }));
    expect(dialog.getByRole("textbox", { name: "Désignation" })).toHaveValue(source.designation);
    expect(dialog.queryByRole("group", { name: "Article 2" })).not.toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Ajouter le poste" })).toBeVisible();
  });

  it("proposes and edits one article per explicit DN and submits both under the same plan finding", async () => {
    const source = finding(12, "Évacuation EV en PVC Me DN 125 et DN 140");
    const viewOfSource = { ...FOUND, finds: [source] };
    client.fetchUnlistedFinds.mockReset().mockResolvedValueOnce(viewOfSource)
      .mockResolvedValue({ ...viewOfSource, revisionId: NEW_REVISION, revision: 5 });
    const { user } = await openFindings();
    await user.click(screen.getByRole("button", { name: "Ajouter et mesurer" }));
    const dialog = within(screen.getByRole("dialog", { name: "Ajouter et mesurer" }));
    const group = within(dialog.getByRole("group", { name: source.designation }));
    const first = within(group.getByRole("group", { name: "Article 1" }));
    const second = within(group.getByRole("group", { name: "Article 2" }));
    expect(first.getByRole("textbox", { name: "Désignation" })).toHaveValue("Évacuation EV en PVC Me – DN 125");
    expect(second.getByRole("textbox", { name: "Désignation" })).toHaveValue("Évacuation EV en PVC Me – DN 140");
    expect(first.getByRole("textbox", { name: "Unité" })).toHaveValue("m");
    expect(second.getByRole("textbox", { name: "Unité" })).toHaveValue("m");

    await user.click(first.getByRole("button", { name: "Retirer l’article" }));
    expect(group.queryByRole("button", { name: "Retirer l’article" })).not.toBeInTheDocument();
    const retained = within(group.getByRole("group", { name: "Article 1" }));
    expect(retained.getByRole("textbox", { name: "Désignation" })).toHaveFocus();
    expect(retained.getByRole("textbox", { name: "Désignation" })).toHaveValue("Évacuation EV en PVC Me – DN 140");

    await user.click(group.getByRole("button", { name: "Ajouter un article" }));
    const added = within(group.getByRole("group", { name: "Article 2" }));
    const label = added.getByRole("textbox", { name: "Désignation" });
    expect(label).toHaveFocus();
    await user.type(label, "Évacuation EV en PVC Me DN 160");
    const unit = added.getByRole("textbox", { name: "Unité" });
    await user.clear(unit);
    await user.type(unit, "ml");
    await user.click(dialog.getByRole("button", { name: "Ajouter les 2 postes" }));

    expect(await screen.findByRole("dialog", { name: "Mesure des ouvrages ajoutés" })).toBeVisible();
    expect(client.sendFindDecision).toHaveBeenCalledExactlyOnceWith(FIXTURE_ITEM_PROJECT, {
      kind: "add", intentKey: expect.any(String), expectedRevision: FOUND.revision,
      entries: [
        { jobId: JOB, index: source.index, article: 1, label: "Évacuation EV en PVC Me – DN 140", unit: "m",
          qualifiers: { network: "EV", material: "PVC Me", diameter: "DN 140" }, section: { kind: "default" } },
        { jobId: JOB, index: source.index, article: 2, label: "Évacuation EV en PVC Me DN 160", unit: "ml",
          qualifiers: { network: "EV", material: "PVC Me", diameter: "DN 160" }, section: { kind: "default" } },
      ],
    });
    expect(view.measure).toHaveBeenCalledExactlyOnceWith(FIXTURE_ITEM_PROJECT,
      expect.objectContaining({ plan: PLAN, items: ITEM_IDS, revisionId: NEW_REVISION }));
  });

  it("selects and clears all scoped finds, keeping the native mixed state when individual rows change", async () => {
    const { user } = await openFindings();
    const all = screen.getByRole("checkbox", { name: "Tout sélectionner" });
    const first = screen.getByRole("checkbox", { name: "Sélectionner l’ouvrage « Siphon de sol »" });
    const second = screen.getByRole("checkbox", { name: "Sélectionner l’ouvrage « Conduite secondaire »" });
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    expect(screen.queryByRole("checkbox", { name: /autre plan|autre analyse/ })).not.toBeInTheDocument();
    expect(all).not.toBeChecked();
    expect(all).toHaveProperty("indeterminate", false);

    await user.click(first);
    expect(first).toBeChecked();
    expect(second).not.toBeChecked();
    expect(all).toHaveProperty("indeterminate", true);
    await user.click(all);
    expect(all).toBeChecked();
    expect(all).toHaveProperty("indeterminate", false);
    expect(first).toBeChecked();
    expect(second).toBeChecked();
    expect(screen.getByRole("button", { name: "Ajouter et mesurer (2)" })).toBeEnabled();

    await user.click(second);
    expect(first).toBeChecked();
    expect(second).not.toBeChecked();
    expect(all).toHaveProperty("indeterminate", true);
    await user.click(second);
    expect(all).toBeChecked();
    await user.click(all);
    expect(all).not.toBeChecked();
    expect(all).toHaveProperty("indeterminate", false);
    expect(first).not.toBeChecked();
    expect(second).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Ajouter et mesurer la sélection" })).toBeDisabled();
    expect(client.sendFindDecision).not.toHaveBeenCalled();
  });

  it("edits both selected finds, requires each unit, and opens a single measurement for the batch receipt", async () => {
    const { user } = await openFindings();
    await user.click(screen.getByRole("checkbox", { name: "Sélectionner l’ouvrage « Siphon de sol »" }));
    await user.click(screen.getByRole("checkbox", { name: "Sélectionner l’ouvrage « Conduite secondaire »" }));
    expect(screen.queryByRole("checkbox", { name: /Robinet d’un autre plan/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ajouter et mesurer (2)" }));

    const editor = within(screen.getByRole("dialog", { name: "Ajouter et mesurer" }));
    const first = within(editor.getByRole("group", { name: FIRST.designation }));
    const second = within(editor.getByRole("group", { name: SECOND.designation }));
    expect(first.getByRole("textbox", { name: "Désignation" })).toHaveValue(FIRST.designation);
    expect(second.getByRole("textbox", { name: "Désignation" })).toHaveValue(SECOND.designation);
    expect(first.getByRole("textbox", { name: "Unité" })).toBeRequired();
    expect(second.getByRole("textbox", { name: "Unité" })).toBeRequired();
    await user.clear(first.getByRole("textbox", { name: "Désignation" }));
    await user.type(first.getByRole("textbox", { name: "Désignation" }), "Siphon en inox");
    await user.type(first.getByRole("textbox", { name: "Unité" }), "u");
    await user.clear(second.getByRole("textbox", { name: "Désignation" }));
    await user.type(second.getByRole("textbox", { name: "Désignation" }), "Conduite PEHD");
    const add = editor.getByRole("button", { name: "Ajouter les 2 postes" });
    await user.click(add);
    expect(client.sendFindDecision).not.toHaveBeenCalled();
    await user.type(second.getByRole("textbox", { name: "Unité" }), "m");
    await user.click(add);

    expect(await screen.findByRole("dialog", { name: "Mesure des ouvrages ajoutés" })).toBeVisible();
    expect(client.sendFindDecision).toHaveBeenCalledExactlyOnceWith(FIXTURE_ITEM_PROJECT, {
      kind: "add", intentKey: expect.any(String), expectedRevision: FOUND.revision,
      entries: [
        { jobId: JOB, index: FIRST.index, label: "Siphon en inox", unit: "u", section: { kind: "default" } },
        { jobId: JOB, index: SECOND.index, label: "Conduite PEHD", unit: "m", section: { kind: "default" } },
      ],
    });
    const expectedMeasure = expect.objectContaining({ plan: PLAN, name: PLAN_NAME, items: ITEM_IDS,
      revisionId: NEW_REVISION, intent: expect.any(String) });
    expect(view.measure).toHaveBeenCalledExactlyOnceWith(FIXTURE_ITEM_PROJECT, expectedMeasure);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Fermer la mesure" }));
    await user.click(screen.getByRole("button", { name: "Poursuivre la mesure" }));
    expect(await screen.findByRole("dialog", { name: "Mesure des ouvrages ajoutés" })).toBeVisible();
    expect(view.measure).toHaveBeenCalledTimes(2);
    expect(view.measure.mock.calls[0]).toEqual(view.measure.mock.calls[1]);
    expect(client.sendFindDecision).toHaveBeenCalledTimes(1);
  });

  it("keeps the single-row add command locked and retries it unchanged after editing a different plan", async () => {
    client.sendFindDecision.mockReset().mockRejectedValueOnce(new Error("La réponse n’est pas arrivée."))
      .mockResolvedValueOnce({ itemIds: [ITEM_IDS[0]] });
    const { user, showPlan } = await openFindings();
    const row = screen.getByText(FIRST.designation).closest("li")!;
    await user.click(within(row).getByRole("button", { name: "Ajouter et mesurer" }));
    const editor = within(screen.getByRole("dialog", { name: "Ajouter et mesurer" }));
    const designation = editor.getByRole("textbox", { name: "Désignation" });
    const unit = editor.getByRole("textbox", { name: "Unité" });
    await user.clear(designation);
    await user.type(designation, "Siphon inox témoin");
    await user.type(unit, "u");
    const add = editor.getByRole("button", { name: "Ajouter le poste" });
    await user.click(add);
    expect(await editor.findByText("La réponse n’est pas arrivée.")).toBeVisible();
    expect(designation).toBeDisabled();
    expect(designation).toHaveValue("Siphon inox témoin");
    expect(unit).toBeDisabled();
    expect(unit).toHaveValue("u");
    expect(view.measure).not.toHaveBeenCalled();
    await user.click(editor.getByRole("button", { name: "Fermer" }));
    expect(screen.queryByRole("dialog", { name: "Ajouter et mesurer" })).not.toBeInTheDocument();
    expect(client.sendFindDecision).toHaveBeenCalledTimes(1);

    showPlan(OTHER_PLAN.planKey);
    expect(screen.queryByRole("button", { name: "Reprendre l’ajout" })).not.toBeInTheDocument();
    const otherRow = screen.getByText(OTHER_PLAN.designation).closest("li")!;
    await user.click(within(otherRow).getByRole("button", { name: "Ajouter et mesurer" }));
    const otherEditor = within(screen.getByRole("dialog", { name: "Ajouter et mesurer" }));
    const otherDesignation = otherEditor.getByRole("textbox", { name: "Désignation" });
    expect(otherDesignation).toBeEnabled();
    expect(otherDesignation).toHaveValue(OTHER_PLAN.designation);
    await user.clear(otherDesignation);
    await user.type(otherDesignation, "Robinet mural du deuxième plan");
    await user.type(otherEditor.getByRole("textbox", { name: "Unité" }), "m");

    showPlan(PLAN);
    expect(screen.queryByRole("dialog", { name: "Ajouter et mesurer" })).not.toBeInTheDocument();
    expect(client.sendFindDecision).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Reprendre l’ajout" }));
    const reopened = within(screen.getByRole("dialog", { name: "Ajouter et mesurer" }));
    const lockedDesignation = reopened.getByRole("textbox", { name: "Désignation" });
    const lockedUnit = reopened.getByRole("textbox", { name: "Unité" });
    expect(lockedDesignation).toBeDisabled();
    expect(lockedDesignation).toHaveValue("Siphon inox témoin");
    expect(lockedUnit).toBeDisabled();
    expect(lockedUnit).toHaveValue("u");
    await user.click(reopened.getByRole("button", { name: "Réessayer l’ajout" }));

    expect(await screen.findByRole("dialog", { name: "Mesure des ouvrages ajoutés" })).toBeVisible();
    expect(client.sendFindDecision).toHaveBeenCalledTimes(2);
    expect(client.sendFindDecision.mock.calls[0]).toEqual(client.sendFindDecision.mock.calls[1]);
    expect(client.sendFindDecision).toHaveBeenLastCalledWith(FIXTURE_ITEM_PROJECT, {
      kind: "add", intentKey: expect.any(String), expectedRevision: FOUND.revision,
      entries: [{ jobId: JOB, index: FIRST.index, label: "Siphon inox témoin", unit: "u", section: { kind: "default" } }],
    });
    expect(view.measure).toHaveBeenCalledExactlyOnceWith(FIXTURE_ITEM_PROJECT,
      expect.objectContaining({ plan: PLAN, name: PLAN_NAME, items: [ITEM_IDS[0]], revisionId: NEW_REVISION, intent: expect.any(String) }));
  });
});

describe("a find's place, beside the plan", () => {
  it("turns the plan shown to the find's page in place, the PDF still a click away", async () => {
    const turn = vi.fn();
    const user = userEvent.setup();
    render(<PlanPageTurnerContext.Provider value={{ shows: () => true, turn }}>
      <AnalysisReviewFindings projectId={FIXTURE_ITEM_PROJECT} viewerKey="fixture:member" jobId={JOB} planKey={PLAN}>
        {(findings) => findings}
      </AnalysisReviewFindings>
    </PlanPageTurnerContext.Provider>, { wrapper: FreshCache });
    await user.click(await screen.findByRole("button", { name: "Autres ouvrages repérés" }));
    await user.click(await screen.findByRole("button", { name: `${PLAN_NAME} · page ${FIRST.page}` }));
    expect(turn).toHaveBeenCalledWith({ jobId: JOB, fileId: FILE, page: FIRST.page });
    expect(screen.getByRole("link", { name: `Ouvrir le PDF de ${PLAN_NAME}, page ${FIRST.page}, dans un nouvel onglet` }))
      .toHaveAttribute("target", "_blank");
  });
});
