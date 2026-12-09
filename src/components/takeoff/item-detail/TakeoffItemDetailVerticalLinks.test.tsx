import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// « Liaisons verticales » on a poste (lots 2b and 2c; PosteVerticalLinks.tsx, vertical-register-poste.ts): the rubric's
// lines added to the poste as its vertical part, in one gesture. Ways it could mislead, written with the feature:
// - a part written without the member's confirmation, or from a figure read before the rubric changed;
// - a total that is not the sum the poste shows, or a part that disappears silently (a plan's scope, a withdrawal);
// - the tool offered to a reader, on a poste in m² or a lump sum, or where the rubric holds nothing; or refused after a
//   measure, a retained quantity or a send;
// - a dialog that moves the poste's screen to another address;
// - afterwards, a figure guessed for a line that is gone, or an update taken without reading the rubric again.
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
const rubric = vi.hoisted(() => ({ count: vi.fn(), load: vi.fn(), read: vi.fn(), write: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-vertical-register-poste", () => ({
  readVerticalStatusesAction: async () => ({ ok: true, data: [] }),
  countTakeoffVerticalsAction: rubric.count, loadPosteVerticalRegisterAction: rubric.load, writePosteVerticalPartAction: rubric.write }));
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
import type { ItemEntryView, ItemTablePoste, ItemVerticalPart } from "@/lib/takeoff/item-table";
import type { ItemTableAddress } from "@/lib/takeoff/item-table-query";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import type { StoredVertical, StoredVerticalRegister, StoredVerticalRun, VerticalLevel } from "@/lib/takeoff/vertical-register";
import { rubricSelection, rubricView, verticalPartFacts, type PosteVerticalMeasure } from "@/lib/takeoff/vertical-register-poste";
import type { PosteVerticalPartCommand } from "@/lib/takeoff/vertical-register-poste-server";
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

/** The part the server would write for these natures of the rubric (the lib computes its facts, as the server does). */
function partOf(natures: string[], options: { revision?: number; active?: boolean; register?: StoredVerticalRegister;
  measure?: PosteVerticalMeasure; unit?: string } = {}): ItemVerticalPart {
  const view = rubricView(options.register ?? BASE);
  const measure = options.measure ?? "length";
  const keys = view.lines!.filter((line) => natures.includes(line.nature)).map((line) => line.key);
  const facts = verticalPartFacts(view, rubricSelection(view.lines!, keys, measure), measure, options.unit ?? "ml")!;
  return { ...facts, id: uid(700), revision: options.revision ?? 1, active: options.active ?? true, listRevision: 3, setBy: uid(999),
    setAt: "2026-12-09T09:30:00Z" };
}

type Scenario = { canReview: boolean; sent: boolean; unit: string; verticals: number; register: StoredVerticalRegister; entries: ItemEntryView[];
  qualifiers: { network?: string | null; material?: string | null; diameter?: string | null }; part: ItemVerticalPart | null };
let scenario: Scenario;
const ok = <T,>(data: T) => ({ ok: true as const, data });
const refusal = (message: string) => ({ ok: false as const, error: { status: 409, code: "CONFLICT", message, retryable: false } });
const readings = () => DETAIL_READINGS.map((reading) => (reading.itemId === ITEMS.notFound && reading.planKey === PLAN_RDC
  ? { ...reading, sent: scenario.sent, entry: scenario.entries.find((entry) => entry.planKey === PLAN_RDC) ?? null } : reading));
const items = (): ItemTablePoste[] => DETAIL_ITEMS.map((item) => (item.id === ITEMS.notFound
  ? { ...item, label: "Chute EU PVC Ø100", expectedUnit: scenario.unit } : item));
const tableOf = (request: Partial<ItemTableAddress> = {}) => fixtureItemTable({ items: items(), readings: readings(), entries: scenario.entries,
  plans: DETAIL_PLANS, canReview: scenario.canReview, limit: 50, scope: request.scope, filter: request.filter, offset: request.offset,
  focusItemId: request.focusItemId ?? null, verticalParts: scenario.part ? { [ITEMS.notFound]: scenario.part } : {} });
