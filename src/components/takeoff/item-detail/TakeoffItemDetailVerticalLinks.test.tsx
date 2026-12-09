import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// « Liaisons verticales » in the poste's « Obtenir la quantité » (lot 2b; PosteVerticalLinks.tsx, vertical-register-poste.ts),
// through the screen's own entry, as the hand measures' « Retenir ». Ways it could mislead, written with the feature:
// - a quantity retained without the member's confirmation, or a figure read before the rubric changed;
// - the tool offered where no entry is (a reader, a poste in m²) or where the rubric holds nothing;
// - a dialog that moves the poste's screen to another address;
// - afterwards, a figure guessed for a line that is gone, or a warning on a note the member rewrote.
// The table's client and the rubric's server actions are replaced by fixtures; pdfjs by a document of nine pages.
// Every value is invented.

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
const rubric = vi.hoisted(() => ({ count: vi.fn(), load: vi.fn(), read: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-vertical-register-poste", () => ({
  countTakeoffVerticalsAction: rubric.count, loadPosteVerticalRegisterAction: rubric.load }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-vertical-register", () => ({
  loadTakeoffVerticalRegisterAction: rubric.read, saveTakeoffVerticalRegisterAction: vi.fn() }));
vi.mock("@/lib/affaires/intake-upload-client", () => ({ addFileToDossier: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-analysis-review", () => ({ openAnalysisPerimeterAction: vi.fn(),
  loadAnalysisReviewPageAction: vi.fn() }));
