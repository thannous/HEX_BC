import { readAtelierRoomAsk } from "@/lib/takeoff/atelier-proof";
import { act, cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect, useState, type ComponentProps } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The second depth of the review (lot 5): the detail of an item on its plan, on lines built as the table of items builds
// them (its fixtures and its model). Ways it could mislead, written with the screen:
// - an answer without a quantity drawn with a point, or without the pages searched;
// - an item never measured shown without its plan, or a scanned plan (no vector page) not drawn;
// - a move between items adding a history entry, losing its place across a page of the table, or a poll moving it;
// - the way back losing the table's filter, page or the item in focus;
// - a key acting in a field, with a modifier, or a gesture applied where the server would not, or a key that spends;
// - an old bookmark of an earlier reading showing the current reading's evidence over the earlier plan;
// - an item outside the filter (a radar link) refused, or an item foreign to the list shown.
// Before the detail is opened to members (review of #465), written before the fixes:
// - « lu le » said of a job that failed; « Page suivante » past a page count nobody knows;
// - another item's job on a shared plan shown as this item's earlier reading; on an earlier reading, an entry or a
//   journal of the current one; an observation of page 7 drawn on page 3;
// - a pending arrow overwriting an address the page gave meanwhile;
// - a plan opened by its dossier piece resolved and loaded again when chosen in « Plans du poste ».
// pdfjs is replaced by documents of nine pages; the reader by fixtures (item-detail.test-fixtures.ts).

const { getDocument, loads, destroyed } = vi.hoisted(() => ({ getDocument: vi.fn(), loads: [] as string[], destroyed: [] as string[] }));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));
// A plain press on a link runs its own `onNavigate` (the trail's way back), as the App Router's link does in the page.
vi.mock("next/link", async () => ({ default: (await import("@/components/navigation/ClientLink.test-utils")).ClientLink }));

import { PageStatusProvider } from "@/components/shell/page-status";
import { createTakeoffToolViewStore, TakeoffToolViewContext } from "@/components/takeoff/takeoff-tool-view";
import { itemDetailPath } from "@/components/takeoff/item-detail/ItemDetailEvidencePane";
import { TakeoffItemDetail, type ItemDetailGestureRequest, type ItemDetailOpenAddress } from "@/components/takeoff/item-detail/TakeoffItemDetail";
import { WHEEL_REST_MS } from "@/components/takeoff/item-detail/usePlanLiveView";
import { Button } from "@/components/ui/button";
import { useReviewFindingsWindow } from "@/components/takeoff/item-detail/reviewFindingsWindow";
import { WorkspacePanel } from "@/components/workspace";
import type { AnalysisReview } from "@/lib/takeoff/analysis-review";
import { readItemDetailAddress, type ItemDetailAddress } from "@/lib/takeoff/item-detail-address";
import type { ItemDetailReader } from "@/lib/takeoff/item-detail-client";
import type { ItemDetailLine } from "@/lib/takeoff/item-detail";
import { formatItemDetailDate } from "@/lib/takeoff/item-detail-labels";
import { ItemDetailPlanError, fetchItemDetailPlan } from "@/lib/takeoff/item-detail-client";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import {
  COPY_RDC, DETAIL_ITEMS, DETAIL_PROJECT, DETAIL_READINGS, ITEMS, JOB_EARLIER, JOB_R1, JOB_RDC, JOB_SCAN, MEMBER, MEMBER_NAME, PLAN_R1,
  PLAN_RDC, PLAN_SCAN, OUTSIDE_ITEM, basinLine, fixtureItemDetailReader, fixtureMeasureReview, notFoundLine, planViews,
} from "@/lib/takeoff/item-detail.test-fixtures";
import { fixtureAnswer, fixturePoste, fixtureReading } from "@/lib/takeoff/item-table.test-fixtures";
import { planTraceValue, sumPlanTraceValues } from "@/lib/takeoff/plan-traces/values";

const rendered: Array<{ url: string; page: number }> = [];
const failing = new Set<string>();
/** Bytes whose load never answers during the test (a slow route). */
const held = new Set<string>();
/** Bytes whose pages never finish drawing during the test (a slow render: the page's size is known, its sheet is not). */
const heldRenders = new Set<string>();
getDocument.mockImplementation(({ url }: { url: string }) => {
  loads.push(url);
  return {
    promise: held.has(url) ? new Promise(() => undefined) : failing.has(url) ? Promise.reject(new Error("Unexpected server response (404).")) : Promise.resolve({
      numPages: 9,
      getPage: (number: number) => (number > 9 ? Promise.reject(new Error("Invalid page request.")) : Promise.resolve({
        getViewport: ({ scale }: { scale: number }) => ({ width: 1190.55 * scale, height: 841.89 * scale }),
        render: () => {
          rendered.push({ url, page: number });
          return { promise: heldRenders.has(url) ? new Promise<void>(() => undefined) : Promise.resolve(), cancel: () => undefined };
        },
      })),
    }),
    destroy: () => {
      destroyed.push(url);
      return Promise.resolve();
    },
  };
});

const TABLE = "postePlan=&posteState=measured&posteLimit=25&tab=jobs";
const TAKEOFF = `/dashboard/affaires/${DETAIL_PROJECT}/takeoff`;
const attested = (job: string, copy: string) => `/api/takeoff/jobs/${job}/vector-plans/${copy}`;
/** The journal the table serves for an item (its history route): the basin's acceptance, nothing for the others. */
const fetches: string[] = [];

function address(overrides: Partial<ItemDetailAddress>): ItemDetailAddress {
  return { itemId: ITEMS.basin, planKey: null, jobId: null, page: null, source: null, answerId: null, observationId: null,
    versionId: null, ...overrides };
}

/** Called once an address is committed, before the detail's passive effects (and their cleanups) run. */
let addressCommitted: ((address: ItemDetailAddress) => void) | null = null;

/** The page around the detail: it follows the address the detail replaces in place, as the router's search parameters do. */
function Page({ initial, reader, onBack, onGesture, onRefused, setter, extra }: {
  initial: ItemDetailAddress; reader: ItemDetailReader; onBack: (href: string) => void;
  onGesture?: (request: ItemDetailGestureRequest) => void; onRefused?: (caught: unknown) => boolean;
  /** Receives the way the page itself gives another address (the router, a link). */
  setter?: (set: (address: ItemDetailAddress) => void) => void;
  /** What the screen around gives besides (a review's analysis, its finds and its send). */
  extra?: Partial<ComponentProps<typeof TakeoffItemDetail>>;
}) {
  const [shown, setShown] = useState(initial);
  setter?.(setShown);
  useLayoutEffect(() => addressCommitted?.(shown), [shown]);
  return (
    <TakeoffItemDetail projectId={DETAIL_PROJECT} address={shown} reader={reader} tableQuery={TABLE} onBack={onBack} onGesture={onGesture}
      onRefused={onRefused} {...extra}
      onAddressChange={(href) => {
        const read = readItemDetailAddress(new URL(href, "https://app.test").searchParams);
        if (read.kind === "detail") setShown(read.address);
      }} />
  );
}

async function settle() {
  for (let index = 0; index < 6; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

/** What the screen hands the shell's status bar (page-status.tsx), as the channel carries it. */
const statusPublished = vi.fn<(owner: { readonly rank: number }, status: string | null) => void>();
const lastStatus = () => {
  const json = statusPublished.mock.lastCall?.[1];
  return json ? JSON.parse(json) as Record<string, unknown> : null;
};

function open(initial: ItemDetailAddress, options: Parameters<typeof fixtureItemDetailReader>[0] = {},
  prepare?: (reader: ItemDetailReader) => void, toolViews: ReturnType<typeof createTakeoffToolViewStore> | null = null,
  extra?: Partial<ComponentProps<typeof TakeoffItemDetail>>) {
  const { reader, calls } = fixtureItemDetailReader(options);
  prepare?.(reader);
  const onBack = vi.fn();
  const onGesture = vi.fn();
  const onRefused = vi.fn(() => true);
  let set: (address: ItemDetailAddress) => void = () => undefined;
  // A cache of the journal's reads of its own: each test reads the journal its stub serves.
  const view = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <PageStatusProvider value={{ rank: () => 1, publish: statusPublished }}>
        <TakeoffToolViewContext.Provider value={toolViews}>
          <Page initial={initial} reader={reader} onBack={onBack} onGesture={onGesture} onRefused={onRefused}
            setter={(value) => { set = value; }} extra={extra} />
        </TakeoffToolViewContext.Provider>
      </PageStatusProvider>
    </SWRConfig>);
  return { ...view, reader, calls, onBack, onGesture, onRefused, setAddress: (next: ItemDetailAddress) => act(async () => set(next)) };
}

const evidence = () => within(screen.getByRole("complementary", { name: "Preuve et décisions du poste" }));
/**
 * « Détails du poste » (ⓘ in the « Poste sélectionné » window's heading), opened on `tab`: the terms, the state, the
 * source, the proof and the journal the window keeps out of its body.
 */
function details(tab: "Résumé" | "Preuve" | "Historique" = "Résumé") {
  if (!screen.queryByRole("dialog", { name: "Détails du poste" })) fireEvent.click(screen.getByRole("button", { name: "Détails du poste" }));
  const bubble = screen.getByRole("dialog", { name: "Détails du poste" });
  fireEvent.click(within(bubble).getByRole("tab", { name: tab }));
  return within(bubble);
}
/** Closes « Détails du poste » by its ✕; the focus goes back where it was before the bubble opened. */
async function closeDetails() {
  fireEvent.click(screen.getByRole("button", { name: "Fermer : Détails du poste" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Détails du poste" })).toBeNull());
}
/** How many decisions « Accepté … » the bubble's « Preuve » lists for the poste shown, the bubble closed again. */
async function acceptedInProof() {
  const accepted = details("Preuve").queryAllByText(/^Accepté/).length;
  await closeDetails();
  return accepted;
}
/** The actions of the « Poste sélectionné » window's ⋯ menu, by name (none: no ⋯); the menu is closed again. */
function posteActions() {
  const button = screen.queryByRole("button", { name: "Actions du poste" });
  if (!button) return [];
  fireEvent.click(button);
  const names = within(screen.getByRole("menu")).getAllByRole("menuitem").map((item) => item.textContent);
  fireEvent.click(button);
  return names;
}
/**
 * A link of the screen's « Actions » (the end rail's menu from 64rem), read with the menu opened then closed again; null
 * where neither the menu nor the link is offered.
 */
function actionLink(name: string) {
  const windows = screen.queryByRole("toolbar", { name: "Fenêtres" });
  const button = windows && within(windows).queryByRole("button", { name: "Actions" });
  if (!button) return null;
  fireEvent.click(button);
  const link = screen.queryByRole("menuitem", { name });
  fireEvent.click(button);
  return link;
}
// From 64rem (the width of these tests, which lay nothing out) the list is a window, closed at first: its rail button
// opens it. The keys pressed on it are the list's own; the same keys with the list closed are tested apart.
const list = () => {
  const closed = screen.queryByRole("button", { name: "Liste des postes", expanded: false });
  if (closed) fireEvent.click(closed);
  return screen.getByRole("listbox", { name: "Liste des postes" });
};
/** A workspace narrower than 64rem: jsdom lays nothing out, so the frame is given the width it would measure. Returns the undo. */
function narrowWorkspace() {
  const measure = HTMLElement.prototype.getBoundingClientRect;
  const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-workspace") ? new DOMRect(0, 0, 600, 800) : measure.call(this);
  });
  return () => spy.mockRestore();
}
const planRegion = () => screen.getByRole("region", { name: "Plan du poste" });
const rail = (name: "Outils du plan" | "Fenêtres") => within(screen.getByRole("toolbar", { name }));
const selected = () => within(list()).getAllByRole("option").find((option) => option.getAttribute("aria-selected") === "true")?.textContent ?? null;
const here = () => `${window.location.pathname}${window.location.search}`;
const MISMATCH = "Ce lien ne désigne pas une lecture de ce poste.";
/** The view a reload of the current address opens: the address read again, on a new detail. */
function reload(options: Parameters<typeof fixtureItemDetailReader>[0] = {}) {
  const read = readItemDetailAddress(new URLSearchParams(window.location.search));
  expect(read.kind).toBe("detail");
  cleanup();
  rendered.length = 0;
  return open((read as { address: ItemDetailAddress }).address, options);
}

beforeEach(() => {
  window.history.replaceState(null, "", `${TAKEOFF}?${TABLE}&poste=${ITEMS.basin}`);
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    fetches.push(String(input));
    if (String(input).includes("/items/remeasure?")) return Response.json({ ok: true, data: null });
    if (String(input).includes("/items/measures/")) {
      return Response.json({ ok: true, data: fixtureMeasureReview(String(input).split("/").at(-1)!) });
    }
    const item = /\/items\/([^/]+)\/history/.exec(String(input))?.[1] ?? null;
    const events = item === ITEMS.basin ? [{ id: 1, event: "accepted", planKey: PLAN_RDC, takeoffItemId: null, before: null,
      after: { kind: "accepted" }, actorId: MEMBER, at: "2026-11-21T10:00:00.000Z" }] : [];
    return new Response(JSON.stringify({ ok: true, data: { projectId: DETAIL_PROJECT, itemId: item, events, offset: 0, limit: 20,
      hasMore: false, names: { [MEMBER]: MEMBER_NAME } } }), { status: 200 });
  }));
});

afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0)); // The plan's reader lets its document go once React is done.
  rendered.length = 0;
  loads.length = 0;
  destroyed.length = 0;
  fetches.length = 0;
  failing.clear();
  held.clear();
  heldRenders.clear();
  vi.unstubAllGlobals();
});

/** The quantities « Détails du poste » lists, in the order shown, as « term : value ». */
function stateQuantities() {
  const terms = details().getAllByRole("term");
  return terms.map((term) => `${term.textContent?.trim()} : ${term.nextElementSibling?.textContent?.trim()}`)
    .filter((value) => /^(Mesuré sur plan|Prévu à la DPGF|Écart|Quantité à retenir : écart DPGF|Quantité retenue) :/.test(value));
}

/** The item's plans, as the workspace's tabs. */
const planTabs = () => within(screen.getByRole("tablist", { name: "Plans du poste" }));

