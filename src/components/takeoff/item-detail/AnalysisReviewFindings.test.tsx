import { useEffect, type PropsWithChildren } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig, useSWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { fixtureItemId, FIXTURE_ITEM_PROJECT } from "@/lib/takeoff/item-table.test-fixtures";
import type { FindCommand, FindsView, UnlistedFind } from "@/lib/takeoff/unlisted-finds";

import { AnalysisReviewFindings } from "./AnalysisReviewFindings";
import { PlanPageTurnerContext } from "./planPageTurner";
import type { FindMeasureSelection } from "../item-table/FindMeasureDialog";

const client = vi.hoisted(() => ({ fetchUnlistedFinds: vi.fn(), sendFindDecision: vi.fn() }));
const view = vi.hoisted(() => ({ refresh: vi.fn(), measure: vi.fn() }));
vi.mock("@/lib/takeoff/item-table-client", () => client);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: view.refresh }) }));
vi.mock("./SaveFindsTemplate", () => ({ SaveFindsTemplate: () => null }));
vi.mock("../item-table/FindMeasureDialog", () => ({
  FindMeasureDialog: function MockFindMeasureDialog({ projectId, selection, onClose, onSent }: {
    projectId: string; selection: FindMeasureSelection; onClose: () => void; onSent: () => void;
  }) {
    useEffect(() => { view.measure(projectId, selection); }, [projectId, selection]);
    return <section role="dialog" aria-label="Mesure des ouvrages ajoutés">
      <button type="button" onClick={onClose}>Fermer la mesure</button>
      <button type="button" onClick={onSent}>Confirmer la mesure</button>
    </section>;
  },
}));

// A fictional affaire, plan and reading.
const JOB = "10000000-0000-4000-8000-000000000001";
const PLAN = "10000000-0000-4000-8000-000000000002";
const FILE = "10000000-0000-4000-8000-000000000003";
const FIRST_REVISION = "10000000-0000-4000-8000-000000000004";
const NEW_REVISION = "10000000-0000-4000-8000-000000000005";
const SECTION = "10000000-0000-4000-8000-000000000008";
const PLAN_NAME = "Plan fictif du rez-de-chaussée.pdf";
const DATE = "2026-12-08T09:00:00.000Z";

function finding(index: number, designation: string, page: number, evidence: string): UnlistedFind {
  return { jobId: JOB, index, planKey: PLAN, fileId: FILE, documentId: null, planName: PLAN_NAME, page, designation, evidence };
}

const SIPHON = finding(3, "Siphon de sol", 1, "Le schéma du local ménage repère un siphon de sol sans le rattacher à un poste.");
const INSULATED = finding(5, "Collecteur EP en fonte DN 150 calorifugé", 1, "Annotations « EP – Fonte SMU DN 150 » suivies de « + calo ».");
const PIPE = finding(7, "Conduite secondaire", 2,
  "La coupe 2 montre une conduite secondaire qui longe la façade nord jusqu’au regard, sans repère de diamètre ni de matériau.");
const OTHER_PLAN = { ...finding(8, "Robinet d’un autre plan", 1, "Ailleurs."), planKey: "10000000-0000-4000-8000-000000000006" };
const OTHER_JOB = { ...finding(9, "Vanne d’une autre analyse", 1, "Avant."), jobId: "10000000-0000-4000-8000-000000000007" };
const FOUND: FindsView = { canWrite: true, revisionId: FIRST_REVISION, revision: 4, originLine: null,
  sections: [{ itemId: SECTION, name: "Évacuations" }, { itemId: "10000000-0000-4000-8000-000000000009", name: "Postes ajoutés" }], finds: [SIPHON, INSULATED, PIPE, OTHER_PLAN, OTHER_JOB], decisions: [], notices: [] };

/** The affaire's finds as the server keeps them: decisions move a find out of the list, an undo brings it back. */
type Failure = (command: FindCommand) => Error | null;
const server: { view: FindsView; nextItem: number; nextDecision: number; fail: Failure; receipts: Map<string, { itemIds: string[] }>;
  readFails: number } = { view: FOUND, nextItem: 1, nextDecision: 1, fail: () => null, receipts: new Map(), readFails: 0 };

function decide(command: FindCommand) {
  const failure = server.fail(command);
  if (failure) throw failure;
  const current = server.view;
  const decision = (find: UnlistedFind, extra: Partial<FindsView["decisions"][number]>) => ({ ...find,
    id: `20000000-0000-4000-8000-${String(server.nextDecision++).padStart(12, "0")}`, itemId: null, reason: null, detail: null,
    author: "Camille Exemple", date: DATE, ...extra });
  const findOf = (index: number) => current.finds.find((find) => find.jobId === JOB && find.index === index)!;
  if (command.kind === "add") {
    // An intent already recorded replays its receipt; a find decided first by someone else is refused.
    const replayed = server.receipts.get(command.intentKey);
    if (replayed) return replayed;
    if (command.expectedRevision !== current.revision) throw new TakeoffApiError("La liste a changé.", 409, null, "CONFLICT");
    if (command.entries.some((entry) => !current.finds.some((find) => find.jobId === entry.jobId && find.index === entry.index))) {
      throw new TakeoffApiError("Cet ouvrage a déjà fait l’objet d’une décision. Actualisez la liste.", 409, null, "CONFLICT");
    }
    const itemIds = command.entries.map(() => fixtureItemId(server.nextItem++));
    const decided = new Set(command.entries.map(({ index }) => index));
    server.view = { ...current, revision: current.revision + 1, revisionId: NEW_REVISION,
      finds: current.finds.filter((find) => find.jobId !== JOB || !decided.has(find.index)),
      decisions: [...current.decisions, ...command.entries.map((entry, offset) => decision(findOf(entry.index), { itemId: itemIds[offset] }))] };
    server.receipts.set(command.intentKey, { itemIds });
    return { itemIds };
  }
  if (command.kind === "dismiss") {
    server.view = { ...current, finds: current.finds.filter((find) => find.jobId !== JOB || find.index !== command.index),
      decisions: [...current.decisions, decision(findOf(command.index), { reason: command.reason, detail: command.detail ?? null })] };
  } else {
    const undone = current.decisions.find(({ id }) => id === command.decisionId)!;
    const { jobId, index, planKey, fileId, documentId, planName, page, designation, evidence } = undone;
    server.view = { ...current, decisions: current.decisions.filter(({ id }) => id !== command.decisionId),
      finds: [...current.finds, { jobId, index, planKey, fileId, documentId, planName, page, designation, evidence }] };
  }
  return { itemIds: [] };
}

