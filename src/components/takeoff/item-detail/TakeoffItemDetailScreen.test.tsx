import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The detail of an item as the affaire's takeoff page shows it, on the table of items' reads and command (lot 5, the
// wiring). Ways it could mislead, written with the screen:
// - a decision written by a second writer, outside the table's confirmation, on another scope or on the whole table;
// - a reader offered a gesture, or a plan already sent offered one;
// - a refused read leaving the item, its plan or its journal shown;
// - a refusal of the command (the item changed meanwhile) leaving the old line shown as if it were current.
// The table's client is replaced by its fixtures (item-table.test-fixtures.ts); pdfjs by a document of nine pages.

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));
getDocument.mockImplementation(() => ({
  promise: Promise.resolve({
    numPages: 9,
    getPage: () => Promise.resolve({
      getViewport: ({ scale }: { scale: number }) => ({ width: 1190.55 * scale, height: 841.89 * scale }),
      render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
    }),
  }),
  destroy: () => Promise.resolve(),
}));

const client = vi.hoisted(() => ({
  fetchUnlistedFinds: vi.fn(async () => ({ finds: [], decisions: [], notices: [], sections: [], canWrite: false, revision: 0, revisionId: null })),
  fetchItemTable: vi.fn(),
  fetchItemLine: vi.fn(),
  fetchItemHistory: vi.fn(),
  fetchFrozenItemSelection: vi.fn(),
  sendItemReviewCommand: vi.fn(),
}));
vi.mock("@/lib/takeoff/item-table-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/takeoff/item-table-client")>(), ...client,
}));

const addFileToDossier = vi.hoisted(() => vi.fn());
vi.mock("@/lib/affaires/intake-upload-client", () => ({ addFileToDossier }));

const replace = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
// The analysis perimeter's server actions: its opening (`openAnalysisPerimeterAction`) and its pages.
const analysisActions = vi.hoisted(() => ({ openAnalysisPerimeterAction: vi.fn(), loadAnalysisReviewPageAction: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-analysis-review", () => analysisActions);
// The send of an analysis's reading reads the request's activity: not this file's subject.
vi.mock("@/components/takeoff/item-detail/AnalysisReviewSendButton", () => ({ AnalysisReviewSendButton: () => null }));
// The address as Next gives it: the page's search parameters follow `history.replaceState` (Next patches it so).
const address = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return { listeners, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); } };
});
// A plain press on a link runs its own `onNavigate` (the trail's way back), as the App Router's link does in the page.
vi.mock("next/link", async () => ({ default: (await import("@/components/navigation/ClientLink.test-utils")).ClientLink }));
vi.mock("next/navigation", async () => {
  const { useMemo, useSyncExternalStore } = await import("react");
  return {
    usePathname: () => "/dashboard/affaires/project/takeoff",
    useRouter: () => ({ replace, push, refresh }),
    useSearchParams: () => {
      const search = useSyncExternalStore(address.subscribe, () => window.location.search);
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});
const replaceState = window.history.replaceState.bind(window.history);
window.history.replaceState = (data: unknown, unused: string, url?: string | URL | null) => {
  replaceState(data, unused, url);
  // As Next's patch: a state carrying its own markers (`__NA`, `_N`) is one of its navigations, not followed here.
  const marked = data !== null && typeof data === "object" && ("__NA" in data || "_N" in data);
  if (!marked) for (const listener of address.listeners) listener();
};
// `history.pushState` and the browser's way back are followed the same way.
const pushState = window.history.pushState.bind(window.history);
window.history.pushState = (data: unknown, unused: string, url?: string | URL | null) => {
  pushState(data, unused, url);
  for (const listener of address.listeners) listener();
};
window.addEventListener("popstate", () => { for (const listener of address.listeners) listener(); });

import { APP_SWR_CONFIG } from "@/app/providers";
import { DECISION_SUCCESS_SHOWN_MS, TakeoffItemDetailScreen } from "@/components/takeoff/item-detail/TakeoffItemDetailScreen";
import { AssistantDockContext } from "@/components/assistant/dock-context";
import type { AnalysisReview } from "@/lib/takeoff/analysis-review";
import { itemTableDetailSource, type ItemDetailQueueRequest } from "@/lib/takeoff/item-detail-client";
import { ITEM_TABLE_PARAM_PREFIX } from "@/lib/takeoff/item-detail-address";
import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import * as itemClient from "@/lib/takeoff/item-table-client";
import type { MeasureReview } from "@/lib/takeoff/measure-review-contracts";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import { entryPlans } from "@/lib/takeoff/item-entry-choice";
import { planTraceValue, sumPlanTraceValues } from "@/lib/takeoff/plan-traces/values";
import type { ItemTableAddress } from "@/lib/takeoff/item-table-query";
import {
  COPY_R1, COPY_RDC, DETAIL_ITEMS, DETAIL_PLANS, DETAIL_PROJECT, DETAIL_READINGS, ITEMS, JOB_EARLIER, JOB_R1, JOB_RDC, PLAN_R1, PLAN_RDC, detailReadings,
  fixtureMeasureReview, planViews,
} from "@/lib/takeoff/item-detail.test-fixtures";
import { fixtureItemTable } from "@/lib/takeoff/item-table.test-fixtures";
import type { ItemEntryView, ItemReadingInput, ItemTablePoste } from "@/lib/takeoff/item-table";
import { createTakeoffToolViewStore, TakeoffToolViewContext, type TakeoffToolViews } from "@/components/takeoff/takeoff-tool-view";
import { createTakeoffReviewController, takeoffReviewWebMcpTools } from "@/components/takeoff/takeoff-review-controller";
import { takeoffReviewWorkflowSchema } from "@/lib/assistant/takeoff-review-contract";

type Scenario = { readings: ItemReadingInput[]; canReview: boolean; entries?: ItemEntryView[]; items?: ItemTablePoste[] };
let scenario: Scenario = { readings: DETAIL_READINGS, canReview: true };
const tableOf = (request: Partial<ItemTableAddress> = {}) => fixtureItemTable({ items: scenario.items ?? DETAIL_ITEMS, readings: scenario.readings,
  entries: scenario.entries, plans: DETAIL_PLANS, canReview: scenario.canReview, limit: 50, scope: request.scope, filter: request.filter,
  offset: request.offset, focusItemId: request.focusItemId ?? null });

const plansAsked: string[] = [];
beforeEach(() => {
  scenario = { readings: DETAIL_READINGS, canReview: true };
  plansAsked.length = 0;
  client.fetchItemTable.mockImplementation(async (_project: string, address: ItemTableAddress) => tableOf(address));
  client.fetchItemLine.mockImplementation(async (projectId: string, itemId: string) => {
    const read = tableOf();
    const line = read.page.lines.find((entry) => entry.itemId === itemId);
    if (!line) throw new TakeoffApiError("Ce poste n’est pas dans la liste de l’affaire.", 404, null, "NOT_FOUND");
    return { projectId, canReview: read.canReview, line, plans: read.plans, names: read.names };
  });
  client.fetchItemHistory.mockImplementation(async (projectId: string, itemId: string) => ({ projectId, itemId, events: [], offset: 0,
    limit: 20, hasMore: false, names: {} }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "https://app.test");
    plansAsked.push(`${url.pathname}${url.search}`);
    if (url.pathname.endsWith("/plan-annotations")) return Response.json({ ok: true,
      data: { viewer: "92111111-1111-4111-8111-111111111111", editable: true, revision: 0, marks: [] } });
    if (url.pathname.endsWith("/items/remeasure")) return Response.json({ ok: true, data: null });
    if (url.pathname.includes("/items/measures/")) return Response.json({ ok: true,
      data: fixtureMeasureReview(url.pathname.split("/").at(-1)!, scenario.readings) });
    const view = planViews()[`${url.searchParams.get("lecture") ?? ""}:${url.searchParams.get("plan") ?? ""}`];
    return view ? new Response(JSON.stringify({ ok: true, data: view }), { status: 200 })
      : new Response(JSON.stringify({ ok: false, error: { code: "TAKEOFF_ITEM_DETAIL_PLAN_NOT_FOUND", message: "x" } }), { status: 404 });
  }));
  vi.stubGlobal("crypto", { ...globalThis.crypto, randomUUID: () => "91111111-1111-4111-8111-111111111111" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const TABLE = "posteState=measured&posteState=not_found&tab=jobs";
function FreshCache({ children }: { children: ReactNode }) {
  return <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, focusThrottleInterval: 0 }}>{children}</SWRConfig>;
}

/** The trail the page gives the screen: its parent step is the screen's way back. */
const TRAIL = [{ label: "Métrés", href: `/dashboard/affaires/${DETAIL_PROJECT}/takeoff` }, { label: "Détail du poste" }];

function open(item: string, plan: string | null, job: string | null, table = TABLE) {
  const href = takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: item, planKey: plan, jobId: job, from: table });
  const url = new URL(href, "https://app.test");
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  // A cache of the journal's reads of its own, kept while the screen is rendered again.
  return render(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" trail={TRAIL} />, { wrapper: FreshCache });
}

/** The trail's way back (its parent step), as the plan's top row shows it under 64rem: the last of its links. */
const backStep = () => within(screen.getByRole("navigation", { name: "Fil d'Ariane" })).getAllByRole("link").at(-1)!;

// From 64rem (the width of these tests) the list is a window, closed at first: its rail button opens it.
const list = () => {
  const closed = screen.queryByRole("button", { name: "Liste des postes", expanded: false });
  if (closed) fireEvent.click(closed);
  return screen.getByRole("listbox", { name: "Liste des postes" });
};

async function settle() {
  for (let index = 0; index < 6; index += 1) await act(async () => { await Promise.resolve(); });
}

const evidence = () => within(screen.getByRole("complementary", { name: "Preuve et décisions du poste" }));
/** « Détails du poste » (ⓘ in the « Poste sélectionné » window's heading), opened on `tab`. */
function details(tab: "Résumé" | "Preuve" | "Historique" = "Résumé") {
  if (!screen.queryByRole("dialog", { name: "Détails du poste" })) fireEvent.click(screen.getByRole("button", { name: "Détails du poste" }));
  const bubble = screen.getByRole("dialog", { name: "Détails du poste" });
  fireEvent.click(within(bubble).getByRole("tab", { name: tab }));
  return within(bubble);
}
/** Closes « Détails du poste » by its ✕, so that a dialog the window opens is the only one. */
async function closeDetails() {
  fireEvent.click(screen.getByRole("button", { name: "Fermer : Détails du poste" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Détails du poste" })).toBeNull());
}
/** Whether « Détails du poste » on « Preuve » says the poste set aside as a duplicate, the bubble closed again. */
async function setAsideInProof() {
  const said = details("Preuve").queryAllByText(/^Écarté \(Doublon\)/).length > 0;
  await closeDetails();
  return said;
}
const dialog = () => within(screen.getByRole("dialog"));

describe("TakeoffItemDetailScreen, the decisions", () => {
  it("keeps the plan evidence visible and withdraws quantity decisions while it is being read again", async () => {
    scenario.readings = DETAIL_READINGS.map((reading) => reading.itemId === ITEMS.basin && reading.planKey === PLAN_R1
      ? { ...reading, unit: "running", reading: "in_flight", attempt: { unit: "running", reason: null },
        verifiedMarks: { revision: 1, verified: true, counted: true, quantity: 1, unit: "u", pages: [1] } } : reading);
    open(ITEMS.basin, PLAN_R1, JOB_R1, `postePlan=${PLAN_R1}&tab=jobs`);
    await settle();
    expect(evidence().getAllByText(/Deux lavabos, sanitaires étage/).length).toBeGreaterThan(0);
    expect(evidence().queryByRole("group", { name: "Quantité retenue pour ce poste sur ce plan" })).not.toBeInTheDocument();
    expect(evidence().queryByRole("textbox", { name: "Quantité retenue" })).not.toBeInTheDocument();
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  it("accepts the item shown through the table's confirmation and its one command, in the table's scope, then reads it again", async () => {
    const result = { outcome: "applied", applied: [{ itemId: ITEMS.homonym, label: "Lavabo céramique", answers: 1 }], skipped: [] };
    client.sendItemReviewCommand.mockResolvedValue(result);
    open(ITEMS.homonym, PLAN_R1, JOB_R1, `postePlan=${PLAN_R1}&tab=jobs`);
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: /^Valider/ }));
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
    expect(dialog().getByText(/Portée : plan « Plan R\+1 »/)).toBeTruthy();
    const tableReads = client.fetchItemTable.mock.calls.length;
    fireEvent.click(dialog().getByRole("button", { name: "Accepter 1 poste" }));
    await settle();
    const homonym = tableOf({ scope: { kind: "plan", planKey: PLAN_R1 } }).page.lines.find(({ itemId }) => itemId === ITEMS.homonym)!;
    expect(client.sendItemReviewCommand).toHaveBeenCalledTimes(1);
    expect(client.sendItemReviewCommand).toHaveBeenCalledWith(DETAIL_PROJECT, {
      command_version: 1, intent_key: "91111111-1111-4111-8111-111111111111", scope: { kind: "plan", planKey: PLAN_R1 },
      targets: [homonym.targets], gesture: "accept_measured",
    });
    expect(screen.getByTestId("poste-detail-decision").textContent).toBe("Poste accepté.");
    // The item is read again (its line and its journal) in the table's plan, without its filters; the member stays on it.
    expect(client.fetchItemTable.mock.calls.length).toBeGreaterThan(tableReads);
    expect(client.fetchItemTable).toHaveBeenLastCalledWith(DETAIL_PROJECT, expect.objectContaining({
      scope: { kind: "plan", planKey: PLAN_R1 }, filter: {}, focusItemId: ITEMS.homonym }), true);
    expect(client.fetchItemLine).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  // Dogfood N63: « Poste accepté. » stayed over the plan for minutes. A success says what just happened, then goes; the
  // poste's own tag keeps saying it is accepted.
  it("withdraws a success's notice after a few seconds", async () => {
    client.sendItemReviewCommand.mockResolvedValue(
      { outcome: "applied", applied: [{ itemId: ITEMS.homonym, label: "Lavabo céramique", answers: 1 }], skipped: [] });
    open(ITEMS.homonym, PLAN_R1, JOB_R1, `postePlan=${PLAN_R1}&tab=jobs`);
    await settle();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      fireEvent.click(evidence().getByRole("button", { name: /^Valider/ }));
      fireEvent.click(dialog().getByRole("button", { name: "Accepter 1 poste" }));
      await settle();
      expect(screen.getByTestId("poste-detail-decision")).toHaveTextContent("Poste accepté.");
      await act(async () => { await vi.advanceTimersByTimeAsync(DECISION_SUCCESS_SHOWN_MS - 1_000); });
      expect(screen.getByTestId("poste-detail-decision")).toHaveTextContent("Poste accepté.");
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(screen.queryByTestId("poste-detail-decision")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps saying why nothing was applied until the member's next gesture", async () => {
    client.sendItemReviewCommand.mockResolvedValue({ outcome: "applied", applied: [], skipped: [] });
    open(ITEMS.homonym, PLAN_R1, JOB_R1, `postePlan=${PLAN_R1}&tab=jobs`);
    await settle();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      fireEvent.click(evidence().getByRole("button", { name: /^Valider/ }));
      fireEvent.click(dialog().getByRole("button", { name: "Accepter 1 poste" }));
      await settle();
      await act(async () => { await vi.advanceTimersByTimeAsync(10 * DECISION_SUCCESS_SHOWN_MS); });
      expect(screen.getByTestId("poste-detail-decision")).toHaveTextContent(/^Rien n’a été appliqué/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sets aside with the reason chosen in the table's dialog, and enters a quantity through its confirmation", async () => {
    client.sendItemReviewCommand.mockResolvedValue({ outcome: "applied", applied: [], skipped: [] });
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: "Écarter" }));
    fireEvent.click(dialog().getByRole("radio", { name: "Doublon" }));
    fireEvent.click(dialog().getByRole("button", { name: "Écarter 1 poste" }));
    await settle();
    expect(client.sendItemReviewCommand).toHaveBeenLastCalledWith(DETAIL_PROJECT, expect.objectContaining({
      gesture: "set_aside", reason: "duplicate", scope: { kind: "affaire" } }));
    cleanup();

    open(ITEMS.notFound, PLAN_RDC, JOB_RDC);
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: "Saisir une quantité" }));
    fireEvent.change(dialog().getByLabelText("Quantité"), { target: { value: "2,5" } });
    fireEvent.click(dialog().getByRole("button", { name: "Continuer" }));
    fireEvent.change(dialog().getByLabelText("Portée de la saisie"), { target: { value: PLAN_RDC } });
    fireEvent.change(dialog().getByLabelText("Source de la quantité"), { target: { value: "site_survey" } });
    fireEvent.click(dialog().getByRole("button", { name: "Enregistrer" }));
    await settle();
    expect(client.sendItemReviewCommand).toHaveBeenLastCalledWith(DETAIL_PROJECT, expect.objectContaining({
      gesture: "enter_quantity", scope: { kind: "plan", planKey: PLAN_RDC }, values: [{ item_id: ITEMS.notFound, quantity: 2.5, unit: "u" }],
      entry: { category: "site_survey" } }));
  });

  it("uses selected BIM survey rows as a documented quantity without a plan reading", async () => {
    const sourceId = "a0e44a57-c96d-4c87-9d62-db4d604dc5d0";
    const note = `Relevé BIM · ${sourceId}`;
    scenario.readings = [];
    addFileToDossier.mockResolvedValueOnce({ ok: true, documentId: sourceId, fileName: "Relevé BIM.csv" });
    client.sendItemReviewCommand.mockImplementationOnce(async () => {
      scenario.entries = [{ itemId: ITEMS.notFound, scope: "affaire", planKey: null, quantity: 3, unit: "u",
        category: "documented_calculation", actorId: JOB_RDC, revision: 1, at: "2026-11-22T08:00:00Z", previous: null, note, included: true }];
      return { outcome: "applied", applied: [{ itemId: ITEMS.notFound, label: "Siphon de sol", answers: 0 }], skipped: [] };
    });
    open(ITEMS.notFound, null, null, "");
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: "Importer un relevé CAO ou BIM" }));
    fireEvent.change(await dialog().findByLabelText("Coller les cellules du tableur"), {
      target: { value: "Désignation\tNiveau\tQuantité\tUnité\nSiphon\tRDC\t3\tu\nSiphon\tR+1\t8\tu" },
    });
    fireEvent.click(dialog().getByRole("button", { name: "Lire les cellules" }));
    await settle();
    expect(addFileToDossier).not.toHaveBeenCalled();
    fireEvent.change(dialog().getByLabelText("Filtrer les lignes"), { target: { value: "RDC" } });
    fireEvent.click(dialog().getByRole("button", { name: "Sélectionner les lignes filtrées" }));
    fireEvent.click(dialog().getByRole("button", { name: "Joindre le relevé et continuer" }));
    await settle();
    expect(addFileToDossier).toHaveBeenCalledWith(DETAIL_PROJECT, expect.objectContaining({ name: "Relevé BIM.csv" }), { bimSurvey: true });
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
    expect(dialog().getByRole("link", { name: "Télécharger le relevé BIM" })).toHaveAttribute("href", expect.stringContaining(sourceId));
    fireEvent.click(dialog().getByRole("button", { name: "Enregistrer" }));
    await settle();
    expect(client.sendItemReviewCommand).toHaveBeenCalledWith(DETAIL_PROJECT, expect.objectContaining({
      gesture: "enter_quantity", scope: { kind: "affaire" }, values: [{ item_id: ITEMS.notFound, quantity: 3, unit: "u" }],
      entry: { category: "documented_calculation", note },
    }));
    expect(evidence().getByRole("link", { name: "Télécharger le relevé BIM" })).toHaveAttribute("href", expect.stringContaining(sourceId));
  });

  it("keeps the plan’s recorded result beside a direct retained entry and requires justification before writing it", async () => {
    client.sendItemReviewCommand.mockImplementationOnce(async () => {
      scenario.entries = [{ itemId: ITEMS.notFound, scope: "plan", planKey: PLAN_RDC, quantity: 2.5, unit: "u", category: "site_survey",
        actorId: JOB_RDC, revision: 1, at: "2026-11-22T08:00:00Z", previous: null, note: null, included: true }];
      return { outcome: "applied", applied: [{ itemId: ITEMS.notFound, label: "Siphon de sol", answers: 1 }], skipped: [] };
    });
    const line = tableOf().page.lines.find(({ itemId }) => itemId === ITEMS.notFound)!;
    client.fetchFrozenItemSelection.mockResolvedValueOnce({ items: [{ itemId: line.itemId, target: line.targets, entryPlans: entryPlans(line),
      eligible: ["enter_quantity"], wholeEntry: null }] });
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}`);
    await settle();
    expect(evidence().getByText("u · rien de mesuré sur ce plan")).toBeVisible();
    fireEvent.click(within(evidence().getByRole("region", { name: "Obtenir la quantité" })).getByRole("button", { name: "Saisir une quantité" }));
    const next = dialog().getByRole("button", { name: "Continuer" });
    fireEvent.change(dialog().getByLabelText("Quantité"), { target: { value: "0" } });
    expect(next).toBeDisabled();
    fireEvent.change(dialog().getByLabelText("Quantité"), { target: { value: "2,5" } });
    fireEvent.click(next);
    await waitFor(() => expect(dialog().getByLabelText("Portée de la saisie")).toHaveValue(PLAN_RDC));
    const source = dialog().getByLabelText("Source de la quantité");
    expect(source).toHaveValue("");
    const confirm = dialog().getByRole("button", { name: "Enregistrer" });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
    fireEvent.change(source, { target: { value: "site_survey" } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await settle();

    expect(client.sendItemReviewCommand).toHaveBeenCalledExactlyOnceWith(DETAIL_PROJECT, expect.objectContaining({
      gesture: "enter_quantity", scope: { kind: "plan", planKey: PLAN_RDC },
      values: [{ item_id: ITEMS.notFound, quantity: 2.5, unit: "u" }], entry: { category: "site_survey" },
    }));
    expect(await screen.findByText("Poste saisi.")).toBeVisible();
    // The figure is the quantity retained; what the reading found on this plan stays beside it, on its own line.
    expect(await evidence().findByText("u retenues")).toBeVisible();
    expect(evidence().getByTestId("poste-detail-lecture")).toHaveTextContent("Lecture : Aucun siphon de sol dessiné sur les pages lues.");
  });

  it("preserves the typed decimal and asks for the unit if the poste has none", async () => {
    scenario.items = DETAIL_ITEMS.map((item) => item.id === ITEMS.notFound ? { ...item, expectedUnit: null } : item);
    const line = tableOf().page.lines.find(({ itemId }) => itemId === ITEMS.notFound)!;
    client.fetchFrozenItemSelection.mockResolvedValueOnce({ items: [{ itemId: line.itemId, target: line.targets, entryPlans: entryPlans(line),
      eligible: ["enter_quantity"], wholeEntry: null }] });
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}`);
    await settle();
    fireEvent.click(within(evidence().getByRole("region", { name: "Obtenir la quantité" })).getByRole("button", { name: "Saisir une quantité" }));
    fireEvent.change(dialog().getByLabelText("Quantité"), { target: { value: "2,5" } });
    const unit = dialog().getByLabelText("Unité");
    expect(unit).toHaveValue("");
    const next = dialog().getByRole("button", { name: "Continuer" });
    expect(next).toBeDisabled();
    fireEvent.change(unit, { target: { value: "ml" } });
    fireEvent.click(next);
    expect(await dialog().findByLabelText("Portée de la saisie")).toBeVisible();
    expect(dialog().getAllByText(/2,5 ml/).length).toBeGreaterThan(0);
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  it("labels an existing total apart from the selected plan and defaults its replacement to the affaire", async () => {
    const saved: ItemEntryView = { itemId: ITEMS.notFound, scope: "affaire", planKey: null, quantity: 4, unit: "u", category: "site_survey",
      actorId: JOB_RDC, revision: 1, at: "2026-11-22T08:00:00Z", previous: null, note: null, included: true };
    scenario.entries = [saved];
    const line = tableOf().page.lines.find(({ itemId }) => itemId === ITEMS.notFound)!;
    client.fetchItemTable.mockImplementation(async (_project: string, address: ItemTableAddress) => {
      const read = tableOf(address);
      if (address.scope.kind === "plan") read.page.lines = read.page.lines.map((item) => item.itemId === saved.itemId
        ? { ...item, retained: line.retained, wholeEntry: { quantity: saved.quantity, unit: saved.unit, included: saved.included } } : item);
      return read;
    });
    client.fetchFrozenItemSelection.mockResolvedValueOnce({ items: [{ itemId: line.itemId, target: line.targets, entryPlans: entryPlans(line),
      eligible: ["enter_quantity"], wholeEntry: { ...saved, author: "Camille Fictive" } }] });
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}`);
    await settle();
    expect(evidence().getByText(/^Total saisi pour toute l’affaire · 4 u/)).toBeVisible();
    fireEvent.click(evidence().getByRole("button", { name: "Saisir une quantité" }));
    fireEvent.change(dialog().getByLabelText("Quantité"), { target: { value: "5" } });
    fireEvent.click(dialog().getByRole("button", { name: "Continuer" }));
    await waitFor(() => expect(dialog().getByLabelText("Portée de la saisie")).toHaveValue("affaire"));
    expect(dialog().getByText(/La saisie en place sera remplacée.+4 u/)).toBeVisible();
    expect(dialog().getByRole("button", { name: "Remplacer la saisie" })).toBeDisabled();
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  it("says nothing was applied when the item changed meanwhile, and reads it again", async () => {
    client.sendItemReviewCommand.mockRejectedValue(new TakeoffApiError("La sélection a changé.", 409,
      { stale: [{ itemId: ITEMS.homonym, label: "Lavabo céramique" }] }, "TAKEOFF_ITEM_REVIEW_STALE"));
    open(ITEMS.homonym, PLAN_R1, JOB_R1);
    await settle();
    const linesBefore = client.fetchItemLine.mock.calls.length;
    fireEvent.click(evidence().getByRole("button", { name: /^Valider/ }));
    fireEvent.click(dialog().getByRole("button", { name: "Accepter 1 poste" }));
    await settle();
    expect(screen.getByTestId("poste-detail-decision").textContent).toMatch(/^Rien n’a été appliqué : le poste a changé/);
    expect(client.fetchItemLine.mock.calls.length).toBeGreaterThan(linesBefore);
  });
});

describe("TakeoffItemDetailScreen, the item read again after a decision", () => {
  const stale = () => new TakeoffApiError("La sélection a changé.", 409,
    { stale: [{ itemId: ITEMS.basin, label: "Lavabo céramique" }] }, "TAKEOFF_ITEM_REVIEW_STALE");
  const setAside = async () => {
    fireEvent.click(evidence().getByRole("button", { name: "Écarter" }));
    fireEvent.click(dialog().getByRole("radio", { name: "Doublon" }));
    fireEvent.click(dialog().getByRole("button", { name: "Écarter 1 poste" }));
    await settle();
  };

  // Review of #483 (written before the fix): read again alone, the item came back with every plan of the affaire while
  // the commands stayed in the table's plan, so the next one named answers outside it and was refused as stale.
  it("reads the item again in the table's scope, so that the next command names only that scope's answers", async () => {
    client.sendItemReviewCommand.mockRejectedValueOnce(stale()).mockResolvedValueOnce({ outcome: "applied", applied: [], skipped: [] });
    open(ITEMS.basin, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}&posteState=measured&tab=jobs`);
    await settle();
    await setAside();
    await setAside();
    const scoped = tableOf({ scope: { kind: "plan", planKey: PLAN_RDC } }).page.lines.find(({ itemId }) => itemId === ITEMS.basin)!;
    expect(scoped.targets.answers).toHaveLength(1);
    expect(client.sendItemReviewCommand).toHaveBeenCalledTimes(2);
    for (const [, command] of client.sendItemReviewCommand.mock.calls) {
      expect(command).toMatchObject({ scope: { kind: "plan", planKey: PLAN_RDC }, targets: [scoped.targets] });
    }
    // Read again without the table's filters: an item the filter no longer keeps stays decidable.
    expect(client.fetchItemTable).toHaveBeenLastCalledWith(DETAIL_PROJECT, expect.objectContaining({
      scope: { kind: "plan", planKey: PLAN_RDC }, filter: {}, focusItemId: ITEMS.basin }), true);
  });

  // Review of #483 (written before the fix): one item read again at a time, so after deciding B, A came back as first read
  // (its old decision, its old revisions) and its next command was refused as stale.
  it("keeps each item read again after its decision, the queue's order unchanged", async () => {
    const setAsideOf = (itemId: string) => (readings: ItemReadingInput[]) => readings.map((reading) => reading.itemId === itemId
      && reading.answer ? { ...reading, decisionRevision: reading.decisionRevision + 1, decision: { kind: "set_aside" as const,
        revision: reading.decisionRevision + 1, reason: "duplicate" as const, note: null, actorId: reading.answer.jobId, at: "2026-11-22T09:00:00.000Z" } }
      : reading);
    client.sendItemReviewCommand.mockImplementation(async (_project: string, command: { targets: Array<{ itemId: string }> }) => {
      scenario = { ...scenario, readings: setAsideOf(command.targets[0]!.itemId)(scenario.readings) };
      return { outcome: "applied", applied: [{ itemId: command.targets[0]!.itemId, label: "x", answers: 1 }], skipped: [] };
    });
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    const options = () => within(list()).getAllByRole("option");
    const order = options().map((option) => option.textContent);
    await setAside();
    expect(await setAsideInProof()).toBe(true);
    fireEvent.click(options().find((option) => option.textContent?.startsWith("Siphon de sol"))!);
    await settle();
    await setAside();
    expect(await setAsideInProof()).toBe(true);
    fireEvent.click(options()[0]!);
    await settle();
    expect(evidence().getByRole("heading", { name: "Lavabo céramique" })).toBeTruthy();
    expect(details("Preuve").getByText(/^Écarté \(Doublon\)/)).toBeTruthy();
    expect(details("Preuve").queryByText(/^Accepté/)).toBeNull();
    expect(options().map((option) => option.textContent)).toEqual(order);
  });
});