describe("TakeoffItemDetail, the states of an item", () => {
  it.each([
    { referenceQuantity: 1, dpgfReference: "3.1.2", expected: ["Mesuré sur plan : 3 u", "Prévu à la DPGF : 1 u (réf. 3.1.2)",
      "Écart : 2 u de plus, soit +200 %", "Quantité retenue : À décider"] },
    { referenceQuantity: 3.01, dpgfReference: null, expected: ["Mesuré sur plan : 3 u", "Prévu à la DPGF : 3,01 u",
      "Écart : 0,01 u de moins, soit -0,33 %", "Quantité retenue : À décider"] },
    { referenceQuantity: null, dpgfReference: null, expected: ["Mesuré sur plan : 3 u", "Prévu à la DPGF : Quantité DPGF non renseignée",
      "Quantité retenue : À décider"] },
  ])("shows the state quantities in order with reference $referenceQuantity", async ({ referenceQuantity, dpgfReference, expected }) => {
    const item = { ...DETAIL_ITEMS[0], referenceQuantity, dpgfReference, origin: "dpgf" as const };
    const reading = { ...DETAIL_READINGS[0], decision: null, decisionRevision: 0,
      answer: fixtureAnswer("measured", 3, { jobId: JOB_RDC }) };
    // The measure's review agrees with the reading shown: the item's decision, hence what is retained, may be said.
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => String(input).includes("/items/measures/")
      ? Response.json({ ok: true, data: fixtureMeasureReview(String(input).split("/").at(-1)!, [reading]) }) : others(input)));
    open(address({}), { items: [item], readings: [reading] });
    await settle();
    expect(stateQuantities()).toEqual(expected);
  });

  // N60: the gap beside the figure and in « Détails du poste » is one gap, said in the same words as the table's column.
  it("says the gap beside the figure as « Détails du poste » says it", async () => {
    const item = { ...DETAIL_ITEMS[0], referenceQuantity: 1, dpgfReference: "3.1.2", origin: "dpgf" as const };
    const reading = { ...DETAIL_READINGS[0], decision: null, decisionRevision: 0, answer: fixtureAnswer("measured", 3, { jobId: JOB_RDC }) };
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => String(input).includes("/items/measures/")
      ? Response.json({ ok: true, data: fixtureMeasureReview(String(input).split("/").at(-1)!, [reading]) }) : others(input)));
    open(address({}), { items: [item], readings: [reading] });
    await settle();
    expect(screen.getByTestId("poste-detail-ecart")).toHaveTextContent(/^Écart - 2 u de plus, soit \+200 %$/);
    expect(stateQuantities()).toContain("Écart : 2 u de plus, soit +200 %");
  });

  // N60: once the measure is retained (« J’ai vérifié l’écart à la DPGF. »), the gap is said, no longer an alert.
  it("keeps the gap of a measure retained in view without asking to verify it again", async () => {
    const item = { ...DETAIL_ITEMS[0], referenceQuantity: 1, dpgfReference: "3.1.2", origin: "dpgf" as const };
    const measured = fixtureAnswer("measured", 3, { jobId: JOB_RDC });
    const answer = { ...measured, observations: measured.observations.map((entry) => ({ ...entry,
      row: entry.row ? { ...entry.row, isVerified: true } : entry.row })) };
    const decision = { kind: "accepted" as const, revision: 1, actorId: MEMBER, at: "2026-11-21T11:00:00.000Z" };
    const pending = { ...DETAIL_READINGS[0], decision: null, decisionRevision: 0, answer };
    const retained = { ...pending, decision, decisionRevision: 1 };
    for (const [reading, alert] of [[pending, true], [retained, false]] as const) {
      const others = globalThis.fetch;
      vi.stubGlobal("fetch", vi.fn(async (input: string) => String(input).includes("/items/measures/")
        ? Response.json({ ok: true, data: fixtureMeasureReview(String(input).split("/").at(-1)!, [reading]) }) : others(input)));
      open(address({}), { items: [item], readings: [reading] });
      await settle();
      expect(screen.getByTestId("poste-detail-ecart")).toHaveTextContent(/^Écart - 2 u de plus, soit \+200 %$/);
      expect(screen.getByTestId("poste-detail-ecart").getAttribute("data-variant") === "warning").toBe(alert);
      expect(details().queryAllByText(/écart à la DPGF à vérifier/)).toHaveLength(alert ? 1 : 0);
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  // N60 (review): a row corrected before retaining moves the gap of what is retained away from the reading's: both are said.
  it("says the gap of the quantity retained beside the reading's when a correction moved it", async () => {
    const item = { ...DETAIL_ITEMS[0], referenceQuantity: 1, dpgfReference: "3.1.2", origin: "dpgf" as const };
    const measured = fixtureAnswer("measured", 3, { jobId: JOB_RDC });
    const answer = { ...measured, observations: measured.observations.map((entry) => ({ ...entry,
      row: entry.row ? { ...entry.row, quantity: 2, isVerified: true } : entry.row })) };
    const reading = { ...DETAIL_READINGS[0], answer, decisionRevision: 1,
      decision: { kind: "accepted" as const, revision: 1, actorId: MEMBER, at: "2026-11-21T11:00:00.000Z" } };
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => String(input).includes("/items/measures/")
      ? Response.json({ ok: true, data: fixtureMeasureReview(String(input).split("/").at(-1)!, [reading]) }) : others(input)));
    open(address({}), { items: [item], readings: [reading] });
    await settle();
    expect(stateQuantities()).toEqual(expect.arrayContaining(["Écart : 2 u de plus, soit +200 %",
      "Quantité à retenir : écart DPGF : 1 u de plus, soit +100 %"]));
  });

  // N60: a reading left to verify has no gap of its own; the quantity entered for the poste has one, and it is said.
  it("says the gap of the quantity to retain where the reading has none, never an empty « Écart »", async () => {
    const items = [{ ...DETAIL_ITEMS[4], origin: "dpgf" as const, referenceQuantity: 4 }];
    const entry = { itemId: ITEMS.scan, scope: "affaire" as const, planKey: null, revision: 1, quantity: 5, unit: "u",
      category: "site_survey" as const, note: null, included: true, actorId: MEMBER, at: "2026-11-21T11:00:00.000Z", previous: null };
    open(address({ itemId: ITEMS.scan }), { items, entries: [entry], listOrigin: "dpgf" });
    await settle();
    expect(stateQuantities().slice(0, 3)).toEqual(["Mesuré sur plan : À vérifier", "Prévu à la DPGF : 4 u",
      "Quantité à retenir : écart DPGF : 1 u de plus, soit +25 %"]);
  });

  it.each([
    { state: "pending", pending: true, message: "Vérification de la décision sur cette mesure…" },
    { state: "failed", pending: false, message: "Impossible de vérifier la décision sur cette mesure." },
    { state: "disagrees", pending: true, message: "La décision sur cette mesure a changé. Relecture du poste…" },
  ])("hides the retained quantity, never the gap to the plan's measure, when the decision is $state", async ({ state, pending, message }) => {
    const item = { ...DETAIL_ITEMS[0], referenceQuantity: 1, dpgfReference: "3.1.2", origin: "dpgf" as const };
    const reading = { ...DETAIL_READINGS[0], decision: null, decisionRevision: 0,
      answer: fixtureAnswer("measured", 3, { jobId: JOB_RDC }) };
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn((input: string) => {
      if (!String(input).includes("/items/measures/")) return others(input);
      if (state === "pending") return new Promise<Response>(() => undefined);
      if (state === "failed") return Promise.resolve(Response.json({ ok: false, error: { message: "Lecture impossible." } }, { status: 500 }));
      return Promise.resolve(Response.json({ ok: true, data: {
        ...fixtureMeasureReview(reading.answer.answerId, [reading]), effective_decision: "accepted", decision_revision: 1,
      } }));
    }));
    const toolViews = createTakeoffToolViewStore();
    open(address({}), { items: [item], readings: [reading] }, undefined, toolViews);
    await settle();
    expect(stateQuantities()).toEqual(["Mesuré sur plan : 3 u", "Prévu à la DPGF : 1 u (réf. 3.1.2)", "Écart : 2 u de plus, soit +200 %"]);
    expect(evidence().getByText(message)).toBeVisible();
    expect(toolViews.read().detail).toMatchObject({ decision: { shown: false, pending, message } });
  });

  // TI-775: on a tablet, the detail says what the table says.
  it("opens the proof's page from the plan's name, keeps an unreadable reading « À vérifier » and names an item absent from the DPGF", async () => {
    const answer = basinLine.readings[0]!.answer!.answerId;
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, answerId: answer, observationId: "o-rdc-7" }));
    await settle();
    expect(rendered.at(-1)?.page).toBe(7);
    fireEvent.click(details().getByRole("button", { name: /- p\. 2$/ }));
    await settle();
    expect(rendered.at(-1)?.page).toBe(2);
    cleanup();

    const items = [{ ...DETAIL_ITEMS[1], origin: "manual" as const }, { ...DETAIL_ITEMS[4], origin: "dpgf" as const, referenceQuantity: 4 }];
    open(address({ itemId: ITEMS.scan }), { items, listOrigin: "dpgf" });
    await settle();
    expect(stateQuantities().slice(0, 3)).toEqual(["Mesuré sur plan : À vérifier", "Prévu à la DPGF : 4 u", "Écart : -"]);
    expect(details().queryByRole("button", { name: /- p\. \d+$/ })).not.toBeInTheDocument();
    cleanup();
    open(address({ itemId: ITEMS.notFound }), { items, listOrigin: "dpgf" });
    await settle();
    expect(stateQuantities()).toContain("Prévu à la DPGF : Poste absent de la DPGF");
  });

  it("opens a measured item on its first observation's page, with its evidence, its journal and its other plan", async () => {
    const { calls } = open(address({}));
    await settle();
    expect(calls.plans).toEqual([{ itemId: ITEMS.basin, planKey: PLAN_RDC, jobId: JOB_RDC, source: null }]);
    expect(rendered.at(-1)).toEqual({ url: attested(JOB_RDC, COPY_RDC), page: 2 });
    expect(rail("Fenêtres").getByRole("button", { name: "Poste suivant - 1 sur 5" })).toBeEnabled();
    const rows = within(details("Preuve").getByRole("table", { name: "Observations" })).getAllByRole("row").slice(1).map((row) => row.textContent);
    expect(rows).toEqual(["2 u2ComptéeSymbole lavabo, sanitaires hommesÉlevée", "1 u7ComptéeSymbole lavabo, local ménageÉlevée"]);
    expect(details("Preuve").getByText(new RegExp(`^Accepté par ${MEMBER_NAME}, le `))).toBeTruthy();
    expect(within(await details("Historique").findByTestId(`poste-historique-${ITEMS.basin}`)).getByText(new RegExp(`^Accepté - Plan RDC - ${MEMBER_NAME}`)))
      .toBeTruthy();
    const plans = planTabs().getAllByRole("tab");
    expect(plans.map((plan) => plan.textContent)).toEqual(["Plan RDC - A · RDC - 3 u", "Plan R+1 - A · R+1 - 2 u"]);
    expect(plans.map((plan) => plan.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(fetches.filter((url) => url.includes("/vector-pages"))).toEqual([]);
  });

  it("hands where the page stands to the status bar, and under 64rem names it in the plan's top row, before its tabs", async () => {
    const trail = [
      { label: "Affaires", href: "/dashboard/affaires" }, { label: "Métrés", href: "/dashboard/affaires/p/takeoff" }, { label: "Détail du poste" },
    ];
    const { onBack } = open(address({}), {}, undefined, null, { trail });
    await settle();
    // The parent step is the screen's way back: the table's address with the item shown in focus, as Escape leads.
    const table = `${TAKEOFF}?${TABLE}&posteFocus=${ITEMS.basin}`;
    // From 64rem the shell's status bar says it, before the plan and its page.
    await waitFor(() => expect(lastStatus()).toMatchObject({ trail: [trail[0], { label: "Métrés", href: table, back: true }, trail[2]] }));
    // Under 64rem (the status bar leaves a tool screen there) the top row names it: the way back to the table (alone on
    // a phone, as the last of the parents from 40rem).
    const shown = screen.getByRole("navigation", { name: "Fil d'Ariane" });
    expect(within(shown).getAllByRole("link", { name: "Métrés" }).map((link) => link.getAttribute("href"))).toEqual([table, table]);
    expect(within(shown).getByText("Détail du poste")).toHaveAttribute("aria-current", "page");
    // One row with the plan's tabs: the trail takes no line of its own above the plan.
    const tabs = screen.getByRole("tablist", { name: "Plans du poste" });
    expect(shown.closest("[data-workspace-slot]")).toBe(tabs.closest("[data-workspace-slot]"));
    expect(shown.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // « Plan seul » takes the shell's status bar and the row's start away: the trail stays at the row's end, the screen's
    // way back there.
    fireEvent.click(screen.getByRole("button", { name: "Plan seul" }));
    const kept = screen.getByRole("navigation", { name: "Fil d'Ariane" });
    expect(kept.closest("[data-workspace-slot]")).toHaveAttribute("data-workspace-slot", "top-end");
    const back = within(kept).getAllByRole("link", { name: "Métrés" }).at(-1)!;
    expect(back).toHaveAttribute("href", table);
    fireEvent.click(back);
    expect(onBack).toHaveBeenLastCalledWith(table);
    // The rail's toggle is named by its tooltip, once its observer has read the new words.
    fireEvent.click(await screen.findByRole("button", { name: "Afficher l'interface" }));
    expect(screen.getByRole("navigation", { name: "Fil d'Ariane" }).closest("[data-workspace-slot]")).toHaveAttribute("data-workspace-slot", "top");
  });

  // The owner's remark (2026-12-08): the quantities beside a plan read as that plan's, while they are the item's total
  // over all its plans. The tabs give each plan's own quantity, the list and the totals say how many plans they add up,
  // and the evidence says the plan shown's own figure apart; an item read on one plan shows none of it.
  it("says what the item's total adds up: each plan's own quantity in its tab, the count of plans beside the totals", async () => {
    open(address({}));
    await settle();
    const row = (itemId: string) => list().querySelector<HTMLElement>(`#poste-detail-${itemId}`)!;
    expect(within(row(ITEMS.basin)).getByText("5 u")).toBeVisible();
    expect(within(row(ITEMS.basin)).getByText("2 plans")).toBeVisible();
    expect(row(ITEMS.basin).title).toMatch(/ - total de 2 plans$/);
    expect(row(ITEMS.homonym).textContent).not.toMatch(/plans/);
    expect(row(ITEMS.homonym).title).not.toMatch(/total de/);

    const terms = () => details().getAllByRole("term").map((term) => `${term.textContent?.trim()} : ${term.nextElementSibling?.textContent?.trim()}`);
    const figure = () => screen.getByRole("complementary", { name: "Preuve et décisions du poste" }).querySelector<HTMLElement>("[data-slot=key-figure]")!;
    expect(terms()).toContain("Mesuré sur 2 plans : 5 u");
    // Only the ground floor is accepted: what is retained adds up that one plan, and says no count.
    expect(terms()).toContain("Quantité retenue : 3 u (partiel)");
    expect(terms().slice(-2)).toEqual(["Mesuré sur ce plan : 3 u", expect.stringMatching(/^Plan : Plan RDC/)]);
    expect(figure().textContent).not.toMatch(/plans/);

    fireEvent.click(planTabs().getByRole("tab", { name: /^Plan R\+1/ }));
    await settle();
    expect(terms()).toContain("Mesuré sur ce plan : 2 u");
    expect(terms()).toContain("Mesuré sur 2 plans : 5 u");

    // Both plans accepted: the figure retained adds up both, and says so.
    cleanup();
    const bothAccepted = DETAIL_READINGS.map((reading) => reading.itemId === ITEMS.basin && reading.planKey === PLAN_R1 ? { ...reading,
      decision: { kind: "accepted" as const, revision: 1, actorId: MEMBER, at: "2026-11-21T10:00:00.000Z" }, decisionRevision: 1,
      answer: { ...reading.answer!, observations: reading.answer!.observations.map((observation) =>
        ({ ...observation, row: observation.row && { ...observation.row, isVerified: true } })) } } : reading);
    open(address({}), { readings: bothAccepted });
    await settle();
    expect(terms()).toContain("Quantité retenue - 2 plans : 5 u");
    expect(figure().textContent).toMatch(/^Quantité retenue - 2 plans/);
    expect(terms()).toContain("Mesuré sur ce plan : 3 u");

    // One of its plans still to verify: the total says no count, the plan shown still says its own figure.
    cleanup();
    const oneUncertain = DETAIL_READINGS.map((reading) => reading.itemId === ITEMS.basin && reading.planKey === PLAN_R1
      ? { ...reading, answer: { ...reading.answer!, outcome: "uncertain" as const, quantity: null, observations: [] } } : reading);
    open(address({}), { readings: oneUncertain });
    await settle();
    expect(terms().filter((term) => /plans/.test(term))).toEqual([]);
    expect(terms()).toContain("Mesuré sur ce plan : 3 u");

    cleanup();
    open(address({ itemId: ITEMS.homonym }));
    await settle();
    expect(planTabs().getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Plan R+1 - A · R+1 - 1 u"]);
    expect(terms().filter((term) => /plans|sur ce plan/i.test(term))).toEqual([]);
    expect(figure().textContent).not.toMatch(/plans/);
  });

  it("opens an answer without a quantity with the pages searched and no point, on the first page searched", async () => {
    open(address({ itemId: ITEMS.notFound }));
    await settle();
    // The window says the reading's first words; « Pourquoi ? » opens the proof in « Détails du poste ».
    fireEvent.click(within(evidence().getByTestId("poste-detail-lecture")).getByRole("button", { name: "Pourquoi ?" }));
    const proof = within(screen.getByRole("dialog", { name: "Détails du poste" }));
    expect(proof.getByRole("tab", { name: "Preuve" })).toHaveAttribute("aria-selected", "true");
    expect(proof.getByRole("heading", { name: "Pourquoi la lecture n'a rien trouvé" })).toBeTruthy();
    expect(proof.getByTestId("poste-detail-not-found").textContent)
      .toBe("Non trouvé sur les pages cherchées : 1, 3, 4. Aucun repère n'est proposé.");
    expect(proof.queryByRole("table", { name: "Observations" })).toBeNull();
    expect(rendered.at(-1)?.page).toBe(1);
    expect(screen.getByLabelText("Page affichée")).toHaveValue("1");
  });

  // The owner's request (2026-12-10): the window half as tall, what is secondary one press away in « Détails du poste ».
  it("closes « Détails du poste » alone on Échap, the focus back on ⓘ, the screen kept", async () => {
    const { onBack } = open(address({ itemId: ITEMS.notFound }));
    await settle();
    const info = screen.getByRole("button", { name: "Détails du poste" });
    // A press focuses ⓘ before it opens the bubble, as a browser does (fireEvent.click alone moves no focus).
    act(() => info.focus());
    fireEvent.click(info);
    const bubble = within(screen.getByRole("dialog", { name: "Détails du poste" }));
    expect(bubble.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Résumé", "Preuve", "Historique"]);
    fireEvent.keyDown(bubble.getByRole("tab", { name: "Résumé" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Détails du poste" })).toBeNull());
    await waitFor(() => expect(info).toHaveFocus());
    expect(onBack).not.toHaveBeenCalled();
  });

  it.each([["annotation", "Annotation du plan"], ["symbol_count", "Comptage de symboles"]])(
    "identifie la nature de la preuve %s sans déduire une position", async (method, label) => {
      const current = DETAIL_READINGS[0]!;
      const reading = { ...current, answer: { ...current.answer!,
        observations: current.answer!.observations.map((observation) => ({ ...observation, method })) } };
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), { items: [DETAIL_ITEMS[0]!], readings: [reading] });
      await settle();
      expect(evidence().getByText(`${label} - page 2`)).toBeVisible();
    });

  it("offers « Aller à la page de la preuve » in the window's ⋯ menu and « Voir » on the reading's line where the proof has a page", async () => {
    open(address({}));
    await settle();
    expect(posteActions()).toContain("Aller à la page de la preuve");
    expect(within(evidence().getByTestId("poste-detail-lecture")).getByRole("button", { name: "Voir" })).toBeVisible();
    cleanup();
    open(address({ itemId: ITEMS.notFound }));
    await settle();
    expect(posteActions()).not.toContain("Aller à la page de la preuve");
  });

  it("says the last level of an item's path above its name, and a missing quantity as a dash with the unit expected", async () => {
    open(address({ itemId: ITEMS.notFound }));
    await settle();
    const panel = screen.getByRole("complementary", { name: "Preuve et décisions du poste" });
    // Its family and its section both say « Plomberie », said once, with the poste's state at the end of the line; its
    // unit is the figure's, beside the dash.
    const path = evidence().getAllByRole("heading", { level: 2 })[0]!.previousElementSibling as HTMLElement;
    expect(path.querySelector("p")?.textContent).toBe("Plomberie");
    expect(within(path).getByTestId("poste-detail-etat")).toBeVisible();
    const figure = panel.querySelector("[data-slot=key-figure]")!;
    expect(figure).toHaveAttribute("data-empty");
    expect(within(figure as HTMLElement).getByText("-")).toBeVisible();
    expect(within(figure as HTMLElement).getByText("u - rien de mesuré sur ce plan")).toBeVisible();
  });

  it("names the keys that move in the list's hint under 64rem only, and each decision's key on its own button", async () => {
    open(address({ itemId: ITEMS.notFound }));
    await settle();
    expect(within(evidence().getByRole("group", { name: "Décider du poste" })).getByRole("button", { name: /^Écarter/ }))
      .toHaveAttribute("title", "Écarter - touche E dans la liste des postes");
    // From 64rem the list is a window without a foot: the end rail steps through the postes, « Raccourcis clavier » lists the keys.
    expect(screen.queryByText("Échap tableau")).toBeNull();
    expect(screen.queryByRole("button", { name: "Précédent" })).toBeNull();
    cleanup();

    const wide = narrowWorkspace();
    open(address({ itemId: ITEMS.notFound }));
    await settle();
    expect(screen.getByText("Échap tableau").closest("p")!.textContent).toBe("↑ ↓ poste - Entrée preuve - Échap tableau");
    wide();
  });

  it("opens an item never measured on the plan the dossier retains, by its signed address", async () => {
    const { calls } = open(address({ itemId: ITEMS.toMeasure }));
    await settle();
    expect(calls.plans).toEqual([{ itemId: ITEMS.toMeasure, planKey: PLAN_RDC, jobId: null, source: null }]);
    expect(loads).toEqual([`https://files.test/dossier/${COPY_RDC}.pdf`]);
    expect(details("Preuve").getByText(/À mesurer : ce poste n'a pas encore été lu sur ce plan/)).toBeTruthy();
    expect(planTabs().getAllByRole("tab").map((tab) => tab.textContent))
      .toEqual(["Plan RDC - À mesurer", "Plan R+1 - À mesurer", "Plan scanné R+2 - À mesurer"]);
    // An item of several plans says what the plan shown holds apart from its total, even with nothing measured yet.
    const terms = details().getAllByRole("term").map((term) => `${term.textContent?.trim()} : ${term.nextElementSibling?.textContent?.trim()}`);
    expect(terms).toContain("Mesuré sur ce plan : -");
  });

  it("draws a scanned plan read without any vector page", async () => {
    const { calls } = open(address({ itemId: ITEMS.scan }));
    await settle();
    expect(calls.plans).toEqual([{ itemId: ITEMS.scan, planKey: PLAN_SCAN, jobId: JOB_SCAN, source: null }]);
    expect(rendered.at(-1)).toEqual({ url: attested(JOB_SCAN, "53333333-3333-4333-8333-333333333333"), page: 2 });
    expect(details("Preuve").getByText("Quantité provisoire - 4 u")).toBeTruthy();
    expect(fetches.filter((url) => url.includes("/vector-pages"))).toEqual([]);
  });

  it("names the plan without drawing it when the original is unavailable, and when it is not available to the member", async () => {
    const views = planViews();
    views[`${JOB_RDC}:${PLAN_RDC}`] = { ...views[`${JOB_RDC}:${PLAN_RDC}`]!, document: { kind: "unavailable", reason: "original_unavailable" } };
    open(address({}), { views });
    await settle();
    expect(screen.getByText("Plan d'origine indisponible : la copie lue par cette analyse n'est plus servie.")).toBeTruthy();
    expect(screen.getByText(/Plan RDC - génération 1 - lu le/)).toBeTruthy();
    expect(loads).toEqual([]);
    cleanup();
    views[`${JOB_RDC}:${PLAN_RDC}`] = { ...views[`${JOB_RDC}:${PLAN_RDC}`]!, document: { kind: "unavailable", reason: "not_available_to_you" } };
    open(address({}), { views });
    await settle();
    expect(screen.getByText("Ce plan n'est pas accessible avec vos droits.")).toBeTruthy();
  });

  it("withholds an uncertainty excerpt when the sealed plan is refused to the reader", async () => {
    const views = planViews();
    views[`${JOB_SCAN}:${PLAN_SCAN}`] = { ...views[`${JOB_SCAN}:${PLAN_SCAN}`]!, document: { kind: "unavailable", reason: "not_available_to_you" } };
    const excerpt = "Repère fictif à accès restreint";
    const readings = DETAIL_READINGS.map((reading) => reading.itemId === ITEMS.scan && reading.answer ? { ...reading,
      answer: { ...reading.answer, uncertainty: { partial: false, reasons: [{ code: "QUALIFIER_UNREADABLE", by: "model" as const,
        text: excerpt, page: 2 }] } } } : reading);
    open(address({ itemId: ITEMS.scan }), { views, readings, canReview: false });
    await settle();
    // Said on the « Lecture » line and in the proof, never the excerpt itself.
    expect(evidence().getByTestId("poste-detail-lecture")).toHaveTextContent("Lecture : Le motif détaillé est réservé aux lecteurs de ce plan.");
    expect(details("Preuve").getAllByText("Le motif détaillé est réservé aux lecteurs de ce plan.").length).toBeGreaterThan(0);
    expect(evidence().queryByText(excerpt)).toBeNull();
    expect(details("Preuve").queryByText(excerpt)).toBeNull();
    expect(details("Preuve").queryByRole("button", { name: /Vérifier le plan/ })).toBeNull();
    expect(details("Preuve").queryByRole("table", { name: "Observations" })).toBeNull();
  });

  // Before the detail is opened to members (review of #465): a failed job records when it ended, never when it read.
  it("says « lu le » only of a reading that ran to its end", async () => {
    const views = planViews();
    const base = views[`${JOB_RDC}:${PLAN_RDC}`]!;
    views[`${JOB_RDC}:${PLAN_RDC}`] = { ...base, reading: { jobId: JOB_RDC, status: "failed", finishedAt: "2026-11-21T09:30:00.000Z" },
      document: { kind: "unavailable", reason: "original_unavailable" } };
    open(address({}), { views });
    await settle();
    const centre = within(screen.getByRole("region", { name: "Plan du poste" }));
    expect(centre.getByText(/^Plan RDC - génération 1$/)).toBeTruthy();
    expect(screen.queryByText(/lu le/)).toBeNull();
  });

  // Before the detail is opened to members (review of #465): « Page suivante » wrote page=10000 past a count nobody knows.
  it("never turns past a page count nobody knows", async () => {
    const views = planViews();
    const base = views[`${JOB_RDC}:${PLAN_RDC}`]!;
    views[`${JOB_RDC}:${PLAN_RDC}`] = { ...base, plan: { ...base.plan, pageCount: null },
      document: { kind: "unavailable", reason: "original_unavailable" } };
    open(address({}), { views });
    await settle();
    expect(screen.getByRole("button", { name: "Page suivante" })).toBeDisabled();
  });

  it("says « verified » only once the attested bytes were served, and never for a reading that did not run", async () => {
    open(address({}));
    await settle();
    expect(details().getByText(/Octets lus par cette analyse, servis et vérifiés/)).toBeTruthy();
    cleanup();
    held.add(attested(JOB_RDC, COPY_RDC));
    open(address({}));
    await settle();
    expect(details().queryByText(/vérifiés/)).toBeNull();
    expect(details().getByText(/Octets lus par cette analyse : ouverture en cours/)).toBeTruthy();
    cleanup();
    held.clear();
    failing.add(attested(JOB_RDC, COPY_RDC));
    open(address({}));
    await settle();
    expect(details().queryByText(/vérifiés/)).toBeNull();
    expect(details().getByText(/La copie scellée n'a pas pu être servie/)).toBeTruthy();
    cleanup();
    failing.clear();
    const views = planViews();
    views[`${JOB_RDC}:${PLAN_RDC}`] = { ...views[`${JOB_RDC}:${PLAN_RDC}`]!, reading: { jobId: JOB_RDC, status: "pending", finishedAt: null } };
    open(address({}), { views });
    await settle();
    expect(details().queryByText(/lus par cette analyse/)).toBeNull();
    expect(details().getByText(/lecture en attente/)).toBeTruthy();
  });

  it("opens an earlier reading of an old bookmark on that reading's plan, never with the current reading's evidence", async () => {
    const { calls } = open(address({ planKey: PLAN_RDC, jobId: JOB_EARLIER, page: 2 }));
    await settle();
    expect(calls.plans).toEqual([{ itemId: ITEMS.basin, planKey: PLAN_RDC, jobId: JOB_EARLIER, source: null }]);
    expect(details("Preuve").getByText(/Lecture antérieure : sa preuve/)).toBeTruthy();
    expect(details("Preuve").queryByRole("table", { name: "Observations" })).toBeNull();
    expect(details("Preuve").queryByText(/Accepté par/)).toBeNull();
    expect(details("Preuve").getByText("Les décisions portent sur la lecture actuelle de ce plan.")).toBeTruthy();
  });

  // Review of #483 (written before the fix): « Plans du poste » compared the plan only, so under an earlier reading the
  // current reading of the same plan counted as shown and could not be opened.
  it("opens the current reading of the plan from an old bookmark's earlier reading", async () => {
    const { calls } = open(address({ planKey: PLAN_RDC, jobId: JOB_EARLIER, page: 2 }));
    await settle();
    const rdc = planTabs().getByRole("tab", { name: /^Plan RDC/ });
    expect(rdc.getAttribute("aria-selected")).toBe("false");
    fireEvent.click(rdc);
    await settle();
    expect(new URLSearchParams(window.location.search).get("lecture")).toBe(JOB_RDC);
    expect(calls.plans.at(-1)).toEqual({ itemId: ITEMS.basin, planKey: PLAN_RDC, jobId: JOB_RDC, source: null });
    expect(details("Preuve").queryByText(/Lecture antérieure : sa preuve/)).toBeNull();
    expect(details("Preuve").getByRole("table", { name: "Observations" })).toBeTruthy();
  });

  // Before the detail is opened to members (review of #465): a later manual entry and the current journal were shown
  // under an earlier reading.
  it("shows neither a later entry nor the journal under an earlier reading", async () => {
    const entry = { itemId: ITEMS.basin, scope: "affaire" as const, planKey: null, revision: 1, quantity: 5, unit: "u",
      category: "site_survey" as const, note: null, included: true, actorId: MEMBER, at: "2026-11-21T11:00:00.000Z", previous: null };
    open(address({ planKey: PLAN_RDC, jobId: JOB_EARLIER, page: 2 }), { entries: [entry] });
    await settle();
    expect(evidence().queryByText(/Saisi pour le poste/)).toBeNull();
    expect(details("Historique").queryByTestId(`poste-historique-${ITEMS.basin}`)).toBeNull();
    expect(fetches.filter((url) => url.includes("/history"))).toEqual([]);
    expect(details("Historique").getByText("L'historique porte sur la lecture actuelle du poste.")).toBeTruthy();
  });

  it("opens nothing for a plan, an answer or an observation that is not this item's", async () => {
    const answer = basinLine.readings[0]!.answer!.answerId;
    const scanAnswer = DETAIL_READINGS.find(({ itemId }) => itemId === ITEMS.scan)!.answer!.answerId;
    for (const named of [
      address({ planKey: PLAN_SCAN }),
      address({ planKey: PLAN_RDC, jobId: JOB_RDC, answerId: scanAnswer }),
      address({ planKey: PLAN_RDC, jobId: JOB_RDC, answerId: answer, observationId: "o-r1-1" }),
      address({ source: { documentId: PLAN_SCAN, generation: null } }),
    ]) {
      const { calls } = open(named);
      await settle();
      expect(screen.getByText(MISMATCH)).toBeTruthy();
      expect(calls.plans).toEqual([]);
      cleanup();
    }
  });

  // Before the detail is opened to members (review of #465): an item never measured, named with a job that read the
  // plan for another item, was shown as « Lecture antérieure du poste ».
  it("opens nothing for another item's reading of a plan it shares", async () => {
    const { calls } = open(address({ itemId: ITEMS.toMeasure, planKey: PLAN_RDC, jobId: JOB_RDC }));
    await settle();
    expect(screen.getByText(MISMATCH)).toBeTruthy();
    expect(screen.queryByText(/Lecture antérieure/)).toBeNull();
    expect(calls.plans).toEqual([]);
  });

  // Before the detail is opened to members (review of #465): an address naming an observation of page 7 with page=3
  // selected the observation and drew page 3.
  it("opens nothing for an observation named with another page, and drops the observation when a page is turned", async () => {
    const answer = basinLine.readings[0]!.answer!.answerId;
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, answerId: answer, observationId: "o-rdc-7", page: 3 }));
    await settle();
    expect(screen.getByText(MISMATCH)).toBeTruthy();
    cleanup();
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, answerId: answer, observationId: "o-rdc-7" }));
    await settle();
    expect(rendered.at(-1)?.page).toBe(7);
    fireEvent.click(screen.getByRole("button", { name: "Page précédente" }));
    await settle();
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.basin}&plan=${PLAN_RDC}&lecture=${JOB_RDC}&page=6&reponse=${answer}`);
    expect(rendered.at(-1)?.page).toBe(6);
    expect(details("Preuve").getByRole("button", { name: /^Page 7/ }).getAttribute("aria-pressed")).toBe("false");
  });

  it("selects the observation an address names, and opens on its page", async () => {
    const answer = basinLine.readings[0]!.answer!.answerId;
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, answerId: answer, observationId: "o-rdc-7" }));
    await settle();
    expect(rendered.at(-1)?.page).toBe(7);
    expect(details("Preuve").getByRole("button", { name: /^Page 7/ }).getAttribute("aria-pressed")).toBe("true");
  });

  it("opens an item outside the filter beside the queue, and says « not found » for an item foreign to the list", async () => {
    open(address({ itemId: ITEMS.outside }), { outside: [OUTSIDE_ITEM] });
    await settle();
    expect(selected()).toContain("Clapet coupe-feu");
    expect(screen.getAllByText("Hors du filtre")).toHaveLength(1);
    expect(within(list()).getAllByRole("option").map((option) => option.textContent?.split(/Mesuré|Non trouvé|À mesurer|Incertain/)[0]))
      .toEqual(["Clapet coupe-feu", "Lavabo céramique", "Siphon de sol", "Lavabo céramique", "WC suspendu", "Robinet de puisage"]);
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await settle();
    expect(selected()).toContain("Lavabo céramique");
    cleanup();
    const { calls } = open(address({ itemId: ITEMS.extra(99) }));
    await settle();
    expect(screen.getByText("Ce poste est introuvable dans la liste de l'affaire.")).toBeTruthy();
    expect(calls.plans).toEqual([]);
  });

  it("keeps two homonyms apart", async () => {
    open(address({ itemId: ITEMS.homonym }));
    await settle();
    expect(within(list()).getAllByRole("option").filter((option) => option.textContent?.startsWith("Lavabo céramique"))).toHaveLength(2);
    expect(selected()).toContain("Lavabo céramique");
    expect(details().getByText(/Plomberie › Logement gardien/)).toBeTruthy();
    expect(rail("Fenêtres").getByRole("button", { name: "Poste suivant - 3 sur 5" })).toBeTruthy();
  });

  it("says a plan sent to the estimate is read only", async () => {
    const readings = DETAIL_READINGS.map((value) => (value.itemId === ITEMS.basin && value.planKey === PLAN_RDC ? { ...value, sent: true } : value));
    const { onGesture } = open(address({}), { readings });
    await settle();
    expect(evidence().getByTestId("poste-detail-sent").textContent).toContain("envoyé au devis");
    fireEvent.keyDown(list(), { key: "e" });
    expect(onGesture).not.toHaveBeenCalled();
    expect(screen.getByTestId("poste-detail-notice").textContent).toBe("« Écarter » ne s'applique pas à ce poste : plan déjà envoyé au devis.");
  });

  it("keeps the screen, and what the member opened on it, when the quote version of a sent plan arrives (#1200)", async () => {
    const readings = DETAIL_READINGS.map((value) => (value.itemId === ITEMS.basin && value.planKey === PLAN_RDC ? { ...value, sent: true } : value));
    const base = globalThis.fetch;
    let answer: (response: Response) => void = () => undefined;
    const asked = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      if (!String(input).includes("/item-send/revision")) return base(input, init);
      asked();
      return new Promise<Response>((resolve) => { answer = resolve; });
    }));
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), { readings });
    await settle();
    expect(asked).toHaveBeenCalledOnce();
    const rows = list();
    details();
    const bubble = screen.getByRole("dialog", { name: "Détails du poste" });
    await act(async () => answer(Response.json({ ok: true, data: { action: "read", versions: [{ version_id: "e0000000-0000-4000-8000-000000000001",
      job_id: JOB_RDC, receipt_id: "e0000000-0000-4000-8000-000000000002", version_number: 1, status: "draft", editable: false, items: [] }] } })));
    await settle();
    expect(screen.getByRole("dialog", { name: "Détails du poste" })).toBe(bubble);
    expect(screen.getByRole("listbox", { name: "Liste des postes", hidden: true })).toBe(rows);
  });
});

describe("TakeoffItemDetail, one reader, one member", () => {
  // Review of #483 (written before the fix): the older events loaded for one item stayed under the next item shown.
  it("shows under an item only its own journal, older events included", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const url = new URL(String(input), "https://app.test");
      const item = /\/items\/([^/]+)\/history/.exec(url.pathname)?.[1] ?? null;
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const at = "2026-11-21T10:00:00.000Z";
      const events = item !== ITEMS.basin ? [] : offset === 0
        ? [{ id: 2, event: "accepted", planKey: PLAN_RDC, takeoffItemId: null, before: null, after: { kind: "accepted" }, actorId: MEMBER, at }]
        : [{ id: 1, event: "set_aside", planKey: PLAN_RDC, takeoffItemId: null, before: null, after: { reason: "duplicate" }, actorId: MEMBER, at }];
      return new Response(JSON.stringify({ ok: true, data: { projectId: DETAIL_PROJECT, itemId: item, events, offset, limit: 20,
        hasMore: item === ITEMS.basin && offset === 0, names: { [MEMBER]: MEMBER_NAME } } }), { status: 200 });
    }));
    open(address({}));
    await settle();
    fireEvent.click(await details("Historique").findByRole("button", { name: "Événements plus anciens" }));
    await settle();
    expect(details("Historique").getByText(/Écarté : doublon/)).toBeTruthy();
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await settle();
    expect(selected()).not.toContain("Lavabo céramique");
    expect(await details("Historique").findByText("Aucune décision n'a encore été prise sur ce poste.")).toBeTruthy();
    expect(details("Historique").queryByText(/Écarté : doublon/)).toBeNull();
  });

  it("starts from nothing for another member while it stays shown", async () => {
    const first = fixtureItemDetailReader({});
    // The other member reads the same item under another name, and may not review it.
    const second = fixtureItemDetailReader({ items: DETAIL_ITEMS.map((value) => (value.id === ITEMS.basin
      ? { ...value, label: "Lavabo (autre membre)" } : value)), canReview: false });
    const onGesture = vi.fn();
    const { rerender } = render(<Page initial={address({})} reader={first.reader} onBack={vi.fn()} onGesture={onGesture}
      extra={{ viewerKey: "tenant:first" }} />);
    await settle();
    expect(selected()).toContain("Lavabo céramique");
    rerender(<Page initial={address({})} reader={second.reader} onBack={vi.fn()} onGesture={onGesture} extra={{ viewerKey: "tenant:second" }} />);
    await settle();
    expect(second.calls.queue).toEqual([{ kind: "focus", itemId: ITEMS.basin }]);
    expect(second.calls.plans).toEqual([{ itemId: ITEMS.basin, planKey: PLAN_RDC, jobId: JOB_RDC, source: null }]);
    expect(selected()).toContain("Lavabo (autre membre)");
    fireEvent.keyDown(list(), { key: "v" });
    expect(onGesture).not.toHaveBeenCalled();
    expect(screen.getByTestId("poste-detail-notice").textContent).toBe("Un opérateur du métré de l'affaire peut revoir ce poste.");
  });

  // Another perimeter is another reader for the same member: its list is read afresh, in place, and the plan shown stays
  // (never resolved again), the item shown as the previous list read it until this one reads it.
  it("reads another reader's list in place for the same member, the item and its plan kept", async () => {
    const first = fixtureItemDetailReader({});
    const second = fixtureItemDetailReader({ items: DETAIL_ITEMS.map((value) => (value.id === ITEMS.basin
      ? { ...value, label: "Lavabo (autre liste)" } : value)) });
    const { rerender } = render(<Page initial={address({})} reader={first.reader} onBack={vi.fn()} extra={{ viewerKey: "tenant:member" }} />);
    await settle();
    const frame = screen.getByRole("region", { name: /Plan du poste/ });
    rerender(<Page initial={address({})} reader={second.reader} onBack={vi.fn()} extra={{ viewerKey: "tenant:member" }} />);
    await settle();
    expect(second.calls.queue).toEqual([{ kind: "focus", itemId: ITEMS.basin }]);
    expect(second.calls.plans).toEqual([]);
    expect(first.calls.plans).toHaveLength(1);
    expect(selected()).toContain("Lavabo (autre liste)");
    expect(screen.getByRole("region", { name: /Plan du poste/ })).toBe(frame);
  });

  it("hands a refused read of the table or of a plan to the page, which withdraws the detail", async () => {
    const { reader } = fixtureItemDetailReader({});
    const refused = new TakeoffApiError("Accès refusé à cette affaire.", 403, null, "FORBIDDEN");
    const onRefused = vi.fn(() => true);
    render(<TakeoffItemDetail projectId={DETAIL_PROJECT} address={address({})} tableQuery={TABLE} onBack={vi.fn()} onRefused={onRefused}
      reader={{ ...reader, readQueue: async () => { throw refused; } }} />);
    await settle();
    expect(onRefused).toHaveBeenCalledWith(refused);
    cleanup();
    const onPlanRefused = vi.fn(() => true);
    render(<TakeoffItemDetail projectId={DETAIL_PROJECT} address={address({})} tableQuery={TABLE} onBack={vi.fn()} onRefused={onPlanRefused}
      reader={{ ...reader, resolvePlan: async () => { throw new ItemDetailPlanError("FORBIDDEN", 403); } }} />);
    await settle();
    expect(onPlanRefused).toHaveBeenCalledWith(new ItemDetailPlanError("FORBIDDEN", 403));
  });

  it("resolves a dossier plan again each time it is opened, never keeping a copy or an absence", async () => {
    const views = planViews();
    const dossierR1 = views[`:${PLAN_R1}`]!;
    views[`:${PLAN_R1}`] = { ...dossierR1, plan: { ...dossierR1.plan, planFileId: null }, document: { kind: "unavailable", reason: "no_current_copy" } };
    const { calls } = open(address({ itemId: ITEMS.toMeasure, planKey: PLAN_R1 }), { views });
    await settle();
    expect(screen.getByText("Le dossier n'a pas de copie actuelle de ce plan.")).toBeTruthy();
    // The copy arrives in the dossier; the plan opened again shows it.
    views[`:${PLAN_R1}`] = dossierR1;
    fireEvent.click(planTabs().getByRole("tab", { name: /Plan RDC/ }));
    await settle();
    fireEvent.click(planTabs().getByRole("tab", { name: /Plan R\+1/ }));
    await settle();
    expect(calls.plans.map(({ planKey }) => planKey)).toEqual([PLAN_R1, PLAN_RDC, PLAN_R1]);
    expect(loads.at(-1)).toBe("https://files.test/dossier/52222222-2222-4222-8222-222222222222.pdf");
    expect(screen.queryByText("Le dossier n'a pas de copie actuelle de ce plan.")).toBeNull();
  });

  // Before the detail is opened to members (review of #465): a plan opened by its piece, then chosen in « Plans du
  // poste », was resolved and loaded a second time.
  it("does not open again the plan shown by its piece when it is chosen in « Plans du poste »", async () => {
    const { calls } = open(address({ itemId: ITEMS.toMeasure, source: { documentId: PLAN_RDC, generation: null } }));
    await settle();
    const plan = planTabs().getByRole("tab", { name: /Plan RDC/ });
    expect(plan.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(plan);
    await settle();
    expect(calls.plans).toHaveLength(1);
    expect(loads).toHaveLength(1);
  });
});

describe("TakeoffItemDetail, navigation", () => {
  const extras = Array.from({ length: 4 }, (_, index) => ({ ...fixturePoste(index + 1, `Poste ajouté ${index + 1}`), id: ITEMS.extra(index) }));
  const many = { items: [DETAIL_ITEMS[0]!, ...extras], limit: 2 };

  it("moves between items in the frozen order by replacing the address in place, across a page of the table", async () => {
    const length = window.history.length;
    const { calls } = open(address({}), many);
    await settle();
    list().focus();
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await settle();
    expect(selected()).toContain("Poste ajouté 1");
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.extra(0)}`);
    // The list stays as the item changes: the next arrow is read where the first one was.
    expect(document.activeElement).toBe(list());
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await settle();
    expect(selected()).toContain("Poste ajouté 2");
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.extra(1)}`);
    expect(calls.queue).toEqual([{ kind: "focus", itemId: ITEMS.basin }, { kind: "page", offset: 2 }]);
    fireEvent.keyDown(list(), { key: "ArrowUp" });
    await settle();
    expect(selected()).toContain("Poste ajouté 1");
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.extra(0)}`);
    // No history entry per arrow, and the page already read is not read again.
    expect(window.history.length).toBe(length);
    expect(calls.queue).toHaveLength(2);
  });

  it("writes only addresses that parse and open the same view after a reload: a page turned, an observation chosen", async () => {
    open(address({}));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    await settle();
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.basin}&plan=${PLAN_RDC}&lecture=${JOB_RDC}&page=3`);
    expect(rendered.at(-1)?.page).toBe(3);
    reload();
    await settle();
    expect(rendered.at(-1)).toEqual({ url: attested(JOB_RDC, COPY_RDC), page: 3 });

    cleanup();
    window.history.replaceState(null, "", `${TAKEOFF}?${TABLE}&poste=${ITEMS.basin}`);
    open(address({}));
    await settle();
    fireEvent.click(details("Preuve").getByRole("button", { name: /^Page 7/ }));
    await settle();
    const answer = basinLine.readings[0]!.answer!.answerId;
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.basin}&plan=${PLAN_RDC}&lecture=${JOB_RDC}&page=7&reponse=${answer}&observation=o-rdc-7`);
    reload();
    await settle();
    expect(rendered.at(-1)?.page).toBe(7);
  });

  it("comes back to the table with the item shown in focus on the page that holds it, by Escape or by the trail", async () => {
    const trail = [{ label: "Métrés", href: "/dashboard/affaires/p/takeoff" }, { label: "Détail du poste" }];
    const { onBack } = open(address({ itemId: ITEMS.extra(2) }), many, undefined, null, { trail });
    await settle();
    const table = `${TAKEOFF}?postePlan=&posteState=measured&posteLimit=25&tab=jobs&posteOffset=2&posteFocus=${ITEMS.extra(2)}`;
    fireEvent.keyDown(list(), { key: "Escape" });
    expect(onBack).toHaveBeenLastCalledWith(table);
    // The trail's parent step is the way back: linked where it leads, a press goes through the screen's return.
    const back = within(screen.getByRole("navigation", { name: "Fil d'Ariane" })).getAllByRole("link", { name: "Métrés" }).at(-1)!;
    expect(back).toHaveAttribute("href", table);
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledTimes(2);
    expect(onBack).toHaveBeenLastCalledWith(table);
  });

  it("does not reopen an item once Escape was pressed while a move waited for the next page", async () => {
    let release: () => void = () => undefined;
    const holdPages = new Promise<void>((resolve) => { release = resolve; });
    const { onBack } = open(address({ itemId: ITEMS.extra(0) }), { ...many, holdPages });
    await settle();
    const before = here();
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    fireEvent.keyDown(list(), { key: "Escape" });
    release();
    await settle();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(here()).toBe(before);
    expect(selected()).toContain("Poste ajouté 1");
  });

  // Before the detail is opened to members (review of #465): a move waiting for a page overwrote an address the page gave
  // meanwhile (the router, a link), the same detail staying shown.
  it("drops a move still waiting for a page once the page gives another address", async () => {
    let release: () => void = () => undefined;
    const holdPages = new Promise<void>((resolve) => { release = resolve; });
    const { setAddress } = open(address({ itemId: ITEMS.extra(0) }), { ...many, holdPages });
    await settle();
    window.history.replaceState(null, "", `${TAKEOFF}?${TABLE}&poste=${ITEMS.basin}`);
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await setAddress(address({ itemId: ITEMS.basin }));
    release();
    await settle();
    expect(selected()).toContain("Lavabo céramique");
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.basin}`);
  });

  it("turns to another plan of the item through the address", async () => {
    open(address({}));
    await settle();
    fireEvent.click(planTabs().getByRole("tab", { name: /Plan R\+1/ }));
    await settle();
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.basin}&plan=${PLAN_R1}&lecture=${JOB_R1}`);
    expect(rendered.at(-1)?.page).toBe(1);
  });

  // Measured on a fictional A0 of 8.6 MB (2026-12-09): each poste resolves its plan again, and the plan's source went
  // empty meanwhile; the same copy was downloaded and parsed again for every poste.
  it("opens the PDF of a plan once: a page turned, or the next poste read on it, renders, it does not load", async () => {
    const { calls } = open(address({}));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    await settle();
    expect(rendered.map(({ page }) => page)).toEqual([2, 3, 4]);
    expect(calls.plans).toHaveLength(1);
    list().focus();
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await settle();
    expect(selected()).toContain("Siphon de sol");
    expect(rendered.length).toBeGreaterThan(3);
    expect(rendered.at(-1)?.url).toBe(attested(JOB_RDC, COPY_RDC));
    expect(loads).toEqual([attested(JOB_RDC, COPY_RDC)]);
    expect(destroyed).toEqual([]);
  });

  it("moves the focus to the evidence with Enter, once its panel is shown on a narrow screen", async () => {
    // A workspace narrower than 64rem: its panels start folded, as bottom sheets.
    const measure = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-workspace") ? new DOMRect(0, 0, 600, 800) : measure.call(this);
    });
    open(address({}));
    await settle();
    expect(document.activeElement).toBe(list());
    const toggle = () => screen.getByRole("button", { name: "Poste sélectionné" });
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    // Whether the panel was still folded at the moment the focus was asked for: a folded panel is not displayed.
    const focusOf = HTMLElement.prototype.focus;
    const asked: Array<{ text: string | null; expanded: string | null }> = [];
    const focus = vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      asked.push({ text: this.textContent, expanded: toggle().getAttribute("aria-expanded") });
      focusOf.call(this, options);
    });
    fireEvent.keyDown(list(), { key: "Enter" });
    await settle();
    expect(asked.filter(({ text }) => text === "Lavabo céramique")).toEqual([{ text: "Lavabo céramique", expanded: "true" }]);
    expect(document.activeElement?.textContent).toBe("Lavabo céramique");
    focus.mockRestore();
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockRestore();
  });
});

