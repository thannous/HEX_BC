import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// « Retenir cette longueur » in the poste's window (vector-length-offer.ts, VectorLengthRetain.tsx), through the screen's own
// entry, as the hand measures' « Retenir ». Ways it could mislead, written with the feature:
// - a length retained without the member's confirmation, or sent before it;
// - a length offered in one tap where the plan gives two lengths, or one another poste shares;
// - a length offered without its run shown on the plan, or to a member who only reads;
// - a one-tap length competing with the member's own hand tracés.
// The table's client is replaced by its fixtures; pdfjs by a document of nine pages. Fictional values.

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
import type { ItemAnswerView, ItemReadingInput, ItemTablePoste } from "@/lib/takeoff/item-table";
import type { ItemTableAddress } from "@/lib/takeoff/item-table-query";
import { planTraceValue, sumPlanTraceValues } from "@/lib/takeoff/plan-traces/values";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import {
  COPY_RDC, DETAIL_ITEMS, DETAIL_PLANS, DETAIL_PROJECT, DETAIL_READINGS, ITEMS, JOB_RDC, PLAN_RDC, fixtureMeasureReview, planViews,
} from "@/lib/takeoff/item-detail.test-fixtures";
import { fixtureAnswer, fixtureItemTable } from "@/lib/takeoff/item-table.test-fixtures";

const SHEET = { width: 1190.55, height: 841.89 };
const RUN_ITEM = "e1111111-1111-4111-8111-111111111111";
const OTHER_RUN_ITEM = "e2222222-2222-4222-8222-222222222222";
const LABEL = "EF · EF-Nord Cuivre DN 22";
const EVIDENCE = "Lecture vectorielle : 2 tronçons d’axe, échelle 1/50.";
const ORIGIN = "Longueur du tracé vectoriel de ce plan, surlignée sur le plan.";

/** One vector length of the plan's reading, on page 3, as the answer lists it. */
const run = (id: string, quantity: number, vectorItemId = RUN_ITEM, page = 3): ItemAnswerView["observations"][number] => ({
  observationId: id, role: "candidate", quantity, unit: "ml", page, evidence: EVIDENCE, confidence: 0.7, method: "vector_reading",
  takeoffItemId: null, vectorItemId, row: null,
});
/** The answer of the length poste on the ground floor's plan: the vector reading alone, never a measure. */
const vectorAnswer = (observations: ItemAnswerView["observations"], candidate: number | null, sharedText: string | null = null) =>
  fixtureAnswer("uncertain", null, { jobId: JOB_RDC, searchedPages: [1, 3, 4], observations,
    candidate: candidate === null ? null : { quantity: candidate, unit: "ml" },
    uncertainty: { partial: false, reasons: [{ code: "VECTOR_ONLY", by: "worker", text: sharedText, page: null }] } });

type Scenario = { readings: ItemReadingInput[]; canReview: boolean; items: ItemTablePoste[] };
let scenario: Scenario;
const tableOf = (request: Partial<ItemTableAddress> = {}) => fixtureItemTable({ items: scenario.items, readings: scenario.readings,
  plans: DETAIL_PLANS, canReview: scenario.canReview, limit: 50, scope: request.scope, filter: request.filter, offset: request.offset,
  focusItemId: request.focusItemId ?? null });
const withAnswer = (answer: ItemAnswerView) => DETAIL_READINGS.map((reading) => reading.itemId === ITEMS.notFound && reading.planKey === PLAN_RDC
  ? { ...reading, answer } : reading);

const verifiedScale = { status: "verified" as const, reason: null, denominator: 50,
  cartouche: { denominator: 50, text: "Échelle 1/50", labelled: true }, format: { cartouche: "A3", page_mm: [420, 297] as [number, number],
    matches: true }, cotes: [], calibration: null };
/** The poste's hand tracés on page 1 of the plan: none, or one of 200 points of paper (3,53 m at 1/50). */
function handTraces(laid: boolean) {
  const points = [{ x: 100 / SHEET.width, y: 0.5 }, { x: 300 / SHEET.width, y: 0.5 }];
  const value = planTraceValue({ kind: "length", points }, { scale: verifiedScale, hand: null, size: SHEET })!;
  return {
    planLogicalId: PLAN_RDC, planContentSha256: "c".repeat(64), itemId: ITEMS.notFound,
    pages: [{ page: 1, revision: 1, planFileId: COPY_RDC, planGeneration: "1",
      geometry: { version: 1, view_box: [0, 0, SHEET.width, SHEET.height], rotation: 0, user_unit: 1, width: SHEET.width, height: SHEET.height },
      size: SHEET, scale: verifiedScale, handScale: null,
      traces: laid ? [{ id: "e0000000-0000-4000-8000-000000000001", itemId: ITEMS.notFound, kind: "length", origin: "hand", points,
        createdBy: JOB_RDC, createdAt: "2026-12-08T09:00:00Z", value }] : [] }],
    totals: laid ? [{ itemId: ITEMS.notFound, length: sumPlanTraceValues([value]), surface: null }] : [],
    sentItemIds: [], edit: { allowed: true, reason: null }, viewerId: JOB_RDC, names: {},
    postes: {},
  };
}