describe("TakeoffItemDetailScreen, the member's rights", () => {
  it("offers a reader no gesture, by button or by key", async () => {
    scenario = { readings: DETAIL_READINGS, canReview: false };
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}`);
    await settle();
    expect(evidence().getByTestId("poste-detail-read-only").textContent).toContain("un opérateur du métré de l’affaire décide");
    expect(evidence().queryByRole("group", { name: "Décider du poste" })).toBeNull();
    expect(evidence().queryByRole("textbox", { name: "Quantité retenue" })).toBeNull();
    fireEvent.keyDown(list(), { key: "v" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  it("offers no gesture on a plan already sent to the estimate", async () => {
    scenario = { readings: detailReadings().map((reading) => reading.itemId === ITEMS.notFound ? { ...reading, sent: true } : reading),
      canReview: true };
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}`);
    await settle();
    expect(evidence().getByTestId("poste-detail-sent")).toBeTruthy();
    expect(evidence().queryByRole("group", { name: "Décider du poste" })).toBeNull();
    expect(evidence().queryByRole("textbox", { name: "Quantité retenue" })).toBeNull();
    expect(evidence().getByText(/Aucune décision ne s’applique à ce poste : plan déjà envoyé au devis/)).toBeTruthy();
  });

  it("withdraws the item, its plan and its journal when a read of the affaire is refused", async () => {
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    expect(screen.getByTestId("poste-detail")).toBeTruthy();
    client.sendItemReviewCommand.mockRejectedValue(new TakeoffApiError("Accès refusé à cette affaire.", 403, null, "FORBIDDEN"));
    fireEvent.click(evidence().getByRole("button", { name: "Écarter" }));
    fireEvent.click(dialog().getByRole("radio", { name: "Doublon" }));
    fireEvent.click(dialog().getByRole("button", { name: "Écarter 1 poste" }));
    await settle();
    expect(screen.queryByTestId("poste-detail")).toBeNull();
    expect(screen.getByTestId("poste-detail-refus").textContent).toContain("Accès refusé à cette affaire.");
    cleanup();

    client.fetchItemTable.mockRejectedValue(new TakeoffApiError("Affaire introuvable.", 404, null, "NOT_FOUND"));
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    expect(screen.queryByTestId("poste-detail")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Revenir aux postes" }));
    expect(replace).toHaveBeenLastCalledWith(
      `/dashboard/affaires/${DETAIL_PROJECT}/takeoff?posteState=measured&posteState=not_found&tab=jobs&posteFocus=${ITEMS.basin}`,
      { scroll: false });
  });
});

// Follow-ups of lot 5, written before the fix: a command refused for the member's right once another item was shown was
// discarded, the member keeping the detail until the next read.
describe("TakeoffItemDetailScreen, a refusal of the member's right", () => {
  it("withdraws the screen at once when this screen's command is refused, whatever item is shown", async () => {
    let refuse: (error: unknown) => void = () => undefined;
    client.sendItemReviewCommand.mockImplementation(() => new Promise((_, reject) => { refuse = reject; }));
    open(ITEMS.homonym, PLAN_R1, JOB_R1);
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: /^Valider/ }));
    fireEvent.click(dialog().getByRole("button", { name: "Accepter 1 poste" }));
    await settle();
    // Another item's address arrives (the browser's history) while the command is on its way, in the same scope.
    act(() => {
      const url = new URL(takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: ITEMS.notFound, planKey: PLAN_RDC,
        jobId: JOB_RDC, from: TABLE }), "https://app.test");
      window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    });
    await settle();
    expect(screen.getByText("Siphon de sol", { selector: "h2" })).toBeTruthy();
    expect(screen.queryByTestId("poste-detail-refus")).toBeNull();
    await act(async () => refuse(new TakeoffApiError("Accès refusé.", 403, null, "FORBIDDEN")));
    await settle();
    expect(screen.getByTestId("poste-detail-refus")).toBeInTheDocument();
  });
});