beforeEach(() => {
  Object.assign(server, { view: FOUND, nextItem: 1, nextDecision: 1, fail: () => null, receipts: new Map(), readFails: 0 });
  client.fetchUnlistedFinds.mockReset().mockImplementation(async () => {
    if (server.readFails > 0) {
      server.readFails -= 1;
      throw new Error("Lecture impossible.");
    }
    return structuredClone(server.view);
  });
  client.sendFindDecision.mockReset().mockImplementation(async (_project: string, command: FindCommand) => decide(command));
  view.refresh.mockClear();
  view.measure.mockClear();
});
afterEach(cleanup);

function FreshCache({ children }: PropsWithChildren) {
  return <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}<ReRead /></SWRConfig>;
}

/** Another part of the page reads the finds again (a list gesture elsewhere, the network back). */
function ReRead() {
  const { mutate } = useSWRConfig();
  return <button type="button" onClick={() => void mutate((key) => Array.isArray(key) && key[0] === "unlisted-finds")}>Relire ailleurs</button>;
}

async function openFindings(found: FindsView = FOUND) {
  server.view = found;
  const user = userEvent.setup();
  const analysis = (planKey: string) => (
    <AnalysisReviewFindings projectId={FIXTURE_ITEM_PROJECT} viewerKey="fixture:member" jobId={JOB} planKey={planKey}>
      {(findings, count) => <>{findings}<output aria-label="Ouvrages à trier">{count}</output></>}
    </AnalysisReviewFindings>
  );
  const { rerender } = render(analysis(PLAN), { wrapper: FreshCache });
  await user.click(await screen.findByRole("button", { name: "Autres ouvrages repérés" }));
  // Each plan's ouvrages are read on their own (the reading and its plan, sorted out by the server): another plan's arrive
  // with their read.
  return { user, showPlan: (planKey: string) => rerender(analysis(planKey)) };
}

const panel = () => within(screen.getByRole("region", { name: "Autres ouvrages repérés" }));
/** The list entry of a find, by the button that opens it (or its words once decided). */
const rowOf = (find: UnlistedFind) => within(panel().getByText(find.designation, { ignore: "script, style, textarea" }).closest("li")!);
const toSort = () => screen.getByRole("button", { name: "Autres ouvrages repérés" });
const sentCommands = () => client.sendFindDecision.mock.calls.map(([, command]) => command as FindCommand);

describe("the finds to sort", () => {
  it("lists this reading's finds by page, each with its whole evidence, and counts those left to sort", async () => {
    await openFindings();
    expect(panel().getByText("Vus sur ce plan, hors de la liste des postes. Sans quantité : rien n’est ajouté sans vous.")).toBeVisible();
    expect(panel().getByRole("region", { name: "Page 1" })).toHaveTextContent("Page 1 · 2");
    expect(panel().getByRole("region", { name: "Page 2" })).toHaveTextContent("Page 2 · 1");
    // The whole sentence, never cut nor kept in a tooltip.
    expect(rowOf(PIPE).getByText(PIPE.evidence)).toBeVisible();
    expect(panel().queryByText(OTHER_PLAN.designation)).not.toBeInTheDocument();
    expect(panel().queryByText(OTHER_JOB.designation)).not.toBeInTheDocument();
    expect(toSort()).toHaveAccessibleDescription("3 à trier");
    // This reading's ouvrages are asked for, not the whole affaire's.
    expect(client.fetchUnlistedFinds).toHaveBeenCalledWith(FIXTURE_ITEM_PROJECT, { jobId: JOB, planKey: PLAN });
    expect(screen.getByRole("status", { name: "Ouvrages à trier" })).toHaveTextContent("3");
    expect(panel().getAllByRole("checkbox")).toHaveLength(3);
    expect(panel().queryByRole("checkbox", { name: /Tout sélectionner/ })).not.toBeInTheDocument();
  });

  it("warns first when the list probably does not match this plan, and when the reading saw more", async () => {
    await openFindings({ ...FOUND, notices: [{ planKey: PLAN, planName: PLAN_NAME, total: 23, missing: 21, outside: 3, truncated: true }] });
    expect(panel().getByText("Liste peut-être inadaptée à ce plan")).toBeVisible();
    expect(panel().getByText(new RegExp(`21 postes sur 23 non trouvés sur ${PLAN_NAME}`))).toBeVisible();
    expect(panel().getByRole("link", { name: "Voir la liste des postes" }))
      .toHaveAttribute("href", `/dashboard/affaires/${FIXTURE_ITEM_PROJECT}/takeoff?postes=liste`);
    expect(panel().getByText("La lecture a vu davantage d’ouvrages que ceux affichés ici.")).toBeVisible();
  });

  it("shows the finds without a tick or a gesture to a member who may only read", async () => {
    const { user } = await openFindings({ ...FOUND, canWrite: false,
      decisions: [{ ...finding(11, "Regard existant", 2, "Repère « R1 »."), id: "20000000-0000-4000-8000-000000000099", itemId: null,
        reason: "retained_existing", detail: null, author: "Camille Exemple", date: DATE }] });
    expect(panel().queryByRole("checkbox")).not.toBeInTheDocument();
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    expect(rowOf(SIPHON).getByText("Lu page 1")).toBeVisible();
    expect(rowOf(SIPHON).getByText(SIPHON.evidence)).toBeVisible();
    expect(rowOf(SIPHON).getByRole("link", { name: `Ouvrir le PDF de ${PLAN_NAME}, page 1, dans un nouvel onglet` })).toBeVisible();
    expect(rowOf(SIPHON).queryByRole("button", { name: /Ajouter|Écarter/ })).not.toBeInTheDocument();
    expect(rowOf(SIPHON).queryByRole("textbox")).not.toBeInTheDocument();
    expect(panel().getByText("Écarté · Existant conservé")).toBeVisible();
    expect(panel().queryByRole("button", { name: /Annuler/ })).not.toBeInTheDocument();
  });
});