describe("TakeoffItemDetail, the keyboard of the list", () => {
  it("asks for an eligible gesture, and says why another does not apply, without asking", async () => {
    const { onGesture } = open(address({}));
    await settle();
    fireEvent.keyDown(list(), { key: "e" });
    expect(onGesture).toHaveBeenLastCalledWith({ gesture: "set_aside", line: basinLine, initial: null, key: expect.stringContaining(ITEMS.basin) });
    fireEvent.keyDown(list(), { key: "F2" });
    expect(onGesture).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("poste-detail-notice").textContent).toMatch(/^« Saisir une quantité » ne s'applique pas à ce poste : /);
    fireEvent.keyDown(list(), { key: "i" });
    expect(onGesture).toHaveBeenCalledTimes(1);
    // A notice belongs to its item: moving on clears it.
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await settle();
    expect(screen.queryByTestId("poste-detail-notice")).toBeNull();
  });

  it("opens the entry with a digit as its first character where an entry applies, Shift included (AZERTY digits)", async () => {
    const { onGesture } = open(address({ itemId: ITEMS.notFound }));
    await settle();
    fireEvent.keyDown(list(), { key: "7", shiftKey: true });
    expect(onGesture).toHaveBeenLastCalledWith({ gesture: "enter_quantity", line: notFoundLine, initial: "7", key: expect.stringContaining(ITEMS.notFound) });
  });

  // An iPad's keyboard has no F2, and a Mac's sends brightness without fn: Q (« quantité ») opens the same entry, as F2.
  it("opens the entry with Q as with F2, and shows Q on its button", async () => {
    const { onGesture } = open(address({ itemId: ITEMS.notFound }));
    await settle();
    fireEvent.keyDown(list(), { key: "q" });
    expect(onGesture).toHaveBeenLastCalledWith({ gesture: "enter_quantity", line: notFoundLine, initial: null, key: expect.stringContaining(ITEMS.notFound) });
    fireEvent.keyDown(list(), { key: "F2" });
    expect(onGesture).toHaveBeenCalledTimes(2);
    expect(onGesture).toHaveBeenLastCalledWith({ gesture: "enter_quantity", line: notFoundLine, initial: null, key: expect.stringContaining(ITEMS.notFound) });
    // Its button says the key: Q, never F2 any more.
    const entry = screen.getAllByRole("button").filter((button) => /Saisir/.test(button.textContent ?? ""));
    expect(entry.length).toBeGreaterThan(0);
    for (const button of entry) {
      expect(within(button).getByText("Q")).toBeInTheDocument();
      expect(within(button).queryByText("F2")).toBeNull();
    }
  });

  it("does nothing with a modifier or Shift, during a composition, for a member who cannot review, or for a key that would spend", async () => {
    const { onGesture, onBack } = open(address({}));
    await settle();
    const before = here();
    for (const event of [{ key: "v", ctrlKey: true }, { key: "v", metaKey: true }, { key: "ArrowDown", altKey: true },
      { key: "ArrowDown", shiftKey: true }, { key: "V", shiftKey: true }, { key: "v", isComposing: true }, { key: "r" }, { key: "R" },
      { key: "Delete" }, { key: "s" }]) {
      fireEvent.keyDown(list(), event);
    }
    await settle();
    expect(onGesture).not.toHaveBeenCalled();
    expect(here()).toBe(before);
    expect(selected()).toContain("Lavabo céramique");
    expect(onBack).not.toHaveBeenCalled();
    cleanup();
    const reader = open(address({}), { canReview: false });
    await settle();
    fireEvent.keyDown(list(), { key: "v" });
    expect(reader.onGesture).not.toHaveBeenCalled();
    expect(screen.getByTestId("poste-detail-notice").textContent).toBe("Un opérateur du métré de l'affaire peut revoir ce poste.");
  });
});