describe("TakeoffItemDetailScreen, the way back", () => {
  // Follow-ups of lot 5: the line whose « Détail » opened the detail, for the browser's back (ItemDetailOpenerFocus).
  it("remembers the line it was opened from for the table's address, and the trail's way back forgets it", async () => {
    const { takeItemDetailOpener } = await import("@/components/takeoff/item-detail/ItemDetailOpenerFocus");
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC);
    await settle();
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await settle();
    // The opener is the item first shown, whatever item the member moved to since.
    expect(takeItemDetailOpener(DETAIL_PROJECT, "tenant:member", TABLE)).toEqual({ itemId: ITEMS.notFound, control: "detail" });
    cleanup();
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC);
    await settle();
    fireEvent.click(backStep());
    expect(takeItemDetailOpener(DETAIL_PROJECT, "tenant:member", TABLE)).toBeNull();
  });

  it("comes back to the table by the router from the trail, the table's filter kept and the item in focus", async () => {
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC);
    await settle();
    const table = `/dashboard/affaires/${DETAIL_PROJECT}/takeoff?posteState=measured&posteState=not_found&tab=jobs&posteFocus=${ITEMS.notFound}`;
    // « Métrés » links where the way back leads; a press replaces the page by the router, as the return always did.
    expect(backStep()).toHaveAccessibleName("Métrés");
    expect(backStep()).toHaveAttribute("href", table);
    fireEvent.click(backStep());
    expect(push).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith(table, { scroll: false });
    // Navigation reads only the plan, its marks, what other postes took on its page (« Déjà pris »), the shapes laid on
    // its copy, personal annotations and this member’s latest measure on that plan.
    expect(plansAsked.every((path) => path.startsWith(`/api/affaires/${DETAIL_PROJECT}/takeoff/item-detail/plan?`)
      || path.startsWith(`/api/affaires/${DETAIL_PROJECT}/takeoff/count-marks?`)
      || path.startsWith(`/api/affaires/${DETAIL_PROJECT}/takeoff/plan-layers?`)
      || path.startsWith(`/api/affaires/${DETAIL_PROJECT}/takeoff/plan-shapes?`)
      || path.startsWith(`/api/affaires/${DETAIL_PROJECT}/takeoff/plan-annotations?`)
      || path.startsWith(`/api/affaires/${DETAIL_PROJECT}/takeoff/items/remeasure?`))).toBe(true);
    expect(plansAsked.some((path) => path.startsWith(`/api/affaires/${DETAIL_PROJECT}/takeoff/item-detail/plan?`))).toBe(true);
  });
});