/** Six metres entered on the RDC plan: the plans' part of the total. */
const entry = (quantity = 6, unit = "ml"): ItemEntryView => ({ itemId: ITEMS.notFound, scope: "plan", planKey: PLAN_RDC,
  revision: 1, quantity, unit, category: "site_survey", note: null, included: true, actorId: JOB_RDC, at: "2026-12-09T09:00:00Z",
  previous: null });
/** What the server answers a command with: the part it computed from the rubric, written. */
function serverWrites(command: PosteVerticalPartCommand) {
  const revision = (scenario.part?.revision ?? 0) + 1;
  if (command.gesture === "withdraw") {
    scenario.part = { ...scenario.part!, active: false, revision };
    return ok({ part: scenario.part, action: "withdrawn" as const, replayed: false });
  }
  const view = rubricView(scenario.register, command.scope.kind === "affaire" ? { kind: "affaire" } : { kind: "unshafted" });
  const natures = view.lines!.filter((line) => command.keys.includes(line.key)).map((line) => line.nature);
  const action = scenario.part?.active ? "updated" as const : "set" as const;
  scenario.part = { ...partOf(natures, { register: scenario.register, unit: scenario.unit,
    measure: scenario.unit === "u" ? "slabs" : "length" }), revision };
  return ok({ part: scenario.part, action, replayed: false });
}

beforeEach(() => {
  scenario = { canReview: true, sent: false, unit: "ml", verticals: 4, register: BASE, entries: [], qualifiers: { material: "PVC", diameter: "Ø100" },
    part: null };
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
  rubric.count.mockImplementation(async () => ok({ verticals: scenario.verticals, parts: scenario.part?.active ? 1 : 0 }));
  rubric.load.mockImplementation(async () => ok({ register: scenario.register, qualifiers: scenario.qualifiers }));
  rubric.read.mockImplementation(async () => ok({ ...scenario.register, can_write: true }));
  rubric.write.mockImplementation(async (command: PosteVerticalPartCommand) => serverWrites(command));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "https://app.test");
    if (url.pathname.includes("/takeoff/plan-traces")) return Response.json({ ok: false, error: { code: "NOT_FOUND", message: "x" } }, { status: 404 });
    if (url.pathname.includes("/items/measures/")) return Response.json({ ok: true, data: fixtureMeasureReview(url.pathname.split("/").at(-1)!) });
    const view = planViews()[`${url.searchParams.get("lecture") ?? ""}:${url.searchParams.get("plan") ?? ""}`];
    return view ? Response.json({ ok: true, data: view })
      : Response.json({ ok: false, error: { code: "TAKEOFF_ITEM_DETAIL_PLAN_NOT_FOUND", message: "x" } }, { status: 404 });
  }));
  let intents = 0;
  vi.stubGlobal("crypto", { ...globalThis.crypto, randomUUID: () => `91111111-1111-4111-8111-${String(++intents).padStart(12, "0")}` });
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
/** The poste's one screen, from the affaire's table (its whole scope) or from the table filtered on the RDC plan. */
function open(options: { planScope?: boolean; wrapper?: typeof FreshCache } = {}) {
  const href = takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC,
    from: options.planScope ? `postePlan=${PLAN_RDC}&tab=jobs` : "tab=jobs" });
  const url = new URL(href, "https://app.test");
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  member += 1;
  return render(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey={`tenant:member-${member}`} />, { wrapper: options.wrapper ?? FreshCache });
}

async function settle() {
  for (let index = 0; index < 8; index += 1) await act(async () => { await Promise.resolve(); });
}

const here = () => `${window.location.pathname}${window.location.search}`;
const evidence = () => within(screen.getByRole("complementary", { name: "Preuve et décisions du poste" }));
const tools = () => within(evidence().getByRole("region", { name: "Obtenir la quantité" }));
const TOOL = "Ajouter les liaisons verticales";
const rubricDialog = () => within(screen.getByRole("dialog", { name: "Liaisons verticales du poste" }));
const line = (name: string) => rubricDialog().getByRole("checkbox", { name: new RegExp(`^${name}`) });
const part = () => within(evidence().getByRole("region", { name: "Liaisons verticales du poste" }));
/** The part's heading line, whose figure, verticals and lines sit in several elements. */
const heading = () => part().getByText((_, element) => element?.tagName === "P" && /^Liaisons verticales · /.test(element.textContent ?? ""));
const written = () => rubric.write.mock.calls.map(([command]) => command as PosteVerticalPartCommand);
const EU_KEY = rubricView(BASE).lines!.find((value) => value.nature === "EU")!.key;
const EV_KEY = rubricView(BASE).lines!.find((value) => value.nature === "EV")!.key;