describe("adding a find as postes", () => {
  it("proposes the run and its insulation, says why, and sends both articles with their section", async () => {
    const { user } = await openFindings();
    await user.click(panel().getByRole("button", { name: INSULATED.designation }));
    const row = rowOf(INSULATED);
    expect(row.getByText("Lu page 1")).toBeVisible();
    expect(row.getByText("« EP – Fonte SMU DN 150 », « + calo »")).toBeVisible();
    expect(row.getByText(/Proposé : la preuve mentionne « \+ calo »/)).toBeVisible();
    const run = within(row.getByRole("group", { name: "Poste 1" }));
    const insulation = within(row.getByRole("group", { name: "Poste 2" }));
    expect(run.getByRole("textbox", { name: "Désignation" })).toHaveValue("Collecteur EP en fonte DN 150");
    expect(insulation.getByRole("textbox", { name: "Désignation" })).toHaveValue("Calorifuge – Collecteur EP en fonte DN 150");
    expect(run.getByRole("button", { name: "m" })).toHaveAttribute("aria-pressed", "true");
    expect(insulation.getByRole("button", { name: "m" })).toHaveAttribute("aria-pressed", "true");
    // The list's own « Postes ajoutés » is the default one: offered once.
    expect(row.getAllByRole("option", { name: "Postes ajoutés" })).toHaveLength(1);
    await user.selectOptions(row.getByRole("combobox", { name: "Section des 2 postes" }), "Évacuations");
    await user.click(row.getByRole("button", { name: "Ajouter 2 postes au métré" }));

    const section = { kind: "existing", itemId: SECTION };
    expect(sentCommands()).toEqual([{ kind: "add", intentKey: expect.any(String), expectedRevision: FOUND.revision, entries: [
      { jobId: JOB, index: INSULATED.index, article: 1, label: "Collecteur EP en fonte DN 150", unit: "m", section,
        qualifiers: expect.objectContaining({ diameter: "DN 150" }) },
      { jobId: JOB, index: INSULATED.index, article: 2, label: "Calorifuge – Collecteur EP en fonte DN 150", unit: "m", section,
        qualifiers: expect.objectContaining({ diameter: "DN 150" }) },
    ] }]);
    expect(await panel().findByText("Ajouté au métré · 2 postes · à mesurer")).toBeVisible();
    expect(screen.getByRole("status", { name: "Ouvrages à trier" })).toHaveTextContent("2");
  });

  it("splits by hand with any companion and another poste, then removes one", async () => {
    const { user } = await openFindings();
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    const row = rowOf(SIPHON);
    expect(row.queryByText(/Proposé/)).not.toBeInTheDocument();
    await user.click(within(row.getByRole("group", { name: "Unité" })).getByRole("button", { name: "u" }));
    await user.click(row.getByRole("button", { name: "Scinder en plusieurs postes" }));
    const companions = within(row.getByRole("group", { name: "Ajouter un poste associé" }));
    await user.click(companions.getByRole("button", { name: "Fourreau" }));
    const sleeve = within(row.getByRole("group", { name: "Poste 2" }));
    expect(sleeve.getByRole("textbox", { name: "Désignation" })).toHaveValue("Fourreau – Siphon de sol");
    expect(sleeve.getByRole("textbox", { name: "Désignation" })).toHaveFocus();
    expect(sleeve.getByRole("button", { name: "m" })).toHaveAttribute("aria-pressed", "true");
    await user.click(companions.getByRole("button", { name: "Autre poste" }));
    const other = within(row.getByRole("group", { name: "Poste 3" }));
    expect(other.getByRole("textbox", { name: "Désignation" })).toHaveValue("");
    expect(other.getByRole("textbox", { name: "Désignation" })).toHaveFocus();
    expect(other.getByRole("button", { name: "u" })).toHaveAttribute("aria-pressed", "true");
    // One line of text, however it wraps.
    await user.type(other.getByRole("textbox", { name: "Désignation" }), "Grille{Enter} inox");
    expect(other.getByRole("textbox", { name: "Désignation" })).toHaveValue("Grille inox");
    await user.click(other.getByRole("button", { name: "Autre" }));
    await user.type(other.getByRole("textbox", { name: "Autre unité" }), "kg");
    await user.click(sleeve.getByRole("button", { name: "Retirer" }));
    expect(row.queryByRole("group", { name: "Poste 3" })).not.toBeInTheDocument();
    await user.click(row.getByRole("button", { name: "Ajouter 2 postes au métré" }));

    expect(sentCommands()).toEqual([{ kind: "add", intentKey: expect.any(String), expectedRevision: FOUND.revision, entries: [
      { jobId: JOB, index: SIPHON.index, article: 1, label: "Siphon de sol", unit: "u", section: { kind: "default" } },
      { jobId: JOB, index: SIPHON.index, article: 2, label: "Grille inox", unit: "kg", section: { kind: "default" } },
    ] }]);
  });

  it("goes back to one poste with the find's own designation", async () => {
    const { user } = await openFindings();
    await user.click(panel().getByRole("button", { name: INSULATED.designation }));
    const row = rowOf(INSULATED);
    await user.click(row.getByRole("button", { name: "Garder un seul poste" }));
    expect(row.getByRole("textbox", { name: "Désignation" })).toHaveValue(INSULATED.designation);
    expect(row.queryByRole("group", { name: "Poste 2" })).not.toBeInTheDocument();
    expect(row.queryByText(/Proposé/)).not.toBeInTheDocument();
    expect(row.getByRole("button", { name: "Scinder en plusieurs postes" })).toBeVisible();
    // The unit the proposal set for the run is gone with it: the find alone suggests none.
    for (const unit of ["u", "m", "m²", "ens", "Autre"]) expect(row.getByRole("button", { name: unit })).toHaveAttribute("aria-pressed", "false");
    await user.click(row.getByRole("button", { name: "u" }));
    await user.click(row.getByRole("button", { name: "Ajouter au métré" }));
    expect(sentCommands()[0]).toMatchObject({ entries: [{ index: INSULATED.index, label: INSULATED.designation, unit: "u" }] });
    expect(sentCommands()[0]).not.toHaveProperty("entries.0.article");
  });

  it("adds the ticked finds together from the footer, each edited in place, in one command", async () => {
    const { user } = await openFindings();
    await user.click(panel().getByRole("checkbox", { name: `Sélectionner l’ouvrage « ${SIPHON.designation} »` }));
    await user.click(panel().getByRole("checkbox", { name: `Sélectionner l’ouvrage « ${INSULATED.designation} »` }));
    await user.click(panel().getByRole("button", { name: "Ajouter au métré (2)" }));
    expect(rowOf(SIPHON).getByRole("textbox", { name: "Désignation" })).toHaveValue(SIPHON.designation);
    expect(rowOf(INSULATED).getAllByRole("textbox", { name: "Désignation" })).toHaveLength(2);
    // The decision is the footer's: no button under each find.
    expect(rowOf(SIPHON).queryByRole("button", { name: /^Ajouter/ })).not.toBeInTheDocument();
    const confirm = panel().getByRole("button", { name: "Ajouter 3 postes au métré" });
    await user.click(confirm);
    expect(panel().getByText("Renseignez une désignation et une unité pour chaque poste.")).toBeVisible();
    expect(client.sendFindDecision).not.toHaveBeenCalled();
    await user.click(within(rowOf(SIPHON).getByRole("group", { name: "Unité" })).getByRole("button", { name: "u" }));
    await user.click(confirm);

    expect(sentCommands()).toEqual([{ kind: "add", intentKey: expect.any(String), expectedRevision: FOUND.revision, entries: [
      { jobId: JOB, index: SIPHON.index, label: "Siphon de sol", unit: "u", section: { kind: "default" } },
      expect.objectContaining({ index: INSULATED.index, article: 1, label: "Collecteur EP en fonte DN 150" }),
      expect.objectContaining({ index: INSULATED.index, article: 2, label: "Calorifuge – Collecteur EP en fonte DN 150" }),
    ] }]);
    expect(await panel().findByText("Ajouté au métré · 1 poste · à mesurer")).toBeVisible();
    expect(panel().getByText("Ajouté au métré · 2 postes · à mesurer")).toBeVisible();
    expect(panel().getByText("3 postes ajoutés, pas encore mesurés")).toBeVisible();
  });

  it("adds without measuring; « Mesurer » opens one measure of the postes added, the list read again", async () => {
    const { user } = await openFindings();
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    await user.click(within(rowOf(SIPHON).getByRole("group", { name: "Unité" })).getByRole("button", { name: "u" }));
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Ajouter au métré" }));
    expect(await panel().findByText("Ajouté au métré · 1 poste · à mesurer")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(view.measure).not.toHaveBeenCalled();
    // The next find to sort takes the focus.
    expect(panel().getByRole("button", { name: INSULATED.designation })).toHaveFocus();

    await user.click(panel().getByRole("button", { name: "Mesurer (1)" }));
    expect(await screen.findByRole("dialog", { name: "Mesure des ouvrages ajoutés" })).toBeVisible();
    expect(view.measure).toHaveBeenCalledExactlyOnceWith(FIXTURE_ITEM_PROJECT,
      expect.objectContaining({ plan: PLAN, name: PLAN_NAME, items: [fixtureItemId(1)], revisionId: NEW_REVISION, intent: expect.any(String) }));
    // Closed and opened again, it is the same request.
    await user.click(screen.getByRole("button", { name: "Fermer la mesure" }));
    await user.click(panel().getByRole("button", { name: "Mesurer (1)" }));
    expect(await screen.findByRole("dialog", { name: "Mesure des ouvrages ajoutés" })).toBeVisible();
    expect(view.measure.mock.calls[1][1].intent).toBe(view.measure.mock.calls[0][1].intent);
    await user.click(screen.getByRole("button", { name: "Confirmer la mesure" }));
    expect(panel().queryByRole("button", { name: /Mesurer/ })).not.toBeInTheDocument();
    expect(panel().getByText("Ajouté au métré")).toBeVisible();
  });

  it("re-reads the list after a change by someone else, and adds again only when asked", async () => {
    const { user } = await openFindings();
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    await user.click(within(rowOf(SIPHON).getByRole("group", { name: "Unité" })).getByRole("button", { name: "u" }));
    server.view = { ...server.view, revision: 6 };
    // Another member's list arrives by a re-read while the draft is open: it was judged against the one before.
    await user.click(screen.getByRole("button", { name: "Relire ailleurs" }));
    await vi.waitFor(() => expect(client.fetchUnlistedFinds).toHaveBeenCalledTimes(2));
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Ajouter au métré" }));
    expect(await rowOf(SIPHON).findByText("La liste a changé. Vérifiez les ouvrages encore à trier, puis ajoutez de nouveau.")).toBeVisible();
    expect(client.sendFindDecision).toHaveBeenCalledTimes(1);
    expect(sentCommands()[0]).toMatchObject({ expectedRevision: FOUND.revision });
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Ajouter au métré" }));
    expect(await panel().findByText("Ajouté au métré · 1 poste · à mesurer")).toBeVisible();
    const [first, second] = sentCommands() as Extract<FindCommand, { kind: "add" }>[];
    expect(second.expectedRevision).toBe(6);
    expect(second.intentKey).not.toBe(first.intentKey);
  });

  it("gives a companion added by hand the unit the proposal would: counted on a valve, measured on a pipe", async () => {
    const VALVE = finding(12, "Vanne d’arrêt DN 50", 1, "Repère « V1 ».");
    const { user } = await openFindings({ ...FOUND, finds: [VALVE, PIPE] });
    for (const [find, unit] of [[VALVE, "u"], [PIPE, "m"]] as const) {
      await user.click(panel().getByRole("button", { name: find.designation }));
      await user.click(rowOf(find).getByRole("button", { name: "Scinder en plusieurs postes" }));
      await user.click(within(rowOf(find).getByRole("group", { name: "Ajouter un poste associé" })).getByRole("button", { name: "Calorifuge" }));
      const insulation = within(rowOf(find).getByRole("group", { name: "Poste 2" }));
      expect(insulation.getByRole("textbox", { name: "Désignation" })).toHaveValue(`Calorifuge – ${find.designation}`);
      expect(insulation.getByRole("button", { name: unit })).toHaveAttribute("aria-pressed", "true");
    }
  });

  it("keeps an add whose answer never came locked, and sends the same command again, even after another plan", async () => {
    let refused = true;
    server.fail = (command) => command.kind === "add" && refused ? (refused = false, new Error("La réponse n’est pas arrivée.")) : null;
    const { user, showPlan } = await openFindings();
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    const designation = rowOf(SIPHON).getByRole("textbox", { name: "Désignation" });
    await user.clear(designation);
    await user.type(designation, "Siphon inox témoin");
    await user.click(within(rowOf(SIPHON).getByRole("group", { name: "Unité" })).getByRole("button", { name: "u" }));
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Ajouter au métré" }));
    expect(await rowOf(SIPHON).findByText("La réponse n’est pas arrivée.")).toBeVisible();
    expect(rowOf(SIPHON).getByText("L’ajout reste à confirmer. Réessayez pour renvoyer la même demande.")).toBeVisible();
    expect(rowOf(SIPHON).getByRole("textbox", { name: "Désignation" })).toBeDisabled();
    // Folded, the window says what still waits.
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    expect(panel().getByText("L’ajout reste à confirmer.")).toBeVisible();
    expect(panel().getByRole("button", { name: "Reprendre l’ajout" })).toBeVisible();

    showPlan(OTHER_PLAN.planKey);
    expect(panel().queryByRole("button", { name: "Reprendre l’ajout" })).not.toBeInTheDocument();
    await user.click(await panel().findByRole("button", { name: OTHER_PLAN.designation }));
    expect(rowOf(OTHER_PLAN).getByRole("textbox", { name: "Désignation" })).toBeEnabled();

    showPlan(PLAN);
    await user.click(panel().getByRole("button", { name: "Reprendre l’ajout" }));
    expect(rowOf(SIPHON).getByRole("textbox", { name: "Désignation" })).toHaveValue("Siphon inox témoin");
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Réessayer l’ajout" }));
    expect(await panel().findByText("Ajouté au métré · 1 poste · à mesurer")).toBeVisible();
    expect(client.sendFindDecision).toHaveBeenCalledTimes(2);
    expect(sentCommands()[1]).toEqual(sentCommands()[0]);
    expect(sentCommands()[0]).toMatchObject({ entries: [{ label: "Siphon inox témoin", unit: "u" }] });
  });
});

describe("an add whose answer was lost", () => {
  /** An add of the siphon whose answer is lost; `recorded` says whether the server kept it. */
  async function loseAdd(recorded: boolean) {
    let lost = true;
    server.fail = (command) => {
      if (command.kind !== "add" || !lost) return null;
      lost = false;
      if (recorded) decide(command);
      return new Error("La réponse n’est pas arrivée.");
    };
    const opened = await openFindings();
    await opened.user.click(panel().getByRole("button", { name: SIPHON.designation }));
    await opened.user.click(within(rowOf(SIPHON).getByRole("group", { name: "Unité" })).getByRole("button", { name: "u" }));
    await opened.user.click(rowOf(SIPHON).getByRole("button", { name: "Ajouter au métré" }));
    expect(await rowOf(SIPHON).findByText("La réponse n’est pas arrivée.")).toBeVisible();
    expect(panel().getByRole("checkbox", { name: `Sélectionner l’ouvrage « ${PIPE.designation} »` })).toBeDisabled();
    return opened;
  }

  it("shown decided by a re-read, locks nothing and, sent again, gets its own receipt back", async () => {
    const { user } = await loseAdd(true);
    await user.click(screen.getByRole("button", { name: "Relire ailleurs" }));
    expect(await panel().findByText("Ajouté au métré")).toBeVisible();
    // Nothing is taken for this add's before the server says so: no measure yet, the retry still offered.
    expect(panel().queryByRole("button", { name: /Mesurer/ })).not.toBeInTheDocument();
    expect(panel().getByRole("checkbox", { name: `Sélectionner l’ouvrage « ${PIPE.designation} »` })).toBeEnabled();
    await user.click(panel().getByRole("button", { name: "Reprendre l’ajout" }));
    expect(await panel().findByText("Ajouté au métré · 1 poste · à mesurer")).toBeVisible();
    expect(sentCommands()[1]).toEqual(sentCommands()[0]);
    await user.click(panel().getByRole("button", { name: "Mesurer (1)" }));
    expect(await screen.findByRole("dialog", { name: "Mesure des ouvrages ajoutés" })).toBeVisible();
    expect(view.measure).toHaveBeenCalledWith(FIXTURE_ITEM_PROJECT, expect.objectContaining({ items: [fixtureItemId(1)] }));
  });

  it("decided first by a colleague, adds nothing and offers no measure of their postes", async () => {
    const { user } = await loseAdd(false);
    decide({ kind: "add", intentKey: "30000000-0000-4000-8000-000000000001", expectedRevision: server.view.revision,
      entries: [{ jobId: JOB, index: SIPHON.index, label: "Siphon d’un collègue", unit: "u", section: { kind: "default" } }] });
    await user.click(screen.getByRole("button", { name: "Relire ailleurs" }));
    expect(await panel().findByText("Ajouté au métré")).toBeVisible();
    await user.click(panel().getByRole("button", { name: "Reprendre l’ajout" }));
    expect(await panel().findByText("Cet ouvrage a été décidé entre-temps : rien n’a été ajouté.")).toBeVisible();
    expect(panel().queryByRole("button", { name: /Reprendre l’ajout|Mesurer/ })).not.toBeInTheDocument();
    expect(panel().queryByText(/à mesurer/)).not.toBeInTheDocument();
    expect(sentCommands()[1]).toEqual(sentCommands()[0]);
  });

  it("lets another find be added meanwhile as its own gesture, the retry still offered", async () => {
    const { user } = await loseAdd(false);
    decide({ kind: "add", intentKey: "30000000-0000-4000-8000-000000000003", expectedRevision: server.view.revision,
      entries: [{ jobId: JOB, index: SIPHON.index, label: "Siphon d’un collègue", unit: "u", section: { kind: "default" } }] });
    await user.click(screen.getByRole("button", { name: "Relire ailleurs" }));
    await user.click(await panel().findByRole("button", { name: PIPE.designation }));
    await user.click(within(rowOf(PIPE).getByRole("group", { name: "Unité" })).getByRole("button", { name: "m" }));
    await user.click(rowOf(PIPE).getByRole("button", { name: "Ajouter au métré" }));
    expect(await panel().findByText("Ajouté au métré · 1 poste · à mesurer")).toBeVisible();
    expect(sentCommands()[1]).toMatchObject({ kind: "add", entries: [{ index: PIPE.index, label: PIPE.designation, unit: "m" }] });
    expect(sentCommands()[1]).not.toEqual(sentCommands()[0]);
    expect(rowOf(PIPE).getByText("Ajouté au métré · 1 poste · à mesurer")).toBeVisible();
    expect(panel().queryByText(/décidé entre-temps/)).not.toBeInTheDocument();
    expect(panel().getByRole("button", { name: "Reprendre l’ajout" })).toBeVisible();
  });

  it("survives another find's add refused before sending, then resends its own command", async () => {
    const { user } = await loseAdd(true);
    await user.click(screen.getByRole("button", { name: "Relire ailleurs" }));
    await user.click(await panel().findByRole("button", { name: PIPE.designation }));
    await user.click(rowOf(PIPE).getByRole("button", { name: "Ajouter au métré" }));
    expect(rowOf(PIPE).getByText("Renseignez une désignation et une unité pour chaque poste.")).toBeVisible();
    expect(client.sendFindDecision).toHaveBeenCalledTimes(1);
    await user.click(panel().getByRole("button", { name: "Reprendre l’ajout" }));
    expect(await rowOf(SIPHON).findByText("Ajouté au métré · 1 poste · à mesurer")).toBeVisible();
    expect(sentCommands()[1]).toEqual(sentCommands()[0]);
  });

  it("survives another find's add whose answer is lost too: both stay offered", async () => {
    const { user } = await loseAdd(true);
    await user.click(screen.getByRole("button", { name: "Relire ailleurs" }));
    await user.click(await panel().findByRole("button", { name: PIPE.designation }));
    await user.click(within(rowOf(PIPE).getByRole("group", { name: "Unité" })).getByRole("button", { name: "m" }));
    server.fail = (command) => command.kind === "add" ? new Error("Réseau coupé.") : null;
    await user.click(rowOf(PIPE).getByRole("button", { name: "Ajouter au métré" }));
    expect(await rowOf(PIPE).findByText("Réseau coupé.")).toBeVisible();
    await user.click(panel().getByRole("button", { name: PIPE.designation }));
    expect(panel().getAllByRole("button", { name: "Reprendre l’ajout" })).toHaveLength(2);
  });

  it("waits for an add in flight on another plan of the affaire before adding", async () => {
    let answer: (receipt: { itemIds: string[] }) => void = () => undefined;
    client.sendFindDecision.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const { user, showPlan } = await openFindings();
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    await user.click(within(rowOf(SIPHON).getByRole("group", { name: "Unité" })).getByRole("button", { name: "u" }));
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Ajouter au métré" }));
    showPlan(OTHER_PLAN.planKey);
    await user.click(await panel().findByRole("button", { name: OTHER_PLAN.designation }));
    expect(rowOf(OTHER_PLAN).getByRole("button", { name: "Ajouter au métré" })).toBeDisabled();
    answer(decide(sentCommands()[0]));
    await vi.waitFor(() => expect(rowOf(OTHER_PLAN).getByRole("button", { name: "Ajouter au métré" })).toBeEnabled());
  });

  it("judges every plan of the affaire against the list its own add made", async () => {
    const { user, showPlan } = await openFindings();
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    await user.click(within(rowOf(SIPHON).getByRole("group", { name: "Unité" })).getByRole("button", { name: "u" }));
    showPlan(OTHER_PLAN.planKey);
    await user.click(await panel().findByRole("button", { name: OTHER_PLAN.designation }));
    await user.click(within(rowOf(OTHER_PLAN).getByRole("group", { name: "Unité" })).getByRole("button", { name: "u" }));
    await user.click(rowOf(OTHER_PLAN).getByRole("button", { name: "Ajouter au métré" }));
    await panel().findByText(/sont triés|est trié/);
    showPlan(PLAN);
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Ajouter au métré" }));
    expect(await panel().findByText("Ajouté au métré · 1 poste · à mesurer")).toBeVisible();
    expect(sentCommands().map((command) => command.kind === "add" && command.expectedRevision)).toEqual([4, 5]);
    expect(panel().queryByText(/La liste a changé/)).not.toBeInTheDocument();
  });
});

describe("dismissing a find", () => {
  it("dismisses with a reason in the person's words, keeps it in place, and undoes it", async () => {
    const { user } = await openFindings();
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Écarter…" }));
    const reasons = within(rowOf(SIPHON).getByRole("group", { name: "Motif" }));
    for (const reason of ["Hors de mon lot", "Existant conservé", "Déjà compté dans un autre poste"]) {
      expect(reasons.getByRole("button", { name: reason })).toBeVisible();
    }
    await user.click(reasons.getByRole("button", { name: "Autre…" }));
    await user.type(rowOf(SIPHON).getByRole("textbox", { name: "Précisez le motif" }), "Lot entretien fictif");
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Écarter" }));

    expect(sentCommands()).toEqual([{ kind: "dismiss", jobId: JOB, index: SIPHON.index, intentKey: expect.any(String),
      reason: "other", detail: "Lot entretien fictif" }]);
    expect(await panel().findByText("Écarté · Autre · Lot entretien fictif")).toBeVisible();
    expect(toSort()).toHaveAccessibleDescription("2 à trier");
    await user.click(panel().getByRole("button", { name: `Annuler la mise à l’écart de « ${SIPHON.designation} »` }));
    expect(sentCommands()[1]).toEqual({ kind: "undo", decisionId: expect.any(String) });
    expect(await panel().findByRole("button", { name: SIPHON.designation })).toBeVisible();
    expect(toSort()).toHaveAccessibleDescription("3 à trier");
  });

  it("dismisses the ticked finds from the footer in one tap, and says which one failed", async () => {
    server.fail = (command) => command.kind === "dismiss" && command.index === PIPE.index ? new Error("Refus fictif") : null;
    const { user } = await openFindings();
    await user.click(panel().getByRole("checkbox", { name: `Sélectionner l’ouvrage « ${SIPHON.designation} »` }));
    await user.click(panel().getByRole("checkbox", { name: `Sélectionner l’ouvrage « ${PIPE.designation} »` }));
    await user.click(panel().getByRole("button", { name: "Écarter (2)…" }));
    expect(panel().getByText("Pourquoi écarter ces 2 ouvrages ?")).toBeVisible();
    await user.click(within(panel().getByRole("group", { name: "Motif" })).getByRole("button", { name: "Hors de mon lot" }));

    expect(sentCommands()).toEqual([SIPHON, PIPE].map(({ index }) =>
      ({ kind: "dismiss", jobId: JOB, index, intentKey: expect.any(String), reason: "outside_scope" })));
    expect(await panel().findByText("1 ouvrage écarté sur 2. Pas encore écarté : « Conduite secondaire » (Refus fictif).")).toBeVisible();
    expect(panel().getByText("Écarté · Hors de mon lot")).toBeVisible();
    expect(panel().getByRole("checkbox", { name: `Sélectionner l’ouvrage « ${PIPE.designation} »` })).toBeChecked();
  });
});

describe("dismissing again", () => {
  it("sends the same dismissal again as the same request", async () => {
    let refused = true;
    server.fail = (command) => command.kind === "dismiss" && refused ? (refused = false, new Error("Réseau coupé.")) : null;
    const { user } = await openFindings();
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Écarter…" }));
    await user.click(within(rowOf(SIPHON).getByRole("group", { name: "Motif" })).getByRole("button", { name: "Hors de mon lot" }));
    expect(await panel().findByText("Réseau coupé.")).toBeVisible();
    await user.click(within(rowOf(SIPHON).getByRole("group", { name: "Motif" })).getByRole("button", { name: "Hors de mon lot" }));
    expect(await panel().findByText("Écarté · Hors de mon lot")).toBeVisible();
    const [first, second] = sentCommands();
    expect(second).toEqual(first);
  });

  it("does not call a find recorded despite a lost answer « pas encore écarté »", async () => {
    server.fail = (command) => {
      if (command.kind !== "dismiss" || command.index !== PIPE.index) return null;
      server.fail = () => null;
      decide(command);
      return new Error("La réponse n’est pas arrivée.");
    };
    const { user } = await openFindings();
    await user.click(panel().getByRole("checkbox", { name: `Sélectionner l’ouvrage « ${SIPHON.designation} »` }));
    await user.click(panel().getByRole("checkbox", { name: `Sélectionner l’ouvrage « ${PIPE.designation} »` }));
    await user.click(panel().getByRole("button", { name: "Écarter (2)…" }));
    await user.click(within(panel().getByRole("group", { name: "Motif" })).getByRole("button", { name: "Hors de mon lot" }));
    expect(await panel().findAllByText("Écarté · Hors de mon lot")).toHaveLength(2);
    expect(panel().queryByText(/Pas encore écarté|La réponse n’est pas arrivée/)).not.toBeInTheDocument();
  });
});

describe("dismissing, read back from the list", () => {
  it("tells a find a colleague added meanwhile apart from one dismissed", async () => {
    server.fail = (command) => {
      if (command.kind !== "dismiss" || command.index !== PIPE.index) return null;
      server.fail = () => null;
      decide({ kind: "add", intentKey: "30000000-0000-4000-8000-000000000002", expectedRevision: server.view.revision,
        entries: [{ jobId: JOB, index: PIPE.index, label: "Conduite d’un collègue", unit: "m", section: { kind: "default" } }] });
      return new TakeoffApiError("Cet ouvrage a déjà fait l’objet d’une décision. Actualisez la liste.", 409, null, "CONFLICT");
    };
    const { user } = await openFindings();
    await user.click(panel().getByRole("checkbox", { name: `Sélectionner l’ouvrage « ${SIPHON.designation} »` }));
    await user.click(panel().getByRole("checkbox", { name: `Sélectionner l’ouvrage « ${PIPE.designation} »` }));
    await user.click(panel().getByRole("button", { name: "Écarter (2)…" }));
    await user.click(within(panel().getByRole("group", { name: "Motif" })).getByRole("button", { name: "Hors de mon lot" }));
    expect(await panel().findByText("Décidé entre-temps, non écarté : « Conduite secondaire ».")).toBeVisible();
    expect(panel().getAllByText("Écarté · Hors de mon lot")).toHaveLength(1);
    expect(panel().queryByText(/Pas encore écarté/)).not.toBeInTheDocument();
  });

  it("forgets a kept dismissal once it is undone: dismissed again, it is a new request", async () => {
    let lost = true;
    server.fail = (command) => {
      if (command.kind !== "dismiss" || !lost) return null;
      lost = false;
      decide(command);
      server.readFails = 1;
      return new Error("Réseau coupé.");
    };
    const { user } = await openFindings();
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Écarter…" }));
    await user.click(within(rowOf(SIPHON).getByRole("group", { name: "Motif" })).getByRole("button", { name: "Hors de mon lot" }));
    expect(await panel().findByText("Réseau coupé.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Relire ailleurs" }));
    await user.click(await panel().findByRole("button", { name: `Annuler la mise à l’écart de « ${SIPHON.designation} »` }));
    await user.click(await panel().findByRole("button", { name: SIPHON.designation }));
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Écarter…" }));
    await user.click(within(rowOf(SIPHON).getByRole("group", { name: "Motif" })).getByRole("button", { name: "Hors de mon lot" }));
    expect(await panel().findByText("Écarté · Hors de mon lot")).toBeVisible();
    const dismissals = sentCommands().filter((command) => command.kind === "dismiss");
    expect(dismissals).toHaveLength(2);
    expect(dismissals[1].intentKey).not.toBe(dismissals[0].intentKey);
  });
});