// « Périmètre » and the plans (the owner's request, 2026-12-08): one screen on one address. Another perimeter or plan is
// the same address pushed in place (history.pushState, which the search parameters follow), never a navigation of the
// router: the same plan frame stays, only the list is read again, and the browser's way back returns to the one left. The
// analysis an address names is loaded before the address is written; one that cannot be opened is said, the address kept.
describe("TakeoffItemDetailScreen, perimeters and plans on one address", () => {
  // In the heading of « Liste des postes », a window closed at first from 64rem: opened to reach it.
  const trigger = () => {
    list();
    return screen.getByRole("button", { name: /^Périmètre :/ });
  };
  const choose = (name: string) => {
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("menuitemradio", { name }));
  };
  const frame = () => screen.getByRole("region", { name: /Plan du poste/ });
  const here = () => new URLSearchParams(window.location.search);
  const planReads = () => plansAsked.filter((path) => path.includes("/item-detail/plan?")).length;
  /** The ground floor's analysis, its list the plan's as the table reads it, opened on the basin. */
  const rdcSource = () => itemTableDetailSource(DETAIL_PROJECT, readItemTableAddress(new URLSearchParams(`postePlan=${PLAN_RDC}`), ITEM_TABLE_PARAM_PREFIX));
  const reviewPage = async (selection: ItemDetailQueueRequest) => ({ ...await rdcSource().readQueue(selection), evidence: {}, withdrawnCount: 0,
    notFoundCount: 0, firstNotFoundItemId: null, firstFoundItemId: ITEMS.basin });
  const rdcAnalysis = async (): Promise<AnalysisReview> => ({ jobId: JOB_RDC, planKey: PLAN_RDC, planName: "Plan RDC",
    at: "2026-11-21T09:00:00.000Z", listSource: null, listRevision: null, method: null, versionId: null,
    initial: await reviewPage({ kind: "focus", itemId: ITEMS.basin }) });
  beforeEach(() => {
    analysisActions.loadAnalysisReviewPageAction.mockImplementation(async (_project: string, _job: string, _plan: string,
      selection: ItemDetailQueueRequest) => ({ ok: true, data: await reviewPage(selection) }));
  });

  it("reads the plan's list in place, the plan kept, and returns to the whole affaire on the browser's way back", async () => {
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    const shown = frame();
    const entries = window.history.length;
    const resolved = planReads();
    choose("Ce plan");
    await settle();
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(window.history.length).toBe(entries + 1);
    expect(window.location.pathname).toBe(`/dashboard/affaires/${DETAIL_PROJECT}/takeoff`);
    expect([here().get("poste"), here().get("plan"), here().get("lecture"), here().get("postePlan")])
      .toEqual([ITEMS.basin, PLAN_RDC, JOB_RDC, PLAN_RDC]);
    expect(client.fetchItemTable.mock.calls.at(-1)?.[1]).toMatchObject({ scope: { kind: "plan", planKey: PLAN_RDC } });
    expect(trigger()).toHaveAccessibleName("Périmètre : Ce plan");
    expect(frame()).toBe(shown);
    expect(planReads()).toBe(resolved);

    await act(async () => { window.history.back(); });
    await settle();
    expect(here().get("postePlan") || null).toBeNull();
    expect(trigger()).toHaveAccessibleName("Périmètre : Toute l’affaire");
    expect(frame()).toBe(shown);
    expect(planReads()).toBe(resolved);
  });

  it("opens the analysis on the same screen once loaded, the assistant told, and leaves it on the way back", async () => {
    analysisActions.openAnalysisPerimeterAction.mockResolvedValue({ ok: true, data: await rdcAnalysis() });
    const register = vi.fn<(registration: unknown) => () => void>(() => unregister);
    const unregister = vi.fn();
    const href = takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: ITEMS.basin, planKey: PLAN_RDC, jobId: JOB_RDC, from: TABLE });
    const url = new URL(href, "https://app.test");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    render(<AssistantDockContext.Provider value={{ register } as never}>
      <TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" />
    </AssistantDockContext.Provider>, { wrapper: FreshCache });
    await settle();
    expect(register).not.toHaveBeenCalled();
    const shown = frame();
    const resolved = planReads();
    choose("Cette analyse");
    await settle();
    expect(analysisActions.openAnalysisPerimeterAction).toHaveBeenCalledWith(DETAIL_PROJECT, JOB_RDC, PLAN_RDC, null, ITEMS.basin);
    expect(push).not.toHaveBeenCalled();
    expect([here().get("poste"), here().get("postePlan"), here().get("posteAnalyse"), here().get("lecture")])
      .toEqual([ITEMS.basin, PLAN_RDC, JOB_RDC, JOB_RDC]);
    expect(trigger()).toHaveAccessibleName("Périmètre : Cette analyse");
    expect(screen.getByRole("heading", { name: "Détail du poste" })).toBeInTheDocument();
    expect(frame()).toBe(shown);
    expect(planReads()).toBe(resolved);
    // The assistant keeps the analysis it had on the review's route: its screen and its job.
    expect(register).toHaveBeenLastCalledWith({ pathname: "/dashboard/affaires/project/takeoff",
      scope: { projectId: DETAIL_PROJECT, screen: { screen: "takeoff_review", jobId: JOB_RDC } } });

    await act(async () => { window.history.back(); });
    await settle();
    expect(here().has("posteAnalyse")).toBe(false);
    expect(trigger()).toHaveAccessibleName("Périmètre : Toute l’affaire");
    expect(unregister).toHaveBeenCalled();
    expect(frame()).toBe(shown);
    // Forward again: the analysis loaded for the visit, never asked twice.
    await act(async () => { window.history.forward(); });
    await settle();
    expect(trigger()).toHaveAccessibleName("Périmètre : Cette analyse");
    expect(analysisActions.openAnalysisPerimeterAction).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("says why an analysis cannot be opened, the address and the screen kept", async () => {
    analysisActions.openAnalysisPerimeterAction.mockResolvedValue({ ok: false, status: 404, message: "Cette analyse ne liste pas ce poste." });
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    const before = window.location.href;
    const entries = window.history.length;
    choose("Cette analyse");
    await settle();
    expect(window.location.href).toBe(before);
    expect(window.history.length).toBe(entries);
    expect(screen.getByTestId("poste-detail-ouverture")).toHaveTextContent("Cette analyse ne liste pas ce poste.");
    expect(trigger()).toHaveAccessibleName("Périmètre : Toute l’affaire");
  });

  /** The screen on the analysis perimeter's address, opened by the server with `analysis`. */
  const openAnalysis = (analysis: AnalysisReview, lecture = JOB_RDC,
    reviewNavigation?: { selectionKey: string; returnHref: string; resumeItemId: string | null }) => {
    const params = new URLSearchParams({ poste: ITEMS.basin, plan: PLAN_RDC, lecture, postePlan: PLAN_RDC, posteAnalyse: JOB_RDC });
    window.history.replaceState(null, "", `/dashboard/affaires/${DETAIL_PROJECT}/takeoff?${params}`);
    return render(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" analysis={analysis}
      reviewNavigation={reviewNavigation} trail={TRAIL} />, { wrapper: FreshCache });
  };

  // TKFIND01 in CI (runs 48131993522 to 48156207565): an add from « Autres ouvrages repérés » refreshes the route, the server
  // opens the analysis again on the new list, and the window the member was working in closed under them (the detail was
  // mounted anew for each opening). The analysis opened again is the same screen: its windows and its plan stay.
  it("keeps the windows open and the plan when the server opens the analysis again after a change of the list", async () => {
    const first = await rdcAnalysis();
    const opened = openAnalysis(first);
    await settle();
    const shown = frame();
    expect(client.fetchItemLine).toHaveBeenCalledTimes(1);
    expect(getDocument).toHaveBeenCalledTimes(1);
    expect(getDocument).toHaveBeenCalledWith(expect.objectContaining({ url: `/api/takeoff/jobs/${JOB_RDC}/vector-plans/${COPY_RDC}` }));
    fireEvent.click(within(screen.getByRole("toolbar", { name: "Fenêtres" })).getByRole("button", { name: "Cadre de cette analyse" }));
    expect(screen.getByRole("tabpanel", { name: "Cadre de cette analyse" })).toBeInTheDocument();
    // Saving a template and then adding the selected finds produce two new server payloads. The second
    // carries the new list revision, but neither changes the item being viewed.
    opened.rerender(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" analysis={structuredClone(first)} />);
    await settle();
    const refreshed: AnalysisReview = { ...first, listRevision: 2, initial: { ...structuredClone(first.initial), listRevisionId: "revision-after-add" } };
    opened.rerender(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" analysis={refreshed} />);
    await settle();
    expect(screen.getByRole("tabpanel", { name: "Cadre de cette analyse" })).toBeInTheDocument();
    expect(frame()).toBe(shown);
    expect(getDocument).toHaveBeenCalledTimes(1);
    expect(client.fetchItemLine).toHaveBeenCalledTimes(1);

    // A changed entry must refresh the plan menu even on the same list.
    const changed = structuredClone(refreshed);
    const basin = changed.initial.page.lines.find((line) => line.itemId === ITEMS.basin)!;
    basin.targets.entryRevision += 1;
    opened.rerender(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" analysis={changed} />);
    await settle();
    expect(client.fetchItemLine).toHaveBeenCalledTimes(2);
    expect(getDocument).toHaveBeenCalledTimes(1);
  });

  it("retries an unsuccessful plan menu read on the next server opening", async () => {
    const first = await rdcAnalysis();
    let fail!: () => void;
    client.fetchItemLine.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      fail = () => reject(new TypeError("offline"));
    }));
    const opened = openAnalysis(first);
    await settle();
    expect(client.fetchItemLine).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Changer de plan" })).toBeNull();
    opened.rerender(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" analysis={structuredClone(first)} />);
    await act(async () => fail());
    await settle();
    expect(client.fetchItemLine).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Changer de plan" })).toBeVisible();
  });

  it("can discover a newly measured floor on the same item after a list refresh", async () => {
    const user = userEvent.setup();
    scenario.readings = DETAIL_READINGS.filter(({ itemId, planKey }) => itemId !== ITEMS.basin || planKey !== PLAN_R1);
    const first = await rdcAnalysis();
    const opened = openAnalysis(first);
    await settle();
    expect(screen.queryByRole("button", { name: "Changer de plan" })).toBeNull();
    scenario.readings = DETAIL_READINGS;
    opened.rerender(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" analysis={structuredClone(first)} />);
    await settle();
    expect(client.fetchItemLine).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Vérifier les autres plans du poste" }));
    expect(await screen.findByRole("menuitem", { name: /^Plan R\+1/ })).toBeVisible();
    expect(client.fetchItemLine).toHaveBeenCalledTimes(2);
  });

  it("checks the other plan on opening the menu after a list refresh, never offering its stale reading", async () => {
    const user = userEvent.setup();
    const first = await rdcAnalysis();
    const opened = openAnalysis(first);
    await settle();
    const changed = tableOf();
    const line = changed.page.lines.find((entry) => entry.itemId === ITEMS.basin)!;
    const other = line.readings.find((reading) => reading.planKey === PLAN_R1)!;
    other.answer = { ...other.answer!, jobId: JOB_EARLIER };
    let reply!: () => void;
    let finishEarlier!: () => void;
    const previous = tableOf();
    client.fetchItemLine.mockImplementationOnce(() => new Promise((resolve) => {
      finishEarlier = () => resolve({ projectId: DETAIL_PROJECT, canReview: true, line: previous.page.lines.find((entry) => entry.itemId === ITEMS.basin)!,
        plans: previous.plans, names: previous.names });
    })).mockImplementationOnce(() => new Promise((resolve) => {
      reply = () => resolve({ projectId: DETAIL_PROJECT, canReview: true, line, plans: changed.plans, names: changed.names });
    }));
    opened.rerender(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" analysis={structuredClone(first)} />);
    await settle();
    expect(client.fetchItemLine).toHaveBeenCalledTimes(1);
    const trigger = screen.getByRole("button", { name: "Changer de plan" });
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(client.fetchItemLine).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("menuitem", { name: /^Plan R\+1/ })).toBeNull();
    opened.rerender(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" analysis={structuredClone(first)} />);
    await act(async () => finishEarlier());
    await settle();
    expect(client.fetchItemLine).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("menuitem", { name: /^Plan R\+1/ })).toBeNull();
    await act(async () => reply());
    await waitFor(() => expect(screen.getByRole("menuitem", { name: /^Plan RDC/ })).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByRole("menuitem", { name: /^Plan RDC/ })).toHaveFocus());
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: /^Plan R\+1/ })).toHaveFocus();
    analysisActions.openAnalysisPerimeterAction.mockResolvedValueOnce({ ok: false, status: 404, message: "Lecture introuvable." });
    await user.keyboard("{Enter}");
    expect(analysisActions.openAnalysisPerimeterAction).toHaveBeenCalledWith(DETAIL_PROJECT, JOB_EARLIER, PLAN_R1, null, ITEMS.basin);
  });

  it("returns to the selected plan when checking finds no other plan for the item", async () => {
    const user = userEvent.setup();
    const first = await rdcAnalysis();
    const opened = openAnalysis(first);
    await settle();
    scenario.readings = DETAIL_READINGS.filter(({ itemId, planKey }) => itemId !== ITEMS.basin || planKey !== PLAN_R1);
    opened.rerender(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" analysis={structuredClone(first)} />);
    await settle();
    screen.getByRole("button", { name: "Changer de plan" }).focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Aucun autre plan pour ce poste.")).toBeVisible();
    await user.keyboard("{Escape}");
    const tabs = screen.getByRole("tablist", { name: "Plans du poste" });
    await waitFor(() => expect(within(tabs).getByRole("tab", { selected: true })).toHaveFocus());
  });

  // The affaire's list changed since the analysis was opened (a poste added from its ouvrages repérés, here or elsewhere):
  // its next read answers 409. The member is not thrown out: the analysis is opened again on the poste shown, in place.
  it("opens the analysis again in place when the affaire's list changed, the member kept on the poste", async () => {
    const stale = await rdcAnalysis();
    // Opened before the change: its first page no longer holds the basin, which the screen reads, and is refused.
    const opened = { ...stale, initial: { ...stale.initial, page: { ...stale.initial.page,
      lines: stale.initial.page.lines.filter(({ itemId }) => itemId !== ITEMS.basin) } } };
    analysisActions.loadAnalysisReviewPageAction.mockImplementationOnce(async () => ({ ok: false, status: 409,
      message: "La liste des postes a changé. Rechargez la revue." }));
    analysisActions.openAnalysisPerimeterAction.mockResolvedValue({ ok: true, data: await rdcAnalysis() });
    openAnalysis(opened);
    await settle();
    expect(analysisActions.openAnalysisPerimeterAction).toHaveBeenCalledWith(DETAIL_PROJECT, JOB_RDC, PLAN_RDC, null, ITEMS.basin);
    expect(screen.queryByTestId("poste-detail-refus")).toBeNull();
    expect(screen.getByTestId("poste-detail-decision")).toHaveTextContent("La liste des postes a changé : la liste de cette analyse a été relue.");
    expect(evidence().getByRole("heading", { level: 2 })).toHaveTextContent("Lavabo");
    expect(trigger()).toHaveAccessibleName("Périmètre : Cette analyse");
  });

  it("says when the analysis no longer lists the poste after the change, with the way back alone", async () => {
    const stale = await rdcAnalysis();
    const opened = { ...stale, initial: { ...stale.initial, page: { ...stale.initial.page,
      lines: stale.initial.page.lines.filter(({ itemId }) => itemId !== ITEMS.basin) } } };
    analysisActions.loadAnalysisReviewPageAction.mockImplementationOnce(async () => ({ ok: false, status: 409, message: "x" }));
    analysisActions.openAnalysisPerimeterAction.mockResolvedValue({ ok: false, status: 404, message: "Cette analyse ne liste pas ce poste." });
    openAnalysis(opened);
    await settle();
    const refusal = within(screen.getByTestId("poste-detail-refus"));
    expect(refusal.getByRole("alert")).toHaveTextContent("Cette analyse ne liste pas ce poste.");
    expect(refusal.queryByRole("button", { name: "Relire la liste de l’analyse" })).toBeNull();
    expect(refusal.getByRole("button", { name: "Revenir aux postes" })).toBeVisible();
  });

  // Codex review of #1118: the member left the analysis while it was opened again; its late refusal replaced the detail
  // shown in the perimeter they went to, where nothing could read the analysis's list again.
  it("says nothing of an analysis opened again once the member left it for another perimeter", async () => {
    const stale = await rdcAnalysis();
    const opened = { ...stale, initial: { ...stale.initial, page: { ...stale.initial.page,
      lines: stale.initial.page.lines.filter(({ itemId }) => itemId !== ITEMS.basin) } } };
    analysisActions.loadAnalysisReviewPageAction.mockImplementationOnce(async () => ({ ok: false, status: 409, message: "x" }));
    let answer: (value: unknown) => void = () => undefined;
    analysisActions.openAnalysisPerimeterAction.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    // The member came from the poste over the whole affaire: the browser's way back leads there.
    window.history.replaceState(null, "", takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: ITEMS.basin, planKey: PLAN_RDC,
      jobId: JOB_RDC, from: TABLE }));
    window.history.pushState(null, "", window.location.href);
    openAnalysis(opened);
    await settle();
    expect(analysisActions.openAnalysisPerimeterAction).toHaveBeenCalledTimes(1);
    await act(async () => { window.history.back(); });
    await settle();
    expect(trigger()).toHaveAccessibleName("Périmètre : Toute l’affaire");
    await act(async () => { answer({ ok: false, status: 404, message: "Cette analyse ne liste pas ce poste." }); });
    await settle();
    expect(screen.queryByTestId("poste-detail-refus")).toBeNull();
    expect(trigger()).toHaveAccessibleName("Périmètre : Toute l’affaire");
    expect(evidence().getByRole("heading", { level: 2 })).toHaveTextContent("Lavabo");
  });

  // Codex review of #1118 (issue 1119): the refusal was already shown when the member went back. It stayed in place of
  // the detail of the perimeter they returned to, where its « Relire la liste de l’analyse » reads nothing.
  it("leaves an analysis's refusal behind once the member goes back to another perimeter", async () => {
    const stale = await rdcAnalysis();
    const opened = { ...stale, initial: { ...stale.initial, page: { ...stale.initial.page,
      lines: stale.initial.page.lines.filter(({ itemId }) => itemId !== ITEMS.basin) } } };
    analysisActions.loadAnalysisReviewPageAction.mockImplementationOnce(async () => ({ ok: false, status: 409, message: "x" }));
    analysisActions.openAnalysisPerimeterAction.mockResolvedValue({ ok: false, status: 500, message: "La liste de l’analyse n’a pas pu être relue." });
    window.history.replaceState(null, "", takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: ITEMS.basin, planKey: PLAN_RDC,
      jobId: JOB_RDC, from: TABLE }));
    window.history.pushState(null, "", window.location.href);
    openAnalysis(opened);
    await settle();
    expect(screen.getByTestId("poste-detail-refus")).toHaveTextContent("La liste de l’analyse n’a pas pu être relue.");
    await act(async () => { window.history.back(); });
    await settle();
    expect(screen.queryByTestId("poste-detail-refus")).toBeNull();
    expect(trigger()).toHaveAccessibleName("Périmètre : Toute l’affaire");
    expect(evidence().getByRole("heading", { level: 2 })).toHaveTextContent("Lavabo");
  });

  // The analysis is named by `posteAnalyse` alone: the reading shown is the address's, an earlier one included.
  it("shows the reading the address names in the analysis perimeter, never forcing the analysis's own", async () => {
    openAnalysis(await rdcAnalysis(), JOB_EARLIER);
    await settle();
    expect(plansAsked.some((path) => path.includes("/item-detail/plan?") && path.includes(`lecture=${JOB_EARLIER}`))).toBe(true);
    expect(plansAsked.some((path) => path.includes("/item-detail/plan?") && path.includes(`lecture=${JOB_RDC}`))).toBe(false);
    expect(here().get("lecture")).toBe(JOB_EARLIER);
  });

  // Review of the branch (finding 1): an analysis loaded earlier in the visit was shown again as first opened, the
  // decisions taken meanwhile in another perimeter lost, its postes offered undecided.
  describe("an analysis the member comes back to", () => {
    const undecided = () => DETAIL_READINGS.map((reading) => (reading.itemId === ITEMS.basin && reading.planKey === PLAN_RDC
      ? { ...reading, decision: null, decisionRevision: 0 } : reading));
    const setAside = async () => {
      fireEvent.click(evidence().getByRole("button", { name: "Écarter" }));
      fireEvent.click(dialog().getByRole("radio", { name: "Doublon" }));
      fireEvent.click(dialog().getByRole("button", { name: "Écarter 1 poste" }));
      await settle();
    };
    beforeEach(() => {
      scenario = { ...scenario, readings: undecided() };
      client.sendItemReviewCommand.mockImplementation(async (_project: string, command: { targets: Array<{ itemId: string }> }) => {
        const id = command.targets[0]!.itemId;
        scenario = { ...scenario, readings: scenario.readings.map((reading) => (reading.itemId === id && reading.answer
          ? { ...reading, decisionRevision: reading.decisionRevision + 1, decision: { kind: "set_aside" as const, reason: "duplicate" as const,
            note: null, actorId: "operator", at: "2026-11-22T10:00:00Z", revision: reading.decisionRevision + 1 } } : reading)) };
        return { outcome: "applied", applied: [{ itemId: id, label: "x", answers: 1 }], skipped: [] };
      });
      analysisActions.openAnalysisPerimeterAction.mockImplementation(async () => ({ ok: true, data: await rdcAnalysis() }));
    });
    /** Another poste shown in the same perimeter: the address replaced, as a move in the list replaces it. */
    const show = (itemId: string) => act(() => {
      const params = here();
      params.set("poste", itemId);
      window.history.replaceState(null, "", `${window.location.pathname}?${params}`);
    });
    /** The basin's line in the analysis's list, as the list says its state. */
    const basinState = () => {
      list();
      return document.getElementById(`poste-detail-${ITEMS.basin}`)?.getAttribute("title") ?? "";
    };
    /** The analysis opened on the siphon, then left for the whole affaire, where the basin is set aside. */
    const decideElsewhere = async () => {
      open(ITEMS.basin, PLAN_RDC, JOB_RDC);
      await settle();
      choose("Cette analyse");
      await settle();
      await show(ITEMS.notFound);
      await settle();
      expect(basinState()).toContain("À décider");
      choose("Toute l’affaire");
      await settle();
      await show(ITEMS.basin);
      await settle();
      await setAside();
      expect(evidence().getByText(/^Écarté/)).toBeInTheDocument();
      await show(ITEMS.notFound);
      await settle();
    };

    it("shows its postes as they are now when the selector comes back to it", async () => {
      await decideElsewhere();
      choose("Cette analyse");
      await settle();
      expect(trigger()).toHaveAccessibleName("Périmètre : Cette analyse");
      expect(here().get("poste")).toBe(ITEMS.notFound);
      expect(basinState()).toContain("Écarté");
    });

    it("shows its postes as they are now on the browser's way back", async () => {
      await decideElsewhere();
      await act(async () => { window.history.back(); });
      await settle();
      expect(trigger()).toHaveAccessibleName("Périmètre : Cette analyse");
      expect(here().get("poste")).toBe(ITEMS.notFound);
      expect(basinState()).toContain("Écarté");
    });
  });

  // Review of the branch (finding 3): an opening that answers once the member has moved on pushed its address anyway,
  // with the poste of the click.
  it.each([
    ["by the browser's way back", async () => { await act(async () => { window.history.back(); }); }],
    ["to another poste", () => act(() => window.history.replaceState(null, "", takeoffItemDetailHref({ projectId: DETAIL_PROJECT,
      itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC, from: `${TABLE}&postePlan=${PLAN_RDC}` })))],
  ])("drops an analysis that opens after the member moved %s", async (_, move) => {
    let answer: (value: unknown) => void = () => undefined;
    analysisActions.openAnalysisPerimeterAction.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    choose("Ce plan");
    await settle();
    choose("Cette analyse");
    await settle();
    expect(screen.getByTestId("poste-detail-ouverture")).toHaveTextContent("Ouverture de l’analyse…");
    await move();
    await settle();
    const left = window.location.href;
    const entries = window.history.length;
    const opened = await rdcAnalysis();
    await act(async () => { answer({ ok: true, data: opened }); });
    await settle();
    expect(window.location.href).toBe(left);
    expect(window.history.length).toBe(entries);
    expect(here().has("posteAnalyse")).toBe(false);
    expect(screen.queryByTestId("poste-detail-ouverture")).toBeNull();
    // Re-check of the branch: that opening, never shown, is not kept either. Asked again later, the analysis is opened
    // anew, its list as it is then (decisions taken meanwhile included), never as the answer left behind had it.
    choose("Cette analyse");
    await settle();
    expect(analysisActions.openAnalysisPerimeterAction).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("poste-detail-ouverture")).toHaveTextContent("Ouverture de l’analyse…");
  });

  // Review of the branch (finding 6a): why an analysis could not be opened was still said after the member moved on.
  it("no longer says why an analysis could not be opened once the member moved on", async () => {
    analysisActions.openAnalysisPerimeterAction.mockResolvedValue({ ok: false, status: 404, message: "Cette analyse ne liste pas ce poste." });
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    choose("Ce plan");
    await settle();
    choose("Cette analyse");
    await settle();
    expect(screen.getByTestId("poste-detail-ouverture")).toHaveTextContent("Cette analyse ne liste pas ce poste.");
    await act(async () => { window.history.back(); });
    await settle();
    expect(screen.queryByTestId("poste-detail-ouverture")).toBeNull();
  });

  // Review of the branch (finding 6b): a decision's notice belongs to the perimeter it was taken in.
  it("leaves a decision's notice in the perimeter it was taken in", async () => {
    scenario = { ...scenario, readings: DETAIL_READINGS.map((reading) => (reading.itemId === ITEMS.basin && reading.planKey === PLAN_RDC
      ? { ...reading, decision: null, decisionRevision: 0 } : reading)) };
    client.sendItemReviewCommand.mockResolvedValue({ outcome: "applied", applied: [{ itemId: ITEMS.basin, label: "x", answers: 1 }], skipped: [] });
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: "Écarter" }));
    fireEvent.click(dialog().getByRole("radio", { name: "Doublon" }));
    fireEvent.click(dialog().getByRole("button", { name: "Écarter 1 poste" }));
    await settle();
    expect(screen.getByTestId("poste-detail-decision")).toHaveTextContent("Poste écarté.");
    choose("Ce plan");
    await settle();
    expect(screen.queryByTestId("poste-detail-decision")).toBeNull();
  });

  // Review of the branch (finding 6c): the suivi's way back is the server's opening's; another analysis opened by a
  // navigation of the router, not from the suivi, has none.
  it("follows the suivi's way back of the analysis the server opened last", async () => {
    const first = await rdcAnalysis();
    const navigation = { selectionKey: `job:${JOB_RDC}`, returnHref: `/dashboard/affaires/${DETAIL_PROJECT}?view=takeoff`, resumeItemId: null };
    const opened = openAnalysis(first, JOB_RDC, navigation);
    await settle();
    // The trail's way back names the suivi and leads there; a press replaces the page by the router.
    expect(backStep()).toHaveAccessibleName("Suivi des analyses");
    expect(backStep()).toHaveAttribute("href", navigation.returnHref);
    fireEvent.click(backStep());
    expect(replace).toHaveBeenLastCalledWith(navigation.returnHref);
    const other = { ...await rdcAnalysis(), jobId: JOB_EARLIER };
    const params = new URLSearchParams({ poste: ITEMS.basin, plan: PLAN_RDC, lecture: JOB_EARLIER, postePlan: PLAN_RDC, posteAnalyse: JOB_EARLIER });
    act(() => window.history.replaceState(null, "", `/dashboard/affaires/${DETAIL_PROJECT}/takeoff?${params}`));
    opened.rerender(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" analysis={other} reviewNavigation={null}
      trail={TRAIL} />);
    await settle();
    expect(backStep()).toHaveAccessibleName("Métrés");
    expect(backStep().getAttribute("href")).toMatch(new RegExp(`^/dashboard/affaires/${DETAIL_PROJECT}/takeoff\\?`));
  });

  it("opens another plan of the item's tabs on the same route, the way back returning to the plan left", async () => {
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    expect(getDocument).toHaveBeenCalledTimes(1);
    const entries = window.history.length;
    fireEvent.click(within(screen.getByRole("tablist", { name: "Plans du poste" })).getByRole("tab", { name: /^Plan R\+1/ }));
    await settle();
    expect(push).not.toHaveBeenCalled();
    expect(window.history.length).toBe(entries + 1);
    expect([here().get("plan"), here().get("lecture")]).toEqual([PLAN_R1, JOB_R1]);
    expect(getDocument).toHaveBeenCalledTimes(2);
    expect(getDocument).toHaveBeenLastCalledWith(expect.objectContaining({ url: `/api/takeoff/jobs/${JOB_R1}/vector-plans/${COPY_R1}` }));
    await act(async () => { window.history.back(); });
    await settle();
    expect([here().get("plan"), here().get("lecture")]).toEqual([PLAN_RDC, JOB_RDC]);
  });
});

