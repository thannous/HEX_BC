import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { basinLine, DETAIL_PROJECT, JOB_RDC, MEMBER, PLAN_RDC, planViews, SET } from "@/lib/takeoff/item-detail.test-fixtures";
import { itemDetailHref, readItemDetailAddress } from "@/lib/takeoff/item-detail-address";
import { ANALYSIS_PROGRESS_WAKE_EVENT } from "@/lib/affaires/analysis-progress-wake";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { fetchItemMeasureReadings, previewItemRemeasure, sendItemRemeasure } from "@/lib/takeoff/item-table-client";
import type { ItemRemeasureResult } from "@/lib/takeoff/item-table-contracts";
import { MeasureItemOnPlan } from "./MeasureItemOnPlan";
import { fixtureTakeoffPaymentOptions, FIXTURE_KEY_CONNECTION, NO_PAYMENT_OPTIONS } from "@/lib/takeoff/payment-settings.test-fixtures";

const readPayment = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ readTakeoffPaymentOptionsAction: readPayment }));
beforeEach(() => { readPayment.mockResolvedValue(NO_PAYMENT_OPTIONS); });

vi.mock("@/lib/takeoff/item-table-client", () => ({
  fetchItemMeasureReadings: vi.fn(), previewItemRemeasure: vi.fn(), sendItemRemeasure: vi.fn(),
}));
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); vi.resetAllMocks(); });

const openComparison = vi.fn();
function MeasureFromAddress() {
  const [query, setQuery] = useState(window.location.search);
  const read = readItemDetailAddress(new URLSearchParams(query));
  if (read.kind !== "detail") throw new Error("Expected an item detail address");
  const follow = (receipt: { requestId: string; jobId: string }) => {
    const href = itemDetailHref(DETAIL_PROJECT, { ...read.address, receipt }, query);
    window.history.replaceState(null, "", href);
    setQuery(window.location.search);
  };
  return <MeasureItemOnPlan projectId={DETAIL_PROJECT} line={basinLine} plan={planViews()[JOB_RDC + ":" + PLAN_RDC].plan}
    onOpenComparison={openComparison} receipt={read.address.receipt} onFollow={follow} page={1} listRevisionId={SET}
    onRefused={neverRefused} onRefresh={vi.fn()} onOpenCurrent={vi.fn()} />;
}
const neverRefused = () => false;
function openMeasure(search = "") {
  window.history.replaceState(null, "", `?poste=${basinLine.itemId}&plan=${PLAN_RDC}${search}`);
  return render(<MeasureFromAddress />);
}

it("uses the selected key and its frozen preview without also submitting a forfait setting", async () => {
  readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions());
  vi.mocked(fetchItemMeasureReadings).mockResolvedValue(null);
  vi.mocked(previewItemRemeasure).mockResolvedValue({
    plans: [{ key: PLAN_RDC, name: "RDC" }], items: [{ itemId: basinLine.itemId, label: basinLine.label }],
    payer: { memberId: MEMBER, name: "Léa" }, running: false, skipped: [], previewDigest: "a".repeat(64),
    subscription: { state: "ready", model: "gpt-6.2-sol", reasoningEffort: "high" },
    payment: { source: "personal_api_key", maxCostCents: 2500 },
    detail: { hostProof: "f".repeat(64), revision: "B", pages: [1, 2], pageCount: 2, previousPages: [1, 2], effect: "replace" },
    reading: { state: "ready", calls: 2, budgetTokens: 2000, summary: "Deux appels maximum." },
  });
  vi.mocked(sendItemRemeasure).mockResolvedValue({ outcome: "admitted", requestId: SET });
  openMeasure();
  fireEvent.click(screen.getByRole("button", { name: "Mesurer ce poste" }));
  expect(await screen.findByLabelText("Source IA")).toHaveValue("personal_api_key");
  expect(screen.getByText(/Plafond pour cette demande.*25.*US/)).toBeVisible();
  // With the key the request's bound is its dollar ceiling: no token budget is announced.
  expect(await screen.findByText("Deux appels maximum. Plafond de cette demande · 25,00 $ US.")).toBeVisible();
  expect(screen.queryByText(/jetons|Budget réservé/)).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Modèle"), { target: { value: "gpt-6.2-sol" } });
  fireEvent.change(screen.getByLabelText("Effort de raisonnement"), { target: { value: "high" } });
  const button = screen.getByRole("button", { name: "Mesurer avec ma clé API" });
  await waitFor(() => expect(button).toBeEnabled());
  const wakes = vi.fn();
  window.addEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, wakes);
  fireEvent.click(button);
  expect(sendItemRemeasure).toHaveBeenCalledWith(DETAIL_PROJECT, expect.objectContaining({ setting: null,
    payment_choice: { source: "personal_api_key", model: "gpt-6.2-sol", effort: "high", expectedConnectionId: FIXTURE_KEY_CONNECTION, expectedMaxCostCents: 2500 },
    host_proof: "f".repeat(64), preview_digest: "a".repeat(64) }));
  // The new request reads the plans: the affaire's takeoff check follows it at once.
  await waitFor(() => expect(wakes).toHaveBeenCalledTimes(1));
  window.removeEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, wakes);
});