describe("nothing left to sort", () => {
  it("sums the postes added and the finds dismissed, measures those waiting, and undoes a dismissal", async () => {
    const { user } = await openFindings({ ...FOUND, finds: [SIPHON, PIPE] });
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    await user.click(within(rowOf(SIPHON).getByRole("group", { name: "Unité" })).getByRole("button", { name: "u" }));
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Ajouter au métré" }));
    await panel().findByText("Ajouté au métré · 1 poste · à mesurer");
    await user.click(panel().getByRole("button", { name: PIPE.designation }));
    await user.click(rowOf(PIPE).getByRole("button", { name: "Écarter…" }));
    await user.click(within(rowOf(PIPE).getByRole("group", { name: "Motif" })).getByRole("button", { name: "Hors de mon lot" }));

    expect(await panel().findByText(`Les 2 ouvrages de ${PLAN_NAME} sont triés`)).toBeVisible();
    expect(panel().getByRole("heading", { name: `Les 2 ouvrages de ${PLAN_NAME} sont triés` })).toHaveFocus();
    expect(toSort()).toHaveAccessibleDescription("trié");
    expect(panel().getByText("poste ajouté")).toBeVisible();
    expect(panel().getByText(/Une lecture ciblée de .* pour ce poste, sur votre forfait\. Vous confirmez le prix avant l’envoi\./)).toBeVisible();
    expect(panel().getByRole("button", { name: /Ajoutés/ })).toHaveTextContent("1 poste de 1 ouvrage");
    expect(panel().getByRole("button", { name: /Écartés/ })).toHaveTextContent("1");
    expect(panel().getByText(/Hors de mon lot · Camille Exemple · 08\/12\/2026/)).toBeVisible();

    await user.click(panel().getByRole("button", { name: "Mesurer le poste" }));
    expect(await screen.findByRole("dialog", { name: "Mesure des ouvrages ajoutés" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Fermer la mesure" }));
    await user.click(panel().getByRole("button", { name: `Annuler la mise à l’écart de « ${PIPE.designation} »` }));
    expect(await panel().findByRole("button", { name: PIPE.designation })).toBeVisible();
    expect(toSort()).toHaveAccessibleDescription("1 à trier");
  });

  it("stays when every find of the reading was decided before, without claiming a measure", async () => {
    const decided = (find: UnlistedFind, extra: Partial<FindsView["decisions"][number]>) => ({ ...find,
      id: `20000000-0000-4000-8000-0000000000${String(find.index).padStart(2, "0")}`, itemId: null, reason: null, detail: null,
      author: "Camille Exemple", date: DATE, ...extra });
    await openFindings({ ...FOUND, finds: [OTHER_PLAN],
      decisions: [decided(SIPHON, { itemId: fixtureItemId(9) }), decided(PIPE, { reason: "already_counted" })] });
    expect(panel().getByText(`Les 2 ouvrages de ${PLAN_NAME} sont triés`)).toBeVisible();
    expect(panel().queryByRole("button", { name: /Mesurer/ })).not.toBeInTheDocument();
    expect(panel().queryByText(/à mesurer/)).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Ouvrages à trier" })).toHaveTextContent("0");
  });

  it("is not shown when the reading found nothing", async () => {
    server.view = { ...FOUND, finds: [OTHER_PLAN] };
    render(<AnalysisReviewFindings projectId={FIXTURE_ITEM_PROJECT} viewerKey="fixture:member" jobId={JOB} planKey={PLAN}>
      {(findings) => <div data-testid="frame">{findings}</div>}
    </AnalysisReviewFindings>, { wrapper: FreshCache });
    await vi.waitFor(() => expect(client.fetchUnlistedFinds).toHaveBeenCalled());
    await vi.waitFor(() => expect(screen.getByTestId("frame")).toBeEmptyDOMElement());
  });
});

describe("a find's place, beside the plan", () => {
  it("turns the plan shown to the find's page in place, the PDF still a tap away", async () => {
    const turn = vi.fn();
    const user = userEvent.setup();
    render(<PlanPageTurnerContext.Provider value={{ shows: () => true, turn }}>
      <AnalysisReviewFindings projectId={FIXTURE_ITEM_PROJECT} viewerKey="fixture:member" jobId={JOB} planKey={PLAN}>
        {(findings) => findings}
      </AnalysisReviewFindings>
    </PlanPageTurnerContext.Provider>, { wrapper: FreshCache });
    await user.click(await screen.findByRole("button", { name: "Autres ouvrages repérés" }));
    await user.click(within(panel().getByRole("region", { name: "Page 2" })).getByRole("button", { name: "Montrer la page 2" }));
    expect(turn).toHaveBeenLastCalledWith({ jobId: JOB, fileId: FILE, page: 2 });
    await user.click(panel().getByRole("button", { name: SIPHON.designation }));
    await user.click(rowOf(SIPHON).getByRole("button", { name: "Montrer la page 1" }));
    expect(turn).toHaveBeenLastCalledWith({ jobId: JOB, fileId: FILE, page: 1 });
    expect(rowOf(SIPHON).getByRole("link", { name: `Ouvrir le PDF de ${PLAN_NAME}, page 1, dans un nouvel onglet` }))
      .toHaveAttribute("target", "_blank");
  });
});