// Review of #483, first independent review: its cases, written before the fixes. The page's address moves as Next moves it
// (`go`: history.replaceState, which the search parameters follow) where the review set the mocked parameters and
// rendered again; the assertions are the review's.
describe("TakeoffItemDetailScreen, review of #483", () => {
  const go = (href: string) => act(() => {
    const url = new URL(href, "https://app.test");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  });
  const setAside = async () => {
    fireEvent.click(evidence().getByRole("button", { name: "Écarter" }));
    fireEvent.click(dialog().getByRole("radio", { name: "Doublon" }));
    fireEvent.click(dialog().getByRole("button", { name: "Écarter 1 poste" }));
    await settle();
  };

  it("keeps the refreshed target in the table scope after a stale refusal", async () => {
    client.sendItemReviewCommand.mockRejectedValue(new TakeoffApiError("stale", 409, { stale: [{ itemId: ITEMS.basin, label: "Lavabo" }] },
      "TAKEOFF_ITEM_REVIEW_STALE"));
    open(ITEMS.basin, PLAN_R1, JOB_R1, "postePlan=" + PLAN_R1);
    await settle();
    scenario.readings = scenario.readings.map((r) => r.itemId === ITEMS.basin && r.planKey === PLAN_R1 ? { ...r, decisionRevision: r.decisionRevision + 1 } : r);
    await setAside(); await setAside();
    expect(client.sendItemReviewCommand.mock.calls.map((args) => args[1].targets[0].answers.length)).toEqual([1, 1]);
    // The retry names the item as read again after the refusal: its plan's answer, at its new decision revision.
    const reread = tableOf({ scope: { kind: "plan", planKey: PLAN_R1 } }).page.lines.find(({ itemId }) => itemId === ITEMS.basin)!;
    expect(client.sendItemReviewCommand.mock.calls[1]![1].targets).toEqual([reread.targets]);
    expect(client.sendItemReviewCommand.mock.calls[0]![1].targets).not.toEqual([reread.targets]);
  });

  it("withdraws a line that went missing on the stale reread", async () => {
    client.sendItemReviewCommand.mockRejectedValue(new TakeoffApiError("stale", 409, { stale: [{ itemId: ITEMS.basin, label: "Lavabo" }] },
      "TAKEOFF_ITEM_REVIEW_STALE"));
    client.fetchItemLine.mockRejectedValue(new TakeoffApiError("introuvable", 404, null, "NOT_FOUND"));
    open(ITEMS.basin, PLAN_R1, JOB_R1);
    await settle(); await setAside();
    expect(screen.queryByRole("group", { name: "Décider du poste" }) === null).toBe(true);
  });

  it("applies the latest canReview when refreshing a line", async () => {
    client.sendItemReviewCommand.mockResolvedValue({ applied: [], skipped: [] });
    open(ITEMS.basin, PLAN_R1, JOB_R1);
    await settle(); scenario.canReview = false; await setAside();
    expect(screen.queryByRole("group", { name: "Décider du poste" }) === null).toBe(true);
  });

  it("offers no keyboard decision under a historical reading", async () => {
    open(ITEMS.basin, PLAN_RDC, JOB_EARLIER, `postePlan=${PLAN_RDC}`);
    await settle();
    expect(details("Preuve").getByText(/Lecture antérieure du poste/)).toBeTruthy();
    await closeDetails();
    expect(evidence().queryByRole("textbox", { name: "Quantité retenue" })).toBeNull();
    fireEvent.keyDown(list(), { key: "F2" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(list(), { key: "e" });
    const activeDialog = screen.queryByRole("dialog");
    if (activeDialog) {
      fireEvent.click(dialog().getByRole("radio", { name: "Doublon" }));
      fireEvent.click(dialog().getByRole("button", { name: "Écarter 1 poste" }));
      await settle();
    }
    expect(client.sendItemReviewCommand.mock.calls.map((args) => args[1].targets[0].answers.map((a: { answerId: string }) => a.answerId))).toEqual([]);
  });

  it("keeps older journal pages with the item they belong to", async () => {
    client.fetchItemHistory.mockImplementation(async (projectId: string, itemId: string, { offset }: { offset: number }) => ({
      projectId, itemId, offset, limit: 20, hasMore: itemId === ITEMS.basin && offset === 0, names: {},
      events: offset ? [{ id: 123, event: "set_aside", at: "2026-11-21T10:00:00.000Z", actorId: "operator", planKey: null,
        after: { reason: "duplicate", note: "Basin journal only" } }] : [],
    }));
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    fireEvent.click(await details("Historique").findByRole("button", { name: "Événements plus anciens" }));
    await settle();
    expect(details("Historique").getByText(/Basin journal only/)).toBeTruthy();
    go(takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC, from: TABLE }));
    await settle();
    expect(evidence().getByRole("heading", { name: "Siphon de sol" })).toBeTruthy();
    expect(details("Historique").queryByText(/Basin journal only/) === null).toBe(true);
  });

  it("closes an operator's pending dialog when the screen receives a reader identity", async () => {
    const wrapper = open(ITEMS.homonym, PLAN_R1, JOB_R1);
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: /^Valider/ }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    scenario.canReview = false;
    wrapper.rerender(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:reader" />);
    await settle();
    expect(screen.queryByRole("dialog") === null).toBe(true);
  });

  it("keeps an old dossier bookmark from presenting today's decision against replacement bytes", async () => {
    go(takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: ITEMS.basin, source: { documentId: PLAN_RDC, generation: null } }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, data: planViews()[":" + PLAN_RDC] }), { status: 200 })));
    render(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" />);
    await settle();
    const offered = evidence().queryByRole("button", { name: "Écarter" }) !== null;
    expect({ saidUnread: evidence().queryByText(/aucune analyse n’a encore lu ce poste sur ce plan/) !== null, offered })
      .not.toEqual({ saidUnread: true, offered: true });
  });

  it("invalidates a pending confirmation when another item address arrives", async () => {
    open(ITEMS.basin, PLAN_R1, JOB_R1);
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: "Écarter" }));
    fireEvent.click(dialog().getByRole("radio", { name: "Doublon" }));
    go(takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC, from: TABLE }));
    await settle();
    expect(screen.getByText("Siphon de sol", { selector: "h2" })).toBeTruthy();
    const ok = screen.queryByRole("button", { name: "Écarter 1 poste" });
    if (ok) { fireEvent.click(ok); await settle(); }
    expect(client.sendItemReviewCommand.mock.calls.map((args) => args[1].targets[0].itemId)).toEqual([]);
  });

  it("retains the fresh decision on A after reviewing B and returning to A", async () => {
    client.sendItemReviewCommand.mockImplementation(async (_project: string, cmd: { targets: Array<{ itemId: string }> }) => {
      const id = cmd.targets[0]!.itemId;
      scenario.readings = scenario.readings.map((r) => r.itemId === id ? { ...r, decisionRevision: r.decisionRevision + 1,
        decision: { kind: "set_aside" as const, reason: "duplicate" as const, note: null, actorId: "operator", at: "2026-11-22T10:00:00Z",
          revision: r.decisionRevision + 1 } } : r);
      return { applied: [{ itemId: id }], skipped: [] };
    });
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    const show = async (itemId: string) => {
      go(takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId, planKey: PLAN_RDC, jobId: JOB_RDC, from: TABLE }));
      await settle();
    };
    await settle(); await setAside();
    expect(evidence().queryByRole("button", { name: "Écarter" })).toBeNull();
    await show(ITEMS.notFound); await setAside();
    await show(ITEMS.basin);
    expect(evidence().queryByRole("button", { name: "Écarter" }) === null).toBe(true);
  });
});

// Review of #483, automated review of 3b1ac6e6 (written before the fix): « Inclure l’hypothèse » sends at once; the member
// moved to another item before the answer, and the read that follows a command read the item shown, not the command's.
// Back on the first item, its line was the old one (the hypothesis still to include, its old revisions).
describe("TakeoffItemDetailScreen, a command that ends after the member moved", () => {
  it("reads again the command's item, and keeps its line, whichever item is shown when the command ends", async () => {
    const entry = (included: boolean, revision: number): ItemEntryView => ({ itemId: ITEMS.basin, scope: "affaire", planKey: null, revision,
      quantity: 5, unit: "u", category: "hypothesis", note: "Cinq lavabos supposés au sous-sol (fictif).", included,
      actorId: "operator", at: "2026-11-22T09:00:00.000Z", previous: null });
    scenario = { ...scenario, entries: [entry(false, 1)] };
    let release: () => void = () => undefined;
    client.sendItemReviewCommand.mockImplementation(() => new Promise((resolve) => {
      release = () => {
        scenario = { ...scenario, entries: [entry(true, 2)] };
        resolve({ outcome: "applied", applied: [{ itemId: ITEMS.basin, label: "Lavabo céramique", answers: 0 }], skipped: [] });
      };
    }));
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    const options = () => within(list()).getAllByRole("option");
    expect(evidence().getByText(/hypothèse non incluse/)).toBeTruthy();
    fireEvent.click(evidence().getByRole("button", { name: "Inclure l’hypothèse" }));
    expect(client.sendItemReviewCommand).toHaveBeenCalledTimes(1);
    fireEvent.click(options().find((option) => option.textContent?.startsWith("Siphon de sol"))!);
    await settle();
    expect(evidence().getByRole("heading", { name: "Siphon de sol" })).toBeTruthy();
    await act(async () => { release(); });
    await settle();
    expect(client.fetchItemLine.mock.calls.map(([, itemId]) => itemId)).toContain(ITEMS.basin);
    // The basin (5 u in all, over 2 plans), not its homonym of the caretaker’s flat (1 u).
    fireEvent.click(options().find((option) => option.textContent?.startsWith("Lavabo céramique") && option.textContent.includes("5 u"))!);
    await settle();
    expect(evidence().getByRole("heading", { name: "Lavabo céramique" })).toBeTruthy();
    expect(evidence().queryByText(/hypothèse non incluse/)).toBeNull();
    expect(evidence().queryByRole("button", { name: "Inclure l’hypothèse" })).toBeNull();
  });
});

// Review of #483, the check of the fixes (written before the fix): « Annuler » stayed enabled on a confirmation whose
// command was sent, as if it could cancel it. Its answer closes it; nothing else does meanwhile.
describe("TakeoffItemDetailScreen, a confirmation under way", () => {
  it("cannot be closed while its command is under way, names its item, and closes with its own answer", async () => {
    const sent = Promise.withResolvers<void>();
    client.sendItemReviewCommand.mockImplementationOnce(async () => { await sent.promise; return { outcome: "applied", applied: [], skipped: [] }; });
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: "Écarter" }));
    expect(dialog().getByText(/« Lavabo céramique » · Portée : toute l’affaire/)).toBeTruthy();
    fireEvent.click(dialog().getByRole("radio", { name: "Doublon" }));
    fireEvent.click(dialog().getByRole("button", { name: "Écarter 1 poste" }));
    await settle();
    expect(dialog().getByRole("button", { name: "Annuler" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await settle();
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => sent.resolve());
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

// Review of #483, automated review of 24f59de6 (written before the fix): A's read after its command was still pending when
// a command on B ended; the new read cancelled A's, so A kept its old line. Reads of different items live until they end.
describe("TakeoffItemDetailScreen, reads of two items that overlap", () => {
  it("keeps the line of each item its command read again, when the reads overlap", async () => {
    const entry = (itemId: string, included: boolean, revision: number): ItemEntryView => ({ itemId, scope: "affaire", planKey: null,
      revision, quantity: 2, unit: "u", category: "hypothesis", note: "Hypothèse fictive à inclure.", included, actorId: "operator",
      at: "2026-11-22T09:00:00.000Z", previous: null });
    scenario = { ...scenario, entries: [entry(ITEMS.basin, false, 1), entry(ITEMS.notFound, false, 1)] };
    client.sendItemReviewCommand.mockImplementation(async (_project: string, command: { targets: Array<{ itemId: string }> }) => {
      const id = command.targets[0]!.itemId;
      scenario = { ...scenario, entries: scenario.entries!.map((value) => (value.itemId === id ? entry(id, true, 2) : value)) };
      return { outcome: "applied", applied: [{ itemId: id, label: "x", answers: 0 }], skipped: [] };
    });
    const heldA = Promise.withResolvers<void>();
    const readLine = client.fetchItemLine.getMockImplementation()!;
    client.fetchItemLine.mockImplementation(async (projectId: string, itemId: string) => {
      if (itemId === ITEMS.basin) await heldA.promise;
      return readLine(projectId, itemId);
    });
    open(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    const options = () => within(list()).getAllByRole("option");
    fireEvent.click(evidence().getByRole("button", { name: "Inclure l’hypothèse" }));
    await settle();
    fireEvent.click(options().find((option) => option.textContent?.startsWith("Siphon de sol"))!);
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: "Inclure l’hypothèse" }));
    await settle();
    expect(evidence().queryByText(/hypothèse non incluse/)).toBeNull();
    await act(async () => heldA.resolve());
    await settle();
    fireEvent.click(options().find((option) => option.textContent?.startsWith("Lavabo céramique") && option.textContent.includes("5 u"))!);
    await settle();
    expect(evidence().getByRole("heading", { name: "Lavabo céramique" })).toBeTruthy();
    expect(evidence().queryByText(/hypothèse non incluse/)).toBeNull();
    expect(evidence().queryByRole("button", { name: "Inclure l’hypothèse" })).toBeNull();
  });
});

// Review of #483, the check of the fixes (its cases, written before these changes and kept as written): a completion that
// ends after the member moved acts on what started it, never on what is shown now.
describe("TakeoffItemDetailScreen, check of #483", () => {
  const changeAddress = (itemId: string, planKey = PLAN_RDC, jobId = JOB_RDC, from = TABLE) =>
    act(() => window.history.replaceState(null, "", takeoffItemDetailHref({projectId: DETAIL_PROJECT, itemId, planKey, jobId, from})));
  const beginAside = () => {
    fireEvent.click(evidence().getByRole("button", {name:"Écarter"}));
    fireEvent.click(dialog().getByRole("radio", {name:"Doublon"}));
    fireEvent.click(dialog().getByRole("button",{name:"Écarter 1 poste"}));
  };
  async function slowDecision() {
    const sent = Promise.withResolvers<void>();
    client.sendItemReviewCommand.mockImplementationOnce(async () => {
      await sent.promise;
      scenario.readings = scenario.readings.map(r => r.itemId !== ITEMS.basin ? r : { ...r, decisionRevision: r.decisionRevision + 1,
        decision: { kind: "set_aside", reason: "duplicate", note: null, actorId: JOB_RDC, at: "2026-11-22T09:00:00Z", revision:r.decisionRevision+1 } });
      return {applied:[{itemId:ITEMS.basin}],skipped:[]};
    });
    open(ITEMS.basin,PLAN_RDC,JOB_RDC);
    await settle(); beginAside();
    // The slow request has already been submitted. (Adapted to the closing changes: « Annuler » no longer closes a
    // confirmation whose command is under way, it is disabled and the queue stays behind the dialog; the member reaches B
    // by its address, a link or the router, which drops the confirmation.)
    expect(dialog().getByRole("button",{name:"Annuler"})).toBeDisabled();
    changeAddress(ITEMS.notFound);
    await settle();
    expect(evidence().getByRole("heading",{name:"Siphon de sol"})).toBeTruthy();
    return sent;
  }
  it("rereads the item actually decided when A finishes under B", async () => {
    const sent = await slowDecision();
    await act(async () => sent.resolve()); await settle();
    const ids=client.fetchItemLine.mock.calls.map(([,item])=>item);
    fireEvent.click(within(list()).getAllByRole("option")[0]!);
    await settle();
    expect({readA:ids.includes(ITEMS.basin), readB:ids.includes(ITEMS.notFound), staleAside:!!evidence().queryByRole("button",{name:"Écarter"})})
      .toEqual({readA:true,readB:false,staleAside:false});
  });
  it("keeps B's typed quantity when A finishes", async () => {
    const sent = await slowDecision();
    fireEvent.click(evidence().getByRole("button",{name:"Saisir une quantité"}));
    fireEvent.change(dialog().getByLabelText("Quantité"),{target:{value:"2,75"}});
    expect(dialog().getByLabelText("Quantité")).toHaveValue("2,75");
    await act(async () => sent.resolve()); await settle();
    expect(screen.queryByLabelText("Quantité")).toHaveValue("2,75");
  });
  it("honours canReview false on a scoped page even when the item dropped out during the reread", async () => {
    const from="postePlan="+PLAN_RDC;
    open(ITEMS.basin,PLAN_RDC,JOB_RDC,from); await settle();
    client.sendItemReviewCommand.mockRejectedValueOnce(new TakeoffApiError("stale",409,{stale:[{itemId:ITEMS.basin,label:"x"}]},"TAKEOFF_ITEM_REVIEW_STALE"));
    // A vanished; B is on the SAME frozen page. The new page says this viewer is now a reader.
    scenario.canReview=false;
    scenario.readings=scenario.readings.filter(r=>r.itemId!==ITEMS.basin);
    const late=Promise.withResolvers<void>();
    client.fetchItemTable.mockImplementationOnce(async (_project,address)=>{await late.promise;return tableOf(address)});
    beginAside(); await settle();
    fireEvent.click(within(list()).getByRole("option",{name:/Siphon de sol/})); await settle();
    await act(async()=>late.resolve()); await settle();
    expect(evidence().getByRole("heading",{name:"Siphon de sol"})).toBeTruthy();
    const offered=!!evidence().queryByRole("group",{name:"Décider du poste"});
    fireEvent.keyDown(list(),{key:"e"});
    expect({offered,dialog:!!screen.queryByRole("dialog")}).toEqual({offered:false,dialog:false});
  });
  it.each(["reading","scope"])("cancels a dialog when its %s changes", async kind=>{
    open(ITEMS.basin,PLAN_RDC,JOB_RDC); await settle();
    fireEvent.click(evidence().getByRole("button",{name:"Écarter"}));
    changeAddress(ITEMS.basin, kind==="reading"?PLAN_R1:PLAN_RDC, kind==="reading"?JOB_R1:JOB_RDC, kind==="scope"?"postePlan="+PLAN_RDC:TABLE);
    await settle(); expect(screen.queryByRole("dialog")).toBeNull(); expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });
  it("discards an A journal page that resolves after B is already shown", async ()=>{
    const release=Promise.withResolvers<void>();
    client.fetchItemHistory.mockImplementation(async (projectId,itemId,{offset})=>{
      if(offset) await release.promise;
      return {projectId,itemId,offset,limit:20,hasMore:!offset && itemId===ITEMS.basin,names:{},events:offset?[{id:99,event:"set_aside",at:"2026-11-22T09:00:00Z",actorId:JOB_RDC,planKey:null,after:{reason:"duplicate",note:"Only A late"}}]:[]};
    });
    open(ITEMS.basin,PLAN_RDC,JOB_RDC); await settle();
    fireEvent.click(await details("Historique").findByRole("button",{name:"Événements plus anciens"}));
    changeAddress(ITEMS.notFound); await settle();
    await act(async()=>release.resolve()); await settle();
    expect(evidence().getByRole("heading",{name:"Siphon de sol"})).toBeTruthy();
    expect(screen.queryByText(/Only A late/)).toBeNull();
  });
  it("does not attribute a different job to this item when the server says that plan was never read by it", async ()=>{
    open(ITEMS.basin,PLAN_R1,JOB_RDC); await settle();
    expect(screen.getByText(/Ce plan est introuvable pour ce poste/)).toBeTruthy();
    // The label would be said in « Détails du poste », its « Preuve »: read there, open, which says the reading unproven.
    const proof = details("Preuve");
    expect(proof.getByText("Cette lecture n’a pas pu être vérifiée pour ce poste.")).toBeTruthy();
    expect(proof.queryByText(/Lecture antérieure du poste sur ce plan/)).toBeNull();
  });
  it("does not send even an otherwise eligible hypothesis on an earlier reading", async()=>{
    client.fetchItemTable.mockImplementation(async (_project, req) => fixtureItemTable({items:DETAIL_ITEMS, readings:DETAIL_READINGS, plans:DETAIL_PLANS,
      entries:[{itemId:ITEMS.basin,scope:"affaire",planKey:null,revision:1,quantity:2,unit:"u",category:"hypothesis",note:"a hypothesis",included:false,actorId:JOB_RDC,at:"2026-11-22T09:00:00Z",previous:null}],...req}));
    open(ITEMS.basin, PLAN_RDC,JOB_EARLIER); await settle();
    fireEvent.keyDown(list(),{key:"i"});
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
    changeAddress(ITEMS.basin); await settle();
    client.sendItemReviewCommand.mockResolvedValue({applied:[],skipped:[]});
    fireEvent.keyDown(list(),{key:"i"}); await settle();
    expect(client.sendItemReviewCommand).toHaveBeenCalledWith(DETAIL_PROJECT,expect.objectContaining({gesture:"include_entry"}));
  });
  it("focuses an item after page one and removes a line absent from the plan",async()=>{
    const {itemTableDetailSource}=await import("@/lib/takeoff/item-detail-client");
    const {fixtureItemId}=await import("@/lib/takeoff/item-table.test-fixtures");
    const items=Array.from({length:52},(_,i)=>({...DETAIL_ITEMS[1]!,id:fixtureItemId(i),position:i}));
    let readings=items.map(i=>({...DETAIL_READINGS[2]!,itemId:i.id,decisionRevision:i.position+1}));
    let pageOffset=-1;
    client.fetchItemTable.mockImplementation(async (_project,req)=>{
      const table=fixtureItemTable({items,readings,plans:DETAIL_PLANS,...req});
      pageOffset=table.page.offset;
      return table;
    });
    const src=itemTableDetailSource(DETAIL_PROJECT,{scope:{kind:"plan",planKey:PLAN_RDC},filter:{states:["measured"]},offset:0,limit:25,focusItemId:null});
    const id=items[51]!.id;
    const r=await src.readLine(id);
    expect(pageOffset).toBe(50);
    expect(r?.line?.targets).toMatchObject({itemId:id,answers:[{decisionRevision:52}]});
    expect(r?.line?.eligibility.enter_quantity.eligible).toBe(true);
    readings=readings.filter(r=>r.itemId!==id);
    // The item absent from the plan's scope; the reply's right is kept (case 3 of the closing brief).
    expect((await src.readLine(id))?.line).toBeNull();
    expect(client.fetchItemLine).not.toHaveBeenCalled();
  });
  it("confirms with latest revisions of the same item after a reread arrives",async()=>{
    const late=Promise.withResolvers<void>();
    client.sendItemReviewCommand.mockResolvedValue({applied:[],skipped:[]});
    open(ITEMS.basin,PLAN_RDC,JOB_RDC);await settle();
    const readLine=client.fetchItemLine.getMockImplementation()!;
    client.fetchItemLine.mockImplementationOnce(async(...args)=>{await late.promise;return readLine(...args)});
    beginAside(); await settle();
    fireEvent.click(evidence().getByRole("button",{name:"Écarter"}));
    fireEvent.click(dialog().getByRole("radio",{name:"Doublon"}));
    scenario.readings=scenario.readings.map(r=>r.itemId===ITEMS.basin?{...r,decisionRevision:r.decisionRevision+4}:r);
    await act(async()=>late.resolve());await settle();
    fireEvent.click(dialog().getByRole("button",{name:"Écarter 1 poste"}));await settle();
    const revised=tableOf().page.lines.find(l=>l.itemId===ITEMS.basin)!;
    expect(client.sendItemReviewCommand.mock.calls[1]![1].targets).toEqual([revised.targets]);
    expect(client.sendItemReviewCommand.mock.calls[0]![1].targets).not.toEqual([revised.targets]);
  });
  it("discards a late denial from the previous viewer's older journal page", async()=>{
    const late=Promise.withResolvers<void>();
    client.fetchItemHistory.mockImplementation(async (projectId,itemId,{offset})=>{
      if(offset) {await late.promise; throw new TakeoffApiError("Old session expired",401,null,"UNAUTHORIZED"); }
      return {projectId,itemId,events:[],offset,limit:20,hasMore:itemId===ITEMS.basin,names:{}};
    });
    const w=open(ITEMS.basin,PLAN_RDC,JOB_RDC); await settle();
    fireEvent.click(await details("Historique").findByRole("button",{name:"Événements plus anciens"}));
    changeAddress(ITEMS.notFound); w.rerender(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:new-member" />);
    await settle();
    expect(evidence().getByRole("heading",{name:"Siphon de sol"})).toBeTruthy();
    await act(async()=>late.resolve());await settle();
    expect(screen.queryByTestId("poste-detail-refus")).toBeNull();
  });
  it("waits for proof before calling another item's job on the shared plan this item's earlier reading", async()=>{
    const late=Promise.withResolvers<void>();
    vi.stubGlobal("fetch",vi.fn(async()=>{
      await late.promise;
      return new Response(JSON.stringify({ok:false,error:{code:"TAKEOFF_ITEM_DETAIL_READING_NOT_FOUND"}}),{status:404});
    }));
    open(ITEMS.basin,PLAN_RDC,JOB_EARLIER); await settle();
    // While the proof is read, « Détails du poste », its « Preuve », says so and never calls the job this item's earlier reading.
    const proof=details("Preuve");
    expect(proof.getByText("Vérification de cette lecture pour ce poste…")).toBeTruthy();
    expect(proof.queryByText(/Lecture antérieure du poste sur ce plan/)).toBeNull();
    await act(async()=>late.resolve());await settle();
    expect(screen.getByText("Ce lien ne désigne pas une lecture de ce poste.")).toBeTruthy();
  });
  it("ignores Enter while IME composition is active in the quantity dialog", async () => {
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC);
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: "Saisir une quantité" }));
    const quantityInput = dialog().getByLabelText("Quantité");
    fireEvent.change(quantityInput, { target: { value: "2,5" } });
    fireEvent.keyDown(quantityInput, { key: "Enter", isComposing: true });
    fireEvent.keyDown(quantityInput, { key: "Enter", keyCode: 229 });
    expect(dialog().getByRole("button", { name: "Continuer" })).toBeInTheDocument();
    fireEvent.keyDown(quantityInput, { key: "Enter" });
    expect(dialog().getByLabelText("Source de la quantité")).toBeInTheDocument();
  });

  it("draws the sealed PDF for an old dossier bookmark naming a measured piece",async()=>{
    const {COPY_RDC}=await import("@/lib/takeoff/item-detail.test-fixtures");
    act(()=>window.history.replaceState(null,"",takeoffItemDetailHref({projectId:DETAIL_PROJECT,itemId:ITEMS.basin,source:{documentId:PLAN_RDC,generation:"2"}})));
    render(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member"/>,{wrapper:FreshCache});
    await settle();
    expect(getDocument).toHaveBeenCalledWith(expect.objectContaining({url:`/api/takeoff/jobs/${JOB_RDC}/vector-plans/${COPY_RDC}`}));
  });
});