describe("TakeoffItemDetailScreen, « Liaisons verticales » added to the poste", () => {
  it("adds the poste's lines in one gesture, over the poste's one address, then shows the part in its total", async () => {
    open();
    await settle();
    const tool = await tools().findByRole("button", { name: TOOL });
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
    fireEvent.click(line("EV · PVC · Ø100"));
    expect(rubricDialog().getByTestId("poste-liaisons-total")).toHaveTextContent("Total : 24,50 ml · 3 verticales");
    expect(rubricDialog().getByText(/1 tronçon « à compléter » n’est pas compté dans ce total\./)).toBeVisible();
    expect(rubricDialog().getByRole("link", { name: "Compléter la rubrique" }))
      .toHaveAttribute("href", `/dashboard/affaires/${DETAIL_PROJECT}/takeoff/liaisons-verticales`);
    fireEvent.click(line("EV · PVC · Ø100"));
    expect(rubric.write).not.toHaveBeenCalled();
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 18,50 ml au poste" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Liaisons verticales du poste" })).not.toBeInTheDocument());
    // What the server is asked: the selection and the figure shown, at the generations read; no entry is opened.
    expect(written()).toEqual([{ gesture: "set", projectId: DETAIL_PROJECT, itemId: ITEMS.notFound, expectedRevision: 0,
      scope: { kind: "affaire" }, keys: [EU_KEY], intentKey: expect.any(String),
      shown: { quantity: 18.5, unit: "ml", leftOut: 0, registerRevision: 7, stackRevision: 3 } }]);
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
    expect((await screen.findAllByText("Liaisons verticales ajoutées au poste : 18,50 ml."))[0]).toBeInTheDocument();
    await waitFor(() => expect(heading()).toHaveTextContent(/18,50 ml · 2 verticales \(EU PVC Ø100\)/));
    expect(part().getByTestId("poste-liaisons-somme")).toHaveTextContent("Liaisons verticales 18,50 ml, sans mesure de plan retenue");
    expect(await screen.findByText("Pas encore au devis")).toBeVisible();
    expect(await part().findByText("La part correspond à la rubrique.")).toBeVisible();
    expect(here()).toBe(address);
    // The plan still has no quantity retained: its tools stay offered beside the part (review of lot 2c).
    expect(tools().getByRole("button", { name: "Saisir une quantité" })).toBeVisible();
    expect(tools().queryByRole("button", { name: TOOL })).not.toBeInTheDocument();
  });

  it("adds the slabs crossed on a poste counted in units", async () => {
    scenario.unit = "u";
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: TOOL }));
    await waitFor(() => expect(rubricDialog().getByTestId("poste-liaisons-total")).toHaveTextContent("Total : 6 u · 2 verticales"));
    expect(rubricDialog().getByText(/les dalles traversées des lignes cochées, en u\. Elles s’ajoutent aux mesures des plans/)).toBeVisible();
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 6 u au poste" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ shown: { quantity: 6, unit: "u" } }));
  });

  it("ticks nothing and says so when no line is the poste's, and adds nothing untouched", async () => {
    scenario.qualifiers = { material: "Fonte", diameter: "Ø100" };
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: TOOL }));
    await waitFor(() => expect(rubricDialog().getByText("Aucune ligne ne correspond au poste (Fonte, Ø100) : cochez celles à ajouter.")).toBeVisible());
    expect(rubricDialog().getAllByRole("checkbox").filter((box) => (box as HTMLInputElement).checked)).toEqual([]);
    expect(rubricDialog().getByRole("button", { name: "Ajouter au poste" })).toBeDisabled();
  });

  it("writes nothing when the rubric changed meanwhile: it reads it again and shows the new figure", async () => {
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: TOOL }));
    await waitFor(() => expect(line("EU · PVC · Ø100")).toBeChecked());
    scenario.register = MOVED;
    rubric.write.mockResolvedValueOnce(refusal("La rubrique a changé : relisez le total."));
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 18,50 ml au poste" }));
    await waitFor(() => expect(rubricDialog().getByText(/La rubrique a changé : relisez le total\. Les lignes/)).toBeVisible());
    expect(rubricDialog().getByTestId("poste-liaisons-total")).toHaveTextContent("Total : 22,50 ml · 2 verticales");
    expect(scenario.part).toBeNull();
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 22,50 ml au poste" }));
    await waitFor(() => expect(written()[1]).toMatchObject({ shown: { quantity: 22.5, registerRevision: 8, stackRevision: 4 } }));
    // Another content, another intention.
    expect(written()[1]!.intentKey).not.toBe(written()[0]!.intentKey);
  });

  it("reads the poste again with the rubric when the poste changed meanwhile: its part's revision, then its unit", async () => {
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: TOOL }));
    await waitFor(() => expect(line("EU · PVC · Ø100")).toBeChecked());
    // Another tab added a part meanwhile.
    scenario.part = partOf(["EU"], { revision: 1 });
    rubric.write.mockResolvedValueOnce(refusal("Le poste a changé entre-temps : relisez-le avant de modifier ses liaisons verticales."));
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 18,50 ml au poste" }));
    await waitFor(() => expect(rubricDialog().getByText(/^Le poste a changé entre-temps/)).toBeVisible());
    expect(rubricDialog().queryByText(/La rubrique a changé/)).not.toBeInTheDocument();
    fireEvent.click(rubricDialog().getByRole("button", { name: "Remplacer la part par 18,50 ml" }));
    await waitFor(() => expect(written()[1]).toMatchObject({ gesture: "set", expectedRevision: 1 }));
  });

  it("takes the poste's new unit when it changed while the dialog was open", async () => {
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: TOOL }));
    await waitFor(() => expect(line("EU · PVC · Ø100")).toBeChecked());
    scenario.unit = "m";
    rubric.write.mockResolvedValueOnce(refusal("Le poste a changé entre-temps : relisez-le avant de modifier ses liaisons verticales."));
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 18,50 ml au poste" }));
    fireEvent.click(await rubricDialog().findByRole("button", { name: "Ajouter 18,50 m au poste" }));
    await waitFor(() => expect(written()[1]).toMatchObject({ expectedRevision: 0, shown: { quantity: 18.5, unit: "m" } }));
  });

  it("says a refusal in the dialog, writes nothing, and keeps the same intention for the same content", async () => {
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: TOOL }));
    await waitFor(() => expect(line("EU · PVC · Ø100")).toBeChecked());
    rubric.write.mockResolvedValueOnce({ ok: false, error: { status: 503, code: "UNAVAILABLE", message: "Service indisponible.", retryable: true } });
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 18,50 ml au poste" }));
    expect(await rubricDialog().findByRole("alert")).toHaveTextContent("Service indisponible.");
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 18,50 ml au poste" }));
    await waitFor(() => expect(written()).toHaveLength(2));
    expect(written()[1]!.intentKey).toBe(written()[0]!.intentKey);
  });

  it("locks the ticks and the gaine while the part is written", async () => {
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: TOOL }));
    await waitFor(() => expect(line("EU · PVC · Ø100")).toBeChecked());
    let release: () => void = () => undefined;
    rubric.write.mockImplementationOnce((command: PosteVerticalPartCommand) => new Promise((resolve) => {
      release = () => resolve(serverWrites(command));
    }));
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 18,50 ml au poste" }));
    await waitFor(() => expect(line("EV · PVC · Ø100")).toBeDisabled());
    expect(rubricDialog().getByLabelText("Gaine")).toBeDisabled();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Liaisons verticales du poste" })).not.toBeInTheDocument());
  });

  it("writes under a development double mount (StrictMode): the dialog closes, it is not left busy", async () => {
    open({ wrapper: StrictFreshCache });
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: TOOL }));
    await waitFor(() => expect(line("EU · PVC · Ø100")).toBeChecked());
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 18,50 ml au poste" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Liaisons verticales du poste" })).not.toBeInTheDocument());
    expect(rubric.write).toHaveBeenCalledTimes(1);
  });

  it("offers the gaine even when the rubric holds a single one", async () => {
    scenario.register = { ...BASE, verticals: BASE.verticals.filter((vertical) => vertical.shaft_id === GT1) };
    scenario.verticals = 2;
    open();
    await settle();
    fireEvent.click(await tools().findByRole("button", { name: TOOL }));
    const gaine = await rubricDialog().findByLabelText("Gaine");
    expect(within(gaine).getAllByRole("option").map((option) => option.textContent)).toEqual(["Toute l’affaire", "GT 1"]);
    fireEvent.change(gaine, { target: { value: `gt:${GT1}` } });
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 18,50 ml au poste" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ scope: { kind: "shaft", id: GT1 } }));
  });

  it.each([
    ["a quantity entered on a plan", () => { scenario.entries = [entry()]; }],
    ["a plan sent to the estimate", () => { scenario.sent = true; }],
  ])("is offered after %s, with its own rule", async (_case, given) => {
    given();
    open();
    await settle();
    await waitFor(() => expect(evidence().getByRole("heading", { name: "Chute EU PVC Ø100" })).toBeVisible());
    expect(await evidence().findByRole("button", { name: TOOL })).toBeVisible();
  });

  it.each([
    ["on a poste in m²", "m2"], ["on a lump sum (ens)", "ens"], ["on a lump sum (forfait)", "forfait"],
  ])("is not offered %s, and the rubric is not read", async (_case, unit) => {
    scenario.unit = unit;
    open();
    await settle();
    expect(await tools().findByRole("button", { name: "Saisir une quantité" })).toBeVisible();
    await settle();
    expect(evidence().queryByRole("button", { name: TOOL })).not.toBeInTheDocument();
    expect(rubric.count).not.toHaveBeenCalled();
  });

  it("is not offered to a member who may read but not review, who never reads the rubric for it", async () => {
    scenario.canReview = false;
    open();
    await settle();
    await waitFor(() => expect(evidence().getByRole("heading", { name: "Chute EU PVC Ø100" })).toBeVisible());
    await settle();
    expect(evidence().queryByRole("button", { name: TOOL })).not.toBeInTheDocument();
    expect(rubric.count).not.toHaveBeenCalled();
  });

  it("is not offered while the affaire's rubric holds no vertical, and appears when the window comes back", async () => {
    scenario.verticals = 0;
    open();
    await settle();
    expect(await tools().findByRole("button", { name: "Saisir une quantité" })).toBeVisible();
    await waitFor(() => expect(rubric.count).toHaveBeenCalled());
    await settle();
    expect(evidence().queryByRole("button", { name: TOOL })).not.toBeInTheDocument();
    scenario.verticals = 4;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(await tools().findByRole("button", { name: TOOL })).toBeVisible();
  });
});