// Review of #485, written before the fixes: the counted marks of an earlier reading read the current answer's over the
// earlier plan; a save that reopens the item's acceptance left its decision shown.
describe("the counted marks of the item", () => {
  /** Shows « Repères du poste » by its tool: the panel starts hidden, the plan wide. */
  const openMarks = () => fireEvent.click(screen.getByRole("button", { name: "Repères du poste" }));

  it("keeps the count unconfirmed while its search scope is still being read", async () => {
    const request = Promise.withResolvers<Response>();
    let marksRead = request.promise;
    const fetch = vi.fn<(url: RequestInfo | URL) => Promise<Response>>((url) => new URL(String(url), "https://app.test")
      .pathname.endsWith("/count-marks") ? marksRead : Promise.resolve(new Response(null, { status: 404 })));
    vi.stubGlobal("fetch", fetch);
    const answerId = basinLine.readings[0]!.answer!.answerId;
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, page: 2 }), { readings: DETAIL_READINGS.map((reading) =>
      reading.answer?.answerId === answerId ? { ...reading,
        verifiedMarks: { revision: 1, verified: true, counted: true, quantity: 2, unit: "u", pages: [2] } } : reading) });
    await settle();
    expect(evidence().getByText("Périmètre du comptage à confirmer")).toBeInTheDocument();
    expect(evidence().queryByText(/Comptage vérifié/)).toBeNull();
    expect(fetch.mock.calls.some(([url]) => new URL(String(url), "https://app.test").searchParams.get("recherchePoste") === ITEMS.basin)).toBe(true);
    const view = {
      answerId, page: 2, viewerId: MEMBER, revision: 1, geometry: null, total: 0, loaded: 0, nextAfter: null, marks: [], names: {},
      summary: { revision: 1, unit: "u", counted: true, proposed: 0, toAttribute: 0, retained: 2, removed: 0, pending: 0, reread: 2,
        scopePages: 1, verifiedPages: 1, quantity: 2, state: "verified", pages: [] },
      edit: { allowed: true, reason: null },
    };
    await act(async () => request.resolve(Response.json({ ok: true, data: { ...view, symbolSearch: { stale: null, verifiedTotal: null,
      added: 0, answerIds: [], report: { example: { answerId, page: 2, box: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 } },
        exclusions: [], elapsedMs: 200, plans: [], omittedPlans: 0 } } } })));
    expect(screen.getByTestId("symbol-search-report")).toHaveTextContent("Le périmètre de cette recherche reste à confirmer.");
    expect(evidence().queryByText(/Comptage vérifié/)).toBeNull();
    marksRead = Promise.resolve(Response.json({ ok: true, data: { ...view, symbolSearch: null } }));
    act(() => window.dispatchEvent(new Event("focus")));
    expect(await evidence().findByText("Comptage vérifié - 2 u")).toBeInTheDocument();
  });

  // « Nouveau poste » (2026-12-09): the poste created on the plan is the one the detail shows next, on the same sheet.
  it("opens the same inline form from the end rail and from « Repères du poste », and points the poste created", async () => {
    const created = "b0000000-0000-4000-8000-0000000000f1";
    const answerId = basinLine.readings[0]!.answer!.answerId;
    const posted: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      const read = new URL(String(url), "https://app.test");
      if (read.pathname.endsWith("/manual-postes")) {
        if ((init?.method ?? "GET") === "GET") return Response.json({ ok: true, data: { allowed: true } });
        posted.push(JSON.parse(String(init?.body)));
        return Response.json({ ok: true, data: { item_id: created, answer_id: "a0000000-0000-4000-8000-0000000000f1", list_revision: 3,
          replayed: false } });
      }
      if (read.pathname.endsWith("/item-list")) {
        return Response.json({ ok: true, data: { canWrite: true, current: { revision: 2, items: [] } } });
      }
      if (!read.pathname.endsWith("/count-marks")) return new Response(null, { status: 404 });
      return Response.json({ ok: true, data: { answerId: read.searchParams.get("reponse"), page: 2, viewerId: MEMBER, revision: 0,
        geometry: null, total: 0, loaded: 0, nextAfter: null, marks: [], names: {}, edit: { allowed: true, reason: null }, newPoste: true,
        summary: { revision: 0, unit: "u", counted: true, proposed: 0, toAttribute: 0, retained: 0, removed: 0, pending: 0, reread: 0,
          scopePages: 1, verifiedPages: 0, quantity: null, state: "none", pages: [] } } });
    }));
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, page: 2, answerId }));
    await settle();
    // The rail and the marks open the same form on this plan.
    fireEvent.click(rail("Fenêtres").getByRole("button", { name: "Nouveau poste" }));
    expect(await screen.findByRole("button", { name: "Créer et mesurer" })).toBeInTheDocument();
    const panel = screen.getByRole("region", { name: "Liste des postes" });
    expect(within(panel).getByRole("form", { name: "Nouveau poste" })).toBeVisible();
    fireEvent.click(within(panel).getByRole("button", { name: "Annuler" }));
    await settle();
    openMarks();
    const fromMarks = await waitFor(() => screen.getAllByRole("button", { name: "Nouveau poste" })
      .find((button) => !button.closest("[role=toolbar]") && !panel.contains(button)) ?? Promise.reject(new Error("« Nouveau poste » des repères absent")));
    fireEvent.click(fromMarks);
    const create = await screen.findByRole("button", { name: "Créer et mesurer" });
    fireEvent.change(screen.getByLabelText("Désignation du poste"), { target: { value: "Siphon de sol" } });
    await act(async () => {
      fireEvent.click(create);
    });
    await settle();
    expect(posted).toEqual([expect.objectContaining({ job_id: JOB_RDC, label: "Siphon de sol", unit: "u" })]);
    expect(new URL(here(), "https://app.test").searchParams.get("postePlan")).toBe(PLAN_RDC);
    const shown = readItemDetailAddress(new URL(here(), "https://app.test").searchParams);
    expect(shown.kind === "detail" ? { itemId: shown.address.itemId, planKey: shown.address.planKey, page: shown.address.page } : null)
      .toEqual({ itemId: created, planKey: PLAN_RDC, page: 2 });
  });

  /** The server of « Nouveau poste »: the list of the affaire, and the answer it gives to the poste created or reused. */
  function stubPostes(items: unknown[], answer: { item_id: string; answer_id: string; replayed: boolean }) {
    const posted: Array<{ path: string; body: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      const { pathname } = new URL(String(url), "https://app.test");
      if (pathname.endsWith("/item-list")) return Response.json({ ok: true, data: { canWrite: true, current: { revision: 2, items } } });
      if (!pathname.includes("/manual-postes")) return new Response(null, { status: 404 });
      if ((init?.method ?? "GET") === "GET") return Response.json({ ok: true, data: { allowed: true } });
      posted.push({ path: pathname.split("/takeoff/")[1]!, body: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true, data: { ...answer, list_revision: 2 } });
    }));
    return posted;
  }
  const designation = () => screen.findByLabelText("Désignation du poste");

  // A re-reading of some postes does not supersede the plan's analysis: a poste of either one is reused from the other.
  it("shows a poste reused on its current reading of this plan, whichever analysis read it", async () => {
    const reread = "10000000-0000-4000-8000-0000000000b1";
    const basinAnswer = basinLine.readings[0]!.answer!.answerId;
    const siphonAnswer = notFoundLine.readings[0]!.answer!.answerId;
    const posted = stubPostes([{ id: ITEMS.notFound, label: "Siphon de sol", expectedUnit: "u", origin: { kind: "manual" } }],
      { item_id: ITEMS.notFound, answer_id: siphonAnswer, replayed: true });
    const views = planViews();
    const view = views[`${JOB_RDC}:${PLAN_RDC}`]!;
    views[`${reread}:${PLAN_RDC}`] = { ...view, reading: { ...view.reading!, jobId: reread } };
    const { calls } = open(address({ planKey: PLAN_RDC, jobId: reread, page: 2, answerId: basinAnswer }), { views,
      readings: DETAIL_READINGS.map((reading) => reading.answer?.answerId === basinAnswer
        ? { ...reading, answer: { ...reading.answer, jobId: reread } } : reading) });
    await settle();
    fireEvent.click(rail("Fenêtres").getByRole("button", { name: "Nouveau poste" }));
    fireEvent.change(await designation(), { target: { value: "Siphon de sol" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Siphon de sol.*Utiliser/ })); });
    await settle();
    expect(posted).toEqual([{ path: `manual-postes/${ITEMS.notFound}`, body: { job_id: reread, expected_revision: 2 } }]);
    const shown = readItemDetailAddress(new URL(here(), "https://app.test").searchParams);
    expect(shown.kind === "detail" ? shown.address : null)
      .toMatchObject({ itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: null, answerId: siphonAnswer });
    expect(calls.plans.at(-1)).toMatchObject({ itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC });
  });

  it("keeps the poste being named while the member looks at another poste and another page, then creates it there", async () => {
    const created = "b0000000-0000-4000-8000-0000000000f1";
    const posted = stubPostes([], { item_id: created, answer_id: "a0000000-0000-4000-8000-0000000000f1", replayed: false });
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, page: 2, answerId: basinLine.readings[0]!.answer!.answerId }));
    await settle();
    fireEvent.click(rail("Fenêtres").getByRole("button", { name: "Nouveau poste" }));
    fireEvent.change(await designation(), { target: { value: "Caniveau de douche" } });
    fireEvent.click(within(list()).getAllByRole("option").find((option) => option.textContent?.includes("Siphon de sol"))!);
    await settle();
    expect(await designation()).toHaveValue("Caniveau de douche");
    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    await settle();
    expect(await designation()).toHaveValue("Caniveau de douche");
    const page = new URLSearchParams(window.location.search).get("page");
    expect(page).toMatch(/^\d+$/);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Créer et mesurer" })); });
    await settle();
    expect(posted).toEqual([{ path: "manual-postes", body: expect.objectContaining({ job_id: JOB_RDC, label: "Caniveau de douche" }) }]);
    const shown = readItemDetailAddress(new URL(here(), "https://app.test").searchParams);
    expect(shown.kind === "detail" ? { itemId: shown.address.itemId, page: shown.address.page } : null)
      .toEqual({ itemId: created, page: Number(page) });
  });

  // A later analysis that reads a poste added by hand replaces its hand count (decided 2026-12-09): never silently.
  it("says when the reading shown replaced a hand count of the poste on this plan", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    const answerId = basinLine.readings[0]!.answer!.answerId;
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, page: 2 }), { readings: DETAIL_READINGS.map((reading) =>
      reading.answer?.answerId === answerId ? { ...reading, answer: { ...reading.answer, replacesManualAt: "2026-12-01T09:00:00Z" } }
        : reading) });
    await settle();
    expect(evidence().getByTestId("poste-detail-comptage-remplace"))
      .toHaveTextContent(/^Comptage à la main du .+ remplacé par la lecture du .+\.$/);
  });

  // Follow-ups of lot 5: an earlier reading showed no marks. Once the server proves the answer that job gave for the item
  // on that plan, its own marks are shown on its own copy, read only, with the way to the current reading.
  it("show an earlier reading's own marks, read only, on its own copy, and the way to the current one", async () => {
    const earlierAnswer = "a0000000-0000-4000-8000-0000000000e1";
    const viewer = "c0000000-0000-4000-8000-000000000010";
    const views = planViews();
    const key = `${JOB_EARLIER}:${PLAN_RDC}`;
    views[key] = { ...views[key]!, reading: { ...views[key]!.reading!, answer: { answerId: earlierAnswer, scopePages: [2] } } };
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
      const read = new URL(String(url), "https://app.test");
      asked.push(`${read.pathname}?${read.searchParams}`);
      const answerId = read.searchParams.get("reponse") ?? "";
      return new Response(JSON.stringify({ ok: true, data: { answerId, page: 2, revision: 4, geometry: null, total: 1, loaded: 1,
        nextAfter: null, marks: [{ markId: "d0000000-0000-4000-8000-0000000000e2", x: 0.3, y: 0.3, box: null, origin: "machine",
          positionRevision: 0, createdBy: null, createdJobId: JOB_EARLIER, createdAt: "2026-11-20T09:00:00Z", movedBy: null,
          movedAt: null, state: "retained", priorState: null, reasonCode: null, reasonText: null, decidedBy: viewer, decidedAt: null,
          possibleDuplicates: [], others: [], proposals: [] }],
        summary: { revision: 4, unit: "u", counted: true, proposed: 0, toAttribute: 0, retained: 1, removed: 0, pending: 0, reread: 0,
          scopePages: 1, verifiedPages: 0, quantity: null, state: "to_check", pages: [] },
        edit: { allowed: false, reason: "replaced" }, viewerId: viewer, names: {} } }), { status: 200 });
    }));
    const { calls } = open(address({ planKey: PLAN_RDC, jobId: JOB_EARLIER, page: 2 }), { views });
    await settle();
    expect(calls.plans[0]?.jobId).toBe(JOB_EARLIER);
    // Its own answer's marks, never the current reading's.
    expect(asked.filter((path) => path.includes("count-marks")).every((path) => path.includes(`reponse=${earlierAnswer}`))).toBe(true);
    expect(asked.some((path) => path.includes("count-marks"))).toBe(true);
    expect(within(screen.getByTestId("reperes-liste")).getAllByTestId("repere-ligne")).toHaveLength(1);
    // The layer over its copy (jsdom gives the frame no size: nothing of the page is visible to draw).
    expect(screen.getByTestId("reperes-calque")).toBeInTheDocument();
    // Read only: no active gesture, reason visible on the dimmed tool; the way to the current reading.
    expect(screen.getByTestId("reperes-lecture-seule")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ajouter un repère" })).toBeNull();
    const dimmedAdd = rail("Outils du plan").getByRole("button", {
      name: /^Ajouter un repère - Une lecture plus récente de ce poste sur ce plan a remplacé celle-ci/,
    });
    expect(dimmedAdd).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(screen.getByTestId("reperes-liste"), { key: "n" });
    expect(screen.queryByTestId("reperes-reticule")).toBeNull();
    expect(screen.getByTestId("reperes-lecture-ancienne")).toHaveTextContent("lecture plus ancienne");
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir la lecture actuelle" }));
    await settle();
    expect(readItemDetailAddress(new URLSearchParams(window.location.search))).toMatchObject({ kind: "detail",
      address: { jobId: basinLine.readings[0]!.answer!.jobId } });
  });

  it("show no marks for an earlier reading whose answer the server does not name", async () => {
    const fetch = vi.fn<(url: RequestInfo | URL) => Promise<Response>>(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    open(address({ planKey: PLAN_RDC, jobId: JOB_EARLIER, page: 2 }));
    await settle();
    expect(fetch.mock.calls.map((call) => String(call[0])).filter((url) => url.includes("count-marks"))).toEqual([]);
    expect(screen.getByTestId("reperes-lecture-ancienne")).toHaveTextContent("ceux de la lecture actuelle");
  });

  it("read the item again after a save of its marks, keeping the focus on the marks", async () => {
    const answerId = basinLine.readings[0]!.answer!.answerId;
    const markId = "d0000000-0000-4000-8000-000000000010";
    const viewer = "c0000000-0000-4000-8000-000000000010";
    let revision = 1;
    const summary = () => ({ revision, unit: "u", counted: true, proposed: 0, toAttribute: 0, retained: 1, removed: 0, pending: 0,
      reread: 0, scopePages: 2, verifiedPages: 0, quantity: null, state: "to_check", pages: [] });
    const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 });
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === "POST") {
        revision += 1;
        return ok({ replayed: false, commandId: markId, revisions: { [answerId]: revision }, added: [], summaries: { [answerId]: summary() } });
      }
      return ok({ answerId, page: 2, revision, geometry: null, total: 1, loaded: 1, nextAfter: null, marks: [{ markId, x: 0.2, y: 0.2,
        box: null, origin: "manual", positionRevision: 0, createdBy: viewer, createdJobId: null, createdAt: "2026-11-22T09:00:00Z",
        movedBy: null, movedAt: null, state: "retained", priorState: null, reasonCode: null, reasonText: null, decidedBy: viewer,
        decidedAt: null, possibleDuplicates: [], others: [], proposals: [] }], summary: summary(), edit: { allowed: true, reason: null },
        viewerId: viewer, names: {} });
    }));
    const { calls } = open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, page: 2 }));
    await settle();
    openMarks();
    const grid = screen.getByTestId("reperes-liste");
    grid.focus();
    fireEvent.keyDown(grid, { key: "p" });
    const linesRead = calls.lines.length;
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer (1)" }));
    await settle();
    expect(revision).toBe(2);
    expect(calls.lines.length).toBeGreaterThan(linesRead);
    expect(calls.lines.at(-1)).toBe(ITEMS.basin);
  });

  // Closing review of #485, written before the fixes: a save on another item replaced the line read again after the first
  // one's save (only the last item read again was kept); the keyboard fell to the document once « Enregistrer » went; a
  // page was declared verified while its sheet was still drawing.
  const marksRoutes = (viewer: string, marksOf: (answerId: string) => unknown[] = () => [],
    targetsOf: (answerId: string) => Array<{ answerId: string; itemId: string; label: string; scopePages: number[] }> = () => []) => {
    const revisions: Record<string, number> = {};
    const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 });
    const summary = (answerId: string) => ({ revision: revisions[answerId] ?? 1, unit: "u", counted: true, proposed: 0, toAttribute: 0,
      retained: 0, removed: 0, pending: 0, reread: 0, scopePages: 2, verifiedPages: 0, quantity: null, state: "to_check", pages: [] });
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === "POST") {
        const named = Object.keys((JSON.parse(String(init.body)) as { revisions: Record<string, number> }).revisions);
        for (const answerId of named) revisions[answerId] = (revisions[answerId] ?? 1) + 1;
        return ok({ replayed: false, commandId: "d0000000-0000-4000-8000-000000000099",
          revisions: Object.fromEntries(named.map((answerId) => [answerId, revisions[answerId]])), added: [],
          summaries: Object.fromEntries(named.map((answerId) => [answerId, summary(answerId)])) });
      }
      const read = new URL(String(url), "https://app.test");
      if (read.pathname.includes("/items/measures/")) {
        const id = read.pathname.split("/").at(-1)!;
        const review = fixtureMeasureReview(id);
        return ok(revisions[id] ? { ...review, effective_decision: null, reason: null } : review);
      }
      const answerId = read.searchParams.get("reponse") ?? "";
      // The other items of the reading, served by their own route.
      if (read.pathname.endsWith("/count-marks/targets")) return ok({ answerId, targets: targetsOf(answerId) });
      const marks = read.searchParams.get("etats")?.includes("removed") ? [] : marksOf(answerId);
      return ok({ answerId, page: Number(read.searchParams.get("page")), revision: revisions[answerId] ?? 1, geometry: null,
        total: marks.length, loaded: marks.length, nextAfter: null, marks, summary: summary(answerId), edit: { allowed: true, reason: null },
        viewerId: viewer, names: {} });
    }));
    return revisions;
  };
  /** One mark retained on the page, for any answer: the window lists it, and its page can be declared verified. */
  const oneRetained = (viewer: string) => () => [{ markId: "d0000000-0000-4000-8000-000000000012", x: 0.3, y: 0.3, box: null,
    origin: "manual", positionRevision: 0, createdBy: viewer, createdJobId: null, createdAt: "2026-11-22T09:00:00Z", movedBy: null,
    movedAt: null, state: "retained", priorState: null, reasonCode: null, reasonText: null, decidedBy: viewer, decidedAt: null,
    possibleDuplicates: [], others: [], proposals: [] }];

  it("keeps each item's line read again after a save of its marks, and the keyboard on the marks once « Enregistrer » goes", async () => {
    const revisions = marksRoutes("c0000000-0000-4000-8000-000000000010", oneRetained("c0000000-0000-4000-8000-000000000010"));
    const { reader } = open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, page: 2 }));
    // The database reopens the acceptance of an answer whose marks a save changed: its item, read again, is to decide.
    const original = reader.readLine;
    reader.readLine = async (itemId) => {
      const read = await original(itemId);
      if (!read?.line) return read;
      return { ...read, line: { ...read.line, decision: "pending" as const,
        readings: read.line.readings.map((value) => ({ ...value, decision: null })) } };
    };
    await settle();
    openMarks();
    expect(await acceptedInProof()).toBeGreaterThan(0);
    const verifyAndSave = async () => {
      fireEvent.keyDown(screen.getByTestId("reperes-liste"), { key: "p" });
      const save = screen.getByRole("button", { name: "Enregistrer (1)" });
      save.focus();
      fireEvent.click(save);
      await settle();
    };
    await verifyAndSave();
    expect(revisions[basinLine.readings[0]!.answer!.answerId]).toBe(2);
    expect(document.activeElement).toBe(screen.getByTestId("reperes-liste"));
    expect(await acceptedInProof()).toBe(0);
    // Another item, saved too; then back to the first one: its line read again after its save stands.
    fireEvent.click(within(list()).getByRole("option", { name: /Siphon de sol/ }));
    await settle();
    await verifyAndSave();
    expect(revisions[notFoundLine.readings[0]!.answer!.answerId]).toBe(2);
    fireEvent.click(within(list()).getAllByRole("option", { name: /Lavabo céramique/ })[0]!);
    await settle();
    expect(await acceptedInProof()).toBe(0);
  });

  // Automated review of b7e8df9d: a save giving a mark of A to an accepted item B raises both answers' marks revisions and
  // reopens B's acceptance, but only A's item was read again: B, opened from the loaded queue, still showed « Accepté ».
  it("reads again every item whose answer a save changed: a mark given to an accepted item reopens it there too", async () => {
    const viewer = "c0000000-0000-4000-8000-000000000010";
    const basin = basinLine.readings[0]!.answer!.answerId;
    const siphon = notFoundLine.readings[0]!.answer!.answerId;
    const markId = "d0000000-0000-4000-8000-000000000011";
    const revisions = marksRoutes(viewer, (answerId) => answerId !== basin ? [] : [{ markId, x: 0.2, y: 0.2, box: null, origin: "manual",
      positionRevision: 0, createdBy: viewer, createdJobId: null, createdAt: "2026-11-22T09:00:00Z", movedBy: null, movedAt: null,
      state: "retained", priorState: null, reasonCode: null, reasonText: null, decidedBy: viewer, decidedAt: null,
      possibleDuplicates: [], others: [], proposals: [] }],
    (answerId) => answerId === basin ? [{ answerId: siphon, itemId: ITEMS.notFound, label: "Siphon de sol", scopePages: [2] }] : []);
    // The siphon's reading of the same plan, by the same job, accepted: the item a mark of the basin is given to.
    const readings = DETAIL_READINGS.map((value) => value.itemId === ITEMS.notFound && value.planKey === PLAN_RDC
      ? { ...value, decision: { kind: "accepted" as const, revision: 1, actorId: viewer, at: "2026-11-21T10:00:00.000Z" }, decisionRevision: 1 }
      : value);
    const { reader, calls } = open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, page: 2 }), { readings });
    // The database reopens the acceptance of every answer whose marks the save changed.
    const original = reader.readLine;
    reader.readLine = async (itemId) => {
      const read = await original(itemId);
      if (!read?.line) return read;
      return { ...read, line: { ...read.line, decision: "pending" as const,
        readings: read.line.readings.map((value) => ({ ...value, decision: null })) } };
    };
    await settle();
    openMarks();
    const grid = screen.getByTestId("reperes-liste");
    fireEvent.keyDown(grid, { key: "Home" });
    fireEvent.keyDown(grid, { key: "a" });
    fireEvent.click(await screen.findByRole("radio", { name: "Siphon de sol" }));
    fireEvent.click(screen.getByRole("button", { name: "Affecter" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer (1)" }));
    await settle();
    expect(revisions).toMatchObject({ [basin]: 2, [siphon]: 2 });
    expect(calls.lines).toEqual(expect.arrayContaining([ITEMS.basin, ITEMS.notFound]));
    fireEvent.click(within(list()).getByRole("option", { name: /Siphon de sol/ }));
    await settle();
    expect(evidence().queryAllByText(/^Accepté/)).toEqual([]);
  });

  it("shows and hides « Repères du poste » by its tool, the disclosure of that panel", async () => {
    marksRoutes("c0000000-0000-4000-8000-000000000010", oneRetained("c0000000-0000-4000-8000-000000000010"));
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, page: 2 }));
    await settle();
    const tool = screen.getByRole("button", { name: "Repères du poste" });
    // From 64rem the panel is a tab of the end column's shared zone, named by its tab once the zone shows (jsdom names
    // nothing from a tab inside a hidden zone): the tool controls it.
    const panel = () => document.getElementById(tool.getAttribute("aria-controls") ?? "")!;
    expect(panel()).toHaveAttribute("role", "tabpanel");
    expect(tool).not.toHaveAttribute("aria-pressed");
    expect(tool).toHaveAttribute("aria-expanded", "false");
    expect(panel()).not.toBeVisible();
    fireEvent.click(tool);
    expect(tool).toHaveAttribute("aria-expanded", "true");
    expect(panel()).toBeVisible();
    expect(screen.getByRole("tabpanel", { name: "Repères du poste" })).toBe(panel());
    expect(within(panel()).getByTestId("reperes-liste")).toBeVisible();
    fireEvent.click(tool);
    expect(tool).toHaveAttribute("aria-expanded", "false");
    expect(panel()).not.toBeVisible();
  });

  it("declares a page verified only once its sheet is drawn, never while it is still drawing", async () => {
    marksRoutes("c0000000-0000-4000-8000-000000000010", oneRetained("c0000000-0000-4000-8000-000000000010"));
    heldRenders.add(attested(JOB_RDC, COPY_RDC));
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, page: 2 }));
    await settle();
    expect(screen.getByLabelText("Rendu du plan")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId("reperes-liste"), { key: "p" });
    expect(screen.queryByTestId("reperes-session")).toBeNull();
    expect(screen.getByTestId("reperes-avis")).toHaveTextContent("Le plan de cette page n'est pas encore dessiné");
  });
});

// Follow-ups of lot 5, written before the fix: a refusal of the member's right that came back for a completion of this
// screen, once another item was shown, was discarded: the member kept what was shown until the next read.
describe("TakeoffItemDetail, a refusal of the member's right", () => {
  const holdFirstPlan = (held: { refuse: (error: unknown) => void }) => (reader: ItemDetailReader) => {
    const original = reader.resolvePlan.bind(reader);
    let first = true;
    reader.resolvePlan = (request) => {
      if (!first) return original(request);
      first = false;
      return new Promise((_, reject) => { held.refuse = reject; });
    };
  };

  it("withdraws the screen at once, whatever item is shown, when this screen's completion is refused", async () => {
    const held = { refuse: (error: unknown) => { void error; } };
    const { onRefused } = open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, holdFirstPlan(held));
    await settle();
    fireEvent.click(within(list()).getByRole("option", { name: /Siphon de sol/ }));
    await settle();
    expect(onRefused).not.toHaveBeenCalled();
    await act(async () => held.refuse(new ItemDetailPlanError("FORBIDDEN", 403)));
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it("discards it for a screen no longer shown (another member or scope remounts the detail)", async () => {
    const held = { refuse: (error: unknown) => { void error; } };
    const { onRefused, unmount } = open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, holdFirstPlan(held));
    await settle();
    unmount();
    await act(async () => held.refuse(new ItemDetailPlanError("FORBIDDEN", 403)));
    expect(onRefused).not.toHaveBeenCalled();
  });

  it("still discards a failure that is not a refusal of the right, once another item is shown", async () => {
    const held = { refuse: (error: unknown) => { void error; } };
    const { onRefused } = open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, holdFirstPlan(held));
    await settle();
    fireEvent.click(within(list()).getByRole("option", { name: /Siphon de sol/ }));
    await settle();
    await act(async () => held.refuse(new ItemDetailPlanError(null, 500)));
    expect(onRefused).not.toHaveBeenCalled();
  });
});

// The independent reading of #496, written before the fixes: the first journal request of an item, refused for the right
// once the member moved on, reached nobody (its observer had unmounted); the same request, shared by a new reader of the
// same item, gave that reader the previous one's refusal; a marks read refused for the right withdrew the marks only.
describe("TakeoffItemDetail, review of #496", () => {
  const forbidden = () => new Response(JSON.stringify({ ok: false, error: { code: "FORBIDDEN", message: "Refus" } }), { status: 403 });
  /** The journal of an item held: its first page answers when the test says. */
  function holdJournal(itemId: string) {
    const regular = globalThis.fetch;
    const held: { complete: (value: Response) => void } = { complete: () => undefined };
    let first = true;
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      if (first && String(url).includes(`/items/${itemId}/history`)) {
        first = false;
        return new Promise<Response>((resolve) => { held.complete = resolve; });
      }
      return regular(url as RequestInfo, init);
    }));
    return held;
  }

  it("withdraws the detail when the first journal read of an item left is refused for the right", async () => {
    const held = holdJournal(ITEMS.basin);
    const { onRefused } = open(address({}));
    await settle();
    // The journal is read while « Historique » is shown: the item's first page is asked, then the member moves on.
    details("Historique");
    await settle();
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await settle();
    expect(selected()).not.toContain("Lavabo céramique");
    await act(async () => held.complete(forbidden()));
    await settle();
    expect(onRefused).toHaveBeenCalledWith(expect.objectContaining({ status: 403 }));
  });

  it("gives a new reader of the same item its own journal, never the previous reader's refusal", async () => {
    const held = holdJournal(ITEMS.basin);
    const refuse = vi.fn(() => true);
    const cache = new Map();
    const page = (reader: ItemDetailReader) => (
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
        <Page initial={address({})} reader={reader} onBack={vi.fn()} onRefused={refuse} />
      </SWRConfig>
    );
    const shown = render(page(fixtureItemDetailReader({}).reader));
    await settle();
    shown.rerender(page(fixtureItemDetailReader({}).reader));
    await settle();
    await act(async () => held.complete(forbidden()));
    await settle();
    expect(refuse).not.toHaveBeenCalled();
  });

  it("withdraws the detail, not only its marks, when a read of the marks is refused for the right", async () => {
    const regular = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => (String(url).includes("count-marks")
      ? forbidden() : regular(url as RequestInfo, init))));
    const { onRefused } = open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, page: 2 }));
    await settle();
    expect(onRefused).toHaveBeenCalledWith(expect.objectContaining({ status: 403 }));
  });
});

