import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FIXTURE_PROJECT,
  fixtureActivityJob,
  fixtureActivityResponse,
  fixtureJob,
  fixtureRequest,
  fixtureThreePlans,
  fixtureUnit,
} from "@/lib/takeoff/request-activity.test-fixtures";
import { ANALYSIS_PROGRESS_WAKE_EVENT } from "@/lib/affaires/analysis-progress-wake";
import type { TakeoffRequestActivityResponse } from "@/lib/takeoff/request-activity-contracts";
import { fixtureTakeoffPaymentOptions, FIXTURE_KEY_CONNECTION, NO_PAYMENT_OPTIONS } from "@/lib/takeoff/payment-settings.test-fixtures";

const history = vi.hoisted(() => ({ data: undefined as unknown, kept: undefined as unknown, mutate: vi.fn() }));
const assume = vi.hoisted(() => vi.fn());
const readPayment = vi.hoisted(() => vi.fn());
const cancel = vi.hoisted(() => vi.fn());
const resubmit = vi.hoisted(() => vi.fn());
vi.mock("./useTakeoffRequestActivity", () => ({
  useTakeoffRequestActivity: () => ({ data: history.data, kept: history.kept, error: undefined, isLoading: false, mutate: history.mutate,
    refreshMs: 0 }),
}));
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ assumeTakeoffLaunchRequestAction: assume, readTakeoffPaymentOptionsAction: readPayment }));
vi.mock("@/lib/takeoff/client", () => ({ cancelTakeoffJob: cancel, resubmitTakeoffJob: resubmit, isTakeoffApiError: () => false }));
vi.mock("@/components/takeoff/TakeoffPlanLocationDialog", () => ({
  TakeoffPlanLocationDialog: ({ documentName, fileId }: { documentName: string; fileId: string }) => (
    <div role="dialog" aria-label="Bâtiment et niveau">{documentName} · {fileId}</div>
  ),
}));

import { TakeoffRequestActivity } from "./TakeoffRequestActivity";
import { useTakeoffRequestHistory } from "./TakeoffRequestActivityHistory";

/** As the page renders it: the page holds the pages of history and hands them to the panel (TakeoffActivityCenter). */
function Panel(props: Omit<ComponentProps<typeof TakeoffRequestActivity>, "history">) {
  const history = useTakeoffRequestHistory({ viewerKey: props.viewerKey, projectId: props.projectId,
    linked: props.linked !== null, includeStandaloneHistory: Boolean(props.overview) });
  return <TakeoffRequestActivity {...props} history={history} />;
}

function renderActivity(data: TakeoffRequestActivityResponse | undefined,
  extra: { linked?: string | null; error?: unknown; checkedAt?: string | null } = {}) {
  const onChanged = vi.fn();
  const onShowLatest = vi.fn();
  const view = (next: TakeoffRequestActivityResponse | undefined) => (
    <Panel projectId={FIXTURE_PROJECT} viewerKey="tenant:member"
      linked={extra.linked ? { view: "request", target: extra.linked } : null}
      live={{ data: next, error: extra.error, isLoading: false, refused: false, refreshMs: next?.live ? 5_000 : 0,
        checkedAt: extra.checkedAt, refresh: vi.fn() }}
      onShowLatest={onShowLatest} onChanged={onChanged} />
  );
  const result = render(view(data));
  return { ...result, onChanged, onShowLatest, rerenderWith: (next: TakeoffRequestActivityResponse) => result.rerender(view(next)) };
}

const units = () => screen.getAllByTestId("takeoff-request-unit");