it("keeps one immutable confirmation across a double click and a lost admission response", async () => {
  vi.mocked(fetchItemMeasureReadings).mockResolvedValue(null);
  vi.mocked(previewItemRemeasure).mockResolvedValue({
    plans: [{ key: PLAN_RDC, name: "RDC" }], items: [{ itemId: basinLine.itemId, label: basinLine.label }],
    payer: { memberId: MEMBER, name: "Léa" }, running: false, skipped: [], previewDigest: "a".repeat(64),
    subscription: { state: "ready", model: "usual", reasoningEffort: "low" },
    models: [{ id: "usual", name: "Usuel", reasoningEfforts: ["low"] }, { id: "other", name: "Autre", reasoningEfforts: ["high"] }],
    detail: { hostProof: "f".repeat(64), revision: "B", pages: [1, 2], pageCount: 2, previousPages: [1, 2], effect: "replace" },
    reading: { state: "ready", calls: 2, budgetTokens: 2000, summary: "Deux appels maximum." },
  });
  const response = Promise.withResolvers<ItemRemeasureResult>();
  vi.mocked(sendItemRemeasure).mockReturnValueOnce(response.promise).mockResolvedValueOnce({
    outcome: "replayed", requestId: SET, receipt: { intentKey: SET, jobId: JOB_RDC, state: "queued" },
  });
  openMeasure();
  fireEvent.click(screen.getByRole("button", { name: "Mesurer ce poste" }));
  const model = await screen.findByLabelText("Modèle");
  expect((model as HTMLSelectElement).value).toBe("usual");
  expect((screen.getByLabelText("Niveau de raisonnement") as HTMLSelectElement).value).toBe("low");
  fireEvent.change(model, { target: { value: "other" } });
  fireEvent.change(screen.getByLabelText("Niveau de raisonnement"), { target: { value: "high" } });
  expect(sendItemRemeasure).not.toHaveBeenCalled();
  const confirm = screen.getByRole("button", { name: "Mesurer avec mon forfait" });
  act(() => { fireEvent.click(confirm); fireEvent.click(confirm); });
  expect(sendItemRemeasure).toHaveBeenCalledTimes(1);
  await act(async () => response.reject(new TakeoffApiError("Connexion interrompue", 0, null, null)));
  expect((model as HTMLSelectElement).disabled).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "Retrouver le reçu" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const [first, replay] = vi.mocked(sendItemRemeasure).mock.calls;
  expect(first).toEqual(replay);
  expect(first[1]).toMatchObject({ item_ids: [basinLine.itemId], plan_keys: [PLAN_RDC], setting: { model: "other", reasoning_effort: "high" } });
  expect(screen.getByRole("status").textContent).toContain(SET);
});