vi.mock("@/components/takeoff/item-detail/AnalysisReviewSendButton", () => ({ AnalysisReviewSendButton: () => null }));
const address = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return { listeners, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); } };
});
vi.mock("next/navigation", async () => {
  const { useMemo, useSyncExternalStore } = await import("react");
  return {
    usePathname: () => "/dashboard/affaires/project/takeoff",
    useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () => {
      const search = useSyncExternalStore(address.subscribe, () => window.location.search);
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});
const replaceState = window.history.replaceState.bind(window.history);
window.history.replaceState = (data: unknown, unused: string, url?: string | URL | null) => {
  replaceState(data, unused, url);
  const marked = data !== null && typeof data === "object" && ("__NA" in data || "_N" in data);
  if (!marked) for (const listener of address.listeners) listener();
};

import { TakeoffItemDetailScreen } from "@/components/takeoff/item-detail/TakeoffItemDetailScreen";
import { entryPlans } from "@/lib/takeoff/item-entry-choice";
import type { ItemEntryView, ItemTablePoste } from "@/lib/takeoff/item-table";
import type { ItemTableAddress } from "@/lib/takeoff/item-table-query";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import type { StoredVertical, StoredVerticalRegister, StoredVerticalRun, VerticalLevel } from "@/lib/takeoff/vertical-register";
import { DETAIL_ITEMS, DETAIL_PLANS, DETAIL_PROJECT, DETAIL_READINGS, ITEMS, JOB_RDC, PLAN_RDC, fixtureMeasureReview, planViews,
} from "@/lib/takeoff/item-detail.test-fixtures";
import { fixtureItemTable } from "@/lib/takeoff/item-table.test-fixtures";

// The rubric: four levels 3 m apart and a roof without altitude; two EU columns in GT 1, an EV column out of any gaine
// whose last tronçon is to complete, an EP column of another diameter.
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LEVELS: VerticalLevel[] = ["RDC", "R+1", "R+2", "R+3", "TOIT"].map((level, rank) => ({ id: uid(rank + 1), building: "", level, rank,
  altitude_m: rank < 4 ? 10 + 3 * rank : null, altitude_nature: rank < 4 ? "fini" : "unknown", altitude_datum: rank < 4 ? "NGF" : null }));
const at = (name: string) => LEVELS.find((level) => level.level === name)!;
let next = 100;
const tronçon = (bottom: string, top: string, diameter: string, extra = 0): StoredVerticalRun => ({ id: uid(next++), position: 0,
  bottom_level_id: at(bottom).id, bottom_level_label: bottom, top_level_id: at(top).id, top_level_label: top, crosses_top_slab: true,
  typed_height_m: null, extra_length_m: extra, extra_note: null, material: "PVC", diameter });
const column = (nature: string, number: string, shaft: string | null, ...runs: StoredVerticalRun[]): StoredVertical => ({ id: uid(next++),
  nature, number, shaft_id: shaft, rank: next, note: null, set_by: uid(999), set_at: "2026-12-09T08:00:00Z",
  runs: runs.map((run, position) => ({ ...run, position })) });
const GT1 = uid(50);
const BASE: StoredVerticalRegister = { revision: 7, stack_revision: 3, levels: LEVELS, shafts: [{ id: GT1, number: 1, label: null }], verticals: [
  column("EU", "1", GT1, tronçon("RDC", "R+3", "Ø100")),
  column("EU", "2", GT1, tronçon("RDC", "R+3", "Ø100", 0.5)),
  column("EV", "1", null, tronçon("RDC", "R+2", "Ø100"), tronçon("R+2", "TOIT", "Ø100")),
  column("EP", "1", null, tronçon("RDC", "R+3", "Ø125")),
] };
/** R+3 corrected two metres higher: the EU line's 18,50 ml become 22,50 ml (EU and EV: 24,50 become 28,50). */
const MOVED: StoredVerticalRegister = { ...BASE, revision: 8, stack_revision: 4,
  levels: LEVELS.map((level) => (level.level === "R+3" ? { ...level, altitude_m: 21 } : level)) };
/** R+3 corrected again, one metre higher still: the EU line gives 24,50 ml. */
const MOVED_AGAIN: StoredVerticalRegister = { ...BASE, revision: 9, stack_revision: 5,
  levels: LEVELS.map((level) => (level.level === "R+3" ? { ...level, altitude_m: 22 } : level)) };
/** The EU and EV lines: the EV column's last tronçon is to complete, so the note's lines leave one out. */
const NOTE = "Liaisons verticales · EU PVC Ø100 ; EV PVC Ø100 · 3 verticales · rubrique 7, niveaux 3";
/** The EU line alone: nothing left out. */
const NOTE_EU = "Liaisons verticales · EU PVC Ø100 · 2 verticales · rubrique 7, niveaux 3";
const ORIGIN = "Longueur des lignes cochées de la rubrique « Liaisons verticales ».";

type Scenario = { canReview: boolean; sent: boolean; unit: string; verticals: number; register: StoredVerticalRegister; entries: ItemEntryView[];
  qualifiers: { network?: string | null; material?: string | null; diameter?: string | null } };
let scenario: Scenario;
const ok = <T,>(data: T) => ({ ok: true as const, data });
const readings = () => DETAIL_READINGS.map((reading) => (reading.itemId === ITEMS.notFound && reading.planKey === PLAN_RDC
  ? { ...reading, sent: scenario.sent, entry: scenario.entries.find((entry) => entry.planKey === PLAN_RDC) ?? null } : reading));
const items = (): ItemTablePoste[] => DETAIL_ITEMS.map((item) => (item.id === ITEMS.notFound
  ? { ...item, label: "Chute EU PVC Ø100", expectedUnit: scenario.unit } : item));
const tableOf = (request: Partial<ItemTableAddress> = {}) => fixtureItemTable({ items: items(), readings: readings(), entries: scenario.entries,
  plans: DETAIL_PLANS, canReview: scenario.canReview, limit: 50, scope: request.scope, filter: request.filter, offset: request.offset,
  focusItemId: request.focusItemId ?? null });
const entry = (quantity: number, note: string | null, unit = "ml"): ItemEntryView => ({ itemId: ITEMS.notFound, scope: "plan", planKey: PLAN_RDC,
  revision: 1, quantity, unit, category: "documented_calculation", note, included: true, actorId: JOB_RDC, at: "2026-12-09T09:00:00Z",
  previous: null });

beforeEach(() => {
  scenario = { canReview: true, sent: false, unit: "ml", verticals: 4, register: BASE, entries: [], qualifiers: { material: "PVC", diameter: "Ø100" } };
  client.fetchItemTable.mockImplementation(async (_project: string, request: ItemTableAddress) => tableOf(request));
  client.fetchItemLine.mockImplementation(async (projectId: string, itemId: string) => {
    const read = tableOf();
    const line = read.page.lines.find((value) => value.itemId === itemId);
    if (!line) throw new TakeoffApiError("Ce poste n’est pas dans la liste de l’affaire.", 404, null, "NOT_FOUND");
    return { projectId, canReview: read.canReview, line, plans: read.plans, names: read.names };
  });
  client.fetchItemHistory.mockImplementation(async (projectId: string, itemId: string) => ({ projectId, itemId, events: [], offset: 0,
    limit: 20, hasMore: false, names: {} }));
  const line = () => tableOf().page.lines.find(({ itemId }) => itemId === ITEMS.notFound)!;
  client.fetchFrozenItemSelection.mockImplementation(async () => ({ items: [{ itemId: ITEMS.notFound, target: line().targets,
    entryPlans: entryPlans(line()), eligible: ["enter_quantity"], wholeEntry: null }] }));
  rubric.count.mockImplementation(async () => ok(scenario.verticals));
  rubric.load.mockImplementation(async () => ok({ register: scenario.register, qualifiers: scenario.qualifiers }));
  rubric.read.mockImplementation(async () => ok({ ...scenario.register, can_write: true }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "https://app.test");
    if (url.pathname.includes("/takeoff/plan-traces")) return Response.json({ ok: false, error: { code: "NOT_FOUND", message: "x" } }, { status: 404 });
    if (url.pathname.includes("/items/measures/")) return Response.json({ ok: true, data: fixtureMeasureReview(url.pathname.split("/").at(-1)!) });
    const view = planViews()[`${url.searchParams.get("lecture") ?? ""}:${url.searchParams.get("plan") ?? ""}`];
    return view ? Response.json({ ok: true, data: view })
      : Response.json({ ok: false, error: { code: "TAKEOFF_ITEM_DETAIL_PLAN_NOT_FOUND", message: "x" } }, { status: 404 });
  }));
  vi.stubGlobal("crypto", { ...globalThis.crypto, randomUUID: () => "91111111-1111-4111-8111-111111111111" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function FreshCache({ children }: { children: ReactNode }) {
  return <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, focusThrottleInterval: 0 }}>{children}</SWRConfig>;
}

function StrictFreshCache({ children }: { children: ReactNode }) {
  return <StrictMode><FreshCache>{children}</FreshCache></StrictMode>;
}

let member = 0;
function open(wrapper = FreshCache) {
  const href = takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC,
    from: `postePlan=${PLAN_RDC}&tab=jobs` });
  const url = new URL(href, "https://app.test");
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  member += 1;
  return render(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey={`tenant:member-${member}`} />, { wrapper });
}