/**
 * The reading's vector pages: page 3 at 1/50, the run of the poste (two segments of centreline, its line as it now is:
 * included, 12,40 ml, no doubt, unless a test says otherwise) and another one.
 */
const metres = (points: number) => points * 0.0254 / 72 * 50;
type RunLine = { is_excluded?: boolean; pipe_trace_excluded?: true; current_quantity?: { quantity: number; unit: string };
  confidence_doubts?: string[] };
const VECTOR_PAGE = "a7000000-0000-4000-8000-000000000003";
const vectorPagesWith = (line: RunLine) => ({ pages: [{ id: VECTOR_PAGE, plan_file_id: COPY_RDC, source_page: 3,
  reading: { size_pt: [SHEET.width, SHEET.height], scale: { status: "verified", denominator: 50, reason: null } },
  items: [
    { takeoff_item_id: RUN_ITEM, dxf_label: LABEL, geometry: { segments_m: [[metres(100), metres(400), metres(500), metres(400)],
      [metres(500), metres(400), metres(500), metres(600)]], polygon_m: null }, ...line },
    { takeoff_item_id: OTHER_RUN_ITEM, dxf_label: "EF · EF-Sud Cuivre DN 22", is_excluded: false, confidence_doubts: [],
      current_quantity: { quantity: 3.1, unit: "ml" }, geometry: { segments_m: [[metres(700), metres(100), metres(900), metres(100)]],
        polygon_m: null } },
  ] }] });
const INCLUDED: RunLine = { is_excluded: false, current_quantity: { quantity: 12.4, unit: "ml" }, confidence_doubts: [] };
let vectorPages = vectorPagesWith(INCLUDED);
/** The pens the plan page keeps (« Couleur du réseau »), as its correspondences route lists them. */
let keptPens: unknown[] = [];

