import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import postcss from "postcss";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureTakeoffPaymentOptions, FIXTURE_KEY_CONNECTION, NO_PAYMENT_OPTIONS } from "@/lib/takeoff/payment-settings.test-fixtures";

import { ANALYSIS_PROGRESS_WAKE_EVENT } from "@/lib/affaires/analysis-progress-wake";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import {
  FIXTURE_ITEM_PROJECT,
  fixtureAnswer,
  fixtureItemId,
  fixtureItemTable,
  fixturePoste,
  fixtureReading,
  fixtureRemeasurePreview,
} from "@/lib/takeoff/item-table.test-fixtures";
import type { FindsView } from "@/lib/takeoff/unlisted-finds";
import type { ItemTableResponse } from "@/lib/takeoff/item-table-contracts";
import type { ItemTableAddress } from "@/lib/takeoff/item-table-query";

const readPayment = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/takeoff-vertical-register-poste", async (original) => ({
  ...await original<typeof import("@/app/dashboard/affaires/_actions/takeoff-vertical-register-poste")>(),
  readVerticalStatusesAction: async () => ({ ok: true, data: [] }),
}));
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ readTakeoffPaymentOptionsAction: readPayment }));
const client = vi.hoisted(() => ({
  fetchItemTable: vi.fn(),
  fetchUnlistedFinds: vi.fn(),
  sendFindDecision: vi.fn(),
  fetchItemLine: vi.fn(),
  fetchMeasureReview: vi.fn(),
  fetchFrozenItemSelection: vi.fn(),
  sendItemReviewCommand: vi.fn(),
  previewItemRemeasure: vi.fn(),
  sendItemRemeasure: vi.fn(),
  fetchItemHistory: vi.fn(),
}));
vi.mock("@/lib/takeoff/item-table-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/takeoff/item-table-client")>(), ...client,
}));

let searchParams = new URLSearchParams();
const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/affaires/project/takeoff",
  useRouter: () => ({ replace, refresh: vi.fn() }),
  useSearchParams: () => searchParams,
}));

import { TakeoffItemTable } from "./TakeoffItemTable";
import { createTakeoffToolViewStore, TakeoffToolViewContext } from "../takeoff-tool-view";

const RDC = "plan-rdc";
const R1 = "plan-r1";
const ITEMS = [
  fixturePoste(0, "Lavabo"),
  fixturePoste(1, "WC"),
  fixturePoste(2, "Évier"),
  fixturePoste(3, "Baignoire"),
  fixturePoste(4, "Vanne DN32", { sectionPath: ["Plomberie", "Robinetterie"] }),
  fixturePoste(5, "Receveur de douche", { origin: "manual", sectionPath: ["Postes ajoutés"] }),
];

function readings() {
  return [
    fixtureReading(0, RDC, fixtureAnswer("measured", 3)), fixtureReading(0, R1, "running"),
    fixtureReading(1, RDC, fixtureAnswer("measured", 2)), fixtureReading(1, R1, fixtureAnswer("not_found", null)),
    fixtureReading(2, RDC, fixtureAnswer("measured", 1, { anomalies: ["hypothesis"] })),
    fixtureReading(2, R1, fixtureAnswer("not_found", null)),
    fixtureReading(3, RDC, fixtureAnswer("not_found", null)), fixtureReading(3, R1, fixtureAnswer("not_found", null)),
    fixtureReading(4, RDC, fixtureAnswer("uncertain", null, { reasonCode: "QUALIFIER_UNREADABLE", reasonText: "Le diamètre n'est pas lisible." })),
    fixtureReading(4, R1, fixtureAnswer("not_found", null)),
  ];
}

const SCENARIO = readings();
const table = (extra: Partial<Parameters<typeof fixtureItemTable>[0]> = {}) =>
  fixtureItemTable({ items: ITEMS, readings: SCENARIO, ...extra });

function renderTable(props: { signature?: string } = {}, toolViews: ReturnType<typeof createTakeoffToolViewStore> | null = null) {
  const view = (next: { signature?: string }) => (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <TakeoffToolViewContext.Provider value={toolViews}>
        <TakeoffItemTable projectId={FIXTURE_ITEM_PROJECT} viewerKey="tenant:member" {...next} />
      </TakeoffToolViewContext.Provider>
    </SWRConfig>
  );
  const rendered = render(view(props));
  return { ...rendered, rerenderWith: (next: { signature?: string }) => rendered.rerender(view(next)) };
}

const row = (label: string) => screen.getByRole("row", { name: new RegExp(label) });
/** A row's cell under a column, by the column's heading as read on screen (« Saisie » heads two cells). */
const cellUnder = (label: string, header: string) => {
  const headers = within(screen.getByRole("table", { name: "Postes du métré" })).getAllByRole("columnheader") as HTMLTableCellElement[];
  const index = headers.findIndex((heading) => heading.textContent?.trim() === header);
  expect(index).toBeGreaterThanOrEqual(0);
  const column = headers.slice(0, index).reduce((sum, heading) => sum + heading.colSpan, 0);
  return row(label).querySelectorAll("th, td")[column] as HTMLElement;
};
const refused = () => new TakeoffApiError("Accès refusé à cette affaire.", 403, null, null);
/** The server's frozen selection of the items asked, from a read of the table. */
const freezeFrom = (response: ItemTableResponse) => async (_project: string, _scope: unknown,
  selection: { kind: string; itemIds?: string[] }) => {
  const lines = response.page.lines.filter(({ itemId }) => selection.kind !== "items" || selection.itemIds?.includes(itemId));
  return { count: lines.length, missing: [], eligible: { accept_measured: 0, set_aside: 0, reinstate: 0, enter_quantity: 0,
    include_entry: 0, remeasure: 0 }, items: lines.map(({ itemId, label, targets }) => ({ itemId, label, target: targets, eligible: [] })) };
};
const readAgain = (item: number, revision: string) => table({ readings: SCENARIO.map((reading) =>
  reading.itemId === fixtureItemId(item) && reading.answer ? { ...reading, answer: { ...reading.answer, revision } } : reading) });
const tick = (label: string) => fireEvent.click(screen.getByRole("checkbox", { name: `Sélectionner le poste « ${label} »` }));