// Review of #483, first independent review (its cases, written before the fixes and kept as written; the reading of
// JOB_EARLIER is said to be the other item's alone).
describe("TakeoffItemDetail, review of #483", () => {
  it("refuses a job which measured only another item on the same already-read plan", async () => {
    const readings = DETAIL_READINGS.map((r) => r.itemId === ITEMS.notFound && r.answer ? { ...r, answer: { ...r.answer, jobId: JOB_EARLIER } } : r);
    open(address({ itemId: ITEMS.basin, jobId: JOB_EARLIER, planKey: PLAN_RDC }), { readings, earlier: [] });
    await settle();
    expect(screen.queryByText(MISMATCH) !== null).toBe(true);
    expect(screen.queryByRole("complementary", { name: "Preuve et décisions du poste" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Décider du poste" })).toBeNull();
  });

  it("withdraws after the next page of a queue refuses the read", async () => {
    const { reader, onRefused } = open(address({ itemId: ITEMS.basin }), { limit: 1 });
    await settle();
    const original = reader.readQueue;
    reader.readQueue = async (r) => { if (r.kind === "page") throw new TakeoffApiError("Accès refusé", 403, null, "FORBIDDEN"); return original(r); };
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await settle();
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it("returns on Escape once Enter has moved focus to evidence", async () => {
    const { onBack } = open(address({}));
    await settle();
    fireEvent.keyDown(list(), { key: "Enter" });
    await settle();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  // One rule offers a gesture, read by the buttons and the keys: none under an earlier reading.
  it("asks for no gesture by key under an earlier reading, and says why", async () => {
    const { onGesture } = open(address({ planKey: PLAN_RDC, jobId: JOB_EARLIER, page: 2 }));
    await settle();
    for (const key of ["v", "e", "F2", "3"]) fireEvent.keyDown(list(), { key });
    expect(onGesture).not.toHaveBeenCalled();
    expect(screen.getByTestId("poste-detail-notice").textContent).toBe("Les décisions portent sur la lecture actuelle de ce plan.");
  });
});

it("opens either admitted plan for a first measure before the affair has any job", async () => {
  open(address({ itemId: ITEMS.toMeasure }), { readings: [], canReview: true }, (reader) => {
    const read = reader.readQueue.bind(reader);
    reader.readQueue = async (request) => {
      const response = await read(request);
      return { ...response, plans: [PLAN_RDC, PLAN_R1].map((key, i) => ({ key, name: i ? "Étage" : "RDC", location: null })),
        page: { ...response.page, lines: response.page.lines.map((line) => ({ ...line, readings: [], remeasurePlans: [] })) } };
    };
  });
  await settle();
  expect(planTabs().getByRole("tab", { name: /RDC.*À mesurer/ })).toBeTruthy();
  fireEvent.click(planTabs().getByRole("tab", { name: /Étage.*À mesurer/ }));
  await settle();
  expect(planTabs().getByRole("tab", { name: /Étage.*À mesurer/ }).getAttribute("aria-selected")).toBe("true");
  expect(posteActions()).toContain("Mesurer ce poste");
});

it("offers the other confirmed plan when the only attempt failed before publishing an answer", async () => {
  const failed = { ...fixtureReading(3, PLAN_RDC, "failed"), itemId: ITEMS.toMeasure, planName: "RDC" };
  open(address({ itemId: ITEMS.toMeasure }), { readings: [failed], canReview: true }, (reader) => {
    const read = reader.readQueue.bind(reader);
    reader.readQueue = async (request) => ({ ...await read(request),
      plans: [{ key: PLAN_RDC, name: "RDC", location: null }, { key: PLAN_R1, name: "Étage", location: null }] });
  });
  await settle();
  fireEvent.click(planTabs().getByRole("tab", { name: /Étage.*À mesurer/ }));
  await settle();
  expect(planTabs().getByRole("tab", { name: /Étage.*À mesurer/ }).getAttribute("aria-selected")).toBe("true");
  expect(posteActions()).toContain("Mesurer ce poste");
});

// TI-777, written before the fix: a plan whose read failed for a reason that may pass (its time limit, the network, a
// server error) stayed in error, « Réessayez. » with no way to do so but another item or a reload of the page.
describe("TakeoffItemDetail, a plan read again", () => {
  /** What the plan's route answers, in order, before the fixture's views: through the real reader's fetch. */
  const answers: Array<() => Promise<Response>> = [];
  const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
  const timeLimit = async (): Promise<Response> => { throw new DOMException("The operation timed out.", "TimeoutError"); };
  const offline = async (): Promise<Response> => { throw new TypeError("Failed to fetch"); };
  const serverError = json(500, { ok: false, error: { code: "INTERNAL_ERROR" } });
  const failFirst = (...failures: Array<() => Promise<Response>>) => (reader: ItemDetailReader) => {
    answers.push(...failures);
    const fixture = reader.resolvePlan.bind(reader);
    reader.resolvePlan = async (request) => answers.length ? fetchItemDetailPlan(DETAIL_PROJECT, request) : fixture(request);
  };
  /** Every read of a plan the screen asked, the failed ones included. */
  const planReads: string[] = [];
  /** Lets the promises and the timers due now run, the clock held. */
  const flush = async () => {
    for (let index = 0; index < 6; index += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  };
  /** Time passes: well beyond the short pause before a plan is read once more on its own. */
  const later = async () => {
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    await flush();
  };
  const planPane = () => screen.getByRole("region", { name: "Plan du poste" });
  const retry = () => within(planPane()).queryByRole("button", { name: "Réessayer" });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const regular = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      if (!String(input).includes("/takeoff/item-detail/plan?")) return regular(input, init);
      planReads.push(new URL(String(input), "https://app.test").searchParams.get("poste")!);
      return answers.shift()!();
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    answers.length = 0;
    planReads.length = 0;
    addressCommitted = null;
  });

  it("reads the plan once more after its time limit, showing it loading meanwhile, then shows it", async () => {
    const { calls } = open(address({}), {}, failFirst(timeLimit));
    await flush();
    expect(planReads).toEqual([ITEMS.basin]);
    expect(within(planPane()).getByText("Chargement du plan…")).toBeTruthy();
    expect(within(planPane()).queryByText(/n'a pas pu être chargé/)).toBeNull();
    await later();
    expect(calls.plans).toEqual([{ itemId: ITEMS.basin, planKey: PLAN_RDC, jobId: JOB_RDC, source: null }]);
    expect(screen.getByRole("img", { name: "Plan RDC, page 2" })).toBeTruthy();
    expect(rendered.at(-1)).toEqual({ url: attested(JOB_RDC, COPY_RDC), page: 2 });
    expect(planReads.length + calls.plans.length).toBe(2);
  });

  it("offers « Réessayer » after a second failure; a click reads the plan once and leaves the keyboard on the plan", async () => {
    const { calls } = open(address({}), {}, failFirst(offline, serverError));
    await flush();
    await later();
    expect(planReads).toEqual([ITEMS.basin, ITEMS.basin]);
    expect(within(planPane()).getByText("Le plan n'a pas pu être chargé. Réessayez.")).toBeTruthy();
    const button = retry()!;
    act(() => button.focus());
    fireEvent.click(button);
    fireEvent.click(button);
    await flush();
    expect(calls.plans).toHaveLength(1);
    expect(screen.getByRole("img", { name: "Plan RDC, page 2" })).toBeTruthy();
    expect(retry()).toBeNull();
    expect(within(planPane()).queryByText(/n'a pas pu être chargé/)).toBeNull();
    // « Réessayer » goes once the plan is read: the keyboard waits on the plan's region, not on the document.
    expect(document.activeElement).toBe(planPane());
    await later();
    expect(planReads.length + calls.plans.length).toBe(3);
  });

  // Review of TI-777: the clicked read was not checked failing again; a second read on its own would follow each click.
  it("reads the plan once per click when the clicked read fails again, offering « Réessayer » once more", async () => {
    const { calls } = open(address({}), {}, failFirst(offline, serverError, serverError));
    await flush();
    await later();
    expect(planReads).toHaveLength(2);
    const button = retry()!;
    act(() => button.focus());
    fireEvent.click(button);
    await flush();
    await later();
    expect(planReads).toEqual([ITEMS.basin, ITEMS.basin, ITEMS.basin]);
    expect(calls.plans).toEqual([]);
    expect(within(planPane()).getByText("Le plan n'a pas pu être chargé. Réessayez.")).toBeTruthy();
    expect(retry()).toBeTruthy();
    expect(document.activeElement).toBe(planPane());
  });

  // Review of TI-777: a non-urgent render (the router's) commits another item before this effect's cleanup runs; a pause
  // ending in between sent a read for the item left.
  it("reads nothing for an item left when the pause ends between the next item's commit and the cleanup", async () => {
    const { calls, setAddress } = open(address({}), {}, failFirst(timeLimit));
    await flush();
    expect(planReads).toEqual([ITEMS.basin]);
    addressCommitted = (shown) => {
      if (shown.itemId === ITEMS.notFound) vi.advanceTimersByTime(30_000);
    };
    await setAddress(address({ itemId: ITEMS.notFound }));
    await flush();
    await later();
    expect(planReads).toEqual([ITEMS.basin]);
    expect(calls.plans.map(({ itemId }) => itemId)).toEqual([ITEMS.notFound]);
    expect(details("Preuve").getByTestId("poste-detail-not-found")).toBeTruthy();
  });

  it.each([
    { answer: json(404, { ok: false, error: { code: "TAKEOFF_ITEM_DETAIL_PLAN_NOT_FOUND" } }), message: "Ce plan est introuvable pour ce poste." },
    { answer: async () => new Response("pas du JSON", { status: 200 }), message: "Le plan n'a pas pu être chargé." },
  ])("never reads again a plan the server would refuse the same way: $message", async ({ answer, message }) => {
    const { calls } = open(address({}), {}, failFirst(answer));
    await flush();
    await later();
    expect(within(planPane()).getByText(message)).toBeTruthy();
    expect(retry()).toBeNull();
    expect(planReads).toEqual([ITEMS.basin]);
    expect(calls.plans).toEqual([]);
  });

  it("reads nothing more for an item left during the pause, and the next item's plan stays shown", async () => {
    const { calls } = open(address({}), {}, failFirst(timeLimit));
    await flush();
    expect(planReads).toEqual([ITEMS.basin]);
    fireEvent.click(within(list()).getByRole("option", { name: /Siphon de sol/ }));
    await flush();
    await later();
    expect(planReads).toEqual([ITEMS.basin]);
    expect(calls.plans.map(({ itemId }) => itemId)).toEqual([ITEMS.notFound]);
    expect(details("Preuve").getByTestId("poste-detail-not-found")).toBeTruthy();
    expect(screen.getByRole("img", { name: /, page 1$/ })).toBeTruthy();
    expect(within(planPane()).queryByText(/Chargement du plan|n'a pas pu être chargé/)).toBeNull();
  });
});

// The detail as a workspace around its plan (« Papier & instruments »), written with the layout: a review's finds pushing
// the list of items out of reach, a tool showing a panel without saying so, a plan tab opening its plan another way than
// the address, two ink buttons competing for the next step.
describe("TakeoffItemDetail, the workspace around the plan", () => {
  /** The review of the analysis that read the ground floor: its page of items as the table serves it. */
  async function rdcReview(options: Parameters<typeof fixtureItemDetailReader>[0] = {}): Promise<AnalysisReview> {
    const page = await fixtureItemDetailReader(options).reader.readQueue({ kind: "focus", itemId: ITEMS.basin });
    return { jobId: JOB_RDC, planKey: PLAN_RDC, planName: "Plan RDC", at: "2026-11-21T09:00:00.000Z", listSource: null,
      listRevision: null, method: null, versionId: null,
      initial: { ...page, evidence: {}, withdrawnCount: 0, notFoundCount: 0, firstNotFoundItemId: null, firstFoundItemId: ITEMS.basin } };
  }
  /** The buttons drawn in ink (the primary variant): the screen's one next step. */
  const inks = () => screen.getAllByRole("button").filter((button) => button.dataset.variant === "primary");

  it("keeps the list of items reachable in a review whose analysis found ten works outside the list", async () => {
    // The review's panel, as AnalysisReviewFindings draws it: a window of the screen that lays it.
    function Finds() {
      const held = useReviewFindingsWindow();
      return (
        <WorkspacePanel title="Autres ouvrages repérés" id={held?.id} control={held?.control} count={10}>
          <ul>{Array.from({ length: 10 }, (_, index) => <li key={index}>Ouvrage fictif {index + 1}</li>)}</ul>
        </WorkspacePanel>
      );
    }
    // The analysis read the WC on the ground floor too: an item of its review the list opens.
    const readings = [...DETAIL_READINGS, { ...DETAIL_READINGS[0]!, itemId: ITEMS.scan, decision: null, decisionRevision: 0,
      answer: fixtureAnswer("measured", 2, { jobId: JOB_RDC, searchedPages: [2] }) }];
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), { readings }, undefined, null,
      { analysis: await rdcReview({ readings }), reviewFindings: <Finds />, reviewFindingsCount: 10 });
    await settle();
    // A window closed at first, its button saying how many there are; open, it stacks under the list's and hides neither.
    const works = rail("Fenêtres").getByRole("button", { name: "Autres ouvrages repérés" });
    expect(works).toHaveAttribute("aria-expanded", "false");
    expect(works).toHaveAccessibleDescription("10");
    fireEvent.click(works);
    expect(works).toHaveAttribute("aria-expanded", "true");
    expect(works).toHaveAttribute("aria-controls", screen.getByRole("tabpanel", { name: "Autres ouvrages repérés" }).id);
    expect(screen.getAllByText(/^Ouvrage fictif/)).toHaveLength(10);
    expect(list()).toBeVisible();
    expect(screen.getByRole("button", { name: "Liste des postes" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("tabpanel", { name: "Autres ouvrages repérés" })).toBeVisible();
    list().focus();
    fireEvent.click(within(list()).getByRole("option", { name: /WC suspendu/ }));
    await settle();
    expect(selected()).toContain("WC suspendu");
    expect(new URLSearchParams(window.location.search).get("poste")).toBe(ITEMS.scan);
    expect(document.activeElement).toBe(list());
  });

  // The owner's request (2026-12-08): from a review, another plan of the item was only reached through « Revenir aux
  // postes » then the detail's tabs. « Changer de plan » beside the review's tab lists the item's plans over the whole
  // affaire (the review's list holds its one plan). Ways it could mislead: a plan opened without its item, a mark or a
  // page of the reading left carried to another, a plan to measure opened as a review, an arrow with nothing to change to.
  /**
   * The item over the whole affaire, as the table's line read gives it, maybe reshaped (`shape`), and the page's way to
   * another address (`open`, given as `openAddress`).
   */
  function wholeAffaire(shape: (line: ItemDetailLine) => ItemDetailLine = (line) => line) {
    const { reader } = fixtureItemDetailReader({});
    const read = vi.fn(async (itemId: string) => {
      const found = await reader.readLine(itemId);
      return found?.line ? { ...found, line: shape(found.line) } : found;
    });
    return { read, open: vi.fn<ItemDetailOpenAddress>() };
  }

  describe("« Changer de plan » in a review", () => {
    const change = () => screen.getByRole("button", { name: "Changer de plan" });

    it("lists the item's plans beside the review's tab, the review's marked, and opens the review of another reading", async () => {
      const user = userEvent.setup();
      const otherPlans = wholeAffaire();
      // Opened on a page and an observation of the ground floor's reading: neither belongs to the first floor's.
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, page: 7, answerId: DETAIL_READINGS[0]!.answer!.answerId, observationId: "o-rdc-7" }),
        {}, undefined, null, { analysis: await rdcReview(), otherPlans, openAddress: otherPlans.open });
      await settle();
      expect(otherPlans.read).toHaveBeenCalledWith(ITEMS.basin);
      const tabs = screen.getByRole("tablist", { name: "Plans du poste" });
      expect(within(tabs).getAllByRole("tab")).toHaveLength(1);
      // In the tabs' own row, right after the review's tab.
      expect(change().closest("[data-workspace-slot]")).toBe(tabs.closest("[data-workspace-slot]"));
      expect(tabs.compareDocumentPosition(change()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      await user.click(change());
      const menu = screen.getByRole("menu");
      expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent))
        .toEqual(["Plan RDC - A · RDC - 3 u", "Plan R+1 - A · R+1 - 2 u"]);
      expect(within(menu).getByRole("menuitem", { name: /^Plan RDC/ })).toHaveAttribute("aria-current", "true");
      expect(within(menu).getByRole("menuitem", { name: /^Plan R\+1/ })).not.toHaveAttribute("aria-current");
      // The review's own plan is the one shown: choosing it opens nothing.
      await user.click(within(menu).getByRole("menuitem", { name: /^Plan RDC/ }));
      expect(otherPlans.open).not.toHaveBeenCalled();

      await user.click(change());
      await user.click(screen.getByRole("menuitem", { name: /^Plan R\+1/ }));
      expect(otherPlans.open).toHaveBeenCalledTimes(1);
      // The analysis of the first floor's reading, on the same screen: its plan and reading named, the analysis loaded first.
      const opened = new URL(otherPlans.open.mock.calls[0]![0], "https://app.test");
      expect(otherPlans.open.mock.calls[0]![1]).toEqual({ planKey: PLAN_R1, jobId: JOB_R1 });
      expect(opened.pathname).toBe(TAKEOFF);
      expect(opened.searchParams.get("poste")).toBe(ITEMS.basin);
      expect(opened.searchParams.get("plan")).toBe(PLAN_R1);
      expect(opened.searchParams.get("lecture")).toBe(JOB_R1);
      expect(opened.searchParams.get("postePlan")).toBe(PLAN_R1);
      expect(opened.searchParams.get("posteAnalyse")).toBe(JOB_R1);
      for (const name of ["page", "reponse", "observation", "revisionReperes"]) expect(opened.searchParams.has(name)).toBe(false);
    });

    it("opens with the keyboard and gives the focus back to the arrow on Échap", async () => {
      const user = userEvent.setup();
      const otherPlans = wholeAffaire();
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, { analysis: await rdcReview(), otherPlans,
        openAddress: otherPlans.open });
      await settle();
      change().focus();
      await user.keyboard("{Enter}");
      expect(screen.getByRole("menu")).toBeVisible();
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("menu")).toBeNull();
      expect(change()).toHaveFocus();
      await user.keyboard("{ArrowDown}");
      expect(screen.getByRole("menu")).toBeVisible();
      await user.keyboard("{Escape}");
      // « Plan seul » takes it away with the tabs, and gives it back with them.
      fireEvent.click(screen.getByRole("button", { name: "Plan seul" }));
      expect(screen.queryByRole("tablist", { name: "Plans du poste" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Changer de plan" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Plan seul" }));
      expect(change()).toBeVisible();
    });

    it("opens a plan still to measure on the item's detail, as its tabs open it", async () => {
      const user = userEvent.setup();
      // Measured on the ground floor only; the first floor is a plan of the dossier still to measure.
      const otherPlans = wholeAffaire((line) => ({ ...line, readings: line.readings.filter(({ planKey }) => planKey === PLAN_RDC),
        remeasurePlans: [PLAN_RDC, PLAN_R1] }));
      // The review's list is scoped to its plan.
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, { analysis: await rdcReview(), otherPlans,
        openAddress: otherPlans.open, tableQuery: TABLE.replace("postePlan=", `postePlan=${PLAN_RDC}`) });
      await settle();
      await user.click(change());
      expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Plan RDC - A · RDC - 3 u", "Plan R+1 - À mesurer"]);
      await user.click(screen.getByRole("menuitem", { name: "Plan R+1 - À mesurer" }));
      const opened = new URL(otherPlans.open.mock.calls[0]![0], "https://app.test");
      expect(opened.pathname).toBe(TAKEOFF);
      expect(opened.searchParams.get("poste")).toBe(ITEMS.basin);
      expect(opened.searchParams.get("plan")).toBe(PLAN_R1);
      expect(opened.searchParams.has("lecture")).toBe(false);
      // The list leaves the analysis: read over the whole affaire, the item keeps the plan it opens on.
      expect(opened.searchParams.get("postePlan") || null).toBeNull();
      expect(opened.searchParams.has("posteAnalyse")).toBe(false);
      expect(otherPlans.open.mock.calls[0]![1]).toBeUndefined();
    });

    it("offers no arrow for an item on the review's plan alone, nor outside a review", async () => {
      const otherPlans = wholeAffaire((line) => ({ ...line, readings: line.readings.filter(({ planKey }) => planKey === PLAN_RDC),
        remeasurePlans: [PLAN_RDC] }));
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, { analysis: await rdcReview(), otherPlans,
        openAddress: otherPlans.open });
      await settle();
      expect(otherPlans.read).toHaveBeenCalledWith(ITEMS.basin);
      expect(screen.getByRole("tablist", { name: "Plans du poste" })).toBeVisible();
      expect(screen.queryByRole("button", { name: "Changer de plan" })).toBeNull();

      cleanup();
      const detail = wholeAffaire();
      open(address({}), {}, undefined, null, { otherPlans: detail, openAddress: detail.open });
      await settle();
      expect(planTabs().getAllByRole("tab")).toHaveLength(2);
      expect(screen.queryByRole("button", { name: "Changer de plan" })).toBeNull();
      expect(detail.read).not.toHaveBeenCalled();
    });
  });

  // The owner's request (2026-12-08): one screen for the poste, whatever list it is read in. « Périmètre », in the heading
  // of « Liste des postes » (the list it scopes, 2026-12-10), moves between the whole affaire, the plan shown and the analysis of the reading shown, on the same address (`?poste=`)
  // pushed in place: the item, its plan, its reading and the page shown kept. Ways it could mislead: a perimeter marked
  // that the list is not in (« Ce plan » for a list scoped to another plan), the page shown lost, a perimeter offered that
  // cannot open what is shown, the current one opened again, an analysis opened that its address does not name.
  describe("« Périmètre »", () => {
    const VERSION = "61111111-1111-4111-8111-111111111111";
    const REVIEW_TABLE = TABLE.replace("postePlan=", `postePlan=${PLAN_RDC}`);
    // In the heading of the list's window, closed at first from 64rem: opened to reach it.
    const trigger = () => {
      list();
      return screen.getByRole("button", { name: /^Périmètre :/ });
    };
    const choice = (name: "Toute l'affaire" | "Ce plan" | "Cette analyse") => screen.getByRole("menuitemradio", { name });
    const marked = () => screen.getAllByRole("menuitemradio").filter((item) => item.getAttribute("aria-checked") === "true")
      .map((item) => item.getAttribute("aria-label"));
    const opened = (openAddress: ReturnType<typeof vi.fn<ItemDetailOpenAddress>>) => {
      expect(openAddress).toHaveBeenCalledTimes(1);
      const [href, analysis] = openAddress.mock.calls[0]!;
      return { url: new URL(href, "https://app.test"), analysis };
    };
    const param = (url: URL, name: string) => url.searchParams.get(name) || null;
    /** The reading of the ground floor opened on a page of its own, in an estimate. */
    const deep = { planKey: PLAN_RDC, jobId: JOB_RDC, page: 7, versionId: VERSION };
    const choose = async (user: ReturnType<typeof userEvent.setup>, name: Parameters<typeof choice>[0]) => {
      await user.click(trigger());
      await user.click(choice(name));
    };

    it("marks the perimeter each address opens in, in the heading of the list it scopes", async () => {
      const user = userEvent.setup();
      const openAddress = vi.fn<ItemDetailOpenAddress>();
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, { openAddress });
      await settle();
      expect(trigger()).toHaveAccessibleName("Périmètre : Toute l'affaire");
      // In the heading of « Liste des postes », the list it scopes.
      expect(screen.getByRole("region", { name: "Liste des postes" })).toContainElement(trigger());
      await user.click(trigger());
      expect(screen.getByRole("group", { name: "Périmètre" })).toBeVisible();
      expect(screen.getAllByRole("menuitemradio").map((item) => item.getAttribute("aria-label")))
        .toEqual(["Toute l'affaire", "Ce plan", "Cette analyse"]);
      expect(marked()).toEqual(["Toute l'affaire"]);

      cleanup();
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, { openAddress, tableQuery: REVIEW_TABLE });
      await settle();
      expect(trigger()).toHaveAccessibleName("Périmètre : Ce plan");
      await user.click(trigger());
      expect(marked()).toEqual(["Ce plan"]);

      cleanup();
      const otherPlans = wholeAffaire();
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, { analysis: await rdcReview(), otherPlans, openAddress,
        tableQuery: `${REVIEW_TABLE}&posteAnalyse=${JOB_RDC}` });
      await settle();
      expect(trigger()).toHaveAccessibleName("Périmètre : Cette analyse");
      // One title in every perimeter.
      expect(screen.getByRole("heading", { name: "Détail du poste" })).toBeInTheDocument();
      await user.click(trigger());
      expect(marked()).toEqual(["Cette analyse"]);
      expect(openAddress).not.toHaveBeenCalled();
    });

    it("crosses from the whole affaire to the plan shown, then to its analysis, on the same address with the page shown", async () => {
      const user = userEvent.setup();
      const openAddress = vi.fn<ItemDetailOpenAddress>();
      open(address(deep), {}, undefined, null, { openAddress });
      await settle();
      await choose(user, "Ce plan");
      let next = opened(openAddress);
      expect(next.url.pathname).toBe(TAKEOFF);
      expect(next.analysis).toBeUndefined();
      expect(Object.fromEntries(["poste", "plan", "lecture", "page", "versionId", "postePlan", "posteAnalyse", "posteState", "tab"]
        .map((name) => [name, param(next.url, name)]))).toEqual({ poste: ITEMS.basin, plan: PLAN_RDC, lecture: JOB_RDC, page: "7",
        versionId: VERSION, postePlan: PLAN_RDC, posteAnalyse: null, posteState: "measured", tab: "jobs" });

      openAddress.mockClear();
      await choose(user, "Cette analyse");
      next = opened(openAddress);
      expect(next.url.pathname).toBe(TAKEOFF);
      expect(next.analysis).toEqual({ planKey: PLAN_RDC, jobId: JOB_RDC });
      expect(Object.fromEntries(["poste", "plan", "lecture", "page", "versionId", "postePlan", "posteAnalyse"]
        .map((name) => [name, param(next.url, name)]))).toEqual({ poste: ITEMS.basin, plan: PLAN_RDC, lecture: JOB_RDC, page: "7",
        versionId: VERSION, postePlan: PLAN_RDC, posteAnalyse: JOB_RDC });
      // The analysis's list is its own: no filter of the table's.
      expect(next.url.searchParams.has("posteState")).toBe(false);
    });

    it("opens the analysis of the reading the address names, an earlier one included", async () => {
      const user = userEvent.setup();
      const openAddress = vi.fn<ItemDetailOpenAddress>();
      open(address({ planKey: PLAN_RDC, jobId: JOB_EARLIER, page: 3 }), {}, undefined, null, { openAddress, tableQuery: REVIEW_TABLE });
      await settle();
      expect(trigger()).toHaveAccessibleName("Périmètre : Ce plan");
      await choose(user, "Toute l'affaire");
      let next = opened(openAddress);
      expect(param(next.url, "lecture")).toBe(JOB_EARLIER);
      expect(param(next.url, "postePlan")).toBeNull();
      expect(param(next.url, "page")).toBe("3");

      openAddress.mockClear();
      await choose(user, "Cette analyse");
      next = opened(openAddress);
      expect(next.analysis).toEqual({ planKey: PLAN_RDC, jobId: JOB_EARLIER });
      expect(param(next.url, "posteAnalyse")).toBe(JOB_EARLIER);
      expect(param(next.url, "lecture")).toBe(JOB_EARLIER);
    });

    it("opens the plan's current reading's analysis when the address names no reading", async () => {
      const user = userEvent.setup();
      const openAddress = vi.fn<ItemDetailOpenAddress>();
      open(address({}), {}, undefined, null, { openAddress });
      await settle();
      await choose(user, "Cette analyse");
      const next = opened(openAddress);
      expect(next.analysis).toEqual({ planKey: PLAN_RDC, jobId: JOB_RDC });
      expect(param(next.url, "plan")).toBe(PLAN_RDC);
      expect(param(next.url, "lecture")).toBe(JOB_RDC);
      expect(param(next.url, "posteAnalyse")).toBe(JOB_RDC);
    });

    it("crosses from the analysis to the whole affaire or its plan, the reading and the page kept, the analysis left", async () => {
      const user = userEvent.setup();
      const openAddress = vi.fn<ItemDetailOpenAddress>();
      const otherPlans = wholeAffaire();
      open(address(deep), {}, undefined, null, { analysis: await rdcReview(), otherPlans, openAddress,
        tableQuery: `${REVIEW_TABLE}&posteAnalyse=${JOB_RDC}` });
      await settle();
      await choose(user, "Toute l'affaire");
      let next = opened(openAddress);
      expect(next.analysis).toBeUndefined();
      expect(Object.fromEntries(["poste", "plan", "lecture", "page", "versionId", "postePlan", "posteAnalyse"]
        .map((name) => [name, param(next.url, name)]))).toEqual({ poste: ITEMS.basin, plan: PLAN_RDC, lecture: JOB_RDC, page: "7",
        versionId: VERSION, postePlan: null, posteAnalyse: null });

      openAddress.mockClear();
      await choose(user, "Ce plan");
      next = opened(openAddress);
      expect(param(next.url, "postePlan")).toBe(PLAN_RDC);
      expect(param(next.url, "posteAnalyse")).toBeNull();
      expect(param(next.url, "lecture")).toBe(JOB_RDC);
    });

    it("keeps the page's own parameters, the hub's view included", async () => {
      const user = userEvent.setup();
      const openAddress = vi.fn<ItemDetailOpenAddress>();
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, { openAddress, tableQuery: `view=takeoff&${TABLE}` });
      await settle();
      await choose(user, "Cette analyse");
      const next = opened(openAddress);
      expect(param(next.url, "view")).toBe("takeoff");
      expect(param(next.url, "tab")).toBe("jobs");
    });

    it("lists a perimeter that cannot open what is shown, disabled, and says why", async () => {
      const user = userEvent.setup();
      const openAddress = vi.fn<ItemDetailOpenAddress>();
      // Never read: the plan shown is the dossier's, to measure.
      open(address({ itemId: ITEMS.toMeasure }), {}, undefined, null, { openAddress });
      await settle();
      await user.click(trigger());
      expect(marked()).toEqual(["Toute l'affaire"]);
      expect(choice("Ce plan")).toHaveAttribute("aria-disabled", "true");
      expect(choice("Ce plan")).toHaveAccessibleDescription("Aucune lecture du poste sur ce plan");
      expect(choice("Cette analyse")).toHaveAttribute("aria-disabled", "true");
      expect(choice("Cette analyse")).toHaveAccessibleDescription("Aucune analyse lue sur ce plan");
      expect(choice("Toute l'affaire")).not.toHaveAttribute("aria-disabled");
      expect(choice("Toute l'affaire")).not.toHaveAccessibleDescription();
      await user.click(choice("Ce plan"));
      await user.click(choice("Cette analyse"));
      expect(openAddress).not.toHaveBeenCalled();

      // A first reading under way on the ground floor: in that plan's list already, with no analysis's reading to open.
      cleanup();
      const queued = { ...fixtureReading(3, PLAN_RDC, "queued"), itemId: ITEMS.toMeasure };
      open(address({ itemId: ITEMS.toMeasure, planKey: PLAN_RDC }), { readings: [queued], canReview: true }, undefined, null, { openAddress });
      await settle();
      await user.click(trigger());
      expect(choice("Ce plan")).not.toHaveAttribute("aria-disabled");
      expect(choice("Cette analyse")).toHaveAttribute("aria-disabled", "true");
      await user.click(choice("Ce plan"));
      expect(param(opened(openAddress).url, "postePlan")).toBe(PLAN_RDC);
    });

    it("marks none for a list scoped to a plan other than the one shown, and names the plan it is scoped to", async () => {
      const user = userEvent.setup();
      const openAddress = vi.fn<ItemDetailOpenAddress>();
      // A first reading under way on the first floor: its list holds the item, shown on the ground floor's dossier plan.
      const queued = { ...fixtureReading(3, PLAN_R1, "queued"), itemId: ITEMS.toMeasure };
      open(address({ itemId: ITEMS.toMeasure, planKey: PLAN_RDC }), { readings: [queued], canReview: true }, undefined, null,
        { openAddress, tableQuery: TABLE.replace("postePlan=", `postePlan=${PLAN_R1}`) });
      await settle();
      expect(trigger()).toHaveAccessibleName("Périmètre : Plan « Plan R+1 »");
      await user.click(trigger());
      expect(marked()).toEqual([]);
      expect(choice("Ce plan")).toHaveAttribute("aria-disabled", "true");
      await user.click(choice("Toute l'affaire"));
      const next = opened(openAddress);
      expect(param(next.url, "plan")).toBe(PLAN_RDC);
      expect(param(next.url, "postePlan")).toBeNull();
    });

    it("moves the plan-scoped list with a plan of the item's tabs, to the whole affaire for a plan it is not read on", async () => {
      const openAddress = vi.fn<ItemDetailOpenAddress>();
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, { openAddress, tableQuery: REVIEW_TABLE });
      await settle();
      fireEvent.click(planTabs().getByRole("tab", { name: /^Plan R\+1/ }));
      let next = opened(openAddress);
      expect(param(next.url, "plan")).toBe(PLAN_R1);
      expect(param(next.url, "postePlan")).toBe(PLAN_R1);
      expect(param(next.url, "page")).toBeNull();

      cleanup();
      openAddress.mockClear();
      const queued = { ...fixtureReading(3, PLAN_R1, "queued"), itemId: ITEMS.toMeasure };
      open(address({ itemId: ITEMS.toMeasure, planKey: PLAN_R1 }), { readings: [queued], canReview: true }, undefined, null,
        { openAddress, tableQuery: TABLE.replace("postePlan=", `postePlan=${PLAN_R1}`) });
      await settle();
      fireEvent.click(planTabs().getByRole("tab", { name: /^Plan RDC/ }));
      next = opened(openAddress);
      expect(param(next.url, "plan")).toBe(PLAN_RDC);
      expect(param(next.url, "postePlan")).toBeNull();
    });

    it("does nothing for the current perimeter, and works from the keyboard alone", async () => {
      const user = userEvent.setup();
      const openAddress = vi.fn<ItemDetailOpenAddress>();
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, { openAddress });
      await settle();
      await choose(user, "Toute l'affaire");
      expect(screen.queryByRole("menu")).toBeNull();
      expect(openAddress).not.toHaveBeenCalled();

      trigger().focus();
      await user.keyboard("{Enter}");
      expect(screen.getByRole("menu")).toBeVisible();
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("menu")).toBeNull();
      expect(trigger()).toHaveFocus();
      await user.keyboard("{ArrowDown}");
      expect(choice("Toute l'affaire")).toHaveFocus();
      await user.keyboard("{ArrowDown}{ArrowDown}");
      expect(choice("Cette analyse")).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(opened(openAddress).analysis).toEqual({ planKey: PLAN_RDC, jobId: JOB_RDC });
      // A key of the list's (V accepts) is not the screen's while the selector holds the focus.
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("stays in the heading of the list under 64rem, beside « Nouveau poste »", async () => {
      const wide = narrowWorkspace();
      try {
        const user = userEvent.setup();
        const openAddress = vi.fn<ItemDetailOpenAddress>();
        open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, { openAddress, tableQuery: REVIEW_TABLE });
        await settle();
        expect(trigger()).toHaveAccessibleName("Périmètre : Ce plan");
        const heading = screen.getByRole("region", { name: "Liste des postes" });
        expect(heading).toContainElement(trigger());
        expect(within(heading).getByRole("button", { name: "Nouveau poste" })).toBeVisible();
        await choose(user, "Toute l'affaire");
        expect(param(opened(openAddress).url, "postePlan")).toBeNull();
      } finally {
        wide();
      }
    });

    it("is not offered by a page that opens no other address", async () => {
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }));
      await settle();
      expect(within(list().closest("section")!).getByRole("heading", { name: "Liste des postes" })).toBeVisible();
      expect(screen.queryByRole("button", { name: /^Périmètre/ })).toBeNull();
    });
  });

  // Written with the fix (review of the redrawn detail): the frame was keyed by the item while the plan's hook stayed, so
  // after a move the hook went on measuring, and listening on, the first item's frame, gone from the page: measured empty,
  // the next plan was drawn at a guessed scale, out of its region, and neither « Ajuster » nor a resize brought it back.
  it("keeps the plan fitted to its frame in the page after moving to an item on the same plan and page", async () => {
    // As in a browser: the frame in the page has a size, a frame taken out of it has none, and a layout pass tells
    // every size observer the size of what it observes.
    const frameSize = { width: 800, height: 600 };
    const isFrame = (element: Element) => element.isConnected && element.matches('[data-testid="poste-detail-plan"]');
    const widths = vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
      return isFrame(this) ? frameSize.width : 0;
    });
    const heights = vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
      return isFrame(this) ? frameSize.height : 0;
    });
    const observers = new Set<{ callback: ResizeObserverCallback; own: Set<Element> }>();
    vi.stubGlobal("ResizeObserver", class {
      private entry: { callback: ResizeObserverCallback; own: Set<Element> };
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, own: new Set() };
        observers.add(this.entry);
      }
      observe(element: Element) { this.entry.own.add(element); }
      unobserve(element: Element) { this.entry.own.delete(element); }
      disconnect() { observers.delete(this.entry); }
    });
    const layout = async () => {
      act(() => {
        for (const { callback, own } of [...observers]) {
          callback([...own].map((target) => ({ target }) as ResizeObserverEntry), {} as ResizeObserver);
        }
      });
      await settle();
    };
    try {
      // The WC read on the ground floor where the basin's first symbol is: the same plan, at the same page.
      const basinFirst = DETAIL_READINGS[0]!.answer!.observations[0]!;
      const readings = [...DETAIL_READINGS, { ...DETAIL_READINGS[0]!, itemId: ITEMS.scan, decision: null, decisionRevision: 0,
        answer: fixtureAnswer("measured", 2, { jobId: JOB_RDC, searchedPages: [basinFirst.page!],
          observations: [{ ...basinFirst, observationId: "o-rdc-wc", quantity: 2, evidence: "Symbole WC, sanitaires hommes" }] }) }];
      const toolViews = createTakeoffToolViewStore();
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), { readings }, undefined, toolViews, { analysis: await rdcReview({ readings }) });
      await settle();
      await layout();
      const sheet = () => screen.getByRole<HTMLCanvasElement>("img", { name: /^Plan RDC, page \d+$/ });
      const drawnWidth = () => Number.parseFloat(sheet().style.width);
      const fitted = drawnWidth();
      expect(fitted).toBeGreaterThan(0);
      expect(fitted).toBeLessThanOrEqual(frameSize.width);
      const shownSheet = sheet().getAttribute("aria-label");

      fireEvent.click(within(list()).getByRole("option", { name: /WC suspendu/ }));
      await settle();
      await layout();
      expect(new URLSearchParams(window.location.search).get("poste")).toBe(ITEMS.scan);
      // The same sheet, fitted to the frame in the page as a direct load fits it, and the one the tools call painted.
      expect(sheet()).toHaveAttribute("aria-label", shownSheet);
      expect(sheet().width).toBeGreaterThan(0);
      expect(drawnWidth()).toBe(fitted);
      expect(toolViews.read().plan).toMatchObject({ painted: true });
      const frame = screen.getByTestId("poste-detail-plan");
      expect(frame).toContainElement(sheet());

      // Ctrl + wheel over the frame zooms, « Ajuster » fits again, a smaller frame refits the sheet.
      fireEvent.wheel(frame, { ctrlKey: true, deltaY: -100 });
      // The wheel's zoom is drawn once it rests.
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, WHEEL_REST_MS + 20)); });
      await settle();
      expect(drawnWidth()).toBeGreaterThan(fitted);
      fireEvent.click(screen.getByRole("button", { name: "Ajuster" }));
      await settle();
      expect(drawnWidth()).toBe(fitted);
      frameSize.width = 400;
      await layout();
      expect(drawnWidth()).toBeLessThan(fitted);
      expect(drawnWidth()).toBeLessThanOrEqual(frameSize.width);
    } finally {
      widths.mockRestore();
      heights.mockRestore();
    }
  });

  // Written with the fix (review of the redrawn detail): Escape was read only in the panel's body, so its heading (where
  // the panel's own button leaves the focus) no longer came back to the table as the evidence did on main.
  it("comes back to the table with Escape from the « Poste sélectionné » panel's heading too", async () => {
    const { onBack } = open(address({}));
    await settle();
    // From 64rem the window's heading holds its cross: the focus a keyboard leaves there.
    const heading = screen.getByRole("button", { name: "Fermer Poste sélectionné" });
    heading.focus();
    fireEvent.keyDown(heading, { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(1);
    // Escape elsewhere is that part's: the windows' rail, another window, nothing goes back from there.
    fireEvent.keyDown(rail("Fenêtres").getByRole("button", { name: "Liste des postes" }), { key: "Escape" });
    fireEvent.keyDown(rail("Outils du plan").getByRole("button", { name: "Ajuster" }), { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  // Written with the fix (review of the redrawn detail): the screen gave the list the focus in a folded « Liste des postes », where
  // the list is hidden: the keyboard was left on nothing, the item keys dead.
  it("opens a folded « Liste des postes » before giving its list the focus, its keys then working, under 64rem", async () => {
    const wide = narrowWorkspace();
    const { setAddress } = open(address({}), { outside: [OUTSIDE_ITEM] });
    await settle();
    const postes = screen.getByRole("button", { name: "Liste des postes" });
    fireEvent.click(postes);
    expect(postes).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox", { name: "Liste des postes" })).toBeNull();
    await setAddress(address({ itemId: ITEMS.outside }));
    await settle();
    expect(selected()).toContain("Clapet coupe-feu");
    expect(postes).toHaveAttribute("aria-expanded", "true");
    expect(list()).toBeVisible();
    expect(document.activeElement).toBe(list());
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    await settle();
    expect(selected()).toContain("Lavabo céramique");
    // The member may still fold it.
    fireEvent.click(postes);
    expect(postes).toHaveAttribute("aria-expanded", "false");
    wide();
  });

  // « Vérifier », from the counting of a sheet, ends on the poste's marks: the list took the one open place under 64rem.
  it("leaves the open place to the marks when the address ends on them, under 64rem", async () => {
    const wide = narrowWorkspace();
    window.history.replaceState(null, "", "#poste-detail-reperes");
    open(address({}));
    await settle();
    expect(screen.getByRole("button", { name: "Liste des postes" })).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("poste-detail-reperes")).toBeVisible();
    window.history.replaceState(null, "", window.location.pathname);
    wide();
  });

  // Written with the fix: the list and the tools' panels changed column at 64rem (start under it, end from it) and were
  // mounted again each time the workspace crossed it (the app's side panel opened on a laptop, a tablet turned): what a
  // member had sorted, selected or typed there was lost.
  it("keeps every panel of the detail, the same elements, as the workspace crosses 64rem and back", async () => {
    const width = { current: 1440 };
    const observers: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { observers.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const measure = HTMLElement.prototype.getBoundingClientRect;
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-workspace") ? new DOMRect(0, 0, width.current, 800) : measure.call(this);
    });
    const resize = (next: number) => {
      width.current = next;
      act(() => observers.forEach((notify) => notify()));
    };
    try {
      open(address({}));
      await settle();
      // The panels the side slots hold, by their name: what each slot lays out (a panel the frame keeps is in a box of
      // its own, which lays out as nothing, and a zone of the end column holds such boxes), its column's separator aside.
      const panels = (side?: "start" | "end") => new Map((side ? [side] : ["start", "end"]).flatMap((name) => [
        ...document.querySelectorAll<HTMLElement>(`[data-workspace-slot="${name}"] > :not([data-workspace-kept], [role="separator"]),
          [data-workspace-slot="${name}"] [data-workspace-kept] > :not([data-workspace-group])`)])
        .map((part) => [part.querySelector("h2, h3")?.textContent ?? part.getAttribute("aria-label") ?? part.id, part]));
      const before = panels();
      // « Calques du plan » is a button on the plan, no longer a panel; « Mesures à la main » has no panel for a poste
      // counted in units (every poste of these fixtures).
      expect([...before.keys()]).toEqual(expect.arrayContaining(["Liste des postes", "Poste sélectionné", "Repères du poste"]));
      for (const next of [600, 1440, 600]) {
        resize(next);
        await settle();
        // Under 64rem the list is a sheet of the start column; from 64rem a window of the end one.
        expect(panels(next < 1024 ? "start" : "end").has("Liste des postes")).toBe(true);
        const now = panels();
        expect([...now.keys()].sort()).toEqual([...before.keys()].sort());
        for (const [name, element] of before) expect(now.get(name), name).toBe(element);
      }
    } finally {
      spy.mockRestore();
    }
  });

  // Written with the fix (review of the redrawn detail): « Cadre de cette analyse » had moved into the « Poste sélectionné » panel,
  // which a review does not show for an item its analysis did not find; on main the frame was read under any item.
  // Codex's review of #1097: in the whole affaire, « Valider » accepts the poste's answers on every plan, while the
  // figure it named was the plan shown's alone (3 u for an acceptance of 3 u and 2 u).
  it("names on « Valider » only the quantity it accepts: the answer shown alone, or no figure for several plans", async () => {
    const undecided = DETAIL_READINGS.map((reading) => (reading.itemId === ITEMS.basin ? { ...reading, decision: null, decisionRevision: 0 } : reading));
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => (String(input).includes("/items/measures/")
      ? Response.json({ ok: true, data: fixtureMeasureReview(String(input).split("/").at(-1)!, undecided) }) : others(input))));
    open(address({}), { readings: undecided });
    await settle();
    const decide = () => within(evidence().getByRole("group", { name: "Décider du poste" }));
    expect(await decide().findByRole("button", { name: "Valider" })).toBeVisible();
    expect(decide().queryByRole("button", { name: /^Valider \d/ })).toBeNull();
    cleanup();

    // One plan, one answer: the figure is the one accepted.
    const single = undecided.filter((reading) => reading.itemId !== ITEMS.basin || reading.planKey === PLAN_RDC);
    open(address({}), { readings: single });
    await settle();
    expect(await decide().findByRole("button", { name: "Valider 3 u" })).toBeVisible();
  });

  it("keeps « Cadre de cette analyse » reachable in a review whatever the item shown", async () => {
    const review = await rdcReview();
    const allNotFound = { ...review, method: "Lecture fictive", initial: { ...review.initial, notFoundCount: review.initial.page.total,
      firstNotFoundItemId: ITEMS.basin, firstFoundItemId: null } };
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, { analysis: allNotFound });
    await settle();
    expect(screen.queryByRole("button", { name: "Poste sélectionné" })).toBeNull();
    const frame = screen.getByRole("button", { name: "Cadre de cette analyse" });
    expect(frame).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(frame);
    expect(screen.getByText(/^Lecture par poste - Lecture fictive/)).toBeVisible();
  });

  // In a field test, the workshop's text search was nowhere on the poste's screen, and « Trouver
  // dans les pièces » opened a measure instead. Since 2026-12-10 its field stands over the plan, beside its tabs, and
  // « Calques du plan » is a button on the plan: neither is a window of the rail any more.
  it("offers « Rechercher dans le plan » as a field over the plan and « Calques du plan » as a button on it", async () => {
    open(address({}));
    await settle();
    expect(rail("Fenêtres").queryByRole("button", { name: "Rechercher dans le plan" })).toBeNull();
    expect(rail("Fenêtres").queryByRole("button", { name: /^Calques du plan/ })).toBeNull();
    const field = screen.getByRole("searchbox", { name: "Rechercher dans le plan" });
    expect(field.closest("[data-workspace-slot]")).toHaveAttribute("data-workspace-slot", "top-tools");
    fireEvent.pointerDown(field);
    expect(screen.getByRole("region", { name: "Résultats de la recherche dans le plan" })).toBeVisible();
    // Échap closes the card alone and leaves the focus in the field.
    act(() => field.focus());
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Résultats de la recherche dans le plan" })).toBeNull();
    expect(field).toHaveFocus();
    expect(screen.getByRole("button", { name: /^Calques du plan/ }).closest("[data-workspace-slot]")).toBeNull();
  });

  it("takes the plans as tabs: the arrows move between them, choosing one opens it through the address", async () => {
    open(address({}));
    await settle();
    const before = here();
    const tabs = planTabs().getAllByRole("tab");
    act(() => tabs[0]!.focus());
    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    await settle();
    expect(document.activeElement).toBe(tabs[1]);
    // Moving is not choosing: the plan shown and its address stay until a tab is chosen.
    expect(here()).toBe(before);
    fireEvent.click(tabs[1]!);
    await settle();
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.basin}&plan=${PLAN_R1}&lecture=${JOB_R1}`);
    expect(planTabs().getByRole("tab", { name: /^Plan R\+1/ })).toHaveAttribute("aria-selected", "true");
  });

  it("draws one action in ink: accepting in the detail, the send's preview in a review", async () => {
    // Measured as the DPGF expects it: accepting is the next step.
    const item = { ...DETAIL_ITEMS[0], referenceQuantity: 3, dpgfReference: null, origin: "dpgf" as const };
    const reading = { ...DETAIL_READINGS[0], decision: null, decisionRevision: 0, answer: fixtureAnswer("measured", 3, { jobId: JOB_RDC }) };
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => String(input).includes("/items/measures/")
      ? Response.json({ ok: true, data: fixtureMeasureReview(String(input).split("/").at(-1)!, [reading]) }) : others(input)));
    open(address({}), { items: [item], readings: [reading] });
    await settle();
    const decide = within(evidence().getByRole("group", { name: "Décider du poste" }));
    expect(inks()).toEqual([decide.getByRole("button", { name: /^Valider/ })]);
    cleanup();

    const send = <Button>Aperçu de l&apos;envoi</Button>;
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), { items: [item], readings: [reading] }, undefined, null,
      { analysis: await rdcReview(), reviewAction: () => send });
    await settle();
    expect(inks()).toEqual([screen.getByRole("button", { name: "Aperçu de l'envoi" })]);
    expect(within(evidence().getByRole("group", { name: "Décider du poste" })).getByRole("button", { name: /^Valider/ })).toBeVisible();
  });

  // Review of 926a9b4cf: a state that blocks the poste (here, a poste foreign to the list) left « Nouveau poste » and the
  // send nowhere, and under 64rem the poste's place and the reading under review were said only to assistive technology.
  it("keeps « Nouveau poste » and the send where the poste cannot be shown: the end rail from 64rem, the top row under it", async () => {
    const send = (look: "rail" | "icon") => <Button data-look={look}>Aperçu de l&apos;envoi</Button>;
    const blocked = async () => {
      open(address({ itemId: ITEMS.extra(99), planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null,
        { analysis: await rdcReview(), reviewAction: send });
      await settle();
      expect(screen.getByText("Ce poste est introuvable dans la liste de l'affaire.")).toBeTruthy();
    };
    await blocked();
    const fenetres = rail("Fenêtres");
    expect(fenetres.getByRole("button", { name: "Nouveau poste" })).toBeVisible();
    expect(fenetres.getByRole("button", { name: "Aperçu de l'envoi" })).toHaveAttribute("data-look", "rail");
    expect(screen.queryByTestId("poste-detail-repere-etroit")).toBeNull();
    cleanup();
    const wide = narrowWorkspace();
    try {
      await blocked();
      expect(screen.queryByRole("listbox", { name: "Liste des postes" })).toBeNull();
      const top = within(screen.getByTestId("poste-detail-repere-etroit"));
      expect(top.getByRole("button", { name: "Nouveau poste" })).toBeVisible();
      expect(top.getByRole("button", { name: "Aperçu de l'envoi" })).toHaveAttribute("data-look", "icon");
      expect(top.getByText(formatItemDetailDate("2026-11-21T09:00:00.000Z"))).toBeVisible();
    } finally {
      wide();
    }
  });

  it("garde la progression visible même si le panneau de liste est fermé", async () => {
    const analysis = await rdcReview({ limit: 100 });
    analysis.initial.notFoundCount = 1;
    analysis.initial.firstNotFoundItemId = ITEMS.notFound;
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), { limit: 100 }, undefined, null, { analysis });
    await settle();
    expect(screen.getByText(/^Poste 1 sur 4 - \d+ à décider$/)).toBeVisible();
    expect(rail("Fenêtres").getByRole("button", { name: "Poste suivant - 1 sur 4" })).toBeVisible();
  });

  it("uses the same review boundary for the keyboard, rail and assistant when unfolding the items not found", async () => {
    const options = { items: DETAIL_ITEMS.slice(0, 2) };
    const analysis = await rdcReview(options);
    analysis.initial.notFoundCount = 1;
    analysis.initial.firstNotFoundItemId = ITEMS.notFound;
    const tools = createTakeoffToolViewStore();
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), options, undefined, tools, { analysis });
    await settle();
    const next = () => rail("Fenêtres").getByRole("button", { name: /^Poste suivant/ });
    expect(next()).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await settle();
    expect(tools.read().detail).toMatchObject({ queue: { index: 0, total: 1 } });
    expect(next()).toHaveAccessibleName("Poste suivant - 1 sur 1");

    fireEvent.click(screen.getByText("Postes non trouvés (1)"));
    await waitFor(() => expect(next()).toHaveAccessibleName("Poste suivant - 1 sur 2"));
    fireEvent.click(next());
    await settle();
    expect(tools.read().detail).toMatchObject({ queue: { index: 1, total: 2 } });
    expect(next()).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByText("Postes non trouvés (1)"));
    await waitFor(() => expect(next()).toHaveAccessibleName("Poste suivant - 1 sur 1"));
    expect(tools.read().detail).toMatchObject({ queue: { index: 0, total: 1 } });
  });

  it("shows under 64rem the reading under review and the poste's place in the list, which the end rail says from 64rem", async () => {
    const wide = narrowWorkspace();
    try {
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, { analysis: await rdcReview() });
      await settle();
      const facts = screen.getByTestId("poste-detail-repere-etroit");
      expect(facts).toBeVisible();
      expect(facts).toHaveTextContent(formatItemDetailDate("2026-11-21T09:00:00.000Z"));
      expect(facts).toHaveTextContent(/Poste 1 sur \d+/);
      // The list holds the poste's own actions under 64rem: they are not shown twice.
      expect(within(facts).queryByRole("button", { name: "Nouveau poste" })).toBeNull();
    } finally {
      wide();
    }
  });
});

// From 64rem the columns and the bottom toolbar give way to two rails of icons: the plan's tools along the start edge, one
// button per window along the end one, the windows opening against it. Ways it could mislead, written with the screen:
// - the list's keys dead once « Liste des postes » is closed, or read from a rail, a button, the top row;
// - a window left as a folded heading over the plan, or a rail button that does not say what it discloses;
// - the tools gone in « Plan seul », or the rails shown under 64rem, where nothing was to change.
describe("TakeoffItemDetail, the rails from 64rem", () => {
  const extras = Array.from({ length: 4 }, (_, index) => ({ ...fixturePoste(index + 1, `Poste ajouté ${index + 1}`), id: ITEMS.extra(index) }));
  const many = { items: [DETAIL_ITEMS[0]!, ...extras], limit: 2 };
  const names = (buttons: HTMLElement[]) => buttons.map((button) => button.getAttribute("aria-label")
    ?? button.ownerDocument.getElementById(button.getAttribute("aria-labelledby") ?? "")?.textContent?.replace(/⁦.*$/u, "") ?? button.textContent);

  it("switches between selecting objects and moving the plan without deciding a poste", async () => {
    const { onGesture } = open(address({}));
    await settle();
    const tools = rail("Outils du plan");
    const select = tools.getByRole("button", { name: "Sélectionner" });
    const move = tools.getByRole("button", { name: "Déplacer le plan" });
    fireEvent.click(select);
    expect(select).toHaveAttribute("aria-pressed", "true");
    expect(move).toHaveAttribute("aria-pressed", "false");
    fireEvent.keyDown(document.body, { key: "v" });
    expect(onGesture).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(move).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(select);
    fireEvent.click(move);
    expect(select).toHaveAttribute("aria-pressed", "false");
  });

  it("lays the plan's tools along the start edge and one button per window along the end one, the post alone open", async () => {
    open(address({}));
    await settle();
    const tools = screen.getByRole("toolbar", { name: "Outils du plan" });
    const windows = screen.getByRole("toolbar", { name: "Fenêtres" });
    expect(screen.getAllByRole("toolbar")).toEqual([tools, windows]);
    expect(tools).toHaveAttribute("aria-orientation", "vertical");
    expect(windows).toHaveAttribute("aria-orientation", "vertical");
    // « Déplacer le plan » first, pressed while no tool is armed; the zoom, « Ajuster » and « Plan seul » at the foot.
    const toolNames = names(within(tools).getAllByRole("button"));
    expect(toolNames.slice(0, 2)).toEqual(["Déplacer le plan", "Sélectionner"]);
    expect(toolNames.slice(-5)).toEqual(["Zoom avant", "100 % - Rétablir le zoom à 100 %", "Zoom arrière", "Ajuster", "Plan seul"]);
    expect(rail("Outils du plan").getByRole("button", { name: "Déplacer le plan" })).toHaveAttribute("aria-pressed", "true");
    // The windows, in the order they stack: the list closed, the post open, each button naming its window.
    expect(names(within(windows).getAllByRole("button")).slice(0, 2)).toEqual(["Liste des postes", "Poste sélectionné"]);
    const postes = rail("Fenêtres").getByRole("button", { name: "Liste des postes" });
    const poste = rail("Fenêtres").getByRole("button", { name: "Poste sélectionné" });
    expect(postes).toHaveAttribute("aria-expanded", "false");
    expect(poste).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(poste.getAttribute("aria-controls")!)).toBe(screen.getByRole("region", { name: "Poste sélectionné" }));
    expect(document.getElementById(postes.getAttribute("aria-controls")!)).not.toBeVisible();
    expect(screen.queryByRole("listbox", { name: "Liste des postes" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Liste des postes" })).toBeNull();
    // Neither window is reviewed here: no frame of an analysis, no works found.
    expect(rail("Fenêtres").queryByRole("button", { name: "Cadre de cette analyse" })).toBeNull();
    expect(rail("Fenêtres").queryByRole("button", { name: "Autres ouvrages repérés" })).toBeNull();
    // The keyboard waits on the plan, where the list's keys are read while the list is closed.
    expect(planRegion()).toHaveFocus();
  });

  it("opens and closes a window from its rail button or its cross, several staying open in the rail's order", async () => {
    open(address({}));
    await settle();
    const postes = rail("Fenêtres").getByRole("button", { name: "Liste des postes" });
    fireEvent.click(postes);
    expect(postes).toHaveAttribute("aria-expanded", "true");
    const list = screen.getByRole("region", { name: "Liste des postes" });
    const post = screen.getByRole("region", { name: "Poste sélectionné" });
    expect(list).toBeVisible();
    expect(post).toBeVisible();
    // One column of windows (each one in the box the frame keeps it in).
    expect(list.closest("[data-workspace-slot]")).toBe(post.closest("[data-workspace-slot]"));
    expect(list.closest("[data-workspace-slot]")).toHaveAttribute("data-workspace-slot", "end");
    expect(list.compareDocumentPosition(post) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The cross closes the window whole, and the focus goes back to its button.
    const close = within(post).getByRole("button", { name: "Fermer Poste sélectionné" });
    close.focus();
    fireEvent.click(close);
    expect(post).not.toBeVisible();
    expect(rail("Fenêtres").getByRole("button", { name: "Poste sélectionné" })).toHaveAttribute("aria-expanded", "false");
    expect(rail("Fenêtres").getByRole("button", { name: "Poste sélectionné" })).toHaveFocus();
    fireEvent.click(postes);
    expect(list).not.toBeVisible();
    // Everything closed: the evidence asked for by Enter opens the post again and takes the focus.
    fireEvent.keyDown(planRegion(), { key: "Enter" });
    await settle();
    expect(post).toBeVisible();
    expect(document.activeElement?.textContent).toBe("Lavabo céramique");
  });

  it("reads the list's keys with « Liste des postes » closed: arrows and Entrée from the plan or the page, decisions from the work, never Échap", async () => {
    const { onGesture, onBack } = open(address({}), many);
    await settle();
    expect(screen.queryByRole("listbox", { name: "Liste des postes" })).toBeNull();
    fireEvent.keyDown(planRegion(), { key: "ArrowDown" });
    await settle();
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.extra(0)}`);
    // Nothing opened the list, and the plan keeps the focus for the next key.
    expect(screen.queryByRole("listbox", { name: "Liste des postes" })).toBeNull();
    expect(planRegion()).toHaveFocus();
    // No focus at all (the page): the keys still move.
    fireEvent.keyDown(document.body, { key: "ArrowUp" });
    await settle();
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.basin}`);
    // Escape leaves the screen from the list alone (and from « Poste sélectionné »), as on main: never from the plan nor the page.
    fireEvent.keyDown(planRegion(), { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onBack).not.toHaveBeenCalled();
    // A rail keeps its arrows, a button its Entrée and its Échap; the top row (the trail) leads elsewhere.
    const fit = rail("Outils du plan").getByRole("button", { name: "Ajuster" });
    for (const key of ["ArrowDown", "ArrowUp", "Enter", "Escape"]) fireEvent.keyDown(fit, { key });
    fireEvent.keyDown(rail("Fenêtres").getByRole("button", { name: "Liste des postes" }), { key: "ArrowDown" });
    for (const key of ["ArrowDown", "ArrowUp", "Enter"]) fireEvent.keyDown(rail("Fenêtres").getByRole("button", { name: /^Poste suivant/ }), { key });
    await settle();
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.basin}`);
    expect(onBack).not.toHaveBeenCalled();
    expect(onGesture).not.toHaveBeenCalled();
    // Decisions from the work, « Poste sélectionné » open under the member's eyes: the plan, a rail's button, the page. Never with a
    // modifier, nor a held key.
    expect(rail("Fenêtres").getByRole("button", { name: "Poste sélectionné" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(planRegion(), { key: "e", ctrlKey: true });
    fireEvent.keyDown(planRegion(), { key: "e", repeat: true });
    expect(onGesture).not.toHaveBeenCalled();
    fireEvent.keyDown(planRegion(), { key: "e" });
    expect(onGesture).toHaveBeenLastCalledWith({ gesture: "set_aside", line: expect.objectContaining({ itemId: ITEMS.basin }), initial: null,
      key: expect.stringContaining(ITEMS.basin) });
    fireEvent.keyDown(fit, { key: "e" });
    fireEvent.keyDown(document.body, { key: "e" });
    expect(onGesture).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(planRegion(), { key: "F2" });
    expect(onGesture).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId("poste-detail-notice").textContent).toMatch(/^« Saisir une quantité » ne s'applique pas à ce poste : /);
  });

  // Written with the fix (review of the rails): « Apport au devis », the only place to act on a plan already sent, was a
  // window closed at first, where main always showed it.
  it("opens « Apport au devis » at first, beside « Poste sélectionné », where the plan was sent", async () => {
    const readings = DETAIL_READINGS.map((value) => (value.itemId === ITEMS.basin && value.planKey === PLAN_RDC ? { ...value, sent: true } : value));
    open(address({}), { readings });
    await settle();
    const apport = await waitFor(() => rail("Fenêtres").getByRole("button", { name: "Apport au devis" }));
    expect(apport).toHaveAttribute("aria-expanded", "true");
    expect(rail("Fenêtres").getByRole("button", { name: "Poste sélectionné" })).toHaveAttribute("aria-expanded", "true");
    expect(rail("Fenêtres").getByRole("button", { name: "Liste des postes" })).toHaveAttribute("aria-expanded", "false");
    const region = screen.getByRole("tabpanel", { name: "Apport au devis" });
    expect(region).toBeVisible();
    expect(document.getElementById(apport.getAttribute("aria-controls")!)).toBe(region);
    // The member may close it: it leaves no trace, and its button opens it again.
    fireEvent.click(apport);
    expect(region).not.toBeVisible();
  });

  // Written with the fix (review of the rails): a decision key read on the page decided with « Poste sélectionné » closed, on an item
  // whose name was nowhere on the screen; I (the inclusion) asks no confirmation.
  const hypothesis = { itemId: ITEMS.basin, scope: "affaire" as const, planKey: null, revision: 1, quantity: 2, unit: "u",
    category: "hypothesis" as const, note: "Une hypothèse", included: false, actorId: MEMBER, at: "2026-11-22T09:00:00Z", previous: null };

  it("opens « Poste sélectionné » on a decision key pressed while it is closed, and decides nothing until the next press", async () => {
    const { onGesture } = open(address({}), { ...many, entries: [hypothesis] });
    await settle();
    const poste = rail("Fenêtres").getByRole("button", { name: "Poste sélectionné" });
    const post = screen.getByRole("region", { name: "Poste sélectionné" });
    fireEvent.click(poste);
    expect(poste).toHaveAttribute("aria-expanded", "false");
    expect(post).not.toBeVisible();
    fireEvent.keyDown(planRegion(), { key: "i" });
    await settle();
    // The first press shows the item; the inclusion is not asked.
    expect(poste).toHaveAttribute("aria-expanded", "true");
    expect(post).toBeVisible();
    expect(onGesture).not.toHaveBeenCalled();
    // The item under the eyes, the same key decides, once.
    fireEvent.keyDown(planRegion(), { key: "i" });
    expect(onGesture).toHaveBeenCalledTimes(1);
    expect(onGesture).toHaveBeenLastCalledWith(expect.objectContaining({ gesture: "include_entry",
      line: expect.objectContaining({ itemId: ITEMS.basin }), initial: null }));
    // Every decision key waits the same way: V, E, F2, a digit.
    for (const key of ["v", "e", "F2", "7"]) {
      fireEvent.click(poste);
      expect(poste).toHaveAttribute("aria-expanded", "false");
      fireEvent.keyDown(document.body, { key });
      await settle();
      expect(poste).toHaveAttribute("aria-expanded", "true");
    }
    expect(onGesture).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("poste-detail-notice")).toBeNull();
  });

  it("decides once on I pressed from the plan while « Poste sélectionné » is open", async () => {
    const { onGesture } = open(address({}), { ...many, entries: [hypothesis] });
    await settle();
    expect(rail("Fenêtres").getByRole("button", { name: "Poste sélectionné" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(planRegion(), { key: "i" });
    fireEvent.keyDown(planRegion(), { key: "i", repeat: true });
    expect(onGesture).toHaveBeenCalledTimes(1);
    expect(onGesture).toHaveBeenLastCalledWith(expect.objectContaining({ gesture: "include_entry",
      line: expect.objectContaining({ itemId: ITEMS.basin }), initial: null }));
  });

  it("keeps the list's own keys when the member opens it, without a second reading on the document", async () => {
    const { onGesture } = open(address({}), many);
    await settle();
    list().focus();
    fireEvent.keyDown(list(), { key: "e" });
    // One decision asked, not two: the list handled the key, the document left it alone.
    expect(onGesture).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    await settle();
    // One move, not two, and the list keeps the focus for the next key.
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.extra(0)}`);
    expect(list()).toHaveFocus();
  });

  it("steps to the previous and the next item from the end rail, its place in their names, disabled at each end of the list", async () => {
    open(address({}), many);
    await settle();
    const postes = within(rail("Fenêtres").getByRole("group", { name: "Postes" }));
    expect(names(postes.getAllByRole("button"))).toEqual(["Nouveau poste", "Poste précédent - 1 sur 5", "Poste suivant - 1 sur 5"]);
    const previous = postes.getByRole("button", { name: "Poste précédent - 1 sur 5" });
    const next = postes.getByRole("button", { name: "Poste suivant - 1 sur 5" });
    // A rail's buttons stay focusable when they cannot act (aria-disabled), as a toolbar's do.
    expect(previous).toHaveAttribute("aria-disabled", "true");
    expect(next).not.toHaveAttribute("aria-disabled");
    fireEvent.click(next);
    await settle();
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.extra(0)}`);
    expect(next).toHaveAccessibleName("Poste suivant - 2 sur 5");
    expect(previous).not.toHaveAttribute("aria-disabled");
    for (let step = 0; step < 3; step += 1) {
      fireEvent.click(next);
      await settle();
    }
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.extra(3)}`);
    expect(next).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(previous);
    await settle();
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.extra(2)}`);
  });

  it("keeps the tools' rail in « Plan seul », where the windows and their rail leave", async () => {
    open(address({}));
    await settle();
    fireEvent.click(rail("Outils du plan").getByRole("button", { name: "Plan seul" }));
    expect(screen.queryByRole("toolbar", { name: "Fenêtres" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Poste sélectionné" })).toBeNull();
    expect(rail("Outils du plan").getByRole("button", { name: "Ajuster" })).toBeVisible();
    // The tooltip that names the button follows its label a moment later.
    await settle();
    fireEvent.click(rail("Outils du plan").getByRole("button", { name: "Afficher l'interface" }));
    expect(screen.getByRole("toolbar", { name: "Fenêtres" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Poste sélectionné" })).toBeVisible();
  });

  it("changes nothing under 64rem: no rail, the tools in the bottom toolbar, the list open and holding the keys", async () => {
    const wide = narrowWorkspace();
    const { onGesture } = open(address({}), many);
    await settle();
    expect(screen.queryByRole("toolbar", { name: "Fenêtres" })).toBeNull();
    const tools = screen.getByRole("toolbar", { name: "Outils du plan" });
    expect(tools).not.toHaveAttribute("aria-orientation", "vertical");
    expect(tools.closest("[data-workspace-slot]")).toHaveAttribute("data-workspace-slot", "bottom");
    expect(names(within(tools).getAllByRole("button")).slice(0, 4)).toEqual(["Zoom arrière", "100 % - Rétablir le zoom à 100 %", "Zoom avant", "Ajuster"]);
    expect(screen.queryByRole("button", { name: "Déplacer le plan" })).toBeNull();
    const select = within(tools).getByRole("button", { name: "Sélectionner" });
    fireEvent.click(select);
    expect(select).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(select);
    expect(select).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: /^Poste précédent/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Fermer / })).toBeNull();
    // The list is the start column's panel, open, and holds the focus and the keys.
    const postes = screen.getByRole("button", { name: "Liste des postes" });
    expect(postes).toHaveAttribute("aria-expanded", "true");
    const shownList = screen.getByRole("listbox", { name: "Liste des postes" });
    expect(shownList.closest("[data-workspace-slot]")).toHaveAttribute("data-workspace-slot", "start");
    expect(shownList).toHaveFocus();
    // The document reads no key there: from the plan, nothing moves nor decides.
    fireEvent.keyDown(planRegion(), { key: "ArrowDown" });
    fireEvent.keyDown(planRegion(), { key: "e" });
    await settle();
    expect(here()).toBe(`${TAKEOFF}?${TABLE}&poste=${ITEMS.basin}`);
    expect(onGesture).not.toHaveBeenCalled();
    wide();
  });
});

// « Mesurer une pièce dans l’atelier »: the workshop's room tool, reached from the poste. Ways it could mislead:
// - offered where the workshop would not offer the tool on this page, or open on another page than the one shown;
// - a way there with no way back to the poste;
// - shown as a tool of this screen, or under 64rem, or to a member who only reads.
describe("TakeoffItemDetail, the workshop's room tool from « Actions »", () => {
  const answer = basinLine.readings[0]!.answer!.answerId;
  const sheet = { retained: true, can_edit: true, scale_usable: true };
  /** The reading's vector pages, as the workshop reads them: the poste keeps of each what the room tool asks. */
  function vectorPages(pages: Array<{ plan_file_id: string | null; source_page: number; surface_sheet?: typeof sheet }>) {
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      if (!String(input).includes("/vector-pages")) return base(input, init);
      fetches.push(String(input));
      return Response.json({ ok: true, data: { pages } });
    }));
  }
  /** The plan as the server gives it for a current reading: with the answer this analysis gave for the poste. */
  const read = () => {
    const views = planViews();
    const key = `${JOB_RDC}:${PLAN_RDC}`;
    views[key] = { ...views[key]!, reading: { ...views[key]!.reading!, answer: { answerId: answer, scopePages: [2, 7] } } };
    return views;
  };
  const link = () => actionLink("Mesurer une pièce dans l'atelier");

  it("opens the workshop on the reading and the page shown, the room tool asked for, the poste kept for the way back", async () => {
    vectorPages([{ plan_file_id: COPY_RDC, source_page: 2, surface_sheet: sheet }, { plan_file_id: COPY_RDC, source_page: 7 }]);
    open(address({}), { views: read() });
    await settle();
    await waitFor(() => expect(link()).not.toBeNull());
    expect(fetches.filter((url) => url.includes("/vector-pages"))).toEqual([`/api/takeoff/jobs/${JOB_RDC}/vector-pages`]);
    const href = new URL(link()!.getAttribute("href")!, "https://mergeone.test");
    expect(href.pathname).toBe(TAKEOFF);
    expect(Object.fromEntries(href.searchParams)).toMatchObject({ revue: "affaire", ligne: ITEMS.basin, lecture: answer, feuille: "2", outil: "piece",
      depuisPostes: ITEMS.basin });
    // The detail's own parameters are gone; the workshop's ways back (« Ouvrir le poste de métré », « Liste des postes ») find the poste.
    expect(href.searchParams.has("poste")).toBe(false);
    expect(readAtelierRoomAsk(href.searchParams)).toBe(`${ITEMS.basin}:${answer}:2`);
    expect(link()).not.toHaveAttribute("aria-pressed");
    // Another page of the same plan, whose sheet takes no room: the shortcut leaves, without another read.
    fireEvent.click(details("Preuve").getByRole("button", { name: "Page 7 : Symbole lavabo, local ménage" }));
    await settle();
    expect(rendered.at(-1)?.page).toBe(7);
    expect(link()).toBeNull();
    expect(fetches.filter((url) => url.includes("/vector-pages"))).toHaveLength(1);
  });

  it.each([
    ["a sheet that is not retained", [{ plan_file_id: COPY_RDC, source_page: 2, surface_sheet: { ...sheet, retained: false } }]],
    ["a sheet the member cannot edit", [{ plan_file_id: COPY_RDC, source_page: 2, surface_sheet: { ...sheet, can_edit: false } }]],
    ["a sheet without a usable scale", [{ plan_file_id: COPY_RDC, source_page: 2, surface_sheet: { ...sheet, scale_usable: false } }]],
    ["a page without a surface sheet", [{ plan_file_id: COPY_RDC, source_page: 2 }]],
    ["a page the reading holds twice", [{ plan_file_id: COPY_RDC, source_page: 2, surface_sheet: sheet }, { plan_file_id: COPY_RDC, source_page: 2, surface_sheet: sheet }]],
    ["no vector page of this copy", [{ plan_file_id: "another-copy", source_page: 2, surface_sheet: sheet }]],
  ])("does not offer it on %s", async (_, pages) => {
    vectorPages(pages);
    open(address({}), { views: read() });
    await settle();
    await waitFor(() => expect(fetches.filter((url) => url.includes("/vector-pages"))).toHaveLength(1));
    await settle();
    expect(link()).toBeNull();
  });

  it("does not offer it, nor reads for it, to a member who only reads, under 64rem, or when the read fails", async () => {
    vectorPages([{ plan_file_id: COPY_RDC, source_page: 2, surface_sheet: sheet }]);
    open(address({}), { views: read(), canReview: false });
    await settle();
    expect(link()).toBeNull();
    expect(fetches.filter((url) => url.includes("/vector-pages"))).toEqual([]);
    cleanup();

    const wide = narrowWorkspace();
    open(address({}), { views: read() });
    await settle();
    expect(screen.queryByRole("link", { name: "Mesurer une pièce dans l'atelier" })).toBeNull();
    expect(fetches.filter((url) => url.includes("/vector-pages"))).toEqual([]);
    cleanup();
    wide();

    const base = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => (String(input).includes("/vector-pages")
      ? Response.json({ ok: false, error: { code: "not_found", message: "Lecture introuvable." } }, { status: 404 }) : base(input, init))));
    open(address({}), { views: read() });
    await settle();
    await settle();
    expect(link()).toBeNull();
    // The screen stays whole: the tools of the plan, the post, no error shown for a shortcut.
    expect(rail("Outils du plan").getByRole("button", { name: "Déplacer le plan" })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // Wait for each addressed item, so an absent link cannot pass while the next poste is still loading.
  async function visit() {
    const tools = createTakeoffToolViewStore();
    const { setAddress } = await act(async () => open(address({}), { views: read() }, undefined, tools));
    return async (itemId: string) => {
      await setAddress(address({ itemId }));
      expect(tools.read().detail).toMatchObject({ line: { itemId } });
      return link();
    };
  }

  // Written with the fix (review of the rails): the read's key fell to null with each item that had no observation on the
  // page, and each return to the item read the whole reading's vector pages again.
  it("reads a job's vector pages once for the visit, across items with and without an observation on the page", async () => {
    const reads = () => fetches.filter((url) => url.includes("/vector-pages"));
    vectorPages([{ plan_file_id: COPY_RDC, source_page: 2, surface_sheet: sheet }]);
    const linkAt = await visit();
    expect(link()).not.toBeNull();
    expect(reads()).toEqual([`/api/takeoff/jobs/${JOB_RDC}/vector-pages`]);
    // The same job's answer without an observation (nothing found), an item never read, an item read by another job, and
    // back each time: no shortcut on them, and the job is never read again. A job no shortcut ever showed on is not read.
    for (const itemId of [ITEMS.notFound, ITEMS.basin, ITEMS.toMeasure, ITEMS.basin, ITEMS.homonym, ITEMS.basin, ITEMS.notFound, ITEMS.basin]) {
      const offered = await linkAt(itemId);
      if (itemId === ITEMS.basin) expect(offered).not.toBeNull();
      else expect(offered).toBeNull();
    }
    expect(reads()).toEqual([`/api/takeoff/jobs/${JOB_RDC}/vector-pages`]);
  });

  it("does not try a failed read again when the member comes back to the item", async () => {
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      if (!String(input).includes("/vector-pages")) return base(input, init);
      fetches.push(String(input));
      return Response.json({ ok: false, error: { code: "not_found", message: "Lecture introuvable." } }, { status: 404 });
    }));
    const linkAt = await visit();
    expect(fetches.filter((url) => url.includes("/vector-pages"))).toHaveLength(1);
    for (const itemId of [ITEMS.toMeasure, ITEMS.basin, ITEMS.notFound, ITEMS.basin]) {
      expect(await linkAt(itemId)).toBeNull();
    }
    expect(fetches.filter((url) => url.includes("/vector-pages"))).toEqual([`/api/takeoff/jobs/${JOB_RDC}/vector-pages`]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

// The review of an analysis offers the hand measures as the detail does (the owner's tablet remark of 2026-12-08): a
// length poste the analysis did not find is measured where the member reads it, without leaving for the detail.
describe("TakeoffItemDetail, measuring a poste by hand in a review", () => {
  const SHEET = { width: 1190.55, height: 841.89 };
  const verifiedScale = { status: "verified" as const, reason: null, denominator: 50,
    cartouche: { denominator: 50, text: "Échelle 1/50", labelled: true }, format: { cartouche: "A3", page_mm: [420, 297] as [number, number],
      matches: true }, cotes: [], calibration: null };
  // 200 points of paper at 1/50: 3,53 m, on page 1 of the plan the analysis searched.
  const points = [{ x: 100 / SHEET.width, y: 0.5 }, { x: 300 / SHEET.width, y: 0.5 }];
  const value = planTraceValue({ kind: "length", points }, { scale: verifiedScale, hand: null, size: SHEET })!;
  const page = { page: 1, revision: 1, planFileId: COPY_RDC, planGeneration: "1",
    geometry: { version: 1, view_box: [0, 0, SHEET.width, SHEET.height], rotation: 0, user_unit: 1, width: SHEET.width, height: SHEET.height },
    size: SHEET, scale: verifiedScale, handScale: null, traces: [] as unknown[] };
  const traces = (laid: boolean, allowed = true) => ({
    planLogicalId: PLAN_RDC, planContentSha256: "c".repeat(64), itemId: ITEMS.notFound,
    // The pages registered (by another poste's tracé, or one since removed): jsdom draws no page geometry to register them with.
    pages: [{ ...page, traces: laid ? [{ id: "e0000000-0000-4000-8000-000000000001", itemId: ITEMS.notFound, kind: "length", origin: "hand",
      points, createdBy: MEMBER, createdAt: "2026-12-08T09:00:00Z", value }] : [] }, { ...page, page: 2 }],
    totals: laid ? [{ itemId: ITEMS.notFound, length: sumPlanTraceValues([value]), surface: null }] : [],
    sentItemIds: [], edit: allowed ? { allowed: true, reason: null } : { allowed: false, reason: "forbidden" }, viewerId: MEMBER, names: {},
    postes: {},
  });
  // Length postes (« ml »): one the analysis of the ground floor did not find, one it measured (not decided yet).
  const items = DETAIL_ITEMS.map((item) => (item.id === ITEMS.notFound || item.id === ITEMS.basin ? { ...item, expectedUnit: "ml" } : item));
  const readings = DETAIL_READINGS.map((reading) => (reading.itemId === ITEMS.basin && reading.planKey === PLAN_RDC
    ? { ...reading, decision: null, decisionRevision: 0 } : reading));
  async function review(itemId = ITEMS.notFound, read = readings, canReview = true) {
    const page = await fixtureItemDetailReader({ items, readings: read, canReview }).reader.readQueue({ kind: "focus", itemId });
    return { jobId: JOB_RDC, planKey: PLAN_RDC, planName: "Plan RDC", at: "2026-11-21T09:00:00.000Z", listSource: null,
      listRevision: null, method: null, versionId: null,
      initial: { ...page, evidence: {}, withdrawnCount: 0, notFoundCount: 0, firstNotFoundItemId: null, firstFoundItemId: ITEMS.basin } } satisfies AnalysisReview;
  }
  const traceReads: string[] = [];
  function serve(laid: boolean, allowed = true) {
    traceReads.length = 0;
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (!String(input).includes("/takeoff/plan-traces")) return others(input);
      traceReads.push(String(input));
      return Response.json({ ok: true, data: traces(laid, allowed) });
    }));
  }
  const poste = () => within(screen.getByTestId("poste-detail-evidence-panel"));

  it("shows the hand tools in the plan's rail and the poste's window, with the entry beside them", async () => {
    serve(false);
    open(address({ itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC }), { items, readings }, undefined, null, { analysis: await review() });
    await settle();
    const way = within(await poste().findByRole("region", { name: "Obtenir la quantité" }));
    // The tracés read are the analysis's own copy of the plan: its logical plan and the digest the reading sealed.
    expect(traceReads.length).toBeGreaterThan(0);
    for (const url of traceReads) {
      expect(Object.fromEntries(new URL(url, "https://app.test").searchParams)).toMatchObject({ plan: PLAN_RDC, empreinte: "c".repeat(64) });
    }
    expect(rail("Outils du plan").getByRole("button", { name: "Tracer une longueur" })).toBeVisible();
    expect(rail("Outils du plan").getByRole("button", { name: "Suivre un trait du plan" })).toBeVisible();
    expect(rail("Fenêtres").getByRole("button", { name: "Mesures à la main" })).toBeVisible();
    expect(way.getByRole("button", { name: "Suivre un trait du plan" })).toBeVisible();
    expect(way.getByRole("button", { name: "Saisir une quantité" })).toBeVisible();
    // How to use a tool is said in its tooltip, beside its full name.
    expect(way.getAllByText("Touchez le plan point par point, ou un trait dessiné.").length).toBeGreaterThan(0);
    // The figure says nothing is measured here; the entry is offered once, with the tools, not again at the foot.
    expect(poste().getByText("ml - rien de mesuré sur ce plan")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Saisir une quantité" })).toHaveLength(1);
    fireEvent.click(way.getByRole("button", { name: "Tracer une longueur" }));
    expect(rail("Outils du plan").getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
  });

  it.each(["rail", "toolbar"])("keeps the eraser exclusive with selection in the plan %s and exits with Escape", async (layout) => {
    const restore = layout === "toolbar" ? narrowWorkspace() : null;
    try {
      serve(true);
      const { onGesture } = open(address({ itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC, page: 1 }), { items, readings },
        undefined, null, { analysis: await review() });
      await settle();
      const tools = rail("Outils du plan");
      const select = tools.getByRole("button", { name: "Sélectionner" });
      const erase = await tools.findByRole("button", { name: "Gomme du métré" });
      fireEvent.click(select);
      fireEvent.click(erase);
      expect(select).toHaveAttribute("aria-pressed", "false");
      expect(erase).toHaveAttribute("aria-pressed", "true");
      fireEvent.keyDown(document.body, { key: "v" });
      expect(onGesture).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId("mesures-main-cible"));
      const removal = await screen.findByRole("dialog", { name: "Retirer le tracé 1" });
      fireEvent.click(within(removal).getByRole("button", { name: "Annuler" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(erase).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(erase);
      fireEvent.click(select);
      expect(select).toHaveAttribute("aria-pressed", "true");
      expect(erase).toHaveAttribute("aria-pressed", "false");
    } finally { restore?.(); }
  });

  it("retains the total of the poste's tracés from its window through the review's entry, prefilled", async () => {
    serve(true);
    const { onGesture } = open(address({ itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC }), { items, readings }, undefined, null,
      { analysis: await review() });
    await settle();
    fireEvent.click(await poste().findByRole("button", { name: "Retenir 3,53 ml" }));
    expect(onGesture).toHaveBeenCalledWith(expect.objectContaining({ gesture: "enter_quantity", initial: "3,53",
      measure: { quantity: "3,53", unit: "ml", note: "Mesuré à la main sur le plan : 1 tracé, page 1, page vérifiée (1/50).", planKey: PLAN_RDC } }));
  });

  it("keeps a poste the analysis measured to its decision, the tools in the plan's rail", async () => {
    serve(false);
    open(address({ itemId: ITEMS.basin, planKey: PLAN_RDC, jobId: JOB_RDC }), { items, readings }, undefined, null,
      { analysis: await review(ITEMS.basin) });
    await settle();
    await waitFor(() => expect(rail("Outils du plan").getByRole("button", { name: "Tracer une longueur" })).toBeVisible());
    expect(poste().queryByRole("region", { name: "Obtenir la quantité" })).toBeNull();
    expect(within(poste().getByRole("group", { name: "Décider du poste" })).getByRole("button", { name: /^Valider/ })).toBeVisible();
  });

  it.each([
    ["on a plan sent to the estimate", (reading: (typeof readings)[number]) => ({ ...reading, sent: true })],
    ["once the poste is set aside", (reading: (typeof readings)[number]) => ({ ...reading, decisionRevision: 1,
      decision: { kind: "set_aside" as const, revision: 1, reason: "duplicate" as const, note: null, actorId: MEMBER, at: "2026-12-08T09:00:00Z" } })],
  ])("offers no way to get a quantity %s", async (_, change) => {
    serve(true);
    const changed = readings.map((reading) => (reading.itemId === ITEMS.notFound ? change(reading) : reading));
    open(address({ itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC }), { items, readings: changed }, undefined, null,
      { analysis: await review(ITEMS.notFound, changed) });
    await settle();
    await waitFor(() => expect(traceReads.length).toBeGreaterThan(0));
    await settle();
    expect(poste().queryByRole("region", { name: "Obtenir la quantité" })).toBeNull();
    expect(poste().queryByRole("button", { name: /^Retenir/ })).toBeNull();
  });

  // Review of the branch (finding 2): on an older reading of the plan, while the poste's current reading there has no
  // answer yet, the tracés would be laid on the older reading's copy of the plan.
  it("offers no hand tool on an older reading, while the poste's current reading of the plan has no answer yet", async () => {
    serve(false);
    const queued = readings.map((reading) => (reading.itemId === ITEMS.basin && reading.planKey === PLAN_RDC
      ? { ...reading, answer: null, unit: "queued" as const, reading: "in_flight" as const } : reading));
    open(address({ itemId: ITEMS.basin, planKey: PLAN_RDC, jobId: JOB_EARLIER }), { items, readings: queued }, undefined, null,
      { analysis: await review(ITEMS.basin, queued) });
    await settle();
    await waitFor(() => expect(screen.getByRole("region", { name: /Plan du poste/ })).toBeInTheDocument());
    await settle();
    expect(screen.queryByRole("button", { name: "Tracer une longueur" })).toBeNull();
    const dimmedOlder = rail("Outils du plan").getByRole("button", {
      name: /^Tracer une longueur - Une lecture plus récente remplace celle-ci/,
    });
    expect(dimmedOlder).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(dimmedOlder);
    expect(screen.getByTestId("poste-detail-notice")).toHaveTextContent("Une lecture plus récente remplace celle-ci");
    expect(traceReads).toEqual([]);
  });

  // An affaire with a list of postes and no reading yet: the tools stay in sight and say what they wait for, a reading,
  // instead of blaming the plan (« Le plan source de ce poste n’est pas disponible »).
  it("says a poste no reading has covered waits for a reading, on the tools and in place of the plan", async () => {
    serve(false);
    // A plan of the dossier is offered for a first measure: it is shown, unread.
    open(address({ itemId: ITEMS.notFound }), { items, readings: [], canReview: true });
    await settle();
    const unreadPlan = await waitFor(() => rail("Outils du plan").getByRole("button", {
      name: /^Tracer une longueur - Ce poste n'a pas encore été lu sur ce plan : confirmez le plan dans « Paramètres du métré » pour tracer dessus\./,
    }));
    expect(unreadPlan).toHaveAttribute("aria-disabled", "true");
    expect(traceReads).toEqual([]);

    // No plan offered either: the place of the plan says what the poste waits for.
    cleanup();
    open(address({ itemId: ITEMS.notFound }), { items, readings: [], canReview: true }, (reader) => {
      const read = reader.readQueue.bind(reader);
      reader.readQueue = async (request) => {
        const response = await read(request);
        return { ...response, plans: [],
          page: { ...response.page, lines: response.page.lines.map((line) => ({ ...line, readings: [], remeasurePlans: [] })) } };
      };
    });
    await settle();
    const neverRead = await waitFor(() => rail("Outils du plan").getByRole("button", {
      name: /^Tracer une longueur - Ce poste n'a encore été lu sur aucun plan : le tracé à la main se fait sur le plan d'une lecture du métré\./,
    }));
    expect(neverRead).toHaveAttribute("aria-disabled", "true");
    expect(screen.getAllByText("Ce poste n'a encore été lu sur aucun plan. Sa mesure, automatique ou à la main, commence par une lecture du métré.").length)
      .toBeGreaterThan(0);
    expect(screen.queryByText("Aucun plan n'est associé à ce poste pour le moment.")).toBeNull();
    expect(traceReads).toEqual([]);
  });

  it("offers no hand tool to a member who may only read the tracés, the entry still", async () => {
    serve(false, false);
    open(address({ itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC }), { items, readings }, undefined, null,
      { analysis: await review() });
    await settle();
    await waitFor(() => expect(traceReads.length).toBeGreaterThan(0));
    await settle();
    const dimmedReadOnly = rail("Outils du plan").getByRole("button", {
      name: /^Tracer une longueur - Lecture seule : un opérateur du métré de l'affaire peut tracer sur ce plan\./,
    });
    expect(dimmedReadOnly).toHaveAttribute("aria-disabled", "true");
    const way = within(poste().getByRole("region", { name: "Obtenir la quantité" }));
    expect(way.queryByRole("button", { name: "Tracer une longueur" })).toBeNull();
    expect(way.getByRole("button", { name: "Saisir une quantité" })).toBeVisible();
  });

  it("offers « Nouveau poste » in the end rail only when canReview is true", async () => {
    serve(false);
    open(address({ itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC }), { items, readings }, undefined, null,
      { analysis: await review() });
    await settle();
    expect(rail("Fenêtres").getByRole("button", { name: "Nouveau poste" })).toBeVisible();
    cleanup();
    serve(false, false);
    open(address({ itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC }), { items, readings, canReview: false }, undefined, null,
      { analysis: await review(ITEMS.notFound, readings, false) });
    await settle();
    expect(screen.queryByRole("button", { name: /Nouveau poste/i })).toBeNull();
  });
});

describe("itemDetailPath", () => {
  const line = { family: "Plomberie / Réseaux", sectionPath: ["Plomberie", "Réseaux"], expectedUnit: "m" };

  it("says each level once, the unit the figure shows left out, and the deepest level alone for the window", () => {
    expect(itemDetailPath(line, "m")).toEqual({ full: "Plomberie › Réseaux", leaf: "Réseaux" });
  });

  it("keeps a section the family does not say, and a unit the figure does not show", () => {
    expect(itemDetailPath({ ...line, family: "Chauffage / Réseaux" }, "u"))
      .toEqual({ full: "Chauffage › Réseaux › Plomberie - m", leaf: "Réseaux" });
  });

  it("says a level given twice once, whatever its case, and the last level of a section written with slashes", () => {
    expect(itemDetailPath({ family: "Plomberie", sectionPath: ["PLOMBERIE"], expectedUnit: null }, null)).toEqual({ full: "Plomberie", leaf: "PLOMBERIE" });
    expect(itemDetailPath({ family: "Lot fictif", sectionPath: ["Lecteur actuel / Attentes et protections"], expectedUnit: null }, null))
      .toEqual({ full: "Lot fictif › Lecteur actuel › Attentes et protections", leaf: "Attentes et protections" });
    expect(itemDetailPath({ family: null, sectionPath: [], expectedUnit: null }, null)).toEqual({ full: null, leaf: null });
  });
});

// « Surbrillance du poste », written with its review: a counted poste opened from the queue started toward every element of
// its page, then the opening's aim (its first observation) took the plan from it a render later.
describe("TakeoffItemDetail, the poste's elements highlighted", () => {
  const OBSERVATION = "e0000000-0000-4000-8000-000000000001";
  const VIEWER = "c0000000-0000-4000-8000-000000000020";
  const basinRdc = DETAIL_READINGS.find((entry) => entry.itemId === ITEMS.basin && entry.planKey === PLAN_RDC)!;
  const basinAnswer = basinRdc.answer!.answerId;
  const readings = DETAIL_READINGS.map((entry) => entry !== basinRdc ? entry : { ...entry, answer: { ...entry.answer!,
    observations: entry.answer!.observations.map((each, index) => index === 0 ? { ...each, observationId: OBSERVATION } : each) } });
  const proposal = (x: number, y: number) => ({ proposalId: `f1000000-0000-4000-8000-00000000000${Math.round(x * 10)}`, answerId: basinAnswer,
    jobId: JOB_RDC, observationId: OBSERVATION, generation: 1, sourceKey: "lecture", method: "symbol_vector", methodVersion: "1",
    state: "proposed", x, y, box: null, rawCentre: null, rawBox: null, rawFrame: null, sourceRef: null, subtype: null, diameterMm: null,
    diameterSource: null, confidence: null, publishedAt: "2026-11-22T09:00:00Z" });
  const mark = (index: number, x: number, y: number, fromObservation: boolean) => ({ markId: `d1000000-0000-4000-8000-00000000000${index}`,
    x, y, box: null, origin: fromObservation ? "machine" : "manual", positionRevision: 0, createdBy: fromObservation ? null : VIEWER,
    createdJobId: fromObservation ? JOB_RDC : null, createdAt: "2026-11-22T09:00:00Z", movedBy: null, movedAt: null, state: "proposed",
    priorState: null, reasonCode: null, reasonText: null, decidedBy: null, decidedAt: null, possibleDuplicates: [], others: [],
    proposals: fromObservation ? [proposal(x, y)] : [] });
  // Two elements of its first observation close together at the top left, a third far from them.
  const MARKS = [mark(1, 0.1, 0.1, true), mark(2, 0.14, 0.12, true), mark(3, 0.9, 0.85, false)];

  function stubMarks() {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(700);
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      const read = new URL(String(url), "https://app.test");
      if (!read.pathname.includes("count-marks")) return base(String(url), init);
      const answerId = read.searchParams.get("reponse") ?? "";
      const marks = answerId === basinAnswer && !read.searchParams.get("etats")?.includes("removed") ? MARKS : [];
      return new Response(JSON.stringify({ ok: true, data: { answerId, page: Number(read.searchParams.get("page")), revision: 1, geometry: null,
        total: marks.length, loaded: marks.length, nextAfter: null, marks, edit: { allowed: true, reason: null }, viewerId: VIEWER, names: {},
        summary: { revision: 1, unit: "u", counted: true, proposed: marks.length, toAttribute: 0, retained: 0, removed: 0, pending: 0, reread: 0,
          scopePages: 2, verifiedPages: 0, quantity: null, state: "to_check", pages: [] } } }), { status: 200 });
    }));
  }

  it("opens a counted poste from the queue on all its elements of the page, not on its first observation's", async () => {
    stubMarks();
    try {
      open(address({ itemId: ITEMS.notFound }), { readings });
      await settle();
      const basin = within(list()).getAllByRole("option").find((option) => option.textContent?.includes("Lavabo céramique")
        && !option.textContent.includes("gardien"))!;
      fireEvent.click(basin);
      for (let round = 0; round < 3; round += 1) await settle();
      expect(new URLSearchParams(window.location.search).get("poste")).toBe(ITEMS.basin);
      const drawing = await screen.findByTestId("surbrillance-poste");
      // Every element of the page in sight: the opening's aim at the first observation alone did not take the plan.
      expect(within(drawing as unknown as HTMLElement).getAllByTestId("surbrillance-poste-element")).toHaveLength(3);
      expect(screen.getByTestId("surbrillance-poste-annonce")).toHaveTextContent("3 éléments situés dans les pièces sur 3 comptés au total");
    } finally {
      vi.restoreAllMocks();
    }
  });

  // The owner's remark (2026-12-09): a click on a poste puts its elements forward, even after the highlight was turned
  // off on an earlier poste (the choice is kept on the device).
  it("puts a chosen poste's elements forward again after the highlight was turned off", async () => {
    stubMarks();
    try {
      open(address({ itemId: ITEMS.notFound }), { readings });
      await settle();
      for (const toggle of screen.getAllByRole("button", { name: /^Surbrillance du poste/ })) {
        if (toggle.getAttribute("aria-pressed") === "true") fireEvent.click(toggle);
      }
      expect(screen.getAllByRole("button", { name: /^Surbrillance du poste/ }).every((toggle) => toggle.getAttribute("aria-pressed") === "false")).toBe(true);
      const basin = within(list()).getAllByRole("option").find((option) => option.textContent?.includes("Lavabo céramique")
        && !option.textContent.includes("gardien"))!;
      fireEvent.click(basin);
      for (let round = 0; round < 3; round += 1) await settle();
      expect(screen.getAllByRole("button", { name: /^Surbrillance du poste/ }).some((toggle) => toggle.getAttribute("aria-pressed") === "true")).toBe(true);
      expect(within(await screen.findByTestId("surbrillance-poste") as unknown as HTMLElement).getAllByTestId("surbrillance-poste-element")).toHaveLength(3);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

// The owner's request (2026-12-08): every tool in every perimeter, each on its own conditions. The analysis perimeter
// had lost the room shortcut, « Mesurer ce poste », the quote's contribution, the earlier reading's note and the full
// evidence (a summary with « Détail complet du poste »). Ways it could mislead: a tool still cut for the analysis alone,
// a tool acting on a reading other than the one named (an earlier one), the BIM survey's affaire entry offered on a plan.
describe("TakeoffItemDetail, every tool in the analysis perimeter", () => {
  const REVIEW_TABLE = `${TABLE.replace("postePlan=", `postePlan=${PLAN_RDC}`)}&posteAnalyse=${JOB_RDC}`;
  async function analysisOf(jobId: string, options: Parameters<typeof fixtureItemDetailReader>[0] = {}): Promise<AnalysisReview> {
    const page = await fixtureItemDetailReader(options).reader.readQueue({ kind: "focus", itemId: ITEMS.basin });
    return { jobId, planKey: PLAN_RDC, planName: "Plan RDC", at: "2026-11-21T09:00:00.000Z", listSource: null, listRevision: null,
      method: null, versionId: null,
      initial: { ...page, evidence: {}, withdrawnCount: 0, notFoundCount: 0, firstNotFoundItemId: null, firstFoundItemId: ITEMS.basin } };
  }
  const inAnalysis = async (jobId = JOB_RDC, options: Parameters<typeof fixtureItemDetailReader>[0] = {}) =>
    ({ analysis: await analysisOf(jobId, options), tableQuery: REVIEW_TABLE });

  it("shows the full evidence under one title, with « Mesurer ce poste » and no « Détail complet du poste »", async () => {
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, await inAnalysis());
    await settle();
    expect(screen.getByRole("heading", { name: "Détail du poste" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Revue du métré" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Détail complet du poste" })).toBeNull();
    expect(details().getByRole("heading", { name: "État" })).toBeInTheDocument();
    expect(posteActions()).toContain("Mesurer ce poste");
  });

  it("offers no « Mesurer ce poste » on an earlier reading the analysis names, and says whose marks are shown", async () => {
    const fetch = vi.fn<(url: RequestInfo | URL) => Promise<Response>>(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    open(address({ planKey: PLAN_RDC, jobId: JOB_EARLIER, page: 2 }), {}, undefined, null, await inAnalysis(JOB_EARLIER));
    await settle();
    expect(posteActions()).not.toContain("Mesurer ce poste");
    // The detail's own words for an earlier reading, its way to the current one.
    expect(screen.getByTestId("reperes-lecture-ancienne")).toHaveTextContent("ceux de la lecture actuelle");
    expect(screen.getByRole("button", { name: "Ouvrir la lecture actuelle" })).toBeInTheDocument();
    expect(fetch.mock.calls.map((call) => String(call[0])).filter((url) => url.includes("count-marks"))).toEqual([]);
  });

  // Review of the branch (finding 2): an older reading is not current even while the poste's current reading of the plan
  // has no answer yet (queued). « Mesurer ce poste » and the hand tools would then act on the older reading's copy.
  it("offers no tool of the current reading on an older one, while the current reading has no answer yet", async () => {
    const items = DETAIL_ITEMS.map((item) => (item.id === ITEMS.basin ? { ...item, expectedUnit: "ml" } : item));
    const readings = DETAIL_READINGS.map((value) => (value.itemId === ITEMS.basin && value.planKey === PLAN_RDC
      ? { ...value, answer: null, unit: "queued" as const, reading: "in_flight" as const, decision: null, decisionRevision: 0 } : value));
    open(address({ planKey: PLAN_RDC, jobId: JOB_EARLIER, page: 2 }), { items, readings }, undefined, null,
      await inAnalysis(JOB_EARLIER, { items, readings }));
    await settle();
    await waitFor(() => expect(screen.getByRole("region", { name: /Plan du poste/ })).toBeInTheDocument());
    await settle();
    expect(posteActions()).not.toContain("Mesurer ce poste");
  });

  // Codex review of #1118: the measure's refresh asked for « the current reading » by naming none, and the analysis
  // perimeter reads « none » as the analysis's own. Once a measure had replaced that reading, the member was left on the
  // reading just replaced, read-only, without the result nor its decisions.
  describe("once a measure asked from the analysis ends", () => {
    const REQUEST = "51111111-1111-4111-8111-111111111111";
    const answered = { answerId: "52222222-2222-4222-8222-222222222222", jobId: JOB_R1, listRevisionId: REQUEST, planFileId: REQUEST,
      generation: null, outcome: "measured" as const, quantity: 3, unit: "u", pages: [1], unreadablePages: [], reasons: [],
      observations: [], comparisonOnly: false };
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    afterEach(() => { vi.useRealTimers(); addressCommitted = null; });
    /** The address the screen is on once the measure it follows (JOB_R1) has ended with `latest`. */
    async function addressAfter(latest: typeof answered | null, extra: Partial<ComponentProps<typeof TakeoffItemDetail>>) {
      let ended = false;
      const base = globalThis.fetch;
      vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => (String(input).includes("/items/remeasure?")
        ? Response.json({ ok: true, data: { jobId: JOB_R1, requestId: REQUEST, state: ended ? "succeeded" : "running", reason: null,
          previous: null, latest: ended ? latest : null } })
        : base(input, init))));
      const committed: ItemDetailAddress[] = [];
      addressCommitted = (shown) => { committed.push(shown); };
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      open(address({ planKey: PLAN_RDC, jobId: JOB_RDC, receipt: { requestId: REQUEST, jobId: JOB_R1 } }), {}, undefined, null, extra);
      for (let index = 0; index < 6; index += 1) await tick(0);
      expect(evidence().getByTestId("poste-mesure-resultat")).toHaveTextContent("Lecture en cours");
      ended = true;
      await tick(2500);
      for (let index = 0; index < 6; index += 1) await tick(0);
      return committed.at(-1)!;
    }

    it("names the reading that replaced the analysis's, which the perimeter would else show again", async () => {
      expect((await addressAfter(answered, await inAnalysis())).jobId).toBe(JOB_R1);
    });

    it("names none where nothing was replaced (a comparison): the analysis's reading stays the one shown", async () => {
      expect((await addressAfter({ ...answered, comparisonOnly: true }, await inAnalysis())).jobId).toBeNull();
    });

    it("names none outside an analysis, where no reading named is the current one", async () => {
      expect((await addressAfter(answered, {})).jobId).toBeNull();
    });
  });

  it("opens « Apport au devis » where the plan was sent, as the other perimeters do", async () => {
    const readings = DETAIL_READINGS.map((value) => (value.itemId === ITEMS.basin && value.planKey === PLAN_RDC ? { ...value, sent: true } : value));
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), { readings }, undefined, null, await inAnalysis(JOB_RDC, { readings }));
    await settle();
    const apport = await waitFor(() => rail("Fenêtres").getByRole("button", { name: "Apport au devis" }));
    expect(apport).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("tabpanel", { name: "Apport au devis" })).toBeVisible();
  });

  it("offers the workshop's room tool on the analysis's current reading", async () => {
    const answer = basinLine.readings[0]!.answer!.answerId;
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      if (!String(input).includes("/vector-pages")) return base(input, init);
      return Response.json({ ok: true, data: { pages: [{ plan_file_id: COPY_RDC, source_page: 2,
        surface_sheet: { retained: true, can_edit: true, scale_usable: true } }] } });
    }));
    const views = planViews();
    const key = `${JOB_RDC}:${PLAN_RDC}`;
    views[key] = { ...views[key]!, reading: { ...views[key]!.reading!, answer: { answerId: answer, scopePages: [2, 7] } } };
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), { views }, undefined, null, await inAnalysis());
    await settle();
    const link = await waitFor(() => {
      const found = actionLink("Mesurer une pièce dans l'atelier");
      expect(found).not.toBeNull();
      return found!;
    });
    const href = new URL(link.getAttribute("href")!, "https://mergeone.test");
    expect(readAtelierRoomAsk(href.searchParams)).toBe(`${ITEMS.basin}:${answer}:2`);
    // The workshop's way back finds the poste in the table, never in an analysis it does not read.
    expect(href.searchParams.has("posteAnalyse")).toBe(false);
  });

  it("keeps the BIM survey's whole-affaire entry to the whole affaire, the analysis's list being a plan's", async () => {
    const extra = await inAnalysis();
    open(address({ planKey: PLAN_RDC, jobId: JOB_RDC }), {}, undefined, null, extra);
    await settle();
    expect(evidence().queryByRole("button", { name: /relevé BIM/ })).toBeNull();
  });
});