let fetched: string[] = [];
let laid = false;
/** While set, the vector pages answer only once it resolves (a slow read). */
let held: Promise<void> | null = null;
beforeEach(() => {
  vectorPages = vectorPagesWith(INCLUDED);
  keptPens = [];
  // A length poste (« ml »), as written in its list.
  scenario = { readings: withAnswer(vectorAnswer([run("v-1", 12.4)], 12.4)), canReview: true,
    items: DETAIL_ITEMS.map((item) => (item.id === ITEMS.notFound ? { ...item, label: "Tube cuivre EF-Nord DN 22", expectedUnit: "ml" } : item)) };
  fetched = [];
  laid = false;
  held = null;
  client.fetchItemTable.mockImplementation(async (_project: string, request: ItemTableAddress) => tableOf(request));
  client.fetchItemLine.mockImplementation(async (projectId: string, itemId: string) => {
    const read = tableOf();
    const line = read.page.lines.find((entry) => entry.itemId === itemId);
    if (!line) throw new TakeoffApiError("Ce poste n’est pas dans la liste de l’affaire.", 404, null, "NOT_FOUND");
    return { projectId, canReview: read.canReview, line, plans: read.plans, names: read.names };
  });
  client.fetchItemHistory.mockImplementation(async (projectId: string, itemId: string) => ({ projectId, itemId, events: [], offset: 0,
    limit: 20, hasMore: false, names: {} }));
  const line = () => tableOf().page.lines.find(({ itemId }) => itemId === ITEMS.notFound)!;
  client.fetchFrozenItemSelection.mockImplementation(async () => ({ items: [{ itemId: ITEMS.notFound, target: line().targets,
    entryPlans: entryPlans(line()), eligible: ["enter_quantity"], wholeEntry: null }] }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "https://app.test");
    fetched.push(url.pathname);
    if (url.pathname.endsWith("/correspondences")) return Response.json({ ok: true, data: { correspondences: keptPens } });
    if (url.pathname.endsWith("/vector-pages")) {
      const answered = Response.json({ ok: true, data: vectorPages });
      return held ? held.then(() => answered) : answered;
    }
    if (url.pathname.includes("/takeoff/plan-traces")) return Response.json({ ok: true, data: handTraces(laid) });
    if (url.pathname.includes("/items/measures/")) return Response.json({ ok: true,
      data: fixtureMeasureReview(url.pathname.split("/").at(-1)!, scenario.readings) });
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

// Each test reads as another member (the vector pages are kept per member and job for the visit).
let member = 0;
function open() {
  const href = takeoffItemDetailHref({ projectId: DETAIL_PROJECT, itemId: ITEMS.notFound, planKey: PLAN_RDC, jobId: JOB_RDC,
    from: `postePlan=${PLAN_RDC}&tab=jobs` });
  const url = new URL(href, "https://app.test");
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  member += 1;
  return render(<TakeoffItemDetailScreen projectId={DETAIL_PROJECT} viewerKey={`tenant:member-${member}`} />, { wrapper: FreshCache });
}

async function settle() {
  for (let index = 0; index < 8; index += 1) await act(async () => { await Promise.resolve(); });
}

const evidence = () => within(screen.getByRole("complementary", { name: "Preuve et décisions du poste" }));
/** « Détails du poste » (ⓘ in the « Poste sélectionné » window's heading), opened on `tab`. */
function details(tab: "Résumé" | "Preuve" | "Historique" = "Résumé") {
  if (!screen.queryByRole("dialog", { name: "Détails du poste" })) fireEvent.click(screen.getByRole("button", { name: "Détails du poste" }));
  const bubble = screen.getByRole("dialog", { name: "Détails du poste" });
  fireEvent.click(within(bubble).getByRole("tab", { name: tab }));
  return within(bubble);
}
const foot = () => within(evidence().getByRole("group", { name: "Décider du poste" }));
const dialog = () => within(screen.getByRole("dialog"));
const runOnPlan = () => screen.queryByRole("img", { name: "Longueur proposée, surlignée sur le plan" });

describe("TakeoffItemDetailScreen, « Retenir cette longueur »", () => {
  it("offers the plan's one length with its label, shows its run on the plan, and opens the entry prefilled without sending", async () => {
    open();
    await settle();
    const retain = await foot().findByRole("button", { name: "Retenir cette longueur" });
    expect(retain).toHaveAccessibleDescription(`Longueur lue sur le plan : 12,40 ml · ${LABEL} · page 3. Seule longueur du plan pour ce poste, surlignée sur le plan.`);
    fireEvent.click(retain);
    // The plan turns to the run's page, where its centreline is drawn, before anything is confirmed.
    await waitFor(() => expect(screen.getByRole("img", { name: "Plan RDC, page 3" })).toBeInTheDocument());
    await waitFor(() => expect(runOnPlan()).toBeInTheDocument());
    expect(dialog().getByLabelText("Quantité")).toHaveValue("12,40");
    expect(dialog().getByLabelText("Unité")).toHaveValue("ml");
    expect(dialog().getByText(ORIGIN)).toBeInTheDocument();
    fireEvent.click(dialog().getByRole("button", { name: "Continuer" }));
    await waitFor(() => expect(dialog().getByLabelText("Portée de la saisie")).toHaveValue(PLAN_RDC));
    expect(dialog().getByLabelText("Source de la quantité")).toHaveValue("documented_calculation");
    expect(dialog().getByLabelText("Note (facultative)"))
      .toHaveValue(`Longueur du tracé vectoriel retenue sur le plan : ${LABEL}, page 3. ${EVIDENCE}`);
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  it("shows the run on the plan from « Voir sur le plan », opening nothing", async () => {
    open();
    await settle();
    fireEvent.click(await foot().findByRole("button", { name: "Voir sur le plan" }));
    await waitFor(() => expect(runOnPlan()).toBeInTheDocument());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("offers nothing in one tap where the plan gives two lengths for the poste, and lists both as before", async () => {
    scenario.readings = withAnswer(vectorAnswer([run("v-1", 12.4), run("v-2", 3.1, OTHER_RUN_ITEM)], 15.5));
    open();
    await settle();
    expect(details("Preuve").getByRole("heading", { name: "Observations (2)" })).toBeInTheDocument();
    expect(evidence().queryByRole("button", { name: "Retenir cette longueur" })).not.toBeInTheDocument();
    expect(runOnPlan()).not.toBeInTheDocument();
    // The vector pages are read only to see whether the page keeps a pen; it keeps none, so the tool stays hidden.
    expect(screen.queryByTestId("couleur-reseau")).not.toBeInTheDocument();
  });

  it("offers « Couleur du réseau » instead where the vector reading measured no length for the poste", async () => {
    scenario.readings = withAnswer(vectorAnswer([], null));
    open();
    await settle();
    const panel = within(await screen.findByTestId("couleur-reseau"));
    expect(panel.getByRole("heading", { name: "Couleur du réseau" })).toBeInTheDocument();
    expect(panel.getByLabelText("Réseau")).toHaveValue("EF");
    expect(panel.getByRole("button", { name: "Toucher une couleur" })).toBeEnabled();
    expect(evidence().queryByRole("button", { name: "Retenir cette longueur" })).not.toBeInTheDocument();
  });

  it("offers nothing in one tap for one group on two pages", async () => {
    scenario.readings = withAnswer(vectorAnswer([run("v-1", 12.4), run("v-2", 4, RUN_ITEM, 4)], 16.4));
    open();
    await settle();
    expect(evidence().queryByRole("button", { name: "Retenir cette longueur" })).not.toBeInTheDocument();
  });

  it("offers nothing in one tap for a length another poste of the plan shares", async () => {
    scenario.readings = withAnswer(vectorAnswer([run("v-1", 12.4)], null, "Tracé vectoriel commun à plusieurs postes."));
    open();
    await settle();
    expect(evidence().queryByRole("button", { name: "Retenir cette longueur" })).not.toBeInTheDocument();
  });

  it("offers nothing to a member who only reads", async () => {
    scenario.canReview = false;
    open();
    await settle();
    expect(evidence().queryByRole("button", { name: "Retenir cette longueur" })).not.toBeInTheDocument();
    expect(runOnPlan()).not.toBeInTheDocument();
  });

  it("offers nothing in one tap where the run cannot be placed on its page", async () => {
    scenario.readings = withAnswer(vectorAnswer([run("v-1", 12.4, "e3333333-3333-4333-8333-333333333333")], 12.4));
    open();
    await settle();
    await waitFor(() => expect(fetched.filter((path) => path.endsWith("/vector-pages"))).toHaveLength(1));
    await settle();
    expect(evidence().queryByRole("button", { name: "Retenir cette longueur" })).not.toBeInTheDocument();
  });

  it.each([
    ["excluded since", { ...INCLUDED, is_excluded: true, current_quantity: undefined }],
    ["set apart from the pipe tracés", { ...INCLUDED, pipe_trace_excluded: true as const }],
    ["corrected by a review", { ...INCLUDED, current_quantity: { quantity: 9.8, unit: "ml" } }],
  ])("offers nothing for a run whose line was %s", async (_case, line) => {
    vectorPages = vectorPagesWith(line);
    open();
    await settle();
    await waitFor(() => expect(fetched.filter((path) => path.endsWith("/vector-pages"))).toHaveLength(1));
    await settle();
    expect(evidence().queryByRole("button", { name: "Retenir cette longueur" })).not.toBeInTheDocument();
    expect(evidence().queryByText(/Longueur lue sur le plan/)).not.toBeInTheDocument();
    expect(runOnPlan()).not.toBeInTheDocument();
  });

  it.each([
    ["excluded", { ...INCLUDED, is_excluded: true, current_quantity: undefined }],
    ["corrected", { ...INCLUDED, current_quantity: { quantity: 9.8, unit: "ml" } }],
  ])("reads the line again at the tap, and prefills nothing once it was %s in the review meanwhile (PR review 4)", async (_case, line) => {
    open();
    await settle();
    // « Voir sur le plan » keeps the pages for the visit (the plan's aim reads them too).
    fireEvent.click(await foot().findByRole("button", { name: "Voir sur le plan" }));
    await settle();
    vectorPages = vectorPagesWith(line);
    const reads = fetched.filter((path) => path.endsWith("/vector-pages")).length;
    fireEvent.click(foot().getByRole("button", { name: "Retenir cette longueur" }));
    await waitFor(() => expect(fetched.filter((path) => path.endsWith("/vector-pages")).length).toBeGreaterThan(reads));
    await settle();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(evidence().queryByRole("button", { name: "Retenir cette longueur" })).not.toBeInTheDocument();
    expect(runOnPlan()).not.toBeInTheDocument();
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  it("opens nothing for another poste when the member turns to it before the tap's read answers (PR review 6)", async () => {
    // A second length poste of the plan, with its own vector length: the entry must never open for it with 12,40 ml.
    scenario.items = scenario.items.map((item) => (item.id === ITEMS.basin ? { ...item, label: "Tube cuivre EF-Sud DN 22", expectedUnit: "ml" } : item));
    scenario.readings = scenario.readings.map((reading) => reading.itemId === ITEMS.basin && reading.planKey === PLAN_RDC
      ? { ...reading, decision: null, decisionRevision: 0, answer: vectorAnswer([run("v-2", 3.1, OTHER_RUN_ITEM)], 3.1) } : reading);
    open();
    await settle();
    const retain = await foot().findByRole("button", { name: "Retenir cette longueur" });
    let answer = () => undefined as void;
    held = new Promise<void>((resolve) => { answer = resolve; });
    fireEvent.click(retain);
    await settle();
    const list = () => {
      const closed = screen.queryByRole("button", { name: "Liste des postes", expanded: false });
      if (closed) fireEvent.click(closed);
      return screen.getByRole("listbox", { name: "Liste des postes" });
    };
    fireEvent.click(within(list()).getAllByRole("option").find((option) => option.textContent?.startsWith("Tube cuivre EF-Sud"))!);
    await settle();
    expect(evidence().getByRole("heading", { name: "Tube cuivre EF-Sud DN 22" })).toBeInTheDocument();
    await act(async () => { answer(); await held; });
    await settle();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(client.sendItemReviewCommand).not.toHaveBeenCalled();
  });

  it("keeps « Couleur du réseau » where a later reading measured the poste with a pen the plan page keeps, to withdraw it", async () => {
    // The member's pen classes the line: it stays excluded until reviewed (CLASS_FROM_MEMBER), so no one-tap offer.
    vectorPages = vectorPagesWith({ is_excluded: true, current_quantity: { quantity: 12.4, unit: "ml" }, confidence_doubts: ["CLASS_FROM_MEMBER"] });
    keptPens = [{ id: "a7000000-0000-4000-8000-000000000009", group_id: "c:#0000ff|w:0.7|d:", network: "EF",
      created_at: "2026-12-10T08:00:00Z", mine: false }];
    open();
    await settle();
    const panel = within(await screen.findByTestId("couleur-reseau"));
    expect(await panel.findByText(/saisi par un membre le 10\/12\/2026/)).toBeInTheDocument();
    expect(panel.getByRole("button", { name: "Retirer" })).toBeInTheDocument();
    expect(evidence().queryByRole("button", { name: "Retenir cette longueur" })).not.toBeInTheDocument();
  });

  it("shows the doubts of the run's line in place of « Retenir », the run still shown on the plan", async () => {
    vectorPages = vectorPagesWith({ ...INCLUDED, confidence_doubts: ["SCALE_NOT_CHECKED", "DN_INHERITED_AT_BRANCH"] });
    open();
    await settle();
    const doubts = await evidence().findByRole("note", { name: "À vérifier avant de retenir cette longueur" });
    expect(within(doubts).getByText("Échelle non contrôlée par une cote.")).toBeVisible();
    expect(within(doubts).getByText(/Des dérivations sans libellé reprennent le diamètre/)).toBeVisible();
    expect(foot().queryByRole("button", { name: "Retenir cette longueur" })).not.toBeInTheDocument();
    fireEvent.click(foot().getByRole("button", { name: "Voir sur le plan" }));
    await waitFor(() => expect(runOnPlan()).toBeInTheDocument());
  });

  it("shows a length below the tenant's confidence threshold with that doubt, never in one tap", async () => {
    scenario.readings = withAnswer(vectorAnswer([{ ...run("v-1", 12.4), lowConfidence: true }], 12.4));
    open();
    await settle();
    const doubts = await evidence().findByRole("note", { name: "À vérifier avant de retenir cette longueur" });
    expect(within(doubts).getByText("Confiance de la lecture sous le seuil de l’entreprise.")).toBeVisible();
    expect(foot().queryByRole("button", { name: "Retenir cette longueur" })).not.toBeInTheDocument();
  });

  it("gives way to the member's own hand tracés on this plan, which « Retenir » then retains", async () => {
    laid = true;
    open();
    await settle();
    expect(await foot().findByRole("button", { name: "Retenir 3,53 ml" })).toBeVisible();
    expect(foot().queryByRole("button", { name: "Retenir cette longueur" })).not.toBeInTheDocument();
    expect(runOnPlan()).not.toBeInTheDocument();
  });
});