beforeEach(() => {
  readPayment.mockReset().mockResolvedValue(NO_PAYMENT_OPTIONS);
  client.fetchUnlistedFinds.mockReset();
  client.sendFindDecision.mockReset();
  searchParams = new URLSearchParams();
  window.sessionStorage.clear();
  client.fetchItemTable.mockImplementation(async () => table());
  client.fetchFrozenItemSelection.mockImplementation(freezeFrom(table()));
  client.fetchItemHistory.mockImplementation(async (_project: string, itemId: string) => ({ projectId: FIXTURE_ITEM_PROJECT, itemId,
    events: [], offset: 0, limit: 20, hasMore: false, names: {} }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Ouvrages hors liste du tableau", () => {
  const measure = { name: "Mesurer les postes ajoutés sur Plan RDC (2)" };

  async function addFinds(holdTable = false) {
    const labels = ["Grille témoin", "Diffuseur témoin"];
    const additions = labels.map((label, index) => fixturePoste(6 + index, label, { origin: "manual" }));
    const ids = additions.map(item => item.id);
    const finds = labels.map((designation, index) => ({ index, designation, jobId: fixtureItemId(31), fileId: fixtureItemId(32),
      planName: "Plan RDC", planKey: RDC, page: 1, documentId: null, evidence: `Repère ${index + 1}` }));
    const decisions = finds.map((find, index) => ({ ...find, id: fixtureItemId(index + 41), itemId: ids[index],
      date: "2026-03-03T11:00:00Z", author: "Camille", reason: null, detail: null }));
    let revision = 1;
    const read = (): FindsView => ({ canWrite: true, revisionId: fixtureItemId(50 + revision), revision,
      originLine: null, sections: [], notices: [], finds: revision === 1 ? finds : [], decisions: revision === 1 ? [] : decisions });
    let pending = Promise.withResolvers<FindsView>();
    const currentTable = () => {
      const items = [...ITEMS, ...(revision > 1 ? additions : []),
        ...(revision > 2 ? [fixturePoste(8, "Poste manuel témoin", { origin: "manual" })] : [])];
      return { ...table({ items }), list: { revisionId: read().revisionId!, revision, itemCount: items.length } };
    };
    const delayed = Promise.withResolvers<ItemTableResponse>();
    client.fetchItemTable.mockImplementation(async () => revision === 2 && holdTable ? delayed.promise : currentTable());
    client.fetchUnlistedFinds.mockImplementation(() => revision === 1 ? Promise.resolve(read()) : pending.promise);
    client.sendFindDecision.mockImplementationOnce(async () => { revision = 2; return { itemIds: ids }; });
    const page = renderTable({ signature: "initiale" });
    for (const label of labels) {
      fireEvent.click(await screen.findByRole("checkbox", { name: `Sélectionner l'ouvrage « ${label} »` }));
    }
    fireEvent.click(screen.getByRole("button", { name: "Ajouter les 2 ouvrages à la liste" }));
    const dialog = within(screen.getByRole("dialog", { name: "Ajouter à la liste" }));
    for (const unit of dialog.getAllByLabelText("Unité")) fireEvent.change(unit, { target: { value: "u" } });
    fireEvent.click(dialog.getByRole("button", { name: "Confirmer l'ajout" }));
    const finish = async () => act(async () => pending.resolve(read()));
    function reread() {
      revision++;
      pending = Promise.withResolvers<FindsView>();
      page.rerenderWith({ signature: `révision ${revision}` });
    }
    function allowPreview() {
      client.fetchFrozenItemSelection.mockImplementation(freezeFrom(currentTable()));
      client.previewItemRemeasure.mockResolvedValue(fixtureRemeasurePreview({
        plans: [{ key: RDC, name: "Plan RDC" }], items: additions.map(item => ({ itemId: item.id, label: item.label })),
      }));
    }
    async function failTable() {
      holdTable = false;
      await act(async () => delayed.reject(new TakeoffApiError("Lecture interrompue.", 503, null, null)));
    }
    return { finish, reread, failTable, allowPreview, read, ids };
  }

  it("retrouve les deux postes ajoutés après deux révisions et demande leur mesure sur la dernière", async () => {
    const { finish, reread, allowPreview, read, ids } = await addFinds();
    await screen.findByRole("row", { name: /Grille témoin/ });
    expect(screen.queryByRole("button", measure)).toBeNull();
    await finish();
    expect(await screen.findByRole("button", measure)).toBeVisible();

    // A separate manual addition changes the table again while the new findings are still on their way.
    reread();
    await screen.findByRole("row", { name: /Poste manuel témoin/ });
    expect(screen.queryByRole("button", measure)).toBeNull();
    await finish();
    expect(client.previewItemRemeasure).not.toHaveBeenCalled();
    allowPreview();
    fireEvent.click(await screen.findByRole("button", measure));
    await waitFor(() => expect(client.previewItemRemeasure).toHaveBeenCalled());
    expect(client.previewItemRemeasure.mock.lastCall?.slice(0, 4)).toEqual([
      FIXTURE_ITEM_PROJECT, { kind: "plan", planKey: RDC }, ids, expect.objectContaining({ list_revision_id: read().revisionId }),
    ]);
    expect(await screen.findByTestId("poste-remeasure-preview")).toBeVisible();

    // A later read keeps the shortcut, never the open preview of another revision.
    reread();
    await waitFor(() => expect(screen.queryByTestId("poste-remeasure-preview")).toBeNull());
    await finish();
    expect(await screen.findByRole("button", measure)).toBeVisible();
    expect(screen.queryByTestId("poste-remeasure-preview")).toBeNull();
    expect(client.previewItemRemeasure).toHaveBeenCalledTimes(1);
    expect(client.sendItemRemeasure).not.toHaveBeenCalled();
  });

  it("attend le tableau même si les ouvrages arrivent avant et permet de réessayer après une erreur", async () => {
    const { finish, failTable } = await addFinds(true);
    await finish();
    expect(screen.queryByRole("button", measure)).toBeNull();
    await failTable();
    const warning = await screen.findByText(/La liste des postes a changé/);
    expect(screen.queryByRole("button", measure)).toBeNull();
    fireEvent.click(within(warning.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByRole("button", measure)).toBeVisible();
    expect(client.sendFindDecision).toHaveBeenCalledTimes(1);
  });

  it("ne ferme pas le nouvel aperçu quand la confirmation du précédent arrive en retard", async () => {
    const { finish, reread, allowPreview } = await addFinds();
    await screen.findByRole("row", { name: /Grille témoin/ });
    await finish();
    allowPreview();
    const sent = Promise.withResolvers<{ outcome: string; requestId: string }>();
    client.sendItemRemeasure.mockReturnValueOnce(sent.promise);
    const confirm = { name: "Confirmer la demande sur mon forfait" };
    fireEvent.click(await screen.findByRole("button", measure));
    await waitFor(() => expect(screen.getByRole("button", confirm)).toBeEnabled());
    fireEvent.click(screen.getByRole("button", confirm));
    expect(client.sendItemRemeasure).toHaveBeenCalledTimes(1);
    reread();
    await screen.findByRole("row", { name: /Poste manuel témoin/ });
    await finish();
    allowPreview();
    fireEvent.click(await screen.findByRole("button", measure));
    await waitFor(() => expect(screen.getByRole("button", confirm)).toBeEnabled());
    await act(async () => sent.resolve({ outcome: "admitted", requestId: fixtureItemId(99) }));
    expect(screen.getByRole("button", confirm)).toBeVisible();
    expect(client.sendItemRemeasure).toHaveBeenCalledTimes(1);
  });
});

// The last reading of #496 (lot 5 follow-ups): a row's journal opened, the table unmounted and shown again on the same
// journal while its first read was still on its way; that read's refusal reached only the table no longer shown.
describe("TakeoffItemTable, a journal's refusal", () => {
  it("withdraws the table shown again on the same journal, the first read's refusal reaching whoever shows it now", async () => {
    const cache = new Map();
    let reject: (error: unknown) => void = () => undefined;
    client.fetchItemHistory.mockImplementation(() => new Promise((_, rejecting) => { reject = rejecting; }));
    const draw = (present: boolean) => (
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 2000 }}>
        {present ? <TakeoffItemTable projectId={FIXTURE_ITEM_PROJECT} viewerKey="tenant:member" /> : null}
      </SWRConfig>
    );
    const shown = render(draw(true));
    fireEvent.click(await screen.findByRole("button", { name: "Détail du poste « WC »" }));
    await waitFor(() => expect(client.fetchItemHistory).toHaveBeenCalledTimes(1));
    shown.rerender(draw(false));
    shown.rerender(draw(true));
    fireEvent.click(await screen.findByRole("button", { name: "Détail du poste « WC »" }));
    expect(client.fetchItemHistory).toHaveBeenCalledTimes(1);
    await act(async () => reject(refused()));
    await waitFor(() => expect(screen.queryByRole("table", { name: "Postes du métré" })).toBeNull());
  });
});

describe("TakeoffItemTable", () => {
  it("writes both selects to the URL, resets the offset, and freezes that same filter", async () => {
    searchParams = new URLSearchParams("posteOffset=50&tab=jobs");
    client.fetchItemTable.mockImplementation(async (_project: string, address: ItemTableAddress) => fixtureItemTable({
      items: [fixturePoste(0, "Lavabo", { referenceQuantity: 1 })],
      readings: [fixtureReading(0, RDC, fixtureAnswer("measured", 3))],
      filter: address.filter,
    }));
    const view = renderTable();
    fireEvent.click(await screen.findByRole("button", { name: "Filtres, postes du métré" }));
    const section = screen.getByRole("combobox", { name: "Section" });
    expect(within(section).getByRole("option", { name: "Toutes les sections" })).toBeInTheDocument();
    expect(within(section).getByRole("option", { name: "Plomberie (1)" })).toBeInTheDocument();
    fireEvent.change(section, { target: { value: "Plomberie" } });
    expect(replace).toHaveBeenLastCalledWith("/dashboard/affaires/project/takeoff?tab=jobs&posteSection=Plomberie", { scroll: false });
    searchParams = new URLSearchParams("posteSection=Plomberie&posteOffset=50&tab=jobs");
    view.rerenderWith({});
    const gap = screen.getByRole("combobox", { name: "Quantité à retenir : écart DPGF" });
    expect(within(gap).getByRole("option", { name: "Tous les écarts" })).toBeInTheDocument();
    expect(within(gap).getByRole("option", { name: "À vérifier (> 1 %)" })).toBeInTheDocument();
    fireEvent.change(gap, { target: { value: "review" } });
    expect(replace).toHaveBeenLastCalledWith("/dashboard/affaires/project/takeoff?tab=jobs&posteSection=Plomberie&posteGap=review", { scroll: false });
    searchParams = new URLSearchParams("posteSection=Plomberie&posteGap=review&tab=jobs");
    view.rerenderWith({});
    fireEvent.click(await screen.findByRole("button", { name: "Sélectionner le poste" }));
    expect(client.fetchFrozenItemSelection).toHaveBeenCalledWith(FIXTURE_ITEM_PROJECT, { kind: "affaire" }, {
      kind: "filter", filter: { sections: ["Plomberie"], gap: "review" },
    });
  });

  it("shows a gap-specific empty state", async () => {
    searchParams = new URLSearchParams("posteGap=review");
    client.fetchItemTable.mockResolvedValue(table({ filter: { gap: "review" } }));
    renderTable();
    expect(await screen.findByText("Aucun écart avec la DPGF à vérifier ici.")).toBeInTheDocument();
  });

  it("offers sections after opening an oversized gap search directly, without exposing the unfiltered rows", async () => {
    searchParams = new URLSearchParams("posteGap=review");
    const message = "Choisissez une section pour chercher les écarts.";
    client.fetchItemTable.mockImplementation(async (_project: string, address: ItemTableAddress) => {
      if (address.filter.gap) throw new TakeoffApiError(message, 422, null, "TAKEOFF_ITEM_SELECTION_TOO_LARGE");
      return table();
    });
    renderTable();
    const section = await screen.findByRole("combobox", { name: "Section" });
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Postes du métré" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Gestes sur la sélection" })).toBeNull();
    fireEvent.change(section, { target: { value: "Plomberie" } });
    expect(replace).toHaveBeenLastCalledWith("/dashboard/affaires/project/takeoff?posteSection=Plomberie&posteGap=review", { scroll: false });
  });

  it("keeps a filter's lines and the keyboard on them while the line to return to is read, and never another filter's", async () => {
    searchParams = new URLSearchParams("posteSection=Plomberie");
    const filtered = table({ filter: { sections: ["Plomberie"] } });
    let answer: (value: ItemTableResponse) => void = () => undefined;
    client.fetchItemTable.mockResolvedValueOnce(filtered).mockImplementation(() => new Promise<ItemTableResponse>((resolve) => { answer = resolve; }));
    const view = renderTable();
    const label = within(await screen.findByRole("row", { name: /Vanne DN32/ })).getByRole("link", { name: "Détail de « Vanne DN32 » sur le plan" });
    label.focus();

    // Back from the item's detail: the address names the line, and the table reads the page that holds it.
    searchParams = new URLSearchParams(`posteSection=Plomberie&posteFocus=${fixtureItemId(4)}`);
    view.rerenderWith({});
    await waitFor(() => expect(client.fetchItemTable).toHaveBeenCalledTimes(2));
    expect(within(row("Vanne DN32")).getByRole("link", { name: "Détail de « Vanne DN32 » sur le plan" })).toHaveFocus();
    await act(async () => answer(table({ filter: { sections: ["Plomberie"] }, focusItemId: fixtureItemId(4) })));
    expect(within(row("Vanne DN32")).getByRole("link", { name: "Détail de « Vanne DN32 » sur le plan" })).toHaveFocus();

    // Another section: its lines are awaited, the previous section's are not shown under it.
    searchParams = new URLSearchParams("posteSection=Postes%20ajout%C3%A9s");
    view.rerenderWith({});
    expect(await screen.findByText("Chargement des postes…")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Postes du métré" })).toBeNull();
  });

  it("shows a reader every item with its state, its partial total and its coverage, without any gesture", async () => {
    client.fetchItemTable.mockResolvedValue(table({ canReview: false }));
    renderTable();
    const lavabo = await screen.findByRole("row", { name: /Lavabo/ });
    expect(lavabo).toHaveTextContent("En lecture");
    expect(lavabo).toHaveTextContent("3 u");
    expect(lavabo).toHaveTextContent("partiel");
    expect(within(lavabo).getByRole("cell", { name: "1/2" })).toBeInTheDocument();
    expect(row("Receveur de douche")).toHaveTextContent("À mesurer");
    // Not found is an absence observed (« — »), and nothing is retained for it yet (« — » too); an item no plan read has
    // nothing in its cells, and no message either.
    expect(within(row("Baignoire")).getAllByRole("cell", { name: "-" })).toHaveLength(2);
    expect(within(row("Receveur de douche")).queryByRole("cell", { name: "-" })).not.toBeInTheDocument();
    expect(row("Receveur de douche")).not.toHaveTextContent("Rien à décider");
    expect(row("Vanne DN32")).toHaveTextContent("Incertain");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Gestes sur la sélection" })).not.toBeInTheDocument();
    expect(screen.getByText("Lecture seule : réservé aux opérateurs du métré.")).toBeInTheDocument();
    // The decisions to take come first, the document order after.
    const order = screen.getAllByRole("row").slice(1).map((line) => within(line).getByRole("rowheader").textContent);
    expect(order[order.length - 1]).toMatch(/^Receveur de douche/);
  });

  it("keeps a selection across pages and after a reload, and counts what each gesture applies to", async () => {
    searchParams = new URLSearchParams("posteLimit=25");
    client.fetchItemTable.mockImplementation(async (_project: string, address: { offset: number }) =>
      table({ limit: 25, offset: address.offset }));
    const first = renderTable();
    await screen.findByRole("row", { name: /WC/ });
    tick("WC");
    tick("Baignoire");
    tick("Receveur de douche");
    const toolbar = screen.getByRole("region", { name: "Gestes sur la sélection" });
    expect(within(toolbar).getByTestId("poste-selection-count")).toHaveTextContent("3 postes sélectionnés");
    expect(within(toolbar).getByRole("button", { name: "Accepter les mesurés sans anomalie (1)" })).toBeEnabled();
    expect(within(toolbar).getByRole("button", { name: "Écarter la sélection (2)" })).toBeEnabled();
    expect(within(toolbar).getByRole("button", { name: "Demander une nouvelle mesure (3)" })).toBeEnabled();

    first.unmount();
    renderTable();
    await screen.findByRole("row", { name: /WC/ });
    await waitFor(() => expect(screen.getByTestId("poste-selection-count")).toHaveTextContent("3 postes sélectionnés"));
    expect(screen.getByRole("checkbox", { name: "Sélectionner le poste « Baignoire »" })).toBeChecked();
  });

  it("selects every result of the filter, beyond the page shown, from the server's frozen selection", async () => {
    const frozen = { count: 6, missing: [], eligible: { accept_measured: 1, set_aside: 5, reinstate: 0, enter_quantity: 2, include_entry: 0, remeasure: 5 },
      items: table().page.lines.map(({ itemId, label, targets }) => ({ itemId, label, target: targets, eligible: ["set_aside" as const] })) };
    client.fetchFrozenItemSelection.mockResolvedValue(frozen);
    renderTable();
    fireEvent.click(await screen.findByRole("button", { name: "Sélectionner les 6 postes" }));
    await waitFor(() => expect(screen.getByTestId("poste-selection-count")).toHaveTextContent("6 postes sélectionnés"));
    expect(client.fetchFrozenItemSelection).toHaveBeenCalledWith(FIXTURE_ITEM_PROJECT, { kind: "affaire" }, { kind: "filter", filter: {} });
  });

  it("accepts on the revisions seen when the lines were ticked, and refuses a stale selection without applying anything", async () => {
    const { rerenderWith } = renderTable({ signature: "a" });
    await screen.findByRole("row", { name: /WC/ });
    tick("WC");
    tick("Évier");
    const seen = table().page.lines.filter(({ label }) => label === "WC" || label === "Évier").map(({ targets }) => targets);

    // A result arrives: the table is read again, the selection keeps what was seen.
    const newer = table({ readings: SCENARIO.map((reading) => reading.itemId === fixtureItemId(1) && reading.answer
      ? { ...reading, answer: { ...reading.answer, revision: "2" } } : reading) });
    client.fetchItemTable.mockResolvedValue(newer);
    rerenderWith({ signature: "b" });
    await waitFor(() => expect(client.fetchItemTable).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("checkbox", { name: "Sélectionner le poste « WC »" })).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Accepter les mesurés sans anomalie (1)" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Portée : toute l'affaire - 1 poste accepté sur 2 postes sélectionnés");
    client.sendItemReviewCommand.mockRejectedValue(new TakeoffApiError("Des postes ont changé.", 409,
      { stale: [{ itemId: fixtureItemId(1), label: "WC" }] }, "TAKEOFF_ITEM_REVIEW_STALE"));
    client.fetchFrozenItemSelection.mockResolvedValue({ count: 2, missing: [], eligible: { accept_measured: 1, set_aside: 2, reinstate: 0,
      enter_quantity: 0, include_entry: 0, remeasure: 2 },
    items: newer.page.lines.filter(({ label }) => label === "WC" || label === "Évier")
      .map(({ itemId, label, targets }) => ({ itemId, label, target: targets, eligible: ["accept_measured" as const] })) });
    fireEvent.click(within(dialog).getByRole("button", { name: "Accepter 1 poste" }));

    await waitFor(() => expect(client.sendItemReviewCommand).toHaveBeenCalledTimes(1));
    const [, command] = client.sendItemReviewCommand.mock.calls[0];
    expect(command).toMatchObject({ command_version: 1, gesture: "accept_measured", scope: { kind: "affaire" } });
    expect(command.targets).toEqual(seen);
    expect(await screen.findByTestId("poste-notice")).toHaveTextContent("Rien n'a été appliqué : WC a changé depuis la sélection.");
    expect(client.fetchFrozenItemSelection).toHaveBeenCalledWith(FIXTURE_ITEM_PROJECT, { kind: "affaire" },
      { kind: "items", itemIds: [fixtureItemId(1), fixtureItemId(2)] });
  });

  // A completion applies only to what started it: the refresh of a selection after a stale refusal lands on a selection
  // the member cleared meanwhile, which it must leave empty (POSTE-REVUE01's « 6 postes sélectionnés »).
  it("keeps a selection cleared while its refresh after a stale refusal is still on its way, and says it was refreshed only once it was", async () => {
    renderTable();
    await screen.findByRole("row", { name: /WC/ });
    tick("WC");
    tick("Évier");
    client.sendItemReviewCommand.mockRejectedValue(new TakeoffApiError("Des postes ont changé.", 409,
      { stale: [{ itemId: fixtureItemId(1), label: "WC" }] }, "TAKEOFF_ITEM_REVIEW_STALE"));
    let release: (value: Awaited<ReturnType<typeof client.fetchFrozenItemSelection>>) => void = () => {};
    client.fetchFrozenItemSelection.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Accepter les mesurés sans anomalie (1)" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Accepter 1 poste" }));
    const notice = await screen.findByTestId("poste-notice");
    expect(notice).toHaveTextContent("Rien n'a été appliqué : WC a changé depuis la sélection.");
    // The refresh is on its way: nothing says it happened yet.
    expect(notice).not.toHaveTextContent("rafraîchie");
    await waitFor(() => expect(client.fetchFrozenItemSelection).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Vider la sélection" }));
    expect(screen.queryByTestId("poste-selection-count")).toBeNull();
    await act(async () => {
      release(freezeFrom(table())(FIXTURE_ITEM_PROJECT, { kind: "affaire" }, { kind: "items", itemIds: [fixtureItemId(1), fixtureItemId(2)] }) as never);
    });
    // The refresh landed on a selection the member had cleared: it stays as the member left it.
    expect(screen.queryByTestId("poste-selection-count")).toBeNull();
    expect(screen.getByTestId("poste-notice")).not.toHaveTextContent("rafraîchie");
    tick("Baignoire");
    expect(screen.getByTestId("poste-selection-count")).toHaveTextContent("1 poste sélectionné");
  });

  it("says the selection was refreshed once its refresh after a stale refusal applied", async () => {
    renderTable();
    await screen.findByRole("row", { name: /WC/ });
    tick("WC");
    tick("Évier");
    client.sendItemReviewCommand.mockRejectedValue(new TakeoffApiError("Des postes ont changé.", 409,
      { stale: [{ itemId: fixtureItemId(1), label: "WC" }] }, "TAKEOFF_ITEM_REVIEW_STALE"));
    fireEvent.click(screen.getByRole("button", { name: "Accepter les mesurés sans anomalie (1)" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Accepter 1 poste" }));
    await waitFor(() => expect(screen.getByTestId("poste-notice")).toHaveTextContent(
      "Rien n'a été appliqué : WC a changé depuis la sélection. La sélection a été rafraîchie : vérifiez-la, puis confirmez de nouveau."));
    expect(screen.getByTestId("poste-selection-count")).toHaveTextContent("2 postes sélectionnés");
  });

  // « Tous les résultats du filtre » follows the same rule.
  it("keeps a selection the member changed while « tous les résultats du filtre » was on its way", async () => {
    renderTable();
    await screen.findByRole("row", { name: /WC/ });
    let release: (value: Awaited<ReturnType<typeof client.fetchFrozenItemSelection>>) => void = () => {};
    client.fetchFrozenItemSelection.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: /Sélectionner les \d+ postes/ }));
    await waitFor(() => expect(client.fetchFrozenItemSelection).toHaveBeenCalledTimes(1));
    tick("WC");
    await act(async () => {
      release(freezeFrom(table())(FIXTURE_ITEM_PROJECT, { kind: "affaire" }, { kind: "filter" }) as never);
    });
    expect(screen.getByTestId("poste-selection-count")).toHaveTextContent("1 poste sélectionné");
  });

  // The remeasure's preview follows the same rule.
  it("shows a remeasure's preview only in the dialog it was asked for", async () => {
    let release: (value: Awaited<ReturnType<typeof client.previewItemRemeasure>>) => void = () => {};
    client.previewItemRemeasure.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    renderTable();
    await screen.findByRole("row", { name: /Baignoire/ });
    tick("Baignoire");
    fireEvent.click(screen.getByRole("button", { name: "Demander une nouvelle mesure (1)" }));
    await waitFor(() => expect(client.previewItemRemeasure).toHaveBeenCalledTimes(1));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Annuler" }));
    client.previewItemRemeasure.mockResolvedValueOnce(fixtureRemeasurePreview({ items: [{ itemId: fixtureItemId(3), label: "Baignoire" }],
      previewDigest: "b".repeat(64) }));
    fireEvent.click(screen.getByRole("button", { name: "Demander une nouvelle mesure (1)" }));
    await screen.findByTestId("poste-remeasure-preview");
    await act(async () => { release(fixtureRemeasurePreview({ previewDigest: "a".repeat(64) }) as never); });
    // The first dialog's preview, arriving late, never replaces the one shown.
    client.sendItemRemeasure.mockResolvedValue({ outcome: "admitted", requestId: "55555555-5555-4555-8555-555555555555" });
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la demande sur mon forfait" }));
    await waitFor(() => expect(client.sendItemRemeasure).toHaveBeenCalledTimes(1));
    expect(client.sendItemRemeasure.mock.calls[0][1]).toMatchObject({ preview_digest: "b".repeat(64) });
  });

  it("sets the selection aside with one reason chosen once, confirmed by Enter, a note required for « Autre »", async () => {
    client.sendItemReviewCommand.mockResolvedValue({ outcome: "applied", applied: [{ itemId: fixtureItemId(3), label: "Baignoire", answers: 2 }],
      skipped: [{ itemId: fixtureItemId(5), label: "Receveur de douche", reason: "no_answer" }] });
    renderTable();
    await screen.findByRole("row", { name: /Baignoire/ });
    tick("Baignoire");
    tick("Receveur de douche");
    fireEvent.click(screen.getByRole("button", { name: "Écarter la sélection (1)" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("1 poste sur 2 et 2 lectures écartés");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Autre" }));
    const confirm = within(dialog).getByRole("button", { name: "Écarter 1 poste" });
    expect(confirm).toBeDisabled();
    const note = within(dialog).getByRole("textbox", { name: "Note (obligatoire)" });
    fireEvent.change(note, { target: { value: "Prévu au lot chauffage" } });
    fireEvent.keyDown(note, { key: "Enter" });
    await waitFor(() => expect(client.sendItemReviewCommand).toHaveBeenCalledTimes(1));
    expect(client.sendItemReviewCommand.mock.calls[0][1]).toMatchObject({ gesture: "set_aside", reason: "other",
      note: "Prévu au lot chauffage" });
    expect(await screen.findByTestId("poste-notice")).toHaveTextContent("1 poste écarté. Laissés : Receveur de douche (aucune lecture à écarter).");
    // The line applied leaves the selection; the one left out stays.
    expect(screen.getByTestId("poste-selection-count")).toHaveTextContent("1 poste sélectionné");
  });

  it("records a value per item entered apart, one category for the selection, and keeps a typed value across a new read", async () => {
    client.sendItemReviewCommand.mockResolvedValue({ outcome: "applied", applied: [], skipped: [] });
    const { rerenderWith } = renderTable({ signature: "a" });
    await screen.findByRole("row", { name: /Baignoire/ });
    expect(screen.queryByRole("textbox", { name: "Quantité saisie pour « Lavabo »" })).not.toBeInTheDocument();
    // WC is measured on RDC but absent on R+1. The latter plan now admits a typed value.
    expect(screen.getByRole("textbox", { name: "Quantité saisie pour « WC »" })).toBeEnabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Quantité saisie pour « Baignoire »" }), { target: { value: "1" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Quantité saisie pour « Vanne DN32 »" }), { target: { value: "2,5" } });

    // The plan still read on Lavabo answers: the table is read again with that result.
    client.fetchItemTable.mockResolvedValue(table({ readings: SCENARIO.map((reading) =>
      reading.itemId === fixtureItemId(0) && reading.planKey === R1 ? fixtureReading(0, R1, fixtureAnswer("measured", 2)) : reading) }));
    rerenderWith({ signature: "b" });
    await waitFor(() => expect(row("Lavabo")).toHaveTextContent("Mesuré"));
    expect(screen.getByRole("textbox", { name: "Quantité saisie pour « Baignoire »" })).toHaveValue("1");

    fireEvent.click(screen.getByRole("button", { name: "Enregistrer les saisies (2)" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Baignoire : 1 u");
    expect(dialog).toHaveTextContent("Vanne DN32 : 2,5 u");
    fireEvent.change(within(dialog).getByLabelText("Portée de la saisie"), { target: { value: "affaire" } });
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Ce qui fonde ces quantités" }), { target: { value: "hypothesis" } });
    const note = within(dialog).getByRole("textbox", { name: "Ce qui est supposé (obligatoire)" });
    fireEvent.change(note, { target: { value: "trop court" } });
    expect(within(dialog).getByRole("button", { name: "Enregistrer" })).toBeEnabled();
    fireEvent.change(note, { target: { value: "court" } });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Une hypothèse doit dire ce qui est supposé");
    expect(within(dialog).getByRole("button", { name: "Enregistrer" })).toBeDisabled();
    fireEvent.change(note, { target: { value: "Selon le CCTP, une baignoire par logement." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(client.sendItemReviewCommand).toHaveBeenCalledTimes(1));
    expect(client.sendItemReviewCommand.mock.calls[0][1]).toMatchObject({
      gesture: "enter_quantity",
      values: [{ item_id: fixtureItemId(3), quantity: 1, unit: "u" }, { item_id: fixtureItemId(4), quantity: 2.5, unit: "u" }],
      entry: { category: "hypothesis", note: "Selon le CCTP, une baignoire par logement." },
    });
  });

  it("keeps the values being typed for the tab after a reload, in the scope they were typed in", async () => {
    const first = renderTable();
    await screen.findByRole("row", { name: /Baignoire/ });
    fireEvent.change(screen.getByRole("textbox", { name: "Quantité saisie pour « Baignoire »" }), { target: { value: "1" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Unité saisie pour « Baignoire »" }), { target: { value: "ens" } });
    first.unmount();
    // The tab reloaded: the values typed are back, ready to save.
    renderTable();
    await screen.findByRole("row", { name: /Baignoire/ });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Quantité saisie pour « Baignoire »" })).toHaveValue("1"));
    expect(screen.getByRole("textbox", { name: "Unité saisie pour « Baignoire »" })).toHaveValue("ens");
    expect(screen.getByRole("button", { name: "Enregistrer les saisies (1)" })).toBeEnabled();
  });

  it("withdraws the table, its detail and its dialogs when its read is refused, whatever it showed before", async () => {
    const { rerenderWith } = renderTable({ signature: "a" });
    await screen.findByRole("row", { name: /Lavabo/ });
    fireEvent.click(screen.getByRole("button", { name: "Détail du poste « Lavabo »" }));
    tick("WC");
    fireEvent.click(await screen.findByRole("button", { name: "Écarter la sélection (1)" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    // The member's access was removed: the next read is refused.
    client.fetchItemTable.mockRejectedValue(new TakeoffApiError("Accès refusé à cette affaire.", 403, null, null));
    rerenderWith({ signature: "b" });
    expect(await screen.findByTestId("poste-refus")).toHaveTextContent("Accès refusé à cette affaire.");
    expect(screen.queryByRole("table", { name: "Postes du métré" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText(/Lavabo/)).not.toBeInTheDocument();
  });

  it("withdraws the table, its detail and its history when an older page of the history is refused", async () => {
    client.fetchItemHistory.mockImplementation(async (_project: string, itemId: string, page: { offset: number }) => {
      if (page.offset > 0) throw refused();
      return { projectId: FIXTURE_ITEM_PROJECT, itemId, events: [], offset: 0, limit: 20, hasMore: true, names: {} };
    });
    renderTable();
    await screen.findByRole("row", { name: /WC/ });
    fireEvent.click(screen.getByRole("button", { name: "Détail du poste « WC »" }));
    fireEvent.click(await screen.findByRole("button", { name: "Événements plus anciens" }));
    expect(await screen.findByTestId("poste-refus")).toHaveTextContent("Accès refusé à cette affaire.");
    expect(screen.queryByRole("table", { name: "Postes du métré" })).not.toBeInTheDocument();
    expect(screen.queryByTestId(`poste-historique-${fixtureItemId(1)}`)).not.toBeInTheDocument();
  });

  it("withdraws the table when « all results » of the filter is refused, not a notice beside it", async () => {
    client.fetchFrozenItemSelection.mockRejectedValue(refused());
    renderTable();
    fireEvent.click(await screen.findByRole("button", { name: "Sélectionner les 6 postes" }));
    expect(await screen.findByTestId("poste-refus")).toHaveTextContent("Accès refusé à cette affaire.");
    expect(screen.queryByRole("table", { name: "Postes du métré" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("poste-notice")).not.toBeInTheDocument();
  });

  it("keeps a draft whose unit is typed before its quantity", async () => {
    renderTable();
    await screen.findByRole("row", { name: /Baignoire/ });
    fireEvent.change(screen.getByRole("textbox", { name: "Unité saisie pour « Baignoire »" }), { target: { value: "ens" } });
    expect(screen.getByRole("textbox", { name: "Unité saisie pour « Baignoire »" })).toHaveValue("ens");
    fireEvent.change(screen.getByRole("textbox", { name: "Quantité saisie pour « Baignoire »" }), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer les saisies (1)" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("Baignoire : 2 ens");
  });

  it("sends a draft with the targets of its line as it is now: after a stale refusal, and after a reload", async () => {
    const save = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Enregistrer les saisies (1)" }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(within(dialog).getByLabelText("Portée de la saisie"), { target: { value: "affaire" } });
      fireEvent.change(within(dialog).getByRole("combobox", { name: "Source de la quantité" }), { target: { value: "site_survey" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
    };
    const targetsOf = (response: ItemTableResponse) => [response.page.lines.find(({ itemId }) => itemId === fixtureItemId(3))!.targets];
    client.sendItemReviewCommand.mockRejectedValueOnce(new TakeoffApiError("Des postes ont changé.", 409,
      { stale: [{ itemId: fixtureItemId(3), label: "Baignoire" }] }, "TAKEOFF_ITEM_REVIEW_STALE"));
    const first = renderTable();
    await screen.findByRole("row", { name: /Baignoire/ });
    fireEvent.change(screen.getByRole("textbox", { name: "Quantité saisie pour « Baignoire »" }), { target: { value: "1" } });
    // The bathtub is read again before the save: the save is stale.
    const second = readAgain(3, "2");
    client.fetchItemTable.mockResolvedValue(second);
    client.fetchFrozenItemSelection.mockImplementation(freezeFrom(second));
    await save();
    expect(await screen.findByTestId("poste-notice")).toHaveTextContent("Rien n'a été appliqué : Baignoire a changé");
    expect(client.sendItemReviewCommand.mock.calls[0][1].targets).toEqual(targetsOf(table()));
    client.sendItemReviewCommand.mockRejectedValueOnce(new TakeoffApiError("Des postes ont changé.", 409,
      { stale: [{ itemId: fixtureItemId(3), label: "Baignoire" }] }, "TAKEOFF_ITEM_REVIEW_STALE"));
    await save();
    await waitFor(() => expect(client.sendItemReviewCommand).toHaveBeenCalledTimes(2));
    expect(client.sendItemReviewCommand.mock.calls[1][1].targets).toEqual(targetsOf(second));
    // Read again once more while the tab reloads: the draft comes back with the line as it is now.
    first.unmount();
    const third = readAgain(3, "3");
    client.fetchItemTable.mockResolvedValue(third);
    client.fetchFrozenItemSelection.mockImplementation(freezeFrom(third));
    client.sendItemReviewCommand.mockResolvedValue({ outcome: "applied", applied: [], skipped: [] });
    renderTable();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Quantité saisie pour « Baignoire »" })).toHaveValue("1"));
    await save();
    await waitFor(() => expect(client.sendItemReviewCommand).toHaveBeenCalledTimes(3));
    expect(client.sendItemReviewCommand.mock.calls[2][1].targets).toEqual(targetsOf(third));
  });

  it("reads the open history again with the table after a review", async () => {
    const event = { id: 1, event: "set_aside" as const, planKey: RDC, takeoffItemId: null, before: { kind: "none" },
      after: { kind: "set_aside", reason: "duplicate", note: null }, actorId: "22222222-2222-4222-8222-222222222222",
      at: "2026-11-22T10:00:00.000Z" };
    client.fetchItemHistory.mockImplementation(async (_project: string, itemId: string) => ({ projectId: FIXTURE_ITEM_PROJECT, itemId,
      events: client.sendItemReviewCommand.mock.calls.length ? [event] : [], offset: 0, limit: 20, hasMore: false,
      names: { "22222222-2222-4222-8222-222222222222": "Léa Martin" } }));
    client.sendItemReviewCommand.mockResolvedValue({ outcome: "applied", applied: [{ itemId: fixtureItemId(3), label: "Baignoire",
      answers: 2 }], skipped: [] });
    renderTable();
    await screen.findByRole("row", { name: /Baignoire/ });
    fireEvent.click(screen.getByRole("button", { name: "Détail du poste « Baignoire »" }));
    const history = await screen.findByTestId(`poste-historique-${fixtureItemId(3)}`);
    expect(history).toHaveTextContent("Aucune décision n'a encore été prise sur ce poste.");
    tick("Baignoire");
    fireEvent.click(screen.getByRole("button", { name: "Écarter la sélection (1)" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Doublon" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Écarter 1 poste" }));
    await waitFor(() => expect(screen.getByTestId(`poste-historique-${fixtureItemId(3)}`)).toHaveTextContent("Écarté : doublon"));
    expect(screen.getByTestId(`poste-historique-${fixtureItemId(3)}`)).toHaveTextContent("Léa Martin");
  });

  it("tells in the detail who set the line aside, why, and who reinstated it", async () => {
    client.fetchItemHistory.mockResolvedValue({ projectId: FIXTURE_ITEM_PROJECT, itemId: fixtureItemId(1), offset: 0, limit: 20,
      hasMore: false, names: { "22222222-2222-4222-8222-222222222222": "Léa Martin", "33333333-3333-4333-8333-333333333333": "Paul Durand" },
      events: [
        { id: 3, event: "reinstated", planKey: null, takeoffItemId: null, before: { kind: "set_aside" },
          after: { kind: "none", restored: "changed" }, actorId: "33333333-3333-4333-8333-333333333333", at: "2026-11-22T10:00:00.000Z" },
        { id: 2, event: "set_aside", planKey: RDC, takeoffItemId: null, before: { kind: "accepted" },
          after: { kind: "set_aside", reason: "duplicate", note: null }, actorId: "22222222-2222-4222-8222-222222222222",
          at: "2026-11-22T09:00:00.000Z" },
      ] });
    renderTable();
    await screen.findByRole("row", { name: /WC/ });
    fireEvent.click(screen.getByRole("button", { name: "Détail du poste « WC »" }));
    const history = await screen.findByTestId(`poste-historique-${fixtureItemId(1)}`);
    expect(history).toHaveTextContent("Écarté : doublon");
    expect(history).toHaveTextContent("Léa Martin");
    expect(history).toHaveTextContent("Réintégré : une ligne avait changé entre-temps, à décider de nouveau");
    expect(history).toHaveTextContent("Paul Durand");
    expect(client.fetchItemHistory).toHaveBeenCalledWith(FIXTURE_ITEM_PROJECT, fixtureItemId(1), { offset: 0, limit: 20 });
  });

  it("says a missing value in words where it is read, asks for a unit only where none is known, and says what blocks under the designation", async () => {
    client.fetchItemTable.mockResolvedValue(fixtureItemTable({
      items: [...ITEMS, fixturePoste(6, "Nourrice", { expectedUnit: null }),
        fixturePoste(7, "Évacuation EU", { origin: "dpgf", expectedUnit: "ml", referenceQuantity: 30, dpgfReference: "3.2.1" })],
      readings: [...SCENARIO, fixtureReading(6, RDC, fixtureAnswer("not_found", null)),
        fixtureReading(7, RDC, fixtureAnswer("measured", 36, { observations: [{ observationId: "eu",
          quantity: 36, unit: "ml", page: 1, evidence: "tracé", confidence: 0.9, method: "vector", role: "contribution",
          takeoffItemId: null, row: { quantity: 36, unit: "ml", isVerified: false, isExcluded: false } }],
          quantity: { quantity: 36, unit: "ml" } }))],
    }));
    renderTable();
    const nourrice = await screen.findByRole("row", { name: /Nourrice/ });
    // The missing unit is said beside the family and on the designation, which says it once « Famille » has folded (the
    // stylesheet shows one of the two: the test of the folds).
    const tags = within(nourrice).getAllByText("Unité à préciser");
    expect(tags.map((tag) => tag.closest("th, td"))).toEqual([within(nourrice).getByRole("rowheader"), cellUnder("Nourrice", "Famille")]);
    expect(within(nourrice).queryByText("À préciser")).not.toBeInTheDocument();

    // A value typed takes the item's expected unit unless another is typed (shown as the field's placeholder).
    fireEvent.change(screen.getByRole("textbox", { name: "Quantité saisie pour « Baignoire »" }), { target: { value: "1" } });
    const expected = screen.getByRole("textbox", { name: "Unité saisie pour « Baignoire »" });
    expect(expected).toHaveValue("");
    expect(expected).toHaveAttribute("placeholder", "u");
    expect(expected).not.toBeRequired();
    expect(screen.getByRole("button", { name: "Enregistrer les saisies (1)" })).toBeInTheDocument();
    // Without an expected unit, a value typed without its unit makes the unit required (its cell turns yellow) and is
    // not counted.
    fireEvent.change(screen.getByRole("textbox", { name: "Quantité saisie pour « Nourrice »" }), { target: { value: "2" } });
    const unit = screen.getByRole("textbox", { name: "Unité saisie pour « Nourrice »" });
    expect(unit).toBeRequired();
    expect(screen.getByRole("button", { name: "Enregistrer les saisies (1)" })).toBeInTheDocument();
    fireEvent.change(unit, { target: { value: "u" } });
    expect(unit).not.toBeRequired();
    expect(screen.getByRole("button", { name: "Enregistrer les saisies (2)" })).toBeInTheDocument();

    // The quantity to retain above 1 % of the DPGF and the anomaly keep the line out of the acceptance: said in the
    // reasons and, for when « Motifs » folds, under the designation with how many reasons more; a remark is not.
    const blockedBy = (label: string) => within(row(label)).getByRole("rowheader");
    expect(cellUnder("Évacuation EU", "Motifs")).toHaveTextContent(/Quantité à retenir : écart à la DPGF à vérifier \(6 ml de plus, soit \+\d/);
    expect(blockedBy("Évacuation EU")).toHaveTextContent(/Quantité à retenir : écart à la DPGF à vérifier \(6 ml de plus, soit \+\d/);
    expect(cellUnder("Évier", "Motifs")).toHaveTextContent("Hypothèse");
    expect(blockedBy("Évier")).toHaveTextContent(/Hypothèse( - \d+ autres? motifs?)?$/);
    // The row's header is the designation alone: each cell of the row is not announced with the reason.
    expect(blockedBy("Évier")).toHaveAccessibleName("Évier");
    expect(blockedBy("Évacuation EU")).toHaveAccessibleName("Évacuation EU");
    expect(cellUnder("Vanne DN32", "Motifs")).toHaveTextContent("Réseau, matière ou diamètre illisible.");
    expect(blockedBy("Vanne DN32")).toHaveTextContent(/^Vanne DN32/);
    expect(blockedBy("Vanne DN32")).not.toHaveTextContent("illisible");
  });

  // The columns follow what the whole list holds, never where it comes from nor the page in view.
  it("shows the DPGF's columns when one line of the list carries a DPGF quantity, under the gap filter, or for a DPGF's list", async () => {
    const headings = async () => within(await screen.findByRole("table", { name: "Postes du métré" })).getAllByRole("columnheader")
      .map((header) => header.textContent?.trim());
    const dpgfColumns = ["Prévu à la DPGF", "Écart"];
    const gapFilter = () => screen.getByRole("combobox", { name: "Quantité à retenir : écart DPGF" });
    const shown = async (list: Partial<ItemTableResponse>) => {
      client.fetchItemTable.mockResolvedValue({ ...table(), ...list });
      const view = renderTable();
      await screen.findByRole("row", { name: /Lavabo/ });
      const headers = await headings();
      return { headers, view };
    };

    // A gabarit's list whose DPGF quantity sits on a line of another page: the whole list decides, the page in view does not.
    const fromGabarit = await shown({ listOrigin: "template", hasDpgfReference: true });
    expect(fromGabarit.headers).toEqual(expect.arrayContaining(dpgfColumns));
    expect(client.fetchItemTable.mock.calls.at(-1)?.[3]).toMatchObject({ includeDpgfReference: true });
    // The unit is said beside the quantities or the family, never in a column of its own.
    expect(fromGabarit.headers).not.toContain("Unité");
    fromGabarit.view.unmount();

    // No DPGF quantity anywhere in a gabarit's, a dossier's or another list: no column of dashes, the gap filter offered.
    for (const listOrigin of ["template", "dossier", "other"] as const) {
      const none = await shown({ listOrigin, hasDpgfReference: false });
      expect(none.headers).toEqual(expect.arrayContaining(["Poste", "Mesuré sur plan", "Motifs", "Détail"]));
      for (const column of dpgfColumns) expect(none.headers).not.toContain(column);
      fireEvent.click(screen.getByRole("button", { name: "Filtres, postes du métré" }));
      expect(gapFilter()).toHaveValue("");
      none.view.unmount();
    }

    // The same list filtered on the gap to the DPGF: its columns come with the filter.
    searchParams = new URLSearchParams("posteGap=review");
    const filtered = await shown({ listOrigin: "template", hasDpgfReference: false });
    expect(filtered.headers).toEqual(expect.arrayContaining(dpgfColumns));
    expect(gapFilter()).toHaveValue("review");
    filtered.view.unmount();

    // A DPGF's own list that carries no quantity: each line says what the DPGF holds for it.
    searchParams = new URLSearchParams();
    const dpgf = await shown({ listOrigin: "dpgf", hasDpgfReference: false });
    expect(dpgf.headers).toEqual(expect.arrayContaining(dpgfColumns));
    expect(cellUnder("Lavabo", "Prévu à la DPGF")).not.toBeEmptyDOMElement();
    dpgf.view.unmount();

    // A read that does not say (a server from before the fact) keeps them.
    const unknown = await shown({ listOrigin: "template", hasDpgfReference: undefined });
    expect(unknown.headers).toEqual(expect.arrayContaining(dpgfColumns));
  });

  it("keeps the plan, the state and the decision in view, and the other filters behind one button that counts those at work", async () => {
    searchParams = new URLSearchParams("posteSection=Plomberie&posteGap=review");
    renderTable();
    const group = await screen.findByRole("group", { name: "Filtres des postes" });
    // Arriving with a folded filter at work, they are open: what narrows the list is in view.
    expect(within(group).getByRole("combobox", { name: "Section" })).toHaveValue("Plomberie");
    // Named by its whole visible label, then whose: the analyses' « Filtres » on the same page is another button.
    const toggle = within(group).getByRole("button", { name: "Filtres, postes du métré" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(within(group).queryByRole("combobox", { name: "Section" })).toBeNull();
    for (const name of ["Plan", "État", "Décision"]) expect(within(group).getByRole("combobox", { name })).toBeVisible();
    // Folded, an active filter is never at work unseen: the button says how many.
    expect(within(group).getByRole("button", { name: "Filtres 2 actifs, postes du métré" })).toHaveAttribute("aria-expanded", "false");
  });

  it("brings the bulk decisions after the table at the first tick, then keeps each in its place", async () => {
    renderTable();
    const sheet = await screen.findByRole("table", { name: "Postes du métré" });
    // Nothing ticked: one way to select everything, and no gesture that could do nothing.
    expect(screen.getByRole("button", { name: /^Sélectionner les \d+ postes$/ })).toBeEnabled();
    expect(screen.queryByRole("region", { name: "Gestes sur la sélection" })).toBeNull();
    // Baignoire was not found anywhere: ticked alone, nothing can be accepted, the gesture is there and disabled; it can
    // be set aside.
    tick("Baignoire");
    const bar = await screen.findByRole("region", { name: "Gestes sur la sélection" });
    // After the table, whose lines stay where they are under the pen.
    expect(sheet.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Écarter la sélection (1)" })).toBeEnabled();
    expect(within(bar).getByRole("button", { name: "Accepter les mesurés sans anomalie (0)" })).toBeDisabled();
    // The gestures as a person tabs through and reads them, the count stripped: another tick changes the counts only.
    const order = () => within(bar).getAllByRole("button").map((button) => button.textContent!.replace(/\(\d+\)/, "(n)").trim());
    const before = order();
    tick("WC");
    expect(await within(bar).findByRole("button", { name: "Accepter les mesurés sans anomalie (1)" })).toBeEnabled();
    expect(order()).toEqual(before);
    fireEvent.click(within(bar).getByRole("button", { name: "Vider la sélection" }));
    expect(screen.queryByRole("region", { name: "Gestes sur la sélection" })).toBeNull();
  });

  it("opens the affaire's review from a line's detail, on the proof of that line", async () => {
    renderTable();
    fireEvent.click(await screen.findByRole("button", { name: "Détail du poste « Lavabo »" }));
    const href = (await screen.findByRole("link", { name: "Ouvrir dans la revue de l'affaire" })).getAttribute("href")!;
    const search = new URL(href, "https://example.test").searchParams;
    expect([search.get("revue"), search.get("ligne")]).toEqual(["affaire", fixtureItemId(0)]);
  });

  it("says a line's designation and its reasons whole in the line's detail", async () => {
    const long = "Vanne d’arrêt fictive à boisseau sphérique, corps laiton, raccords à visser, DN32, avec purge et poignée papillon";
    client.fetchItemTable.mockResolvedValue(table({ items: ITEMS.map((item, index) => index === 4 ? { ...item, label: long } : item) }));
    renderTable();
    const vanne = await screen.findByRole("row", { name: /Vanne d’arrêt fictive/ });
    // The designation is read on its row (two lines on screen, then cut: a stylesheet's matter), and whole in the detail.
    expect(within(vanne).getByRole("link", { name: `Détail de « ${long} » sur le plan` })).toBeVisible();
    expect(cellUnder("Vanne d’arrêt fictive", "Motifs")).toHaveTextContent("Réseau, matière ou diamètre illisible.");

    fireEvent.click(within(vanne).getByRole("button", { name: `Détail du poste « ${long} »` }));
    const detail = await waitFor(() => {
      const found = document.getElementById(`poste-detail-ligne-${fixtureItemId(4)}`);
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(detail).toHaveTextContent(`Désignation - ${long}`);
    expect(within(detail).getByText("Motifs")).toBeInTheDocument();
    expect(within(detail).getByText("Réseau, matière ou diamètre illisible.", { selector: "li" })).toBeInTheDocument();
  });

  it("opens what a cell's chevron holds under its words, the row growing, not its columns", async () => {
    renderTable();
    const vanne = await screen.findByRole("row", { name: /Vanne DN32/ });
    const state = cellUnder("Vanne DN32", "État");
    const opener = within(state).getByRole("button", { name: "1 plan incertain" });
    expect(opener).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(opener);
    expect(opener).toHaveAttribute("aria-expanded", "true");
    const opened = document.getElementById(opener.getAttribute("aria-controls")!)!;
    // In the same cell, after the cell's words (its width left out of the column's: seen in the browser).
    expect(state).toContainElement(opened);
    expect(within(vanne).getByRole("link", { name: /^Vérifier le plan/ })).toBeVisible();
  });

  it("folds the reasons first, then the family, before a designation is cut, each said elsewhere", async () => {
    renderTable();
    const sheet = await screen.findByRole("table", { name: "Postes du métré" });
    const profile = sheet.getAttribute("data-fold-profile");
    // The columns that fold, by rank, as the stylesheet reads them.
    const headers = within(sheet).getAllByRole("columnheader");
    expect(headers.filter((header) => header.dataset.fold).map((header) => [header.dataset.fold, header.textContent?.trim()]))
      .toEqual([["2", "Famille"], ["1", "Motifs"]]);
    // Each of this table's ranks folds at a width of its frame, the reasons at a wider one than the family.
    const css = postcss.parse(readFileSync(join(process.cwd(), "src/components/takeoff/item-table/takeoff-item-table.css"), "utf8"));
    const queries: { width: number; selectors: string[] }[] = [];
    css.walkAtRules("container", (rule) => {
      const width = /max-width: ([\d.]+)rem/.exec(rule.params)?.[1];
      const selectors: string[] = [];
      rule.walkRules((inner) => { selectors.push(inner.selector); });
      if (width) queries.push({ width: Number(width), selectors });
    });
    const widthOf = (selector: string) => queries.find(({ selectors }) => selectors.includes(selector))?.width;
    const scoped = (part: string) => `.takeoff-item-table[data-fold-profile="${profile}"] ${part}`;
    expect(widthOf(scoped('[data-fold="1"]'))).toBeGreaterThan(widthOf(scoped('[data-fold="2"]')) ?? Infinity);
    // What the family said of a missing unit shows on the label as the family folds, and a blocking reason under the
    // label as the reasons fold; the reasons stay whole in the line's detail (the test above).
    expect(widthOf(scoped('[data-unfold="2"]'))).toBe(widthOf(scoped('[data-fold="2"]')));
    expect(widthOf(scoped('[data-unfold="1"]'))).toBe(widthOf(scoped('[data-fold="1"]')));
    for (const each of ["review", "review-dpgf", "read", "read-dpgf"]) {
      const of = (part: string) => widthOf(`.takeoff-item-table[data-fold-profile="${each}"] ${part}`);
      expect(of('[data-unfold="1"]')).toBe(of('[data-fold="1"]'));
    }
  });

  // TI-775: the plan measures, the DPGF compares after. The gap is the reading minus the DPGF, the same before and after the
  // member's decision; an unreadable reading stays « À vérifier » whatever the DPGF holds.
  it("sets the plan's measure, its page, the DPGF's quantity and the gap side by side, and keeps the gap after the decision", async () => {
    const measured = (accepted: boolean) => fixtureAnswer("measured", 20, { quantity: { quantity: 20, unit: "m" },
      observations: [{ observationId: "pvc", role: "contribution", quantity: 20, unit: "m", page: 2, evidence: "tracé fictif",
        confidence: 0.95, method: "vector_reading", takeoffItemId: null,
        // Decided, the member corrected the row to 12 m before accepting it: what is retained, never the reading.
        row: { quantity: accepted ? 12 : 20, unit: "m", isVerified: accepted, isExcluded: false } }] });
    const items = [
      fixturePoste(10, "Canalisation PVC DN 40", { origin: "dpgf", expectedUnit: "m", referenceQuantity: 10, dpgfReference: "C6.1" }),
      fixturePoste(11, "Robinet de puisage", { origin: "dpgf", referenceQuantity: 4 }),
      fixturePoste(12, "Regard de visite", { origin: "dpgf" }),
      fixturePoste(13, "Siphon de sol", { origin: "manual" }),
    ];
    const accepted = { kind: "accepted" as const, revision: 1, actorId: "22222222-2222-4222-8222-222222222222", at: "2026-12-04T08:00:00.000Z" };
    const read = (decided: boolean) => fixtureItemTable({ items, listOrigin: "dpgf", readings: [
      fixtureReading(10, RDC, measured(decided), decided ? accepted : null),
      fixtureReading(11, RDC, fixtureAnswer("uncertain", null, { reasonCode: "QUALIFIER_UNREADABLE", reasonText: "Page illisible.",
        unreadablePages: [1] })),
      fixtureReading(11, R1, fixtureAnswer("not_found", null)),
      fixtureReading(12, RDC, fixtureAnswer("not_found", null)), fixtureReading(13, RDC, fixtureAnswer("not_found", null)),
    ] });
    client.fetchItemTable.mockResolvedValue(read(false));
    renderTable();
    const sheet = await screen.findByRole("table", { name: "Postes du métré" });
    const headers = within(sheet).getAllByRole("columnheader").map((header) => header.textContent?.trim());
    const cell = (label: string, header: string) => row(label).querySelectorAll("th, td")[headers.indexOf(header)] as HTMLElement;
    await waitFor(() => expect(cell("Canalisation", "Mesuré sur plan")).toHaveTextContent(/^20 mVoir page 2$/));
    expect(within(cell("Canalisation", "Mesuré sur plan")).getByRole("link", { name: "Voir page 2 : « Canalisation PVC DN 40 »" }).getAttribute("href"))
      .toMatch(/[?&]feuille=2(&|$)/);
    expect(cell("Canalisation", "Prévu à la DPGF")).toHaveTextContent(/^C6\.1 - 10 m$/);
    expect(cell("Canalisation", "Écart")).toHaveTextContent(/^10 m de plus, soit \+100 %Examiner l'écart$/);
    expect(within(cell("Canalisation", "Écart")).getByRole("link", { name: "Examiner l'écart de « Canalisation PVC DN 40 »" }).getAttribute("href"))
      .toContain(`poste=${fixtureItemId(10)}`);
    expect(cell("Canalisation", "Quantité retenue")).toHaveTextContent(/^-$/);
    expect(cell("Robinet", "Mesuré sur plan")).toHaveTextContent(/^À vérifier$/);
    expect(cell("Robinet", "Prévu à la DPGF")).toHaveTextContent(/^4 u$/);
    expect(cell("Robinet", "Écart")).toHaveTextContent(/^-$/);
    expect(cell("Regard", "Prévu à la DPGF")).toHaveTextContent(/^Quantité DPGF non renseignée$/);
    expect(cell("Siphon", "Prévu à la DPGF")).toHaveTextContent(/^Poste absent de la DPGF$/);

    // Corrected to 12 m and accepted: 12 m is retained; the plan's measure and the gap stay as they were.
    client.fetchItemTable.mockResolvedValue(read(true));
    cleanup();
    renderTable();
    await waitFor(() => expect(cell("Canalisation", "Quantité retenue")).toHaveTextContent(/^12 m$/));
    expect(cell("Canalisation", "Mesuré sur plan")).toHaveTextContent(/^20 mVoir page 2$/);
    expect(cell("Canalisation", "Écart")).toHaveTextContent(/^10 m de plus, soit \+100 %Examiner l'écart$/);
  });

  // Two gaps, two names: the reading's gap in « Écart », neutral; the gap of the quantity an acceptance would retain in the
  // reasons, in orange with its figure. Either one offers « Examiner l’écart ».
  it("says the reading's gap and the gap of the quantity to retain apart, each with its own figure", async () => {
    const pipe = (observed: number, corrected: number) => fixtureAnswer("measured", observed, { quantity: { quantity: observed, unit: "m" },
      observations: [{ observationId: `pipe-${observed}`, role: "contribution", quantity: observed, unit: "m", page: 1, evidence: "tracé fictif",
        confidence: 0.95, method: "vector_reading", takeoffItemId: null,
        row: { quantity: corrected, unit: "m", isVerified: false, isExcluded: false } }] });
    client.fetchItemTable.mockResolvedValue(fixtureItemTable({ listOrigin: "dpgf", items: [
      fixturePoste(20, "Conduite corrigée en hausse", { origin: "dpgf", expectedUnit: "m", referenceQuantity: 10 }),
      fixturePoste(21, "Conduite corrigée en baisse", { origin: "dpgf", expectedUnit: "m", referenceQuantity: 10 }),
    ], readings: [fixtureReading(20, RDC, pipe(10, 20)), fixtureReading(21, RDC, pipe(20, 10))] }));
    renderTable();
    const sheet = await screen.findByRole("table", { name: "Postes du métré" });
    const headers = within(sheet).getAllByRole("columnheader").map((header) => header.textContent?.trim());
    const cell = (label: string, header: string) => row(label).querySelectorAll("th, td")[headers.indexOf(header)] as HTMLElement;
    const retainedGap = /Quantité à retenir : écart à la DPGF à vérifier/;
    // Read 10 m, corrected to 20 m: no gap on the reading, but the quantity to retain is 10 m over the DPGF.
    await waitFor(() => expect(cell("en hausse", "Écart")).toHaveTextContent(/^Aucun écartExaminer l'écart$/));
    expect(cellUnder("en hausse", "Motifs")).toHaveTextContent("Quantité à retenir : écart à la DPGF à vérifier (10 m de plus, soit +100 %)");
    expect(within(row("en hausse")).getByRole("rowheader")).toHaveTextContent("Quantité à retenir : écart à la DPGF à vérifier (10 m de plus, soit +100 %)");
    // Read 20 m, corrected to 10 m: the reading is 10 m over the DPGF, said neutrally; nothing to retain is out of line.
    expect(cell("en baisse", "Écart")).toHaveTextContent(/^10 m de plus, soit \+100 %Examiner l'écart$/);
    expect(row("en baisse")).not.toHaveTextContent(retainedGap);
  });

  it("says no figure of the quantity to retain between two units the referential codes otherwise", async () => {
    const metres = fixtureAnswer("measured", 30, { quantity: { quantity: 30, unit: "m" },
      observations: [{ observationId: "chape-30", role: "contribution", quantity: 30, unit: "m", page: 1, evidence: "tracé fictif",
        confidence: 0.95, method: "vector_reading", takeoffItemId: null, row: { quantity: 30, unit: "m", isVerified: false, isExcluded: false } }] });
    client.fetchItemTable.mockResolvedValue(fixtureItemTable({ listOrigin: "dpgf", items: [
      fixturePoste(40, "Regards de visite", { origin: "dpgf", expectedUnit: "ens", referenceQuantity: 1 }),
      fixturePoste(41, "Chape de ravoirage", { origin: "dpgf", expectedUnit: "m2", referenceQuantity: 10 }),
    ], readings: [fixtureReading(40, RDC, fixtureAnswer("measured", 12)), fixtureReading(41, RDC, metres)] }));
    renderTable();
    const sheet = await screen.findByRole("table", { name: "Postes du métré" });
    const headers = within(sheet).getAllByRole("columnheader").map((header) => header.textContent?.trim());
    const cell = (label: string, header: string) => row(label).querySelectorAll("th, td")[headers.indexOf(header)] as HTMLElement;
    // 12 u against 1 ens, 30 m against 10 m2: the guard still holds the line, and the screen says no figure between them.
    for (const label of ["Regards", "Chape"]) {
      await waitFor(() => expect(cell(label, "Écart")).toHaveTextContent(/^-Examiner l'écart$/));
      expect(cellUnder(label, "Motifs")).toHaveTextContent(/^Quantité à retenir : écart à la DPGF à vérifier$/);
      expect(row(label)).not.toHaveTextContent(/\+11 ens|\+20 m2|%/);
    }
  });

  it("opens no page of a verified count whose answer is set aside, and the kept answer's page instead", async () => {
    const setAside = { kind: "set_aside" as const, revision: 1, reason: "duplicate" as const, note: null,
      actorId: "22222222-2222-4222-8222-222222222222", at: "2026-12-04T08:00:00Z" };
    const counted = { ...fixtureReading(50, RDC, fixtureAnswer("measured", 3), setAside),
      verifiedMarks: { revision: 1, verified: true, counted: true, quantity: 3, unit: "u", pages: [4] } };
    const kept = fixtureReading(50, R1, fixtureAnswer("measured", 2, { observations: [{ observationId: "kept-6", role: "contribution",
      quantity: 2, unit: "u", page: 6, evidence: "symboles relevés", confidence: 0.9, method: "symbol_count", takeoffItemId: null,
      row: { quantity: 2, unit: "u", isVerified: false, isExcluded: false } }] }));
    client.fetchItemTable.mockResolvedValue(fixtureItemTable({ items: [fixturePoste(50, "Bouches d'extraction")], readings: [counted, kept] }));
    renderTable();
    await waitFor(() => expect(within(row("Bouches")).getByRole("link", { name: /^Voir page 6/ })).toBeInTheDocument());
    expect(within(row("Bouches")).queryByRole("link", { name: /^Voir page 4/ })).not.toBeInTheDocument();
  });

  it("keeps an uncertain reading « À vérifier » when a quantity is entered for the estimate", async () => {
    const entry = { itemId: fixtureItemId(30), scope: "affaire" as const, planKey: null, revision: 1, quantity: 18, unit: "u",
      category: "site_survey" as const, note: null, included: true, actorId: "22222222-2222-4222-8222-222222222222",
      at: "2026-12-04T08:00:00Z", previous: null };
    client.fetchItemTable.mockResolvedValue(fixtureItemTable({ listOrigin: "dpgf", entries: [entry],
      items: [fixturePoste(30, "Robinet de puisage", { origin: "dpgf", referenceQuantity: 4 })],
      // Measured on one plan, uncertain on the other: the measure read is never shown as the item's.
      readings: [fixtureReading(30, RDC, fixtureAnswer("measured", 6)),
        fixtureReading(30, R1, fixtureAnswer("uncertain", null, { reasonCode: "QUALIFIER_UNREADABLE", reasonText: "Page illisible." }))] }));
    renderTable();
    const sheet = await screen.findByRole("table", { name: "Postes du métré" });
    const headers = within(sheet).getAllByRole("columnheader").map((header) => header.textContent?.trim());
    const cell = (header: string) => row("Robinet").querySelectorAll("th, td")[headers.indexOf(header)] as HTMLElement;
    await waitFor(() => expect(cell("Quantité retenue")).toHaveTextContent(/^18 u saisi$/));
    expect(cell("Mesuré sur plan")).toHaveTextContent(/^À vérifier$/);
    // No gap on a reading to verify; the quantity entered, 18 u against 4 u, is the one to examine.
    expect(cell("Écart")).toHaveTextContent(/^-Examiner l'écart$/);
    expect(cellUnder("Robinet", "Motifs")).toHaveTextContent("Quantité à retenir : écart à la DPGF à vérifier (14 u de plus, soit +350 %)");
  });

  it("says the retained quantity holds the poste's vertical part, and not when a whole-affaire entry replaces it", async () => {
    // Invented: 12 slabs crossed by the rubric's lines, added to a poste counted in units that no plan shows.
    const part = { id: "77777777-7777-4777-8777-777777777777", revision: 1, active: true, measure: "slabs" as const, quantity: 12,
      unit: "u", scope: { kind: "all" as const }, lines: [{ nature: "EU", materialKey: "pvc", diameterKey: "100", material: "PVC",
        diameter: "Ø100" }], verticals: 3, leftOut: 0, registerRevision: 4, stackRevision: 2, listRevision: 3,
      setBy: "22222222-2222-4222-8222-222222222222", setAt: "2026-12-09T08:00:00Z" };
    const items = [fixturePoste(60, "Fourreaux de traversée"), fixturePoste(61, "Calfeutrements coupe-feu"), fixturePoste(62, "Manchons")];
    const whole = { itemId: fixtureItemId(61), scope: "affaire" as const, planKey: null, revision: 1, quantity: 20, unit: "u",
      category: "site_survey" as const, note: null, included: true, actorId: "22222222-2222-4222-8222-222222222222",
      at: "2026-12-09T08:30:00Z", previous: null };
    client.fetchItemTable.mockResolvedValue(fixtureItemTable({ items, entries: [whole],
      readings: [fixtureReading(61, RDC, fixtureAnswer("not_found", null))],
      verticalParts: { [fixtureItemId(60)]: part, [fixtureItemId(61)]: { ...part, id: "77777777-7777-4777-8777-777777777778" },
        [fixtureItemId(62)]: { ...part, id: "77777777-7777-4777-8777-777777777779", leftOut: 2 } } }));
    renderTable();
    const sheet = await screen.findByRole("table", { name: "Postes du métré" });
    const headers = within(sheet).getAllByRole("columnheader").map((header) => header.textContent?.trim());
    const cell = (label: string) => row(label).querySelectorAll("th, td")[headers.indexOf("Quantité retenue")] as HTMLElement;
    // The column keeps its name; the part is said not yet at the estimate, and a part leaving tronçons out is partial.
    await waitFor(() => expect(cell("Fourreaux")).toHaveTextContent(/Pas encore au devis12 u dont liaisons verticales$/));
    expect(cell("Manchons")).toHaveTextContent(/Pas encore au devis12 u partiel dont liaisons verticales$/);
    expect(cell("Calfeutrements")).toHaveTextContent(/20 u saisi$/);
    expect(cell("Calfeutrements")).not.toHaveTextContent("dont liaisons verticales");
  });

  it("warns, before a total typed for the whole affaire is recorded, that it replaces the poste's vertical part", async () => {
    // Invented: 12 slabs counted from the rubric; the estimator types 40 u meaning the plans' share and picks the whole affaire.
    const part = { id: "77777777-7777-4777-8777-777777777771", revision: 1, active: true, measure: "slabs" as const, quantity: 12,
      unit: "u", scope: { kind: "all" as const }, lines: [{ nature: "EU", materialKey: "pvc", diameterKey: "100", material: "PVC",
        diameter: "Ø100" }], verticals: 3, leftOut: 0, registerRevision: 4, stackRevision: 2, listRevision: 3,
      setBy: "22222222-2222-4222-8222-222222222222", setAt: "2026-12-09T08:00:00Z" };
    client.fetchItemTable.mockResolvedValue(fixtureItemTable({ items: [fixturePoste(60, "Fourreaux de traversée")],
      readings: [fixtureReading(60, RDC, fixtureAnswer("not_found", null))], verticalParts: { [fixtureItemId(60)]: part } }));
    renderTable();
    fireEvent.change(await screen.findByRole("textbox", { name: "Quantité saisie pour « Fourreaux de traversée »" }), { target: { value: "40" } });
    fireEvent.click(screen.getByRole("button", { name: /Enregistrer les saisies/ }));
    const dialog = await screen.findByRole("dialog");
    const warning = "Ce total remplace aussi la part des liaisons verticales (12 u) : elle ne sera plus comptée.";
    fireEvent.change(within(dialog).getByLabelText("Portée de la saisie"), { target: { value: RDC } });
    expect(dialog).not.toHaveTextContent(warning);
    fireEvent.change(within(dialog).getByLabelText("Portée de la saisie"), { target: { value: "affaire" } });
    expect(dialog).toHaveTextContent(warning);
  });

  it("says once that a list made from no DPGF has no quantity to compare, and never calls its item absent from the DPGF", async () => {
    client.fetchItemTable.mockResolvedValue(fixtureItemTable({ items: [fixturePoste(13, "Siphon de sol", { origin: "manual" })],
      listOrigin: "template", readings: [fixtureReading(13, RDC, fixtureAnswer("not_found", null))] }));
    renderTable();
    // Said once, under the table's title, with the list's revision.
    const origin = await screen.findByTestId("poste-origine");
    expect(origin).toHaveTextContent(/^Cette liste ne vient pas d'une DPGF : aucune quantité prévue à comparer\. Révision \d+$/);
    expect(screen.getAllByText(/ne vient pas d'une DPGF/)).toHaveLength(1);
    await screen.findByRole("row", { name: /Siphon de sol/ });
    expect(screen.queryByText("Poste absent de la DPGF")).not.toBeInTheDocument();
  });

  it("still says a list comes from no DPGF when one of its items carries a DPGF quantity", async () => {
    client.fetchItemTable.mockResolvedValue(fixtureItemTable({ listOrigin: "template", items: [
      fixturePoste(13, "Siphon de sol", { origin: "manual" }),
      fixturePoste(14, "Siphon de cour", { origin: "dpgf", referenceQuantity: 2 }),
    ], readings: [fixtureReading(13, RDC, fixtureAnswer("not_found", null)), fixtureReading(14, RDC, fixtureAnswer("measured", 2))] }));
    const view = renderTable();
    await screen.findByRole("row", { name: /Siphon de cour/ });
    expect(await screen.findByTestId("poste-origine"))
      .toHaveTextContent("Cette liste ne vient pas d'une DPGF : seuls les postes qui portent une quantité prévue sont comparés.");
    view.unmount();
    // The list decides, not the page: on a page of lines without one, the sentence and the comparison stay.
    client.fetchItemTable.mockResolvedValue({ ...fixtureItemTable({ listOrigin: "template", items: [
      fixturePoste(13, "Siphon de sol", { origin: "manual" })], readings: [fixtureReading(13, RDC, fixtureAnswer("not_found", null))] }),
    hasDpgfReference: true });
    renderTable();
    await screen.findByRole("row", { name: /Siphon de sol/ });
    expect(await screen.findByTestId("poste-origine"))
      .toHaveTextContent("Cette liste ne vient pas d'une DPGF : seuls les postes qui portent une quantité prévue sont comparés.");
    expect(within(screen.getByRole("table", { name: "Postes du métré" })).getByRole("columnheader", { name: /^Prévu à la DPGF/ }))
      .toBeInTheDocument();
  });

  // TI-749: an observation's confidence reads as a level, never as a share. Ways it fails: « confiance 90 % ».
  it("shows the confidence of each observation in the detail as a level", async () => {
    const observation = { quantity: 18, unit: "ml", page: 1, evidence: "tracé fictif", method: "vector", role: "contribution" as const,
      takeoffItemId: null, row: { quantity: 18, unit: "ml", isVerified: false, isExcluded: false } };
    client.fetchItemTable.mockResolvedValue(fixtureItemTable({
      items: [...ITEMS, fixturePoste(7, "Évacuation EU", { expectedUnit: "ml" })],
      readings: [...SCENARIO, fixtureReading(7, RDC, fixtureAnswer("measured", 36, { observations: [
        { ...observation, observationId: "eu-1", confidence: 0.9 }, { ...observation, observationId: "eu-2", page: 2, confidence: 0.3 }],
        quantity: { quantity: 36, unit: "ml" } }))],
    }));
    renderTable();
    await screen.findByRole("row", { name: /Évacuation EU/ });
    fireEvent.click(screen.getByRole("button", { name: "Détail du poste « Évacuation EU »" }));
    const observations = (await screen.findAllByText(/source : tracé fictif/)).map((entry) => entry.textContent);
    expect(observations).toHaveLength(2);
    expect(observations[0]).toMatch(/ - confiance élevée$/);
    expect(observations[1]).toMatch(/ - confiance faible$/);
    expect(observations.join(" ")).not.toMatch(/%/);
  });

  it("asks for a new measure of one item: payer, setting, plans and items shown, then an explicit confirmation", async () => {
    client.previewItemRemeasure.mockResolvedValue(fixtureRemeasurePreview({ items: [{ itemId: fixtureItemId(5), label: "Receveur de douche" }] }));
    client.sendItemRemeasure.mockResolvedValue({ outcome: "admitted", requestId: "55555555-5555-4555-8555-555555555555" });
    renderTable();
    await screen.findByRole("row", { name: /Receveur de douche/ });
    tick("Receveur de douche");
    fireEvent.click(screen.getByRole("button", { name: "Demander une nouvelle mesure (1)" }));
    const preview = await screen.findByTestId("poste-remeasure-preview");
    // What the member saw goes with it: the list revision shown and the line's readings, frozen when it was ticked.
    const shownLine = table().page.lines.find(({ itemId }) => itemId === fixtureItemId(5))!;
    const seen = { list_revision_id: table().list!.revisionId, targets: [shownLine.targets] };
    expect(client.previewItemRemeasure).toHaveBeenCalledWith(FIXTURE_ITEM_PROJECT, { kind: "affaire" }, [fixtureItemId(5)], seen);
    expect(preview).toHaveTextContent("Forfait utilisé : celui de Léa Martin");
    // The profile's setting, used as it is: no effort is offered for this request alone (the Mac would refuse another).
    expect(preview).toHaveTextContent("Réglage de Mon profil : modele-a - effort moyen.");
    expect(within(preview).queryByRole("combobox")).not.toBeInTheDocument();
    expect(preview).toHaveTextContent("Plan RDC");
    expect(preview).toHaveTextContent("1 poste mesuré");
    // What its admission reads and reserves on the member's subscription, sized on the items asked.
    expect(screen.getByTestId("poste-remeasure-reading")).toHaveTextContent(
      "1 poste lu sur 2 plans, en 2 appels payants. Budget réservé sur votre forfait : 66 000 jetons au plus (2 appels payants).");
    const reads = client.fetchItemTable.mock.calls.length;
    const wakes = vi.fn();
    window.addEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, wakes);
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la demande sur mon forfait" }));
    await waitFor(() => expect(client.sendItemRemeasure).toHaveBeenCalledTimes(1));
    // The new request reads the plans: the affaire's takeoff check follows it at once.
    await waitFor(() => expect(wakes).toHaveBeenCalledTimes(1));
    window.removeEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, wakes);
    expect(client.sendItemRemeasure.mock.calls[0][1]).toMatchObject({ item_ids: [fixtureItemId(5)], plan_keys: [RDC, R1],
      setting: null, preview_digest: "a".repeat(64), seen });
    expect(await screen.findByTestId("poste-notice")).toHaveTextContent("Nouvelle mesure demandée");
    // The table is read again at once: the items asked now read « En lecture » on their plans.
    await waitFor(() => expect(client.fetchItemTable.mock.calls.length).toBeGreaterThan(reads));
  });

  it("ties a one-request model and effort to the key remeasure preview and confirmation", async () => {
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("personal_api_key", 541));
    client.previewItemRemeasure.mockResolvedValue(fixtureRemeasurePreview({ items: [{ itemId: fixtureItemId(5), label: "Receveur de douche" }],
      payment: { source: "personal_api_key", maxCostCents: 541 } }));
    client.sendItemRemeasure.mockResolvedValue({ outcome: "admitted", requestId: "55555555-5555-4555-8555-555555555555" });
    renderTable();
    await screen.findByRole("row", { name: /Receveur de douche/ });
    tick("Receveur de douche");
    fireEvent.click(screen.getByRole("button", { name: "Demander une nouvelle mesure (1)" }));
    expect(await screen.findByLabelText("Source IA")).toHaveValue("personal_api_key");
    expect(screen.getByText(/Plafond pour cette demande.*5,00 € \(5,41 \$ US\)/)).toBeVisible();
    // With the key the request's bound is its dollar ceiling: no token budget is announced.
    const reading = await screen.findByTestId("poste-remeasure-reading");
    expect(reading).toHaveTextContent("1 poste lu sur 2 plans, en 2 appels payants. Plafond de cette demande : 5,00 € (5,41 $ US) (2 appels payants).");
    expect(reading).not.toHaveTextContent(/jeton|Budget réservé/);
    fireEvent.change(screen.getByLabelText("Modèle"), { target: { value: "gpt-6.2-sol" } });
    fireEvent.change(screen.getByLabelText("Effort de raisonnement"), { target: { value: "high" } });
    const choice = { source: "personal_api_key", expectedConnectionId: FIXTURE_KEY_CONNECTION, expectedMaxCostCents: 541, model: "gpt-6.2-sol", effort: "high" };
    const confirm = screen.getByRole("button", { name: "Confirmer la demande avec ma clé API" });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(client.sendItemRemeasure).toHaveBeenCalledWith(FIXTURE_ITEM_PROJECT, expect.objectContaining({ payment_choice: choice,
      setting: null, preview_digest: "a".repeat(64) })));
    expect(client.previewItemRemeasure.mock.lastCall?.[6]).toEqual(choice);
  });

  it("says why the reading of the selection is refused before anything is paid, and offers no confirmation", async () => {
    client.previewItemRemeasure.mockResolvedValue(fixtureRemeasurePreview({ reading: { state: "refused",
      reason: "Ces plans ne peuvent pas être lus seuls avec la préparation confirmée : revoyez les options du métré." } }));
    renderTable();
    await screen.findByRole("row", { name: /Baignoire/ });
    tick("Baignoire");
    fireEvent.click(screen.getByRole("button", { name: "Demander une nouvelle mesure (1)" }));
    // The page behind the dialog keeps its own alerts: the refusal is read in the dialog.
    expect(await within(await screen.findByRole("dialog")).findByRole("alert")).toHaveTextContent("revoyez les options du métré");
    expect(screen.queryByTestId("poste-remeasure-reading")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirmer la demande sur mon forfait" })).toBeDisabled();
  });

  it("names the items a confirmation found read again since the preview, and applies nothing", async () => {
    client.previewItemRemeasure.mockResolvedValue(fixtureRemeasurePreview());
    client.sendItemRemeasure.mockRejectedValue(new TakeoffApiError("Des postes de la sélection ont changé depuis son affichage.", 409,
      { stale: [{ itemId: fixtureItemId(3), label: "Baignoire" }] }, "TAKEOFF_ITEM_REVIEW_STALE"));
    renderTable();
    await screen.findByRole("row", { name: /Baignoire/ });
    tick("Baignoire");
    fireEvent.click(screen.getByRole("button", { name: "Demander une nouvelle mesure (1)" }));
    await screen.findByTestId("poste-remeasure-preview");
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la demande sur mon forfait" }));
    expect(await screen.findByTestId("poste-notice")).toHaveTextContent("Rien n'a été appliqué : Baignoire a changé depuis la sélection.");
  });

  it("shows the previous count in an expanded plan row without offering to accept it during a new reading", async () => {
    searchParams.set("postePlan", RDC);
    const reading = { ...fixtureReading(1, RDC, fixtureAnswer("measured", 2)), unit: "running" as const,
      reading: "in_flight" as const, attempt: { unit: "running" as const, reason: null },
      verifiedMarks: { revision: 1, verified: true, counted: true, quantity: 1, unit: "u", pages: [2] } };
    client.fetchItemTable.mockResolvedValue(table({ scope: { kind: "plan", planKey: RDC }, readings: [reading] }));
    renderTable();
    fireEvent.click(await screen.findByRole("button", { name: "Détail du poste « WC »" }));
    const detail = await screen.findByTestId(`poste-detail-${fixtureItemId(1)}`);
    expect(detail).toHaveTextContent("Nouvelle mesure en cours");
    expect(detail).toHaveTextContent("Comptage vérifié");
    expect(within(detail).queryByRole("group", { name: "Quantité retenue pour ce poste sur ce plan" })).not.toBeInTheDocument();
  });

  it("shows in the detail the earlier reading kept, and that its new measure did not end, with its reason", async () => {
    client.fetchItemTable.mockResolvedValue(table({ readings: SCENARIO.map((reading) => reading.itemId === fixtureItemId(3)
      && reading.planKey === RDC ? { ...reading, unit: "failed" as const,
        attempt: { unit: "failed" as const, reason: "Le service d'analyse n'a pas pu terminer le métré." } } : reading) }));
    renderTable();
    await screen.findByRole("row", { name: /Baignoire/ });
    fireEvent.click(screen.getByRole("button", { name: "Détail du poste « Baignoire »" }));
    const detail = await screen.findByTestId(`poste-detail-${fixtureItemId(3)}`);
    expect(within(detail).getByTestId(`poste-reading-attempt-${RDC}`)).toHaveTextContent(
      "La nouvelle mesure de ce plan n'a pas abouti : Le service d'analyse n'a pas pu terminer le métré. La lecture précédente ci-dessous reste celle retenue.");
    expect(detail).toHaveTextContent("Plan RDC - A · RDC - Non trouvé");
    expect(within(detail).queryByTestId(`poste-reading-attempt-${R1}`)).not.toBeInTheDocument();
  });

  it("keeps the selection ready, without a confirmation, while another analysis of the affaire runs", async () => {
    client.previewItemRemeasure.mockResolvedValue(fixtureRemeasurePreview({ running: true }));
    renderTable();
    await screen.findByRole("row", { name: /Baignoire/ });
    tick("Baignoire");
    fireEvent.click(screen.getByRole("button", { name: "Demander une nouvelle mesure (1)" }));
    expect(await screen.findByTestId("poste-remeasure-preview")).toHaveTextContent("Une analyse est en cours : confirmez quand elle sera terminée.");
    expect(screen.getByRole("button", { name: "Confirmer la demande sur mon forfait" })).toBeDisabled();
  });

  it("opens on the item an address focuses, and writes its filters to the address", async () => {
    searchParams = new URLSearchParams(`posteFocus=${fixtureItemId(1)}`);
    renderTable();
    expect(await screen.findByRole("row", { name: /WC/ })).toHaveAttribute("aria-current", "true");
    expect(client.fetchItemTable.mock.calls[0][1]).toMatchObject({ focusItemId: fixtureItemId(1) });
    fireEvent.change(screen.getByRole("combobox", { name: "État" }), { target: { value: "not_found" } });
    expect(replace).toHaveBeenCalledWith(expect.stringContaining("posteState=not_found"), { scroll: false });
  });

  it("opens an item's detail on its plan from its line, and gives the keyboard back to that line when the detail closes", async () => {
    searchParams = new URLSearchParams("posteState=measured&tab=jobs");
    renderTable();
    const link = await screen.findByRole("link", { name: "Détail de « Lavabo » sur le plan" });
    const lavabo = table().page.lines.find(({ label }) => label === "Lavabo")!;
    const jobId = lavabo.readings.find(({ planKey }) => planKey === RDC)!.answer!.jobId;
    expect(link).toHaveAttribute("href",
      `/dashboard/affaires/${FIXTURE_ITEM_PROJECT}/takeoff?posteState=measured&tab=jobs&poste=${fixtureItemId(0)}&plan=${RDC}&lecture=${jobId}`);
    expect(link).not.toHaveFocus();
    cleanup();
    // Back from the detail, the table opens on the item it showed last, its designation holding the keyboard.
    searchParams = new URLSearchParams(`posteState=measured&tab=jobs&posteFocus=${fixtureItemId(1)}`);
    renderTable();
    const back = await screen.findByRole("link", { name: "Détail de « WC » sur le plan" });
    await waitFor(() => expect(back).toHaveFocus());
  });

  it("says the list is not recorded yet instead of an empty table", async () => {
    client.fetchItemTable.mockResolvedValue(fixtureItemTable({ items: [], listed: false }) satisfies ItemTableResponse);
    renderTable();
    expect(await screen.findByText(/Acceptez la liste des postes/)).toBeInTheDocument();
    await act(async () => undefined);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});

it("targets the second contribution when only it needs a justification", async () => {
  const answer = fixtureAnswer("measured", 3, { anomalies: ["rule_failed"] });
  const second = fixtureItemId(8);
  answer.observations.push({ ...answer.observations[0], observationId: "second", takeoffItemId: second });
  client.fetchMeasureReview.mockResolvedValue({ answer_id: answer.answerId, rows: [
    { id: answer.observations[0].takeoffItemId, needs_justification: false }, { id: second, needs_justification: true },
  ] });
  client.fetchItemTable.mockResolvedValue(table({ readings: [fixtureReading(0, RDC, answer)] }));
  renderTable();
  fireEvent.click(await screen.findByRole("button", { name: "Détail du poste « Lavabo »" }));
  const link = await screen.findByRole("link", { name: "Voir la preuve et corriger dans la revue ciblée" });
  await waitFor(() => expect(link).toHaveAttribute("href", expect.stringContaining(`contribution=${second}`)));
  expect(new URL(link.getAttribute("href")!, "http://localhost").searchParams.get("line")).toBe(second);
});

it("retries an uncertain entry with exactly the frozen command, including its intention", async () => {
  client.sendItemReviewCommand.mockRejectedValueOnce(new TypeError("response lost"))
    .mockResolvedValue({ outcome: "applied", applied: [], skipped: [] });
  renderTable();
  fireEvent.change(await screen.findByRole("textbox", { name: "Quantité saisie pour « Baignoire »" }), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Enregistrer les saisies (1)" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Portée de la saisie"), { target: { value: "affaire" } });
  fireEvent.change(dialog.getByLabelText("Source de la quantité"), { target: { value: "site_survey" } });
  fireEvent.click(dialog.getByRole("button", { name: "Enregistrer" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Réessayer la même saisie" }));
  await waitFor(() => expect(client.sendItemReviewCommand).toHaveBeenCalledTimes(2));
  expect(client.sendItemReviewCommand.mock.calls[1]).toEqual(client.sendItemReviewCommand.mock.calls[0]);
});

it("shows a whole-affaire entry and its priority per poste before confirming the destination revision", async () => {
  const source = { itemId: fixtureItemId(3), scope: "affaire" as const, planKey: null, revision: 4, quantity: 2.0004, unit: "u",
    category: "site_survey" as const, note: "Relevé initial", included: true, actorId: "22222222-2222-4222-8222-222222222222",
    at: "2026-11-22T08:00:00Z", previous: null };
  const data = table({ entries: [source] });
  client.fetchItemTable.mockResolvedValue(data);
  const line = data.page.lines.find(l => l.itemId === source.itemId)!;
  client.fetchFrozenItemSelection.mockResolvedValue({ missing: [], items: [{ itemId: line.itemId, target: line.targets,
    eligible: ["enter_quantity"], wholeEntry: { ...source, author: "Léa Martin" },
    entryPlans: line.readings.map(r => ({ key: r.planKey, name: r.planName, answerId: r.answer!.answerId, eligible: true, entry: null })) }] });
  client.sendItemReviewCommand.mockResolvedValue({ outcome: "applied", applied: [], skipped: [] });
  renderTable();
  fireEvent.change(await screen.findByLabelText("Quantité saisie pour « Baignoire »"), { target: { value: "4" } });
  fireEvent.click(screen.getByRole("button", { name: "Enregistrer les saisies (1)" }));
  const dialog = within(await screen.findByRole("dialog"));
  await dialog.findByRole("option", { name: "Plan RDC" });
  fireEvent.change(dialog.getByLabelText("Portée de la saisie"), { target: { value: RDC } });
  expect(await dialog.findByText(/Le total de l'affaire garde la priorité/)).toBeVisible();
  fireEvent.change(dialog.getByLabelText("Portée de la saisie"), { target: { value: "affaire" } });
  expect(screen.getByRole("dialog")).toHaveTextContent("2,0004 u - Relevé chantier - Léa Martin, le 22/11/2026");
  fireEvent.change(dialog.getByLabelText("Source de la quantité"), { target: { value: "site_survey" } });
  fireEvent.keyDown(dialog.getByLabelText("Note (facultative)"), { key: "Enter" });
  expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Remplacer la saisie" }));
  await waitFor(() => expect(client.sendItemReviewCommand).toHaveBeenCalledOnce());
  expect(client.sendItemReviewCommand.mock.calls[0][1].targets).toEqual([line.targets]);
});

it.each(["stale", "lost"])("reports all three typed postes when the middle command is %s", async failure => {
  const plans = [RDC, R1, "plan-bas"];
  const labels = ITEMS.slice(3).map(item => item.label);
  const data = table({ readings: plans.map((key, i) => ({ ...fixtureReading(i + 3, key, fixtureAnswer("not_found", null)), planName: ["RDC", "Étage", "Sous-sol"][i] })) });
  client.fetchItemTable.mockResolvedValue(data);
  const stored = new Map<string, number>();
  let interrupted = false;
  client.sendItemReviewCommand.mockImplementation(async (_project, command) => {
    const value = command.values[0];
    const middle = value.item_id === fixtureItemId(4);
    if (middle && !interrupted) {
      interrupted = true;
      if (failure === "stale") throw new TakeoffApiError("Écran périmé", 409, { stale: [{ itemId: value.item_id, label: labels[1] }] }, "TAKEOFF_ITEM_REVIEW_STALE");
      stored.set(value.item_id, value.quantity);
      throw new TypeError("Response lost after commit");
    }
    stored.set(value.item_id, value.quantity);
    return { outcome: "applied", applied: [{ itemId: value.item_id, label: labels[plans.indexOf(command.scope.planKey)], answers: 1 }], skipped: [] };
  });
  renderTable();
  for (const [index, name] of labels.entries()) {
    fireEvent.change(await screen.findByLabelText(`Quantité saisie pour « ${name} »`), { target: { value: String(index + 2) } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Enregistrer les saisies (3)" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Portée de la saisie"), { target: { value: "individual" } });
  fireEvent.change(dialog.getByLabelText("Ce qui fonde ces quantités"), { target: { value: "site_survey" } });
  fireEvent.click(dialog.getByRole("button", { name: "Enregistrer" }));
  const receipt = await dialog.findByRole("list", { name: "Résultat des saisies" });
  const rows = within(receipt).getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent("Baignoire - 2 u - RDC - Enregistré");
  expect(rows[1]).toHaveTextContent(`Vanne DN32 - 3 u - Étage - ${failure === "lost" ? "État inconnu" : "Refusé - Écran périmé"}`);
  expect(rows[2]).toHaveTextContent("Receveur de douche - 4 u - Sous-sol - Non envoyé");
  expect([...stored.values()]).toEqual(failure === "lost" ? [2, 3] : [2]);
  fireEvent.click(dialog.getByRole("button", { name: failure === "lost" ? "Réessayer la même saisie" : "Envoyer les valeurs non envoyées" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const commands = client.sendItemReviewCommand.mock.calls.map(call => call[1]);
  expect(commands.map(c => c.scope.planKey)).toEqual(failure === "lost" ? [RDC, R1, R1, plans[2]] : plans);
  if (failure === "lost") expect(commands[2]).toEqual(commands[1]);
  expect([...stored.values()]).toEqual(failure === "lost" ? [2, 3, 4] : [2, 4]);
  expect(screen.getByRole("list", { name: "Résultat des saisies" })).toHaveTextContent("Receveur de douche - 4 u - Sous-sol - Enregistré");
  if (failure === "stale") expect(screen.getByLabelText("Quantité saisie pour « Vanne DN32 »")).toHaveValue("3");
});

it("publishes only the masked row while the outcome of its entry is being read", async () => {
  client.sendItemReviewCommand.mockRejectedValueOnce(new TypeError("lost"));
  client.fetchItemLine.mockImplementationOnce(() => new Promise(() => undefined));
  const toolViews = createTakeoffToolViewStore();
  const data = table();
  client.fetchItemTable.mockResolvedValue(data);
  renderTable({}, toolViews);
  fireEvent.change(await screen.findByLabelText("Quantité saisie pour « Baignoire »"), { target: { value: "7" } });
  fireEvent.click(screen.getByRole("button", { name: "Enregistrer les saisies (1)" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Portée de la saisie"), { target: { value: "affaire" } });
  fireEvent.change(dialog.getByLabelText("Source de la quantité"), { target: { value: "site_survey" } });
  fireEvent.click(dialog.getByText("Enregistrer"));
  await dialog.findByText("Réessayer la même saisie");
  fireEvent.click(dialog.getByText("Annuler"));
  expect(row("Baignoire")).toHaveTextContent("État inconnu");
  const published = toolViews.read().table;
  expect(published && "page" in published && published.page.lines.find((entry) => "itemId" in entry && entry.itemId === fixtureItemId(3)))
    .toEqual({ itemId: fixtureItemId(3), label: "Baignoire", etat: "État inconnu - Relecture en cours…" });
});

it("rereads an uncertain draft on another page by id and withholds entry until the read succeeds", async () => {
  client.sendItemReviewCommand.mockRejectedValueOnce(new TypeError("lost"));
  const all = table();
  const hidden = all.page.lines.find(l => l.itemId === fixtureItemId(3))!;
  client.fetchItemLine.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue({ line: hidden, canReview: true });
  const view = renderTable({ signature: "first" });
  fireEvent.change(await screen.findByLabelText("Quantité saisie pour « Baignoire »"), { target: { value: "7" } });
  client.fetchItemTable.mockResolvedValue({ ...all, page: { ...all.page, lines: all.page.lines.filter(l => l !== hidden) } });
  view.rerenderWith({ signature: "second" });
  await waitFor(() => expect(screen.queryByLabelText("Quantité saisie pour « Baignoire »")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Enregistrer les saisies (1)" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Portée de la saisie"), { target: { value: "affaire" } });
  fireEvent.change(dialog.getByLabelText("Source de la quantité"), { target: { value: "site_survey" } });
  fireEvent.click(dialog.getByText("Enregistrer"));
  await dialog.findByText("Réessayer la même saisie");
  fireEvent.click(dialog.getByText("Annuler"));
  const retry = await screen.findByRole("button", { name: "Relire Baignoire" });
  expect(client.fetchItemLine).toHaveBeenCalledWith(FIXTURE_ITEM_PROJECT, hidden.itemId);
  expect(screen.queryByRole("button", { name: "Enregistrer les saisies (1)" })).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByRole("button", { name: "Enregistrer les saisies (1)" })).toBeVisible();
  expect(client.fetchItemLine).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/Après relecture - Aucune saisie/)).toBeVisible();
  client.sendItemReviewCommand.mockResolvedValueOnce({ outcome: "applied", applied: [{ itemId: hidden.itemId, label: hidden.label, answers: 1 }], skipped: [] });
  fireEvent.click(screen.getByText("Reprendre les saisies du lot"));
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Réessayer la même saisie" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(client.sendItemReviewCommand.mock.calls[1]).toEqual(client.sendItemReviewCommand.mock.calls[0]);
  expect(screen.getByRole("list", { name: "Résultat des saisies" })).toHaveTextContent("Baignoire - 7 u - Toute l'affaire - Enregistré");
});

it("explains why the plan with an earlier uncertain answer cannot be selected during a new measure", async () => {
  const data = table({ readings: [fixtureReading(4, R1, fixtureAnswer("not_found", null)),
    { ...fixtureReading(4, RDC, fixtureAnswer("uncertain", null)), reading: "in_flight", unit: "running" }] });
  client.fetchItemTable.mockResolvedValue(data);
  renderTable();
  fireEvent.change(await screen.findByLabelText("Quantité saisie pour « Vanne DN32 »"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Enregistrer les saisies (1)" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.queryByRole("option", { name: "Plan RDC" })).toBeNull();
  expect(dialog.getByText("Plan RDC - Lecture en cours")).toBeVisible();
  expect(dialog.getByRole("option", { name: "Plan R+1" })).toBeVisible();
});

it("shows both colleagues' entries on another plan before replacing either in a batch", async () => {
  searchParams = new URLSearchParams({ postePlan: RDC });
  const data = table({ scope: { kind: "plan", planKey: RDC } });
  client.fetchItemTable.mockResolvedValue(data);
  const candidates = table().page.lines.filter(line => [fixtureItemId(3), fixtureItemId(4)].includes(line.itemId));
  client.fetchFrozenItemSelection.mockResolvedValue({ missing: [], items: candidates.map((line, index) => ({
    itemId: line.itemId, target: { ...line.targets, answers: line.targets.answers.map(a => ({ ...a,
      entryRevision: a.answerId === line.readings.find(r => r.planKey === R1)!.answer!.answerId ? 7 + index : 0 })) },
    eligible: ["enter_quantity"], wholeEntry: null,
    entryPlans: line.readings.map(r => ({ key: r.planKey, name: r.planName, answerId: r.answer!.answerId, eligible: true,
      entry: r.planKey === R1 ? { quantity: 2 + index, unit: "u", category: "site_survey", author: ["Léa", "Paul"][index],
        at: "2026-11-22T08:00:00Z", note: null, revision: 7 + index } : null })),
  })) });
  client.sendItemReviewCommand.mockResolvedValue({ outcome: "applied", applied: [], skipped: [] });
  renderTable();
  for (const name of ["Baignoire", "Vanne DN32"]) {
    fireEvent.change(await screen.findByLabelText(`Quantité saisie pour « ${name} »`), { target: { value: "4" } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Enregistrer les saisies (2)" }));
  const dialog = within(await screen.findByRole("dialog"));
  await dialog.findByRole("option", { name: "Plan R+1" });
  fireEvent.change(dialog.getByLabelText("Portée de la saisie"), { target: { value: R1 } });
  fireEvent.change(dialog.getByLabelText("Ce qui fonde ces quantités"), { target: { value: "site_survey" } });
  for (const [index, author] of ["Léa", "Paul"].entries()) {
    expect(dialog.getAllByRole("listitem")[index]).toHaveTextContent(`${2 + index} u - Relevé chantier - ${author}, le 22/11/2026`);
  }
  fireEvent.keyDown(dialog.getByLabelText("Note (facultative)"), { key: "Enter" });
  expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Remplacer les 2 saisies" }));
  await waitFor(() => expect(client.sendItemReviewCommand).toHaveBeenCalledOnce());
  const command = client.sendItemReviewCommand.mock.calls[0][1];
  expect(command.scope).toEqual({ kind: "plan", planKey: R1 });
  expect(command.targets).toEqual(candidates.map((line, index) => expect.objectContaining({ itemId: line.itemId, entryRevision: 7 + index })));
});

it("keeps the individual plan list when a draft's last eligible destination disappears", async () => {
  const first = renderTable({ signature: "a" });
  for (const name of ["Baignoire", "Vanne DN32"]) {
    fireEvent.change(await screen.findByLabelText(`Quantité saisie pour « ${name} »`), { target: { value: "1" } });
  }
  const changed = table({ readings: SCENARIO.map(r => r.itemId === fixtureItemId(4)
    ? { ...r, sent: true } : r) });
  client.fetchItemTable.mockResolvedValue(changed);
  first.rerenderWith({ signature: "b" });
  await waitFor(() => expect(screen.queryByLabelText("Quantité saisie pour « Vanne DN32 »")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Enregistrer les saisies (2)" }));
  const dialog = within(await screen.findByRole("dialog"));
  const option = dialog.getByRole("option", { name: "Chaque valeur sur son plan" }) as HTMLOptionElement;
  fireEvent.change(dialog.getByLabelText("Portée de la saisie"), { target: { value: option.value } });
  expect(dialog.getByLabelText("Plan pour Baignoire")).toBeEnabled();
  expect(dialog.getByText(/Aucune portée admissible/)).toBeVisible();
  fireEvent.change(dialog.getByLabelText("Ce qui fonde ces quantités"), { target: { value: "site_survey" } });
  fireEvent.change(dialog.getByLabelText("Plan pour Baignoire"), { target: { value: RDC } });
  expect(dialog.getByRole("button", { name: "Enregistrer" })).toBeDisabled();
  fireEvent.change(dialog.getByLabelText("Plan pour Vanne DN32"), { target: { value: "draft" } });
  fireEvent.click(dialog.getByRole("button", { name: "Enregistrer" }));
  await waitFor(() => expect(client.sendItemReviewCommand).toHaveBeenCalledOnce());
  expect(client.sendItemReviewCommand.mock.calls[0][1].values).toEqual([{ item_id: fixtureItemId(3), unit: "u", quantity: 1 }]);
});