it("follows its own receipt across a reload when a second tab admits another measure of the same item", async () => {
  vi.mocked(fetchItemMeasureReadings).mockResolvedValue(null);
  vi.mocked(previewItemRemeasure).mockResolvedValue({
    plans: [{ key: PLAN_RDC, name: "RDC" }], items: [{ itemId: basinLine.itemId, label: basinLine.label }],
    payer: { memberId: MEMBER, name: "Léa" }, running: false, skipped: [], previewDigest: "a".repeat(64),
    subscription: { state: "ready", model: "usual", reasoningEffort: "low" },
    models: [{ id: "usual", name: "Usuel", reasoningEfforts: ["low"] }, { id: "other", name: "Autre", reasoningEfforts: ["high"] }],
    detail: { hostProof: "f".repeat(64), revision: "B", pages: [1, 2], pageCount: 2, previousPages: [1, 2], effect: "replace" },
    reading: { state: "ready", calls: 2, budgetTokens: 2000, summary: "Deux appels maximum." },
  });

  const firstRequest = SET;
  const responseA = {requestId:firstRequest, jobId:JOB_RDC, state:"succeeded", reason:null, previous:null, latest:null} as const;
  let firstCompleted = false;
  const responseB = {...responseA, requestId:MEMBER, jobId:PLAN_RDC, state:"queued"} as const;
  vi.mocked(fetchItemMeasureReadings).mockResolvedValueOnce(null).mockImplementation(async (_project, _item, _plan, receipt) =>
    receipt?.jobId === JOB_RDC && receipt.requestId === firstRequest ? (firstCompleted ? responseA : { ...responseA, state: "running" }) : responseB);
  vi.mocked(sendItemRemeasure).mockResolvedValueOnce({outcome:"admitted", requestId:firstRequest,
    receipt:{intentKey:firstRequest,jobId:JOB_RDC,state:"queued"}});
  const firstTab = openMeasure();
  fireEvent.click(screen.getByRole("button", {name:"Mesurer ce poste"}));
  await screen.findByLabelText("Modèle");
  fireEvent.click(screen.getByRole("button", {name:"Mesurer avec mon forfait"}));
  const result = await screen.findByTestId("poste-mesure-resultat");
  expect(result.textContent).toContain(firstRequest);
  expect(result.textContent).toContain("Lecture en cours");

  firstCompleted = true;
  firstTab.unmount();
  render(<MeasureFromAddress />);
  const reopened = await screen.findByTestId("poste-mesure-resultat");
  expect(reopened.textContent).toContain(firstRequest);
  expect(reopened.textContent).toContain("Lecture terminée");
});

it("shows no result for an explicitly named foreign receipt even when the member has a recent measure", async () => {
  const own = { requestId: SET, jobId: JOB_RDC, state: "succeeded", reason: null, previous: null, latest: null } as const;
  vi.mocked(fetchItemMeasureReadings).mockImplementation(async (_project, _item, _plan, receipt) => receipt ? null : own);
  openMeasure(`&demandeMesure=${MEMBER}&analyseMesure=${PLAN_RDC}`);
  await waitFor(() => expect(fetchItemMeasureReadings).toHaveBeenCalledWith(DETAIL_PROJECT, basinLine.itemId, PLAN_RDC,
    { requestId: MEMBER, jobId: PLAN_RDC }));
  expect(screen.queryByTestId("poste-mesure-resultat")).toBeNull();
});

it("keeps the member’s marks on the current reading and opens the new proposals on their own comparison", async () => {
  const answer = { answerId: MEMBER, jobId: JOB_RDC, listRevisionId: SET, planFileId: SET, generation: null,
    outcome: "uncertain" as const, quantity: null, unit: "u", pages: [1, 2], unreadablePages: [], reasons: [], observations: [], comparisonOnly: false };
  vi.mocked(fetchItemMeasureReadings).mockResolvedValue({ jobId: PLAN_RDC, requestId: SET, state: "succeeded",
    reason: null, previous: answer, latest: { ...answer, jobId: PLAN_RDC, answerId: SET, comparisonOnly: true,
      coverage: [{ page: 1, vector_state: "no_layer", limited: false, tiles: ["read", "failed", "not_read", "not_read"] }] } });
  openMeasure();
  const result = await screen.findByTestId("poste-mesure-resultat");
  expect(result.textContent).toContain("Vos corrections restent sur la lecture actuelle");
  expect(result.textContent).toContain("Tuile 2 en échec");
  fireEvent.click(screen.getByRole("button", { name: "Voir les propositions de la comparaison" }));
  expect(openComparison).toHaveBeenCalledWith(PLAN_RDC, 1);
  expect(screen.getAllByRole("button", { name: "Mesurer tout le plan" })).toHaveLength(1);
});