describe("the retention panel checks the current measure", () => {
  const expiry = "Les éléments sur lesquels vous aviez retenu cette mesure ont changé. Vérifiez la mesure à nouveau.";
  const basin = DETAIL_READINGS.find(row => row.itemId === ITEMS.basin && row.planKey === PLAN_RDC)!;
  const retained: MeasureReview = {
    answer_id: basin.answer!.answerId, item_id: ITEMS.basin, plan_id: PLAN_RDC, revision: "a".repeat(64), decision_revision: 1,
    quantity: 3, unit: "u", expected_unit: "u", reference: 1, gap: 2, gap_required: true,
    previously_retained: true, effective_decision: "accepted", retained: { quantity: 3, unit: "u" }, reason: "already_decided",
    confidence_threshold: 0.5, rules_required: false, proof_required: false, rows: [],
  };
  function show() { return open(ITEMS.basin, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}`); }
  function expectNoAcceptance() {
    expect(evidence().queryByText(/^Retenu sur ce plan/)).toBeNull();
    expect(evidence().queryByText(/^Quantité retenue : [0-9]/)).toBeNull();
    expect(details("Preuve").queryByText(/^Accepté par /)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Détails du poste" }));
  }
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("reads the review again when the window regains focus, under the application's SWR settings", async () => {
    // Date and the timers are SWR's: the focus throttle and the dedupe window are passed as a member coming back would.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
    const read = vi.spyOn(itemClient, "fetchMeasureReview").mockResolvedValue(retained);
    const url = new URL(takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: ITEMS.basin, planKey: PLAN_RDC, jobId: JOB_RDC,
      from: `postePlan=${PLAN_RDC}` }), "https://app.test");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    render(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" />, { wrapper: ({ children }) =>
      <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map() }}>{children}</SWRConfig> });
    await screen.findByText("Retenu sur ce plan · 3 u");
    const readsBefore = read.mock.calls.length;
    // Another session changed the measured row while the detail stayed mounted.
    read.mockResolvedValue({ ...retained, revision: "b".repeat(64), quantity: 4, gap: 3, effective_decision: null, retained: null,
      reason: null });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(read).toHaveBeenCalledTimes(readsBefore);
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(readsBefore + 1));
    expect(read).toHaveBeenLastCalledWith(DETAIL_PROJECT, basin.answer!.answerId);
    expect(await evidence().findByText("Quantité observée · 4 u")).toBeInTheDocument();
    expect(evidence().getByText(expiry)).toBeInTheDocument();
    expectNoAcceptance();
  });

  it("withdraws cached acceptance on a failed re-read and checks again on retry", async () => {
    const read = vi.spyOn(itemClient, "fetchMeasureReview").mockResolvedValue(retained);
    show();
    await screen.findByText("Retenu sur ce plan · 3 u");
    const recheck = Promise.withResolvers<MeasureReview>();
    read.mockReturnValueOnce(recheck.promise);
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(evidence().getByText("Vérification de la décision sur cette mesure…")).toBeInTheDocument();
    expectNoAcceptance();
    expect(evidence().queryByRole("button", { name: "Retenir cette mesure" })).toBeNull();
    await act(async () => recheck.reject(new Error("Lecture interrompue")));
    await screen.findByText("Impossible de vérifier la décision sur cette mesure.");
    expectNoAcceptance();
    expect(evidence().queryByRole("button", { name: "Retenir cette mesure" })).toBeNull();
    fireEvent.click(evidence().getByRole("button", { name: "Relire la mesure" }));
    await screen.findByText("Retenu sur ce plan · 3 u");
  });

  it("keeps the justification draft when the same poste is checked again", async () => {
    scenario.readings = DETAIL_READINGS.map(reading => reading.itemId === ITEMS.notFound && reading.planKey === PLAN_RDC
      ? { ...reading, verifiedMarks: { revision: 1, verified: true, counted: true, quantity: 1, unit: "u", pages: [1] } } : reading);
    const line = tableOf().page.lines.find(({ itemId }) => itemId === ITEMS.notFound)!;
    const measure = fixtureMeasureReview(line.readings.find(({ planKey }) => planKey === PLAN_RDC)!.answer!.answerId, scenario.readings);
    const review = vi.spyOn(itemClient, "fetchMeasureReview").mockResolvedValue(measure);
    client.fetchFrozenItemSelection.mockResolvedValueOnce({ items: [{ itemId: line.itemId, target: line.targets, entryPlans: entryPlans(line),
      eligible: ["enter_quantity"], wholeEntry: null }] });
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}`);
    fireEvent.click(await screen.findByRole("button", { name: "Saisir une quantité" }));
    fireEvent.change(dialog().getByLabelText("Quantité"), { target: { value: "2,5" } });
    fireEvent.click(dialog().getByRole("button", { name: "Continuer" }));
    const note = await dialog().findByLabelText("Note (facultative)");
    fireEvent.change(note, { target: { value: "Contrôlé sur place" } });

    const recheck = Promise.withResolvers<MeasureReview>();
    review.mockReturnValueOnce(recheck.promise);
    act(() => window.dispatchEvent(new Event("focus")));
    // The dialog is modal: the window behind it is read, not reached.
    await screen.findByText("Vérification de la décision sur cette mesure…");
    expect(dialog().getByLabelText("Note (facultative)")).toHaveValue("Contrôlé sur place");
    await act(async () => recheck.resolve(measure));
    await settle();
    expect(dialog().getByLabelText("Note (facultative)")).toHaveValue("Contrôlé sur place");
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  it("withdraws the accepted amount when a different verified count requires a quantity choice", async () => {
    const read = vi.spyOn(itemClient, "fetchMeasureReview").mockResolvedValue(retained);
    show();
    await screen.findByText("Retenu sur ce plan · 3 u");
    read.mockResolvedValue({ ...retained, revision: "b".repeat(64), reason: "quantity_choice", effective_decision: null, retained: null });
    act(() => window.dispatchEvent(new Event("focus")));
    await screen.findByText("Choisissez la source de quantité dans le détail du comptage.");
    expectNoAcceptance();
    expect(evidence().getByText(expiry)).toBeInTheDocument();
  });

  it("checks the state while the first review is pending and then shows why the decision expired", async () => {
    const pending = Promise.withResolvers<MeasureReview>();
    const read = vi.spyOn(itemClient, "fetchMeasureReview").mockReturnValue(pending.promise);
    scenario.readings = [{ ...basin, decision: null }];
    show();
    await screen.findByRole("heading", { name: "Lavabo céramique" });
    expect(evidence().getByText("Vérification de la décision sur cette mesure…")).toBeInTheDocument();
    expectNoAcceptance();
    expect(evidence().queryByRole("button", { name: "Retenir cette mesure" })).toBeNull();
    await act(async () => pending.resolve({ ...retained, quantity: 4, gap: 3, effective_decision: null, retained: null, reason: null }));
    expect(evidence().getByText(expiry)).toBeInTheDocument();
    expect(evidence().getByText("Quantité observée · 4 u")).toBeInTheDocument();
    // The poste still has no decision when the next review confirms a new individual acceptance.
    read.mockResolvedValue({ ...retained, revision: "c".repeat(64), decision_revision: 2, quantity: 4,
      gap: 3, retained: { quantity: 4, unit: "u" } });
    act(() => window.dispatchEvent(new Event("focus")));
    await screen.findByText("Retenu sur ce plan · 4 u");
    expect(evidence().queryByText(expiry)).toBeNull();
  });
});

it("keeps F2's uncertain entry and retries the identical command before refreshing its detail", async () => {
  client.sendItemReviewCommand.mockRejectedValueOnce(new TypeError("response lost"))
    .mockResolvedValue({ outcome: "replayed", applied: [{ itemId: ITEMS.notFound, label: "Poste", answers: 1 }], skipped: [] });
  open(ITEMS.notFound, PLAN_RDC, JOB_RDC);
  await settle();
  fireEvent.keyDown(list(), { key: "F2" });
  expect(screen.getByRole("dialog", { name: "Saisir une quantité" })).toBeVisible();
  fireEvent.change(dialog().getByLabelText("Quantité"), { target: { value: "2" } });
  fireEvent.click(dialog().getByRole("button", { name: "Continuer" }));
  fireEvent.change(dialog().getByLabelText("Portée de la saisie"), { target: { value: PLAN_RDC } });
  fireEvent.change(dialog().getByLabelText("Source de la quantité"), { target: { value: "site_survey" } });
  fireEvent.click(dialog().getByRole("button", { name: "Enregistrer" }));
  await settle();
  fireEvent.click(dialog().getByRole("button", { name: "Réessayer la même saisie" }));
  await settle();
  expect(client.sendItemReviewCommand.mock.calls).toHaveLength(2);
  expect(client.sendItemReviewCommand.mock.calls[1]).toEqual(client.sendItemReviewCommand.mock.calls[0]);
  expect(screen.getByTestId("poste-detail-decision")).toHaveTextContent("Poste saisi");
});