async function settle() {
  for (let index = 0; index < 8; index += 1) await act(async () => { await Promise.resolve(); });
}

const here = () => `${window.location.pathname}${window.location.search}`;
const evidence = () => within(screen.getByRole("complementary", { name: "Preuve et décisions du poste" }));
const tools = () => within(evidence().getByRole("region", { name: "Obtenir la quantité" }));
const rubricDialog = () => within(screen.getByRole("dialog", { name: "Reprendre les liaisons verticales" }));
const entryDialog = () => within(screen.getByRole("dialog"));
const line = (name: string) => rubricDialog().getByRole("checkbox", { name: new RegExp(`^${name}`) });

describe("TakeoffItemDetailScreen, « Liaisons verticales »", () => {
  it("opens over the poste's one address with its lines ticked, then the usual entry prefilled, nothing sent", async () => {
    open();
    await settle();
    const tool = await tools().findByRole("button", { name: "Reprendre les liaisons verticales" });
    expect(tools().getByRole("button", { name: "Saisir une quantité" })).toBeVisible();
    const address = here();
    fireEvent.click(tool);
    await waitFor(() => expect(line("EU · PVC · Ø100")).toBeChecked());
    expect(here()).toBe(address);
    // No network qualifier: the label « Chute EU … » names it; EV, of the same material and diameter, is left to tick.
    expect(rubricDialog().getByText("Lignes cochées d’après le poste : PVC, Ø100, réseau EU d’après le libellé du poste.")).toBeVisible();
    expect(line("EV · PVC · Ø100")).not.toBeChecked();
    expect(line("EP · PVC · Ø125")).not.toBeChecked();
    expect(rubricDialog().getByTestId("poste-liaisons-total")).toHaveTextContent("Total : 18,50 ml · 2 verticales");
    expect(rubricDialog().queryByText(/pas compté dans ce total/)).not.toBeInTheDocument();
    fireEvent.click(line("EV · PVC · Ø100"));
    expect(rubricDialog().getByTestId("poste-liaisons-total")).toHaveTextContent("Total : 24,50 ml · 3 verticales");
    expect(rubricDialog().getByText(/1 tronçon « à compléter » n’est pas compté dans ce total\./)).toBeVisible();
    expect(rubricDialog().getByRole("link", { name: "Compléter la rubrique" }))
      .toHaveAttribute("href", `/dashboard/affaires/${DETAIL_PROJECT}/takeoff/liaisons-verticales`);
    // Ticks change the sum, which the button retains.
    fireEvent.click(line("EP · PVC · Ø125"));
    expect(rubricDialog().getByTestId("poste-liaisons-total")).toHaveTextContent("Total : 33,50 ml · 4 verticales");
    fireEvent.click(line("EP · PVC · Ø125"));
    fireEvent.click(rubricDialog().getByRole("button", { name: "Retenir 24,50 ml" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Saisir une quantité" })).toBeInTheDocument());
    expect(rubric.load).toHaveBeenCalledTimes(2);
    expect(entryDialog().getByLabelText("Quantité")).toHaveValue("24,50");
    expect(entryDialog().getByLabelText("Unité")).toHaveValue("ml");
    expect(entryDialog().getByText(ORIGIN)).toBeInTheDocument();
    fireEvent.click(entryDialog().getByRole("button", { name: "Continuer" }));
    await waitFor(() => expect(entryDialog().getByLabelText("Source de la quantité")).toHaveValue("documented_calculation"));
    expect(entryDialog().getByLabelText("Note (facultative)")).toHaveValue(NOTE);
    // The scope is chosen as for any entry: here the plan the list is filtered on.
    expect(entryDialog().getByLabelText("Portée de la saisie")).toHaveValue(PLAN_RDC);
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
    expect(here()).toBe(address);
  });

  it("takes the slabs crossed on a poste counted in units", async () => {
    scenario.unit = "u";
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: "Reprendre les liaisons verticales" }));
    await waitFor(() => expect(rubricDialog().getByTestId("poste-liaisons-total")).toHaveTextContent("Total : 6 u · 2 verticales"));
    fireEvent.click(rubricDialog().getByRole("button", { name: "Retenir 6 u" }));
    await waitFor(() => expect(entryDialog().getByLabelText("Quantité")).toHaveValue("6"));
  });

  it.each(["ens", "lot", "forfait"])("is not offered on a lump sum (« %s »): slabs are never a quantity of it", async (unit) => {
    scenario.unit = unit;
    open();
    await settle();
    expect(await tools().findByRole("button", { name: "Saisir une quantité" })).toBeVisible();
    await settle();
    expect(tools().queryByRole("button", { name: "Reprendre les liaisons verticales" })).not.toBeInTheDocument();
    expect(rubric.count).not.toHaveBeenCalled();
  });

  it("ticks nothing and says so when no line is the poste's, and retains nothing untouched", async () => {
    scenario.qualifiers = { material: "Fonte", diameter: "Ø100" };
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: "Reprendre les liaisons verticales" }));
    await waitFor(() => expect(rubricDialog().getByText("Aucune ligne ne correspond au poste (Fonte, Ø100) : cochez celles à reprendre.")).toBeVisible());
    expect(rubricDialog().getAllByRole("checkbox").filter((box) => (box as HTMLInputElement).checked)).toEqual([]);
    expect(rubricDialog().getByRole("button", { name: "Retenir" })).toBeDisabled();
  });

  it("reads the rubric again before the entry: changed meanwhile, it shows the new figure and prefills nothing", async () => {
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: "Reprendre les liaisons verticales" }));
    await waitFor(() => expect(line("EU · PVC · Ø100")).toBeChecked());
    scenario.register = MOVED;
    fireEvent.click(rubricDialog().getByRole("button", { name: "Retenir 18,50 ml" }));
    await waitFor(() => expect(rubricDialog().getByText(/La rubrique a changé depuis l’ouverture/)).toBeVisible());
    expect(rubricDialog().getByTestId("poste-liaisons-total")).toHaveTextContent("Total : 22,50 ml · 2 verticales");
    expect(screen.queryByRole("dialog", { name: "Saisir une quantité" })).not.toBeInTheDocument();
    fireEvent.click(rubricDialog().getByRole("button", { name: "Retenir 22,50 ml" }));
    await waitFor(() => expect(entryDialog().getByLabelText("Quantité")).toHaveValue("22,50"));
  });

  it("locks the ticks and the gaine while « Retenir » reads the rubric again", async () => {
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: "Reprendre les liaisons verticales" }));
    await waitFor(() => expect(line("EU · PVC · Ø100")).toBeChecked());
    let release: () => void = () => undefined;
    rubric.load.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve(ok({ register: scenario.register, qualifiers: scenario.qualifiers }));
    }));
    fireEvent.click(rubricDialog().getByRole("button", { name: "Retenir 18,50 ml" }));
    await waitFor(() => expect(line("EV · PVC · Ø100")).toBeDisabled());
    expect(rubricDialog().getByLabelText("Gaine")).toBeDisabled();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Saisir une quantité" })).toBeInTheDocument());
  });

  it("retains under a development double mount (StrictMode): the entry opens, the dialog is not left busy", async () => {
    open(StrictFreshCache);
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: "Reprendre les liaisons verticales" }));
    await waitFor(() => expect(line("EU · PVC · Ø100")).toBeChecked());
    fireEvent.click(rubricDialog().getByRole("button", { name: "Retenir 18,50 ml" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Saisir une quantité" })).toBeInTheDocument());
  });

  it("offers the gaine even when the rubric holds a single one: its note then follows that gaine only", async () => {
    scenario.register = { ...BASE, verticals: BASE.verticals.filter((vertical) => vertical.shaft_id === GT1) };
    scenario.verticals = 2;
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: "Reprendre les liaisons verticales" }));
    const gaine = await rubricDialog().findByLabelText("Gaine");
    expect(within(gaine).getAllByRole("option").map((option) => option.textContent)).toEqual(["Toute l’affaire", "GT 1"]);
  });

  it("is not offered on a poste in m², beside « Saisir », and the rubric is not read", async () => {
    scenario.unit = "m2";
    open();
    await settle();
    expect(await tools().findByRole("button", { name: "Saisir une quantité" })).toBeVisible();
    await settle();
    expect(tools().queryByRole("button", { name: "Reprendre les liaisons verticales" })).not.toBeInTheDocument();
    expect(rubric.count).not.toHaveBeenCalled();
  });

  it.each([
    ["a member who may read but not review", () => { scenario.canReview = false; }, false],
    ["a poste whose plan is sent to the estimate", () => { scenario.sent = true; }, true],
  ])("is not offered, as « Saisir » is not, to %s", async (_case, given, counted) => {
    given();
    open();
    await settle();
    await waitFor(() => expect(evidence().getByRole("heading", { name: "Chute EU PVC Ø100" })).toBeVisible());
    await settle();
    expect(evidence().queryByRole("button", { name: "Reprendre les liaisons verticales" })).not.toBeInTheDocument();
    expect(evidence().queryByRole("button", { name: "Saisir une quantité" })).not.toBeInTheDocument();
    // A member without the review right never reads the rubric for it.
    if (!counted) expect(rubric.count).not.toHaveBeenCalled();
  });

  it("is not offered while the affaire's rubric holds no vertical", async () => {
    scenario.verticals = 0;
    open();
    await settle();
    expect(await tools().findByRole("button", { name: "Saisir une quantité" })).toBeVisible();
    await waitFor(() => expect(rubric.count).toHaveBeenCalled());
    await settle();
    expect(tools().queryByRole("button", { name: "Reprendre les liaisons verticales" })).not.toBeInTheDocument();
    // Filled in another tab: the window comes back, the tool appears without a reload.
    scenario.verticals = 4;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(await tools().findByRole("button", { name: "Reprendre les liaisons verticales" })).toBeVisible();
  });
});