it("warns before paying for proposals that cannot be adopted and offers the whole plan", async () => {
  vi.mocked(fetchItemMeasureReadings).mockResolvedValue(null);
  vi.mocked(previewItemRemeasure).mockImplementation(async (_project, _scope, _items, _seen, detail) => ({
    plans: [{ key: PLAN_RDC, name: "RDC" }], items: [{ itemId: basinLine.itemId, label: basinLine.label }],
    payer: { memberId: MEMBER, name: "Léa" }, running: false, skipped: [], previewDigest: "a".repeat(64),
    subscription: { state: "ready", model: "usual", reasoningEffort: null }, models: [{ id: "usual", name: "Usuel", reasoningEfforts: [] }],
    detail: { hostProof: "f".repeat(64), revision: "B", pages: detail?.page ? [1] : [1,2], pageCount: 2, previousPages: [1,2],
      effect: detail?.page ? "compare" : "replace", ...(detail?.proposeMarks && { markSchedule: {
        pages: [{ page: 1, width_points: 595 }], tile_calls: 4, other_calls: 2, total_calls: 6 } }) },
    reading: { state: "ready", calls: 2, budgetTokens: 2000, summary: "Lecture bornée." },
  }));
  openMeasure();
  fireEvent.click(screen.getByRole("button", { name: "Mesurer ce poste" }));
  await screen.findByLabelText("Modèle");
  const option = screen.getByRole("checkbox", { name: "Proposer des repères à vérifier" }) as HTMLInputElement;
  expect(option.checked).toBe(false);
  fireEvent.change(screen.getByLabelText("Portée"), { target: { value: "page" } });
  await screen.findByText(/La lecture précédente est indivisible/);
  fireEvent.click(option);
  expect((await screen.findByText(/ne pourront pas être adoptées/)).textContent).toContain("lecture seule");
  expect(screen.getByText(/4 appels de repérage/).textContent).toContain("6 appels au maximum");
  fireEvent.click(screen.getByRole("button", { name: "Mesurer tout le plan" }));
  await screen.findByText(/La nouvelle lecture remplacera/);
  expect(sendItemRemeasure).not.toHaveBeenCalled();
});

it("opens for the whole plan with the proposals ticked when « Trouver dans les pièces » asks, and sends nothing on its own", async () => {
  vi.mocked(fetchItemMeasureReadings).mockResolvedValue(null);
  vi.mocked(previewItemRemeasure).mockImplementation(async (_project, _scope, _items, _seen, detail) => ({
    plans: [{ key: PLAN_RDC, name: "RDC" }], items: [{ itemId: basinLine.itemId, label: basinLine.label }],
    payer: { memberId: MEMBER, name: "Léa" }, running: false, skipped: [], previewDigest: "a".repeat(64),
    subscription: { state: "ready", model: "usual", reasoningEffort: null }, models: [{ id: "usual", name: "Usuel", reasoningEfforts: [] }],
    detail: { hostProof: "f".repeat(64), revision: "B", pages: [1, 2], pageCount: 2, previousPages: [1, 2], effect: "replace",
      ...(detail?.proposeMarks && { markSchedule: { pages: [{ page: 1, width_points: 595 }], tile_calls: 4, other_calls: 2, total_calls: 6 } }) },
    reading: { state: "ready", calls: 2, budgetTokens: 2000, summary: "Lecture bornée." },
  }));
  const plan = planViews()[JOB_RDC + ":" + PLAN_RDC].plan;
  const measure = (ask: number | null) => <MeasureItemOnPlan projectId={DETAIL_PROJECT} line={basinLine} plan={plan} ask={ask}
    onOpenComparison={openComparison} receipt={undefined} onFollow={vi.fn()} page={2} listRevisionId={SET}
    onRefused={neverRefused} onRefresh={vi.fn()} onOpenCurrent={vi.fn()} />;
  // An ask made before the dialog was there opens nothing.
  const { rerender } = render(measure(1));
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByRole("dialog")).toBeNull();
  rerender(measure(2));
  await screen.findByLabelText("Modèle");
  expect((screen.getByRole("checkbox", { name: "Proposer des repères à vérifier" }) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByLabelText("Portée") as HTMLSelectElement).value).toBe("plan");
  expect((await screen.findByText(/4 appels de repérage/)).textContent).toContain("Un appel par bloc sanitaire du type cité");
  expect(vi.mocked(previewItemRemeasure).mock.calls.at(-1)?.[4]).toMatchObject({ proposeMarks: true, page: null });
  expect(screen.getByRole("button", { name: "Mesurer avec mon forfait" })).toBeEnabled();
  expect(sendItemRemeasure).not.toHaveBeenCalled();
});