it("withholds the former entry and F2 when rereading an uncertain withdrawal fails, then reads its disappearance", async () => {
  scenario.entries = [{ itemId: ITEMS.notFound, scope: "affaire", planKey: null, quantity: 4, unit: "u", category: "site_survey",
    actorId: JOB_RDC, revision: 1, at: "2026-11-22T08:00:00Z", previous: null, note: null, included: true }];
  const send = vi.spyOn(itemClient, "sendEntryScope").mockRejectedValueOnce(new TypeError("response lost"));
  open(ITEMS.notFound, PLAN_RDC, JOB_RDC);
  await settle();
  fireEvent.click(evidence().getByRole("button", { name: "Retirer la saisie de l’affaire" }));
  fireEvent.click(dialog().getByRole("button", { name: "Retirer" }));
  await dialog().findByRole("alert");
  client.fetchItemLine.mockRejectedValueOnce(new TypeError("offline"));
  fireEvent.click(dialog().getByRole("button", { name: "Annuler" }));
  const retry = await screen.findByRole("button", { name: "Relire le poste" });
  expect(screen.getByRole("alert")).toHaveTextContent("État inconnu");
  expect(screen.queryByText("Retirer la saisie de l’affaire")).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "F2" });
  expect(screen.queryByRole("dialog")).toBeNull();
  scenario.entries = [];
  fireEvent.click(retry);
  await screen.findByRole("button", { name: "Saisir une quantité" });
  expect(screen.queryByText("Retirer la saisie de l’affaire")).toBeNull();
  expect(send).toHaveBeenCalledOnce();
  send.mockRestore();
});