describe("TakeoffItemDetailScreen, the entry the rubric gave, afterwards", () => {
  const followed = () => within(evidence().getByTestId("poste-liaisons-suivi"));

  it("says the entry agrees with the rubric", async () => {
    scenario.entries = [entry(18.5, NOTE_EU)];
    open();
    await settle();
    expect(await evidence().findByText("La saisie correspond à la rubrique.")).toBeVisible();
    expect(evidence().queryByRole("button", { name: /Remplacer la saisie/ })).not.toBeInTheDocument();
    expect(followed().queryByText(/pas compté dans ce total/)).not.toBeInTheDocument();
  });

  it("says, beside agreeing, the tronçons the entry's lines leave out", async () => {
    scenario.entries = [entry(24.5, NOTE)];
    open();
    await settle();
    expect(await evidence().findByText("La saisie correspond à la rubrique.")).toBeVisible();
    expect(followed().getByText(/1 tronçon « à compléter » n’est pas compté dans ce total\./)).toBeVisible();
    expect(followed().getByRole("link", { name: "Compléter la rubrique" }))
      .toHaveAttribute("href", `/dashboard/affaires/${DETAIL_PROJECT}/takeoff/liaisons-verticales`);
  });

  it("gives the rubric's new figure and replaces the entry through the same prefilled entry, read again first", async () => {
    scenario.entries = [entry(18.5, NOTE_EU)];
    scenario.register = MOVED;
    open();
    await settle();
    expect(await evidence().findByText("La rubrique donne maintenant 22,50 ml (retenu : 18,50 ml).")).toBeVisible();
    const address = here();
    const reads = rubric.read.mock.calls.length;
    fireEvent.click(followed().getByRole("button", { name: "Remplacer la saisie par 22,50 ml" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Saisir une quantité" })).toBeInTheDocument());
    expect(rubric.read.mock.calls.length).toBeGreaterThan(reads);
    expect(entryDialog().getByLabelText("Quantité")).toHaveValue("22,50");
    fireEvent.click(entryDialog().getByRole("button", { name: "Continuer" }));
    await waitFor(() => expect(entryDialog().getByLabelText("Note (facultative)"))
      .toHaveValue("Liaisons verticales · EU PVC Ø100 · 2 verticales · rubrique 8, niveaux 4"));
    expect(entryDialog().getByLabelText("Portée de la saisie")).toHaveValue(PLAN_RDC);
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
    expect(here()).toBe(address);
  });

  it("offers no direct replacement when the lines leave tronçons out: the dialog states them before retaining", async () => {
    scenario.entries = [entry(24.5, NOTE)];
    scenario.register = MOVED;
    open();
    await settle();
    expect(await evidence().findByText("La rubrique donne maintenant 28,50 ml (retenu : 24,50 ml).")).toBeVisible();
    expect(followed().queryByRole("button", { name: /Remplacer la saisie/ })).not.toBeInTheDocument();
    expect(followed().getByText(/1 tronçon « à compléter » n’est pas compté dans ce total\./)).toBeVisible();
    expect(followed().getByRole("link", { name: "Compléter la rubrique" })).toBeVisible();
    fireEvent.click(followed().getByRole("button", { name: "Reprendre les liaisons verticales" }));
    await waitFor(() => expect(line("EV · PVC · Ø100")).toBeChecked());
    expect(line("EU · PVC · Ø100")).toBeChecked();
    expect(rubricDialog().getByText(/Lignes cochées d’après la saisie à remplacer/)).toBeVisible();
    expect(rubricDialog().getByText(/1 tronçon « à compléter » n’est pas compté dans ce total\./)).toBeVisible();
    fireEvent.click(rubricDialog().getByRole("button", { name: "Retenir 28,50 ml" }));
    await waitFor(() => expect(entryDialog().getByLabelText("Quantité")).toHaveValue("28,50"));
    fireEvent.click(entryDialog().getByRole("button", { name: "Continuer" }));
    await waitFor(() => expect(entryDialog().getByLabelText("Portée de la saisie")).toHaveValue(PLAN_RDC));
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  it("says so when the figure moved again at the moment of replacing, and opens nothing", async () => {
    scenario.entries = [entry(18.5, NOTE_EU)];
    scenario.register = MOVED;
    open();
    await settle();
    expect(await evidence().findByText("La rubrique donne maintenant 22,50 ml (retenu : 18,50 ml).")).toBeVisible();
    scenario.register = MOVED_AGAIN;
    fireEvent.click(followed().getByRole("button", { name: "Remplacer la saisie par 22,50 ml" }));
    expect(await followed().findByRole("alert")).toHaveTextContent("La rubrique a encore changé : vérifiez le nouveau chiffre avant de remplacer la saisie.");
    expect(followed().getByText("La rubrique donne maintenant 24,50 ml (retenu : 18,50 ml).")).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Saisir une quantité" })).not.toBeInTheDocument();
  });

  it("says so when the rubric cannot be read again, and opens nothing", async () => {
    scenario.entries = [entry(18.5, NOTE_EU)];
    scenario.register = MOVED;
    open();
    await settle();
    expect(await evidence().findByText("La rubrique donne maintenant 22,50 ml (retenu : 18,50 ml).")).toBeVisible();
    rubric.read.mockRejectedValueOnce(new Error("réseau coupé"));
    fireEvent.click(followed().getByRole("button", { name: "Remplacer la saisie par 22,50 ml" }));
    expect(await followed().findByRole("alert")).toHaveTextContent("La rubrique n’a pas pu être relue : la saisie n’est pas ouverte. Réessayez.");
    expect(screen.queryByRole("dialog", { name: "Saisir une quantité" })).not.toBeInTheDocument();
  });

  it.each([
    ["an hypothesis not included", { category: "hypothesis", included: false }],
    ["another category", { category: "site_survey" }],
  ] as const)("compares nothing for %s, even with the rubric's note", async (_case, changes) => {
    scenario.entries = [{ ...entry(18.5, NOTE_EU), ...changes }];
    open();
    await settle();
    await waitFor(() => expect(evidence().getByText(/Liaisons verticales · EU PVC Ø100/)).toBeVisible());
    await settle();
    expect(evidence().queryByTestId("poste-liaisons-suivi")).not.toBeInTheDocument();
    expect(evidence().queryByText("La saisie correspond à la rubrique.")).not.toBeInTheDocument();
  });

  it("says plainly a line the note names is gone, with no figure and nothing to replace", async () => {
    scenario.entries = [entry(24.5, NOTE)];
    scenario.register = { ...BASE, revision: 9, verticals: BASE.verticals.filter((vertical) => vertical.nature !== "EV") };
    open();
    await settle();
    expect(await evidence().findByText(/Cette ligne n’est plus dans la rubrique : EV PVC Ø100\./)).toBeVisible();
    expect(followed().queryByText(/ml/)).not.toBeInTheDocument();
    expect(evidence().queryByRole("button", { name: /Remplacer la saisie/ })).not.toBeInTheDocument();
  });

  it("compares nothing for a note the member rewrote", async () => {
    scenario.entries = [entry(24.5, `${NOTE} · vérifié sur coupe AA`)];
    scenario.register = MOVED;
    open();
    await settle();
    await waitFor(() => expect(evidence().getByText(/vérifié sur coupe AA/)).toBeVisible());
    await settle();
    expect(evidence().queryByTestId("poste-liaisons-suivi")).not.toBeInTheDocument();
    expect(rubric.read).not.toHaveBeenCalled();
  });
});