describe("TakeoffItemDetailScreen, the poste's vertical part afterwards", () => {
  it("shows the sum the total makes with the plans, and agrees with the rubric", async () => {
    scenario.entries = [entry()];
    scenario.part = partOf(["EU"]);
    open();
    await settle();
    expect(await part().findByTestId("poste-liaisons-somme")).toHaveTextContent("Plans 6,00 ml + liaisons verticales 18,50 ml = 24,50 ml");
    // The retained figure says it is not the plans' alone.
    expect(evidence().getAllByText(/^Retenu.* \+ liaisons verticales$/).length).toBeGreaterThan(0);
    // Not « au devis »: the part is not sent yet.
    expect(evidence().queryByText(/^Quantité retenue.*\+ liaisons verticales$/)).not.toBeInTheDocument();
    expect(heading()).toHaveTextContent("Liaisons verticales · 18,50 ml · 2 verticales (EU PVC Ø100) · rubrique du 9 déc.");
    expect(await part().findByText("La part correspond à la rubrique.")).toBeVisible();
    expect(part().queryByRole("button", { name: "Mettre à jour" })).not.toBeInTheDocument();
    expect(evidence().queryByRole("button", { name: TOOL })).not.toBeInTheDocument();
  });

  it("says, beside agreeing, the tronçons the part's lines leave out", async () => {
    scenario.part = partOf(["EU", "EV"]);
    open();
    await settle();
    expect(await part().findByText("La part correspond à la rubrique.")).toBeVisible();
    expect(part().getByText(/1 tronçon « à compléter » n’est pas compté dans ce total\./)).toBeVisible();
    expect(part().getByRole("link", { name: "Compléter la rubrique" }))
      .toHaveAttribute("href", `/dashboard/affaires/${DETAIL_PROJECT}/takeoff/liaisons-verticales`);
  });

  it("modifies the part from its own lines and replaces it, the revision it was read at expected", async () => {
    scenario.part = partOf(["EU", "EV"], { revision: 3 });
    open();
    await settle();
    fireEvent.click(await part().findByRole("button", { name: "Modifier" }));
    await waitFor(() => expect(line("EV · PVC · Ø100")).toBeChecked());
    expect(line("EU · PVC · Ø100")).toBeChecked();
    expect(rubricDialog().getByText(/Lignes cochées d’après la part du poste/)).toBeVisible();
    fireEvent.click(line("EV · PVC · Ø100"));
    fireEvent.click(rubricDialog().getByRole("button", { name: "Remplacer la part par 18,50 ml" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ gesture: "set", expectedRevision: 3, keys: [EU_KEY] }));
    expect((await screen.findAllByText("Part des liaisons verticales mise à jour : 18,50 ml."))[0]).toBeInTheDocument();
  });

  it("withdraws the part, says so, and offers the tool again on the withdrawn revision", async () => {
    scenario.part = partOf(["EU"], { revision: 2 });
    open();
    await settle();
    fireEvent.click(await part().findByRole("button", { name: "Retirer" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ gesture: "withdraw", expectedRevision: 2 }));
    expect((await screen.findAllByText("Liaisons verticales retirées du poste."))[0]).toBeInTheDocument();
    await waitFor(() => expect(evidence().queryByRole("region", { name: "Liaisons verticales du poste" })).not.toBeInTheDocument());
    fireEvent.click(await tools().findByRole("button", { name: TOOL }));
    await waitFor(() => expect(line("EU · PVC · Ø100")).toBeChecked());
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 18,50 ml au poste" }));
    await waitFor(() => expect(written()[1]).toMatchObject({ gesture: "set", expectedRevision: 3 }));
  });

  it("gives the rubric's new figure and takes it in one click, the rubric read again first", async () => {
    scenario.part = partOf(["EU"]);
    scenario.register = MOVED;
    open();
    await settle();
    expect(await part().findByText("La rubrique donne maintenant 22,50 ml (retenu : 18,50 ml).")).toBeVisible();
    const reads = rubric.read.mock.calls.length;
    fireEvent.click(part().getByRole("button", { name: "Mettre à jour" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ gesture: "set", expectedRevision: 1, scope: { kind: "affaire" }, keys: [EU_KEY],
      shown: { quantity: 22.5, unit: "ml", leftOut: 0, registerRevision: 8, stackRevision: 4 } }));
    expect(rubric.read.mock.calls.length).toBeGreaterThan(reads);
    expect((await screen.findAllByText("Part des liaisons verticales mise à jour : 22,50 ml."))[0]).toBeInTheDocument();
  });

  it("offers no one-click update when the lines leave tronçons out: « Modifier » states them before writing", async () => {
    scenario.part = partOf(["EU", "EV"]);
    scenario.register = MOVED;
    open();
    await settle();
    expect(await part().findByText("La rubrique donne maintenant 28,50 ml (retenu : 24,50 ml).")).toBeVisible();
    expect(part().queryByRole("button", { name: "Mettre à jour" })).not.toBeInTheDocument();
    expect(part().getByText(/modifiez-la : les tronçons à compléter y sont signalés/)).toBeVisible();
    fireEvent.click(part().getByRole("button", { name: "Modifier" }));
    await waitFor(() => expect(rubricDialog().getByTestId("poste-liaisons-total")).toHaveTextContent("Total : 28,50 ml · 3 verticales"));
    expect(rubricDialog().getByText(/1 tronçon « à compléter » n’est pas compté dans ce total\./)).toBeVisible();
    fireEvent.click(rubricDialog().getByRole("button", { name: "Remplacer la part par 28,50 ml" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ keys: [EU_KEY, EV_KEY].sort(), shown: { leftOut: 1 } }));
  });

  it("says so when the figure moved again at the moment of updating, and writes nothing", async () => {
    scenario.part = partOf(["EU"]);
    scenario.register = MOVED;
    open();
    await settle();
    expect(await part().findByText("La rubrique donne maintenant 22,50 ml (retenu : 18,50 ml).")).toBeVisible();
    scenario.register = MOVED_AGAIN;
    fireEvent.click(part().getByRole("button", { name: "Mettre à jour" }));
    expect(await part().findByRole("alert")).toHaveTextContent("La rubrique a encore changé : vérifiez le nouveau chiffre avant de mettre la part à jour.");
    expect(part().getByText("La rubrique donne maintenant 24,50 ml (retenu : 18,50 ml).")).toBeVisible();
    expect(rubric.write).not.toHaveBeenCalled();
  });

  it("says so when the rubric cannot be read again, and writes nothing", async () => {
    scenario.part = partOf(["EU"]);
    scenario.register = MOVED;
    open();
    await settle();
    expect(await part().findByText("La rubrique donne maintenant 22,50 ml (retenu : 18,50 ml).")).toBeVisible();
    rubric.read.mockRejectedValueOnce(new Error(""));
    fireEvent.click(part().getByRole("button", { name: "Mettre à jour" }));
    expect(await part().findByRole("alert")).toHaveTextContent("La rubrique n’a pas pu être relue : la part n’est pas modifiée. Réessayez.");
    expect(rubric.write).not.toHaveBeenCalled();
  });

  it("says plainly a line the part names is gone, with no figure and nothing to update", async () => {
    scenario.part = partOf(["EU", "EV"]);
    scenario.register = { ...BASE, revision: 9, verticals: BASE.verticals.filter((vertical) => vertical.nature !== "EV") };
    open();
    await settle();
    expect(await part().findByText(/Cette ligne n’est plus dans la rubrique : EV PVC Ø100\./)).toBeVisible();
    expect(part().queryByRole("button", { name: "Mettre à jour" })).not.toBeInTheDocument();
  });

  it("says why a whole-affaire entry leaves the part out of the total", async () => {
    scenario.entries = [{ ...entry(30), scope: "affaire", planKey: null }];
    scenario.part = partOf(["EU"]);
    open();
    await settle();
    expect(await part().findByTestId("poste-liaisons-somme"))
      .toHaveTextContent("Un total saisi pour toute l’affaire remplace cette part : elle n’est pas comptée dans le total du poste.");
  });

  it("in a plan's scope, reads the affaire's part and says it belongs to no plan", async () => {
    scenario.part = partOf(["EU"]);
    open({ planScope: true });
    await settle();
    expect(await part().findByTestId("poste-liaisons-somme"))
      .toHaveTextContent("La part des liaisons verticales n’appartient à aucun plan : elle compte dans le total de l’affaire, pas dans celui d’un plan.");
    expect(heading()).toHaveTextContent(/18,50 ml · 2 verticales/);
    expect(evidence().queryByRole("button", { name: TOOL })).not.toBeInTheDocument();
  });

  it("in a plan's scope without a part, offers the tool and writes it for the affaire", async () => {
    open({ planScope: true });
    await settle();
    fireEvent.click(await evidence().findByRole("button", { name: TOOL }));
    await waitFor(() => expect(line("EU · PVC · Ø100")).toBeChecked());
    fireEvent.click(rubricDialog().getByRole("button", { name: "Ajouter 18,50 ml au poste" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ gesture: "set", expectedRevision: 0 }));
    expect(await part().findByTestId("poste-liaisons-somme")).toHaveTextContent(/n’appartient à aucun plan/);
  });

  // Codex review of #1184: in a plan's scope the line carries no part; the affaire's is read while the affaire holds one,
  // whatever the rubric now offers.
  it("in a plan's scope, shows a part the rubric no longer holds a vertical for, and withdraws it", async () => {
    scenario.part = partOf(["EU"]);
    scenario.verticals = 0;
    open({ planScope: true });
    await settle();
    expect(await part().findByTestId("poste-liaisons-somme")).toHaveTextContent(/n’appartient à aucun plan/);
    expect(evidence().queryByRole("button", { name: TOOL })).not.toBeInTheDocument();
    fireEvent.click(part().getByRole("button", { name: "Retirer" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ gesture: "withdraw", expectedRevision: 1 }));
  });

  it("in a plan's scope, shows a part whose poste is now in a unit that takes no vertical, and withdraws it", async () => {
    scenario.part = partOf(["EU"]);
    scenario.unit = "m2";
    open({ planScope: true });
    await settle();
    expect(await part().findByText(/L’unité du poste est passée de ml à m2/)).toBeVisible();
    fireEvent.click(part().getByRole("button", { name: "Retirer" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ gesture: "withdraw", expectedRevision: 1 }));
  });

  it("reads the poste again when a withdrawal finds it changed, and withdraws the revision read then", async () => {
    scenario.part = partOf(["EU"], { revision: 2 });
    open();
    await settle();
    await part().findByRole("button", { name: "Retirer" });
    // Another tab updated the part meanwhile.
    scenario.part = { ...scenario.part, revision: 3 };
    rubric.write.mockResolvedValueOnce(refusal("Le poste a changé entre-temps : relisez-le avant de modifier ses liaisons verticales."));
    fireEvent.click(part().getByRole("button", { name: "Retirer" }));
    expect(await part().findByRole("alert")).toHaveTextContent("Le poste a changé entre-temps : relisez-le avant de modifier ses liaisons verticales.");
    await settle();
    fireEvent.click(part().getByRole("button", { name: "Retirer" }));
    await waitFor(() => expect(written()[1]).toMatchObject({ gesture: "withdraw", expectedRevision: 3 }));
  });

  it("says the poste's unit changed since its part, counts nothing, and offers to redo or withdraw it, never to update it", async () => {
    scenario.part = partOf(["EU"]);
    scenario.register = MOVED;
    scenario.unit = "m";
    open();
    await settle();
    expect(await part().findByText("L’unité du poste est passée de ml à m : cette part n’est plus comptée. Modifiez-la pour la refaire en m, ou retirez-la."))
      .toBeVisible();
    expect(part().queryByTestId("poste-liaisons-somme")).not.toBeInTheDocument();
    expect(part().queryByText(/La rubrique donne maintenant/)).not.toBeInTheDocument();
    expect(part().queryByRole("button", { name: "Mettre à jour" })).not.toBeInTheDocument();
    expect(evidence().queryByText(/\+ liaisons verticales$/)).not.toBeInTheDocument();
    fireEvent.click(part().getByRole("button", { name: "Modifier" }));
    fireEvent.click(await rubricDialog().findByRole("button", { name: "Remplacer la part par 22,50 m" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ gesture: "set", expectedRevision: 1, shown: { quantity: 22.5, unit: "m" } }));
  });

  it("still offers to withdraw a part whose poste is now in a unit that takes no vertical", async () => {
    scenario.part = partOf(["EU"]);
    scenario.unit = "m2";
    open();
    await settle();
    expect(await part().findByText(/L’unité du poste est passée de ml à m2/)).toBeVisible();
    expect(part().queryByRole("button", { name: "Modifier" })).not.toBeInTheDocument();
    fireEvent.click(part().getByRole("button", { name: "Retirer" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ gesture: "withdraw", expectedRevision: 1 }));
  });

  it("shows the part to a reader without its gestures", async () => {
    scenario.canReview = false;
    scenario.part = partOf(["EU"]);
    open();
    await settle();
    expect(await part().findByTestId("poste-liaisons-somme")).toHaveTextContent("Liaisons verticales 18,50 ml, sans mesure de plan retenue");
    expect(part().queryByRole("button")).not.toBeInTheDocument();
  });
});