// The assistant's guided review of the gaps (TI-745): the card asks the detail to move or to open one of its own
// confirmations, filled. Ways it could mislead: a confirmation sent without the member, a prefill the dialog does not offer
// applied, a member who cannot decide given a way to open one, a place in the list that does not follow the decisions.
describe("TakeoffItemDetailScreen, the guided review of the gaps", () => {
  function openWithViews(item: string, plan: string | null, job: string | null, table = TABLE) {
    const views = createTakeoffToolViewStore();
    const href = takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: item, planKey: plan, jobId: job, from: table });
    const url = new URL(href, "https://app.test");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    render(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey="tenant:member" />, { wrapper: ({ children }) => (
      <FreshCache><TakeoffToolViewContext.Provider value={views}>{children}</TakeoffToolViewContext.Provider></FreshCache>) });
    return views;
  }
  const shown = (views: ReturnType<typeof createTakeoffToolViewStore>) => {
    const detail = views.read().detail;
    if (!detail || !("line" in detail)) throw new Error("No item shown");
    return detail as Extract<TakeoffToolViews["detail"], { line: unknown }>;
  };

  it("publishes its place in the list and opens « Écarter » with the reason asked, sending nothing before the member confirms", async () => {
    client.sendItemReviewCommand.mockResolvedValue({ outcome: "applied", applied: [], skipped: [] });
    const views = openWithViews(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    // The table's filter here keeps the measured and not found items: three of the five.
    expect(shown(views)).toMatchObject({ queue: { index: 0, total: 3, gaps: false, settled: 0 }, canDecide: true });
    expect(shown(views).offered).toContain("set_aside");
    expect(shown(views).offered).not.toContain("enter_quantity");
    // A gesture the detail does not offer on this item opens nothing.
    let opened = true;
    act(() => { opened = shown(views).actions.prepare("enter_quantity", { quantity: 4 }); });
    expect(opened).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => { shown(views).actions.prepare("set_aside", { reason: "duplicate" }); });
    expect(dialog().getByRole("radio", { name: "Doublon" })).toBeChecked();
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
    fireEvent.click(dialog().getByRole("button", { name: "Écarter 1 poste" }));
    await settle();
    expect(client.sendItemReviewCommand).toHaveBeenCalledTimes(1);
    expect(client.sendItemReviewCommand).toHaveBeenLastCalledWith(DETAIL_PROJECT, expect.objectContaining({
      gesture: "set_aside", reason: "duplicate", scope: { kind: "affaire" } }));
  });

  // Review of TI-745 (written before the fix): « Écarter » opened by the assistant with its reason took the focus on the
  // checked reason, so that an Enter the member typed for the chatbox set the item aside.
  it("gives the keyboard to the title of a confirmation it opens, so that an Enter meant elsewhere confirms nothing", async () => {
    client.sendItemReviewCommand.mockResolvedValue({ outcome: "applied", applied: [], skipped: [] });
    const views = openWithViews(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    act(() => { shown(views).actions.prepare("set_aside", { reason: "duplicate" }); });
    await waitFor(() => expect(document.activeElement).toBe(dialog().getByRole("heading", { name: "Écarter la sélection" })));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    await settle();
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
    fireEvent.click(dialog().getByRole("button", { name: "Annuler" }));
    cleanup();

    const entry = openWithViews(ITEMS.notFound, PLAN_RDC, JOB_RDC);
    await settle();
    act(() => { shown(entry).actions.prepare("enter_quantity", { quantity: 12 }); });
    await waitFor(() => expect(document.activeElement).toBe(dialog().getByRole("heading", { name: "Saisir une quantité" })));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(dialog().getByRole("heading", { name: "Saisir une quantité" })).toBeVisible();
    cleanup();

    const accept = openWithViews(ITEMS.homonym, PLAN_R1, JOB_R1, `postePlan=${PLAN_R1}&tab=jobs`);
    await settle();
    act(() => { shown(accept).actions.prepare("accept_measured"); });
    await waitFor(() => expect(document.activeElement).toBe(dialog().getByRole("heading", { name: "Accepter les postes mesurés sans anomalie" })));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    await settle();
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  // Review of TI-745 (written before the fix): a second preparation reactivated the button of a decision being saved
  // (a second command), or left the first reason checked while the assistant announced the second one.
  it("opens nothing over a confirmation that is open, and nothing while its decision is being saved", async () => {
    const saved = Promise.withResolvers<{ outcome: string; applied: never[]; skipped: never[] }>();
    client.sendItemReviewCommand.mockReturnValue(saved.promise);
    const views = openWithViews(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    act(() => { shown(views).actions.prepare("set_aside", { reason: "duplicate" }); });
    await waitFor(() => expect(shown(views).confirming).toBe(true));
    let opened = true;
    act(() => { opened = shown(views).actions.prepare("set_aside", { reason: "reading_error" }); });
    expect(opened).toBe(false);
    expect(dialog().getByRole("radio", { name: "Doublon" })).toBeChecked();
    fireEvent.click(dialog().getByRole("button", { name: "Écarter 1 poste" }));
    await settle();
    act(() => { opened = shown(views).actions.prepare("set_aside", { reason: "duplicate" }); });
    expect(opened).toBe(false);
    expect(dialog().getByRole("button", { name: "Écarter 1 poste" })).toBeDisabled();
    expect(client.sendItemReviewCommand).toHaveBeenCalledTimes(1);
    await act(async () => saved.resolve({ outcome: "applied", applied: [], skipped: [] }));
    await settle();
    expect(shown(views).confirming).toBe(false);
  });

  it("opens nothing while an inclusion, sent without a confirmation, is being saved", async () => {
    scenario.entries = [{ itemId: ITEMS.basin, scope: "affaire", planKey: null, revision: 1, quantity: 2, unit: "u", category: "hypothesis",
      note: "une hypothèse", included: false, actorId: JOB_RDC, at: "2026-11-22T09:00:00Z", previous: null }];
    client.sendItemReviewCommand.mockReturnValue(new Promise(() => undefined));
    const views = openWithViews(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    fireEvent.keyDown(list(), { key: "i" });
    await settle();
    expect(client.sendItemReviewCommand).toHaveBeenCalledWith(DETAIL_PROJECT, expect.objectContaining({ gesture: "include_entry" }));
    let opened = true;
    act(() => { opened = shown(views).actions.prepare("set_aside", { reason: "duplicate" }); });
    expect(opened).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(shown(views).confirming).toBe(true);
  });

  // Second check of TI-745 (written before the test): the dialog choosing the quantity of a counted item, opened by the
  // assistant, gave the keyboard to its first button; an Enter meant for the chatbox would retain that quantity.
  it("gives the title of the quantity choice of a counted item the keyboard when the assistant opens it, not when the member does", async () => {
    client.sendItemReviewCommand.mockResolvedValue({ outcome: "applied", applied: [], skipped: [] });
    scenario.readings = DETAIL_READINGS.map((reading) => reading.itemId === ITEMS.homonym && reading.planKey === PLAN_R1
      ? { ...reading, verifiedMarks: { revision: 1, verified: true, counted: true, quantity: 2, unit: "u", pages: [3] } } : reading);
    const views = openWithViews(ITEMS.homonym, PLAN_R1, JOB_R1, `postePlan=${PLAN_R1}&tab=jobs`);
    await settle();
    expect(shown(views).line.quantityOptions).toBeDefined();
    act(() => { shown(views).actions.prepare("accept_measured"); });
    const title = () => dialog().getByRole("heading", { name: "Quantité de ce poste sur le plan" });
    await waitFor(() => expect(document.activeElement).toBe(title()));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    await settle();
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.keyDown(list(), { key: "v" });
    await waitFor(() => expect(title()).toBeVisible());
    await waitFor(() => expect(document.activeElement).toBe(within(screen.getByRole("dialog")).getAllByRole("button")
      .find((button) => !button.hasAttribute("disabled"))));
  });

  it("keeps the focus of a confirmation the member opened in the detail", async () => {
    openWithViews(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    fireEvent.keyDown(list(), { key: "e" });
    await waitFor(() => expect(dialog().getByRole("heading", { name: "Écarter la sélection" })).toBeVisible());
    await waitFor(() => expect(document.activeElement).toBe(dialog().getAllByRole("radio")[0]));
  });

  it("ignores a reason « Écarter » does not offer: the dialog opens with none chosen", async () => {
    const views = openWithViews(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    act(() => { shown(views).actions.prepare("set_aside", { reason: "hors_lot" as never }); });
    expect(dialog().getAllByRole("radio").filter((radio) => (radio as HTMLInputElement).checked)).toEqual([]);
    expect(dialog().getByRole("button", { name: "Écarter 1 poste" })).toBeDisabled();
  });

  it.each([
    { quantity: 12, field: "12" },
    { quantity: 2.5, field: "" },
    { quantity: -3, field: "" },
    { quantity: Number.NaN, field: "" },
  ])("starts « Saisir une quantité » with $quantity only when it is a whole quantity", async ({ quantity, field }) => {
    const views = openWithViews(ITEMS.notFound, PLAN_RDC, JOB_RDC);
    await settle();
    act(() => { shown(views).actions.prepare("enter_quantity", { quantity }); });
    expect(dialog().getByLabelText("Quantité")).toHaveValue(field);
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  // TI-782: a quantity a browser agent gave (WebMCP) was confirmed with no word of where it came from, so that a number
  // copied from the DPGF column could be recorded as « Relevé chantier ». Ways it could still mislead: a category chosen for
  // the member, the mention shown on a quantity the member said to the assistant, kept on a number the member typed, or
  // lost on the agent's number once the member changed only its unit. Driven by the page's own WebMCP tools.
  describe("a quantity a browser agent gave", () => {
    const mention = "Quantité proposée par l’agent : vérifiez-la, puis dites ce qui la fonde.";
    const dpgfMention = "Quantité proposée par l’agent, égale à la quantité DPGF : vérifiez-la, puis dites ce qui la fonde.";
    const agentSaid = () => screen.queryByText(/proposée par l’agent/);
    const category = () => dialog().getByLabelText("Source de la quantité");
    const dpgfItem = (extra: Partial<ItemTablePoste> = {}) => DETAIL_ITEMS.map((item) => item.id === ITEMS.notFound
      ? { ...item, referenceQuantity: 12, dpgfReference: "3.1.4", origin: "dpgf" as const, ...extra } : item);
    function pageTools(views: ReturnType<typeof createTakeoffToolViewStore>) {
      const controller = createTakeoffReviewController(DETAIL_PROJECT, { push: vi.fn(), replace: vi.fn() }, views);
      const tools = new Map(takeoffReviewWebMcpTools(controller).map((tool) => [tool.name, tool]));
      return {
        controller,
        async call(name: string, input: object = {}) {
          let answer: unknown;
          await act(async () => { answer = await tools.get(name)!.execute(input, { signal: new AbortController().signal }); });
          return answer;
        },
      };
    }
    async function continueWith(changes: { quantity?: string; unit?: string } = {}) {
      if (changes.quantity !== undefined) fireEvent.change(dialog().getByLabelText("Quantité"), { target: { value: changes.quantity } });
      if (changes.unit !== undefined) fireEvent.change(dialog().getByLabelText("Unité"), { target: { value: changes.unit } });
      fireEvent.click(dialog().getByRole("button", { name: "Continuer" }));
      await settle();
    }

    it("is announced in both steps of the entry, with nothing chosen for what it rests on", async () => {
      const views = openWithViews(ITEMS.notFound, PLAN_RDC, JOB_RDC);
      await settle();
      await pageTools(views).call("preparer_decision_poste", { geste: "saisir_quantite", quantite: 12 });
      expect(dialog().getByLabelText("Quantité")).toHaveValue("12");
      expect(dialog().getByText(mention)).toBeVisible();
      await continueWith();
      expect(category()).toHaveValue("");
      expect(category()).toBeEnabled();
      expect(category()).toHaveAccessibleDescription(mention);
      expect(dialog().getByRole("button", { name: "Enregistrer" })).toBeDisabled();
      expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
    });

    it("is no longer announced once the member typed another number", async () => {
      const views = openWithViews(ITEMS.notFound, PLAN_RDC, JOB_RDC);
      await settle();
      await pageTools(views).call("preparer_decision_poste", { geste: "saisir_quantite", quantite: 12 });
      await continueWith({ quantity: "13" });
      expect(category()).toHaveAccessibleDescription("");
      expect(agentSaid()).toBeNull();
    });

    it("is not said of a quantity the member said to the assistant, which the workflow cannot mark as the agent's", async () => {
      const views = openWithViews(ITEMS.notFound, PLAN_RDC, JOB_RDC);
      await settle();
      const action = { type: "prepare", gesture: "enter_quantity", itemId: ITEMS.notFound, prefill: { quantity: 12 } } as const;
      expect(takeoffReviewWorkflowSchema.safeParse({ kind: "takeoff", projectId: DETAIL_PROJECT,
        action: { ...action, prefill: { quantity: 12, fromAgent: true } } }).success).toBe(false);
      await act(async () => { await pageTools(views).controller.run(action); });
      expect(dialog().getByLabelText("Quantité")).toHaveValue("12");
      expect(agentSaid()).toBeNull();
      await continueWith();
      expect(category()).toHaveValue("");
      expect(agentSaid()).toBeNull();
    });

    it("says it is the DPGF quantity when it is, on an item whose DPGF reference is no proposal, still choosing nothing", async () => {
      // An entry in place: the DPGF reference is not offered as a proposal, the agent's number stays the agent's.
      scenario.items = dpgfItem();
      scenario.entries = [{ itemId: ITEMS.notFound, scope: "affaire", planKey: null, quantity: 9, unit: "u", category: "site_survey",
        actorId: JOB_RDC, revision: 1, at: "2026-11-22T08:00:00Z", previous: null, note: null, included: true }];
      const views = openWithViews(ITEMS.notFound, PLAN_RDC, JOB_RDC);
      await settle();
      const tools = pageTools(views);
      await expect(tools.call("proposer_quantite_dpgf")).resolves.toEqual({
        erreur: "Aucune quantité DPGF disponible à proposer sur ce poste sans mesure ni saisie." });
      expect(screen.queryByRole("dialog")).toBeNull();
      await tools.call("preparer_decision_poste", { geste: "saisir_quantite", quantite: 12 });
      expect(dialog().getByLabelText("Quantité")).toHaveValue("12");
      expect(dialog().getByText(dpgfMention)).toBeVisible();
      // Not the DPGF proposal: no verified source is claimed for it.
      expect(dialog().queryByText(/^Source DPGF/)).toBeNull();
      expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
    });

    it.each(["proposer_quantite_dpgf", "preparer_decision_poste"])("keeps the verified DPGF source when %s opens the DPGF quantity", async (tool) => {
      scenario.items = dpgfItem();
      const views = openWithViews(ITEMS.notFound, PLAN_RDC, JOB_RDC);
      await settle();
      await pageTools(views).call(tool, tool === "preparer_decision_poste" ? { geste: "saisir_quantite", quantite: 12 } : {});
      expect(dialog().getByLabelText("Quantité")).toHaveValue("12");
      expect(dialog().getByText("Source DPGF · 3.1.4")).toBeVisible();
      expect(agentSaid()).toBeNull();
      await continueWith();
      expect(category()).toHaveValue("dpgf_cctp");
      expect(category()).toBeDisabled();
      expect(dialog().getByLabelText("Note (facultative)")).toHaveValue("Source DPGF · 3.1.4");
      expect(agentSaid()).toBeNull();
    });

    it("still says the number is the agent's once the member changed only its unit, no longer that it is the DPGF quantity", async () => {
      scenario.items = dpgfItem();
      const views = openWithViews(ITEMS.notFound, PLAN_RDC, JOB_RDC);
      await settle();
      await pageTools(views).call("proposer_quantite_dpgf");
      await continueWith({ unit: "ml" });
      // The DPGF source is dropped with its unit: the member says what the number rests on.
      expect(category()).toHaveValue("");
      expect(category()).toBeEnabled();
      expect(category()).toHaveAccessibleDescription(mention);
      expect(dialog().queryByText(/Source DPGF/)).toBeNull();
    });
  });

  it("moves to the next item of its list as its « Suivant »", async () => {
    const views = openWithViews(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    act(() => shown(views).actions.move(1));
    await settle();
    expect(shown(views).line.itemId).toBe(ITEMS.notFound);
    expect(shown(views).queue).toMatchObject({ index: 1, total: 3 });
  });

  // Test plan of TI-745: the card follows the detail's own moves too (its arrows, a click in its list), not only its own
  // « Poste suivant ».
  it("publishes each item the detail's own keys or list open, so that the card follows them", async () => {
    const views = openWithViews(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await settle();
    expect(shown(views)).toMatchObject({ line: { itemId: ITEMS.notFound }, queue: { index: 1, total: 3 } });
    fireEvent.keyDown(list(), { key: "ArrowUp" });
    await settle();
    expect(shown(views)).toMatchObject({ line: { itemId: ITEMS.basin }, queue: { index: 0, total: 3 } });
    fireEvent.click(within(list()).getAllByRole("option")[1]!);
    await settle();
    expect(shown(views)).toMatchObject({ line: { itemId: ITEMS.notFound }, queue: { index: 1 } });
  });

  it("gives a member who cannot decide no gesture to open", async () => {
    scenario.canReview = false;
    const views = openWithViews(ITEMS.basin, PLAN_RDC, JOB_RDC);
    await settle();
    expect(shown(views)).toMatchObject({ canDecide: false, offered: [] });
    let opened = true;
    act(() => { opened = shown(views).actions.prepare("set_aside", { reason: "duplicate" }); });
    expect(opened).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("publishes an item whose entry has an unknown outcome without any of its quantities", async () => {
    scenario.entries = [{ itemId: ITEMS.notFound, scope: "affaire", planKey: null, quantity: 4, unit: "u", category: "site_survey",
      actorId: JOB_RDC, revision: 1, at: "2026-11-22T08:00:00Z", previous: null, note: null, included: true }];
    const send = vi.spyOn(itemClient, "sendEntryScope").mockRejectedValueOnce(new TypeError("response lost"));
    const views = openWithViews(ITEMS.notFound, PLAN_RDC, JOB_RDC);
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: "Retirer la saisie de l’affaire" }));
    fireEvent.click(dialog().getByRole("button", { name: "Retirer" }));
    await dialog().findByRole("alert");
    client.fetchItemLine.mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.click(dialog().getByRole("button", { name: "Annuler" }));
    await screen.findByRole("button", { name: "Relire le poste" });
    // The view is published in an effect, after the button is in the page.
    await waitFor(() => expect(views.read().detail).toEqual({ query: expect.any(String), error: "État inconnu · Poste à relire" }));
    send.mockRestore();
  });

  it("counts an item set aside as settled in the gap list, its place unchanged", async () => {
    scenario.items = DETAIL_ITEMS.map((item) => item.id === ITEMS.basin ? { ...item, referenceQuantity: 1, origin: "dpgf" as const }
      : item.id === ITEMS.homonym ? { ...item, referenceQuantity: 10, origin: "dpgf" as const } : item);
    client.sendItemReviewCommand.mockImplementation(async (_project: string, command: { targets: Array<{ itemId: string }> }) => {
      const itemId = command.targets[0]!.itemId;
      scenario = { ...scenario, readings: scenario.readings.map((reading) => reading.itemId === itemId && reading.answer
        ? { ...reading, decisionRevision: reading.decisionRevision + 1, decision: { kind: "set_aside" as const, revision: reading.decisionRevision + 1,
          reason: "duplicate" as const, note: null, actorId: reading.answer.jobId, at: "2026-11-22T09:00:00.000Z" } } : reading) };
      return { outcome: "applied", applied: [{ itemId, label: "x", answers: 1 }], skipped: [] };
    });
    const views = openWithViews(ITEMS.basin, PLAN_RDC, JOB_RDC, "posteGap=review");
    await settle();
    expect(shown(views).queue).toEqual({ index: 0, total: 2, gaps: true, settled: 0 });
    act(() => { shown(views).actions.prepare("set_aside", { reason: "duplicate" }); });
    fireEvent.click(dialog().getByRole("button", { name: "Écarter 1 poste" }));
    await settle();
    expect(shown(views).queue).toEqual({ index: 0, total: 2, gaps: true, settled: 1 });
  });
});

// The hand measures' « Retenir », through the screen's own entry: measure → « Saisir une quantité » → the entry's scope.
describe("TakeoffItemDetailScreen, retaining hand measures", () => {
  const SHEET = { width: 1190.55, height: 841.89 };
  const verifiedScale = { status: "verified" as const, reason: null, denominator: 50,
    cartouche: { denominator: 50, text: "Échelle 1/50", labelled: true }, format: { cartouche: "A3", page_mm: [420, 297] as [number, number],
      matches: true }, cotes: [], calibration: null };
  // 200 points of paper at 1/50: 3,53 m, on page 1 of the plan the not-found item was searched on.
  const points = [{ x: 100 / SHEET.width, y: 0.5 }, { x: 300 / SHEET.width, y: 0.5 }];
  const value = planTraceValue({ kind: "length", points }, { scale: verifiedScale, hand: null, size: SHEET })!;
  const traces = {
    planLogicalId: PLAN_RDC, planContentSha256: "c".repeat(64), itemId: ITEMS.notFound,
    pages: [{ page: 1, revision: 1, planFileId: "51111111-1111-4111-8111-111111111111", planGeneration: "1",
      geometry: { version: 1, view_box: [0, 0, SHEET.width, SHEET.height], rotation: 0, user_unit: 1, width: SHEET.width, height: SHEET.height },
      size: SHEET, scale: verifiedScale, handScale: null,
      traces: [{ id: "e0000000-0000-4000-8000-000000000001", itemId: ITEMS.notFound, kind: "length", origin: "hand", points,
        createdBy: JOB_RDC, createdAt: "2026-12-08T09:00:00Z", value }] }],
    totals: [{ itemId: ITEMS.notFound, length: sumPlanTraceValues([value]), surface: null }],
    sentItemIds: [], edit: { allowed: true, reason: null }, viewerId: JOB_RDC, names: {}, postes: {},
  };

  beforeEach(() => {
    // A length poste (« ml »), as written in its list.
    scenario.items = DETAIL_ITEMS.map((item) => (item.id === ITEMS.notFound ? { ...item, expectedUnit: "ml" } : item));
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => (String(input).includes("/takeoff/plan-traces")
      ? Response.json({ ok: true, data: traces }) : others(input))));
    const line = () => tableOf().page.lines.find(({ itemId }) => itemId === ITEMS.notFound)!;
    client.fetchFrozenItemSelection.mockImplementation(async () => ({ items: [{ itemId: ITEMS.notFound, target: line().targets,
      entryPlans: entryPlans(line()), eligible: ["enter_quantity"], wholeEntry: null }] }));
  });

  it("prefills this plan, the total in the poste's unit, « Calcul documenté » and the tool's note, and sends nothing", async () => {
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}&tab=jobs`);
    await settle();
    // From 64rem the measures' window opens from the windows' rail.
    fireEvent.click(within(screen.getByRole("toolbar", { name: "Fenêtres" })).getByRole("button", { name: "Mesures à la main" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retenir 3,53 ml pour ce poste" }));
    expect(dialog().getByLabelText("Quantité")).toHaveValue("3,53");
    expect(dialog().getByLabelText("Unité")).toHaveValue("ml");
    expect(dialog().getByText("Total des tracés à la main de ce poste sur ce plan.")).toBeInTheDocument();
    fireEvent.click(dialog().getByRole("button", { name: "Continuer" }));
    await waitFor(() => expect(dialog().getByLabelText("Portée de la saisie")).toHaveValue(PLAN_RDC));
    expect(dialog().getByLabelText("Source de la quantité")).toHaveValue("documented_calculation");
    expect(dialog().getByLabelText("Note (facultative)")).toHaveValue("Mesuré à la main sur le plan : 1 tracé, page 1, page vérifiée (1/50).");
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  it("offers the tools in the poste's window of a poste without a retained quantity, each starting its own", async () => {
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}&tab=jobs`);
    await settle();
    const way = within(evidence().getByRole("region", { name: "Obtenir la quantité" }));
    fireEvent.click(way.getByRole("button", { name: "Tracer une longueur" }));
    expect(within(screen.getByRole("toolbar", { name: "Outils du plan" })).getByRole("button", { name: "Tracer une longueur" }))
      .toHaveAttribute("aria-pressed", "true");
  });

  it("gives the window the tracés' total for its figure, their list, and « Retenir » at its foot, opening the entry prefilled", async () => {
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}&tab=jobs`);
    await settle();
    expect(await evidence().findByText("ml tracés")).toBeVisible();
    expect(within(evidence().getByRole("region", { name: "Tracés · 1" })).getByRole("button", { name: "Tracé 1, page 1 : 3,53 m" })).toBeVisible();
    fireEvent.click(within(evidence().getByRole("group", { name: "Décider du poste" })).getByRole("button", { name: "Retenir 3,53 ml" }));
    expect(dialog().getByLabelText("Quantité")).toHaveValue("3,53");
    expect(dialog().getByText("Total des tracés à la main de ce poste sur ce plan.")).toBeInTheDocument();
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  // Once retained, an estimator who comes back still sees where the quantity comes from, and a gap when the tracés changed.
  const planEntry = (quantity: number): ItemEntryView => ({ itemId: ITEMS.notFound, scope: "plan", planKey: PLAN_RDC, quantity, unit: "ml",
    category: "documented_calculation", actorId: JOB_RDC, revision: 1, at: "2026-12-08T10:00:00Z", previous: null, note: null, included: true });

  it("keeps the tracés listed under the retained figure, without the tools, and says the entry still matches them", async () => {
    scenario.entries = [planEntry(3.53)];
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}&tab=jobs`);
    await settle();
    expect(await evidence().findByText("ml retenus")).toBeVisible();
    const list = within(await evidence().findByRole("region", { name: "Tracés · 1" }));
    expect(list.getByRole("button", { name: "Tracé 1, page 1 : 3,53 m" })).toBeVisible();
    expect(list.getByText("La saisie correspond aux tracés.")).toBeVisible();
    expect(list.queryByRole("button", { name: /Retenir|Remplacer/ })).toBeNull();
    expect(evidence().queryByRole("region", { name: "Obtenir la quantité" })).toBeNull();
  });

  it("says when the tracés no longer match the retained entry, and replaces it by their total, opened prefilled", async () => {
    scenario.entries = [planEntry(4)];
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}&tab=jobs`);
    await settle();
    // The figure stays the quantity retained.
    expect(await evidence().findByText("ml retenus")).toBeVisible();
    const list = within(await evidence().findByRole("region", { name: "Tracés · 1" }));
    expect(list.getByRole("status")).toHaveTextContent("La saisie (4,00 ml) ne correspond plus aux tracés (3,53 ml).");
    expect(evidence().queryByRole("region", { name: "Obtenir la quantité" })).toBeNull();
    fireEvent.click(list.getByRole("button", { name: "Remplacer la saisie par 3,53 ml" }));
    expect(dialog().getByLabelText("Quantité")).toHaveValue("3,53");
    expect(dialog().getByText("Total des tracés à la main de ce poste sur ce plan.")).toBeInTheDocument();
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  it("does not list them on a plan sent to the estimate", async () => {
    scenario.entries = [planEntry(4)];
    scenario.readings = detailReadings().map((reading) => (reading.itemId === ITEMS.notFound ? { ...reading, sent: true } : reading));
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}&tab=jobs`);
    await settle();
    expect(evidence().getByTestId("poste-detail-sent")).toBeVisible();
    expect(evidence().queryByRole("region", { name: /^Tracés/ })).toBeNull();
    expect(evidence().queryByRole("button", { name: /Remplacer la saisie/ })).toBeNull();
  });

    it("opens the entry as on main when no measure starts it", async () => {
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}&tab=jobs`);
    await settle();
    fireEvent.click(evidence().getByRole("button", { name: "Saisir une quantité" }));
    expect(dialog().getByLabelText("Quantité")).toHaveValue("");
    expect(dialog().getByLabelText("Unité")).toHaveValue("ml");
    expect(dialog().queryByText("Total des tracés à la main de ce poste sur ce plan.")).not.toBeInTheDocument();
    fireEvent.change(dialog().getByLabelText("Quantité"), { target: { value: "4" } });
    fireEvent.click(dialog().getByRole("button", { name: "Continuer" }));
    await waitFor(() => expect(dialog().getByLabelText("Portée de la saisie")).toHaveValue(PLAN_RDC));
    expect(dialog().getByLabelText("Source de la quantité")).toHaveValue("");
    expect(dialog().getByLabelText("Note (facultative)")).toHaveValue("");
  });

  it("serves a poste in m² by its traced surfaces: its two gestures on the way in, the area and its unit in the entry", async () => {
    // The same poste written « m² », with a fictional room of 200 × 100 points of paper traced for it: 6,22 m² at 1/50.
    scenario.items = DETAIL_ITEMS.map((item) => (item.id === ITEMS.notFound ? { ...item, expectedUnit: "m²" } : item));
    const outline = [[100, 100], [300, 100], [300, 200], [100, 200]].map(([x, y]) => ({ x: x! / SHEET.width, y: y! / SHEET.height }));
    const area = planTraceValue({ kind: "surface", points: outline }, { scale: verifiedScale, hand: null, size: SHEET })!;
    const surfaces = { ...traces, pages: [{ ...traces.pages[0]!, traces: [{ ...traces.pages[0]!.traces[0]!, kind: "surface", points: outline, value: area }] }],
      totals: [{ itemId: ITEMS.notFound, length: null, surface: sumPlanTraceValues([area]) }] };
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => (String(input).includes("/takeoff/plan-traces")
      ? Response.json({ ok: true, data: surfaces }) : others(input))));
    open(ITEMS.notFound, PLAN_RDC, JOB_RDC, `postePlan=${PLAN_RDC}&tab=jobs`);
    await settle();
    const way = evidence().getByRole("region", { name: "Obtenir la quantité" });
    expect(within(way).getAllByRole("button").map((button) => button.getAttribute("aria-label")))
      .toEqual(["Tracer une surface", "Remplir une zone", "Saisir une quantité"]);
    // The window's figure is the traced area, and its foot retains it.
    expect(evidence().getByText("m² tracés")).toBeVisible();
    expect(within(evidence().getByRole("group", { name: "Décider du poste" })).getByRole("button", { name: "Retenir 6,22 m²" })).toBeVisible();
    // The rail at the left of the plan: the surface's gestures, and no « Suivre un trait du plan ».
    const tools = within(screen.getByRole("toolbar", { name: "Outils du plan" }));
    expect(tools.getByRole("button", { name: "Tracer une surface" })).toHaveAttribute("aria-pressed", "false");
    expect(tools.getByRole("button", { name: "Remplir une zone" })).toHaveAttribute("aria-pressed", "false");
    expect(tools.queryByRole("button", { name: "Suivre un trait du plan" })).not.toBeInTheDocument();
    expect(tools.queryByRole("button", { name: "Tracer une longueur" })).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("toolbar", { name: "Fenêtres" })).getByRole("button", { name: "Mesures à la main" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retenir 6,22 m² pour ce poste" }));
    expect(dialog().getByLabelText("Quantité")).toHaveValue("6,22");
    expect(dialog().getByLabelText("Unité")).toHaveValue("m²");
    fireEvent.click(dialog().getByRole("button", { name: "Continuer" }));
    await waitFor(() => expect(dialog().getByLabelText("Portée de la saisie")).toHaveValue(PLAN_RDC));
    expect(dialog().getByLabelText("Source de la quantité")).toHaveValue("documented_calculation");
    expect(dialog().getByLabelText("Note (facultative)")).toHaveValue("Mesuré à la main sur le plan : 1 tracé, page 1, page vérifiée (1/50).");
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });
});