describe("TakeoffRequestActivity", () => {
  beforeEach(() => { history.data = undefined; history.kept = undefined; readPayment.mockReset().mockResolvedValue(NO_PAYMENT_OPTIONS); });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it("shows plan A ready to review while B is read and C waits, in the recorded order", () => {
    renderActivity(fixtureActivityResponse(fixtureThreePlans()));
    expect(screen.getByTestId("takeoff-request-coverage")).toHaveTextContent("1 plan lu sur 3 · 1 en lecture · 1 en attente");
    expect(units().map((unit) => unit.dataset.state)).toEqual(["succeeded", "running", "queued"]);
    const [a, b, c] = units();
    expect(within(a).getByText("Prêt à revoir")).toBeVisible();
    expect(within(a).getByText("pages 2, 7")).toBeVisible();
    expect(within(a).getByRole("link", { name: "Revoir Plan A — niveau 1.pdf" }))
      .toHaveAttribute("href", `/dashboard/affaires/${FIXTURE_PROJECT}/takeoff/${fixtureJob("a")}/review`);
    expect(within(b).queryByRole("link")).toBeNull();
    expect(within(b).getByText("En lecture")).toBeVisible();
    expect(within(c).getByText("En attente")).toBeVisible();
    // The operator may stop a plan not read yet.
    expect(within(b).getByRole("button", { name: "Annuler l’analyse de Plan B — niveau 2.pdf" })).toBeEnabled();
  });

  // The page's check of the affaire's takeoff follows the analysis a member stops or queues again at once, even when
  // nothing else ran: the gesture wakes it.
  it("wakes the affaire's takeoff check after a plan is stopped or submitted again", async () => {
    const wakes = vi.fn();
    window.addEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, wakes);
    try {
      cancel.mockResolvedValue(undefined);
      renderActivity(fixtureActivityResponse(fixtureThreePlans()));
      fireEvent.click(within(units()[1]).getByRole("button", { name: "Annuler l’analyse de Plan B — niveau 2.pdf" }));
      await waitFor(() => expect(wakes).toHaveBeenCalledTimes(1));
      expect(cancel).toHaveBeenCalledWith(fixtureJob("b"));
      cleanup();
      resubmit.mockResolvedValue({ dispatch: { status: "accepted", correlation_id: "c" } });
      renderActivity(fixtureActivityResponse(fixtureRequest(
        [fixtureUnit("a", 1, { state: "failed", reasonCode: "TAKEOFF_PDF_CORRUPTED" })],
        [fixtureActivityJob("a", { errorCode: "TAKEOFF_PDF_CORRUPTED", canResubmit: true,
          resume: { action: "retry_now", reason: "retry_available", availableAt: null } })],
      )));
      fireEvent.click(screen.getByRole("button", { name: /^Soumettre à nouveau / }));
      await waitFor(() => expect(wakes).toHaveBeenCalledTimes(2));
      expect(resubmit).toHaveBeenCalledWith(fixtureJob("a"));
      // A refused gesture moved nothing: no wake.
      cleanup();
      resubmit.mockRejectedValue(new Error("refus"));
      renderActivity(fixtureActivityResponse(fixtureRequest(
        [fixtureUnit("a", 1, { state: "failed", reasonCode: "TAKEOFF_PDF_CORRUPTED" })],
        [fixtureActivityJob("a", { canResubmit: true, resume: { action: "retry_now", reason: "retry_available", availableAt: null } })],
      )));
      fireEvent.click(screen.getByRole("button", { name: /^Soumettre à nouveau / }));
      await waitFor(() => expect(resubmit).toHaveBeenCalledTimes(2));
      await act(async () => { await Promise.resolve(); });
      expect(wakes).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, wakes);
    }
  });

  it("lists the plans as a table whose gestures read short and are named by their plan, the plans left out with why", () => {
    renderActivity(fixtureActivityResponse({ ...fixtureThreePlans(), plansOmitted: [
      { name: "Plan D — copie.pdf", reason: "identical_copy" }, { name: "Plan E.pdf", reason: "not_selected" }] }));
    const table = screen.getByRole("table", { name: "Plans de l’analyse" });
    expect(within(table).getAllByTestId("takeoff-request-unit")).toHaveLength(3);
    const review = within(units()[0]).getByRole("link", { name: "Revoir Plan A — niveau 1.pdf" });
    expect(review).toHaveTextContent(/^Revoir$/);
    expect(within(units()[1]).getByRole("button", { name: "Bâtiment et niveau de Plan B — niveau 2.pdf" }))
      .toHaveTextContent(/^Bâtiment et niveau$/);
    // Each row is headed by its plan's name alone, read whole.
    expect(within(units()[0]).getByRole("rowheader")).toHaveTextContent(/^Plan A — niveau 1\.pdf$/);
    expect(units()[0].querySelector("[title]")).toBeNull();
    // The plans left out are read on screen, each with why, with nothing to press.
    expect(screen.getByText("Plans écartés de cette analyse")).toBeVisible();
    const omitted = screen.getByRole("list", { name: "Plans écartés de cette analyse" });
    expect(omitted).toBeVisible();
    expect(within(omitted).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "« Plan D — copie.pdf » (copie identique)", "« Plan E.pdf » (non lu dans cette demande)"]);
    expect(screen.queryByRole("button", { name: /^Autres plans écartés/ })).toBeNull();
  });

  it("lists the first eight plans left out and folds the others behind their count", () => {
    const left = Array.from({ length: 11 }, (_, index) => ({ name: `Plan fictif ${index + 1}.pdf`, reason: "alternate" as const }));
    renderActivity(fixtureActivityResponse({ ...fixtureThreePlans(), plansOmitted: left }));
    expect(screen.getByText("Plans écartés de cette analyse")).toHaveTextContent("Plans écartés de cette analyse 11");
    expect(within(screen.getByRole("list", { name: "Plans écartés de cette analyse" })).getAllByRole("listitem")).toHaveLength(8);
    const more = screen.getByRole("button", { name: "Autres plans écartés 3" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("« Plan fictif 11.pdf »", { exact: false })).not.toBeVisible();
    fireEvent.click(more);
    const others = screen.getByRole("list", { name: "Autres plans écartés de cette analyse" });
    expect(others).toBeVisible();
    expect(others).toHaveTextContent("« Plan fictif 11.pdf » (autre indice retenu)");
  });

  it("says in a failed plan's row why it failed, beside its blocking sign, and folds only what more there is", () => {
    renderActivity(fixtureActivityResponse(fixtureRequest(
      [fixtureUnit("a", 1, { state: "failed", reasonCode: "TAKEOFF_PDF_CORRUPTED" })],
      [fixtureActivityJob("a", { errorCode: "TAKEOFF_PDF_CORRUPTED", resume: { action: "new_analysis", reason: "analysis_closed", availableAt: null } })],
    )));
    const [row] = units();
    // Read without pressing anything, in the plan's own row; never in a title alone.
    const reason = within(row).getByText("Le PDF est invalide ou protégé.");
    expect(reason).toBeVisible();
    // On the line of the state it explains, not on a line of its own.
    expect(reason.parentElement).toHaveTextContent(/^Échec/);
    expect(row.querySelector("[title]")?.getAttribute("title") ?? "").not.toMatch(/Le PDF est invalide/);
    const detail = within(row).getByRole("button", { name: /^Détail de l’état de / });
    expect(detail).toHaveAttribute("aria-expanded", "false");
    const resume = screen.getByText(/Cette analyse est close\. Préparez une nouvelle analyse depuis l’affaire\./);
    expect(resume).not.toBeVisible();
    fireEvent.click(detail);
    expect(detail).toHaveAttribute("aria-expanded", "true");
    expect(resume).toBeVisible();
  });

  it("names each row's send by the words it shows, then its plan (voice control), in a scroller named for the plans", () => {
    renderActivity(fixtureActivityResponse(fixtureRequest(
      [fixtureUnit("a", 1, { state: "succeeded", reviewable: true })], [fixtureActivityJob("a", { itemCount: 2, canSendItems: true })])));
    const send = screen.getByRole("button", { name: /^Envoyer ce plan au devis : « / });
    expect(send.getAttribute("aria-label")!.startsWith(send.textContent!.trim())).toBe(true);
    expect(screen.getByRole("region", { name: "Liste des plans de l’analyse" }))
      .toContainElement(screen.getByRole("table", { name: "Plans de l’analyse" }));
  });

  it("offers no detail to a failed plan that has nothing more to say than why", () => {
    renderActivity(fixtureActivityResponse(fixtureRequest(
      [fixtureUnit("a", 1, { state: "failed", reasonCode: "TAKEOFF_PDF_CORRUPTED" })],
      [fixtureActivityJob("a", { errorCode: "TAKEOFF_PDF_CORRUPTED" })],
    )));
    expect(within(units()[0]).getByText("Le PDF est invalide ou protégé.")).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Détail de l’état de / })).toBeNull();
  });

  it("gives a reader the states and the review, never an action", () => {
    renderActivity(fixtureActivityResponse(fixtureThreePlans({ reader: true })));
    expect(screen.getByRole("link", { name: "Revoir Plan A — niveau 1.pdf" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Annuler/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Soumettre à nouveau/ })).toBeNull();
  });

  it("shows one unknown generation when the activity reports a missing receipt", () => {
    const request = fixtureThreePlans();
    const { rerenderWith } = renderActivity(fixtureActivityResponse(request));
    expect(screen.queryByText(/Consommation indéterminée/)).toBeNull();
    rerenderWith(fixtureActivityResponse({ ...request, units: { ...request.units!, unknownCalls: 1 } }));
    expect(screen.getByText(/Consommation indéterminée/)).toHaveTextContent("1 appel envoyé sans réponse");
  });

  it("keeps the focus where it is when another plan arrives in the background", () => {
    const { rerenderWith } = renderActivity(fixtureActivityResponse(fixtureThreePlans()));
    // The focus is on the very plan that arrives.
    const locate = within(units()[1]).getByRole("button", { name: "Bâtiment et niveau de Plan B — niveau 2.pdf" });
    locate.focus();
    rerenderWith(fixtureActivityResponse(fixtureThreePlans({ bDone: true }), { signature: "moved" }));
    expect(document.activeElement).toBe(locate);
    expect(screen.getByTestId("takeoff-request-coverage")).toHaveTextContent("2 plans lus sur 3 · 1 en attente");
    expect(screen.getByRole("link", { name: "Revoir Plan B — niveau 2.pdf" })).toBeVisible();
  });

  it("opens the building and level of a plan in the plan location editor", () => {
    renderActivity(fixtureActivityResponse(fixtureThreePlans()));
    fireEvent.click(screen.getByRole("button", { name: "Bâtiment et niveau de Plan A — niveau 1.pdf" }));
    expect(screen.getByRole("dialog", { name: "Bâtiment et niveau" })).toHaveTextContent("Plan A — niveau 1.pdf");
  });

  it("says a read plan without retained line stays reviewable and that nothing is to be sent", () => {
    renderActivity(fixtureActivityResponse(fixtureRequest(
      [fixtureUnit("a", 1, { state: "succeeded", reviewable: true })], [fixtureActivityJob("a", { itemCount: 0 })])));
    expect(screen.getByText("Lu, aucune ligne retenue")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /^Détail de l’état de / }));
    expect(screen.getByText(/rien n’est à envoyer au devis/)).toBeVisible();
    expect(screen.getByRole("link", { name: /Revoir/ })).toBeVisible();
  });

  it("tells why a plan failed and what this member may do, by the resume decision", () => {
    renderActivity(fixtureActivityResponse(fixtureRequest(
      [fixtureUnit("a", 1, { state: "failed", reasonCode: "TAKEOFF_PDF_CORRUPTED" })],
      [fixtureActivityJob("a", { errorCode: "TAKEOFF_PDF_CORRUPTED", resume: { action: "new_analysis", reason: "analysis_closed", availableAt: null } })],
    )));
    expect(screen.getByText("Le PDF est invalide ou protégé.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /^Détail de l’état de / }));
    expect(screen.getByText(/Cette analyse est close\. Préparez une nouvelle analyse depuis l’affaire\./)).toBeVisible();
    expect(screen.queryByRole("link", { name: /Revoir/ })).toBeNull();
  });

  it("shows lot 2's grouped analysis as one analysis of its plans, with their pages", () => {
    const grouped = fixtureRequest([fixtureUnit("d", 1, { key: "grouped", name: "Analyse groupée de 3 plans", planFileId: null,
      state: "succeeded", reviewable: true })], [fixtureActivityJob("d", { itemCount: 4 })]);
    renderActivity(fixtureActivityResponse({
      ...grouped,
      units: { ...grouped.units!, format: "grouped" },
      groupedPlans: [{ planFileId: null, name: "A.pdf", pages: [2, 7] }, { planFileId: null, name: "B.pdf", pages: [] },
        { planFileId: null, name: "C.pdf", pages: [1] }],
    }));
    expect(units()).toHaveLength(1);
    expect(screen.getByTestId("takeoff-request-coverage")).toHaveTextContent("Analyse groupée de 3 plans · lue");
    // The row is headed by the analysis alone; its plans are listed on a line under it, each with its pages.
    expect(within(units()[0]).getByRole("rowheader")).toHaveTextContent(/^Analyse groupée de 3 plans$/);
    expect(within(screen.getByRole("list", { name: "Plans de l’analyse groupée" })).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("· pages 2, 7")).toBeVisible();
    expect(screen.getByRole("link", { name: "Ouvrir la revue" })).toBeVisible();
  });

  it("offers the gesture the database allows on a request that waits for it, and only then", async () => {
    assume.mockResolvedValue({ ok: true, data: {} });
    const blocked = fixtureRequest(null, [], {
      reason: { code: "MANDATE_REQUIRED", message: "Métré non démarré — la confirmation du dossier n’a engagé aucun forfait ChatGPT." },
      action: { kind: "take_on", label: "Prendre en charge avec mon forfait", mandateRevision: 2 },
    });
    const { onChanged } = renderActivity(fixtureActivityResponse(blocked, { live: false }));
    expect(screen.getByText(/aucun forfait ChatGPT/)).toBeVisible();
    const button = screen.getByRole("button", { name: "Prendre en charge avec mon forfait" });
    await waitFor(() => expect(button).toBeEnabled());
    await act(async () => { fireEvent.click(button); });
    expect(assume).toHaveBeenCalledWith({ projectId: FIXTURE_PROJECT, requestId: blocked.id, seenRevision: 2, action: "take_on" });
    expect(onChanged).toHaveBeenCalled();
    cleanup();
    renderActivity(fixtureActivityResponse({ ...blocked, action: { kind: "none", label: null, mandateRevision: 2 } }, { live: false }));
    expect(screen.queryByRole("button", { name: /forfait/ })).toBeNull();
  });

  it.each(["take_on", "resume"] as const)("shows the key cap and the mandate revision for %s", async (kind) => {
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions());
    assume.mockResolvedValue({ ok: true, data: {} });
    const request = fixtureRequest(null, [], { action: { kind, label: "Forfait", mandateRevision: 7 } });
    renderActivity(fixtureActivityResponse(request, { live: false }));
    expect(await screen.findByLabelText("Source IA")).toHaveValue("personal_api_key");
    expect(screen.getByText(/Plafond pour les lectures.*25.*US/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Modèle"), { target: { value: "gpt-6.2-sol" } });
    fireEvent.change(screen.getByLabelText("Effort de raisonnement"), { target: { value: "high" } });
    fireEvent.click(screen.getByRole("button", { name: kind === "resume" ? "Reprendre avec ma clé API" : "Prendre en charge avec ma clé API" }));
    await waitFor(() => expect(assume).toHaveBeenCalledWith({ projectId: FIXTURE_PROJECT, requestId: request.id, seenRevision: 7, action: kind,
      paymentChoice: { source: "personal_api_key", expectedConnectionId: FIXTURE_KEY_CONNECTION, expectedMaxCostCents: 2500, model: "gpt-6.2-sol", effort: "high" } }));
  });

  // The reason of a request whose plan is not connected tells the member to resume with it. Beside a gesture that reads
  // « Reprendre avec ma clé API » it names no plan; with the plan it reads as before.
  it.each([
    ["the key", "personal_api_key", "Reprendre avec ma clé API", "Métré non démarré — forfait ChatGPT non connecté. Reprenez la demande avec la source IA choisie."],
    ["the plan", "chatgpt_plan", "Reprendre avec mon forfait", "Métré non démarré — forfait ChatGPT non connecté. Connectez-le dans Mon profil, puis reprenez avec votre forfait."],
  ] as const)("words the reason of a disconnected plan for a member who resumes with %s", async (_label, source, button, message) => {
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions(source));
    const request = fixtureRequest(null, [], {
      reason: { code: "CHATGPT_NOT_CONNECTED", message: "Métré non démarré — forfait ChatGPT non connecté. Connectez-le dans Mon profil, puis reprenez avec votre forfait." },
      action: { kind: "resume", label: "Reprendre avec mon forfait", mandateRevision: 7 } });
    renderActivity(fixtureActivityResponse(request, { live: false }));
    expect(await screen.findByLabelText("Source IA")).toHaveValue(source);
    expect(await screen.findByRole("button", { name: button })).toBeVisible();
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.queryAllByText(/Métré non démarré/)).toHaveLength(1);
  });

  it("names the plans added since the analysis, which nothing reads by itself", () => {
    const closed = fixtureRequest([fixtureUnit("a", 1, { state: "succeeded", reviewable: true })], [fixtureActivityJob("a", { itemCount: 1 })], {
      state: "closed", outcome: "success", closedAt: "2026-11-21T09:10:00.000Z",
      dossierChanged: { added: [{ id: fixtureJob("e"), name: "Plan E — ajouté.pdf" }], replaced: [], removed: [] },
    });
    renderActivity(fixtureActivityResponse(closed, { live: false }));
    expect(screen.getByTestId("takeoff-request-dossier-changed")).toHaveTextContent("Plans ajoutés, non mesurés : « Plan E — ajouté.pdf »");
  });

  it("says so when the request an e-mail names is not visible, and leads back to the latest one", () => {
    const { onShowLatest } = renderActivity(fixtureActivityResponse(null, { view: "request", live: false }), { linked: fixtureJob("f") });
    expect(screen.getByText("Cette analyse n’est pas visible avec votre profil, ou elle n’existe plus.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Voir la dernière analyse de l’affaire" }));
    expect(onShowLatest).toHaveBeenCalled();
  });

  // The marker found this answer current later than it was read: the state shown is that recent.
  it("dates the state shown by the last check that found it current", () => {
    const read = { ...fixtureActivityResponse(fixtureThreePlans()), observedAt: "2026-11-21T09:00:00.000Z" };
    renderActivity(read, { checkedAt: "2026-11-21T09:07:00.000Z" });
    const at = (iso: string) => new Intl.DateTimeFormat("fr-FR", { timeStyle: "medium", timeZone: "Europe/Paris" }).format(new Date(iso));
    expect(screen.getByTestId("takeoff-request-freshness")).toHaveTextContent(at("2026-11-21T09:07:00.000Z"));
    cleanup();
    renderActivity(read, { checkedAt: null });
    expect(screen.getByTestId("takeoff-request-freshness")).toHaveTextContent(at("2026-11-21T09:00:00.000Z"));
  });

  it("tells the last known state after a failed read", () => {
    renderActivity(fixtureActivityResponse(fixtureThreePlans()), { error: new Error("réseau") });
    expect(screen.getByTestId("takeoff-request-freshness")).toHaveTextContent(/Dernier état connu à .* : la lecture suivante a échoué\./);
    expect(screen.getByRole("button", { name: "Actualiser" })).toBeEnabled();
  });

  it("lists the older executions with their coverage, folded", () => {
    history.data = fixtureActivityResponse(null, { view: "history", history: [fixtureRequest(
      [fixtureUnit("a", 1, { state: "succeeded", reviewable: true }), fixtureUnit("b", 2, { state: "failed" })],
      [fixtureActivityJob("a", { itemCount: 1 })], { id: fixtureJob("e"), origin: "manual", intent: "reread_plans", state: "closed",
        outcome: "partial", closedAt: "2026-11-20T10:00:00.000Z" })], historyHasOlder: true });
    renderActivity(fixtureActivityResponse(fixtureThreePlans()));
    const older = screen.getByTestId("takeoff-request-history");
    expect(older).toHaveTextContent("Relance de l’analyse · Terminée en partie");
    expect(older).toHaveTextContent("1 plan lu sur 2 · 1 en échec");
    expect(within(older).getByRole("button", { name: "Plus anciennes" })).toBeVisible();
  });

  // The page of older executions kept while the next page is read: shown, busy, its commands out of reach.
  it("keeps the previous page of older executions busy and inert while the next one is read", () => {
    history.kept = fixtureActivityResponse(null, { view: "history", history: [fixtureRequest(
      [fixtureUnit("a", 1, { state: "failed" })], [fixtureActivityJob("a", { canResubmit: true })],
      { id: fixtureJob("e"), state: "closed", outcome: "failure", closedAt: "2026-11-20T10:00:00.000Z" })], historyHasOlder: true });
    renderActivity(fixtureActivityResponse(fixtureThreePlans()));
    const older = screen.getByTestId("takeoff-request-history");
    expect(older).toHaveAttribute("aria-busy", "true");
    expect(older).toHaveAttribute("inert");
    expect(older).toHaveTextContent("Échouée");
  });
});
