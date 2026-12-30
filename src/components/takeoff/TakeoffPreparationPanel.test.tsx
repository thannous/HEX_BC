import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AffaireTakeoffZone } from "@/components/affaires/AffaireTakeoffZone";
import { LaunchMetreDialog } from "@/components/affaires/LaunchMetreDialog";
import { UserProvider, useUserContext } from "@/lib/auth/user-context";
import type { UserProfile } from "@/lib/auth/user-context";
import { TakeoffPreparationPanel } from "@/components/takeoff/TakeoffPreparationPanel";
import { PREPARATION_LOAD_TIMEOUT_MESSAGE, PREPARATION_LOAD_TIMEOUT_MS } from "@/components/takeoff/useTakeoffPreparation";
import { createEmptyTakeoffPreparation, evaluateTakeoffPreparation, takeoffPreparationSourceSchema, type TakeoffPreparation } from "@/lib/takeoff/preparation";
import { buildDeducedTakeoffPreparation, resolveDeducedPlanVersions } from "@/lib/takeoff/preparation-from-dossier";
import type { RelaunchPlanChoice } from "@/lib/takeoff/relaunch-plan-choice-server";
import { FIXTURE_KEY_CONNECTION, fixtureTakeoffPaymentOptions, NO_PAYMENT_OPTIONS } from "@/lib/takeoff/payment-settings.test-fixtures";
import type { AiBillingSource } from "@/lib/ai/access/contracts";

const readRelaunchPlans = vi.hoisted(() => vi.fn());
const readBriefNotice = vi.hoisted(() => vi.fn());
const relaunch = vi.hoisted(() => vi.fn());
const readPayment = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({
  readTakeoffPaymentOptionsAction: readPayment,
  readRelaunchPlanChoiceAction: readRelaunchPlans,
  relaunchTakeoffAction: relaunch,
}));
// The page of the launch reads the list of items where its order is on: off here.
vi.mock("@/app/dashboard/affaires/_actions/takeoff-dossier-item-list", () => ({
  readPreparationItemListAction: async () => ({ ok: true, data: null }), prepareDossierItemListAction: vi.fn(),
}));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({}) }));
vi.mock("@/app/dashboard/affaires/_actions/intake", () => ({ readAffaireBriefChoices: readBriefNotice }));
vi.mock("@/lib/takeoff/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/takeoff/client")>(),
  fetchPlanSetsForProject: async () => [],
}));

const sheetLooks = vi.hoisted(() => ({ fetchSheetLooks: vi.fn(), previewSheetCards: vi.fn(), launchSheetCard: vi.fn() }));
vi.mock("@/lib/takeoff/sheet-look/client", () => sheetLooks);

// Each part of the panel's one read has its own mock, as each part fails on its own on the server.
const actions = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), confirm: vi.fn(), assist: vi.fn(), profiles: vi.fn(), saveProfile: vi.fn(), preview: vi.fn(), triageAvailability: vi.fn(), chatGpt: vi.fn(), sheetCard: vi.fn(), triage: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-preparation", () => ({
  loadTakeoffPreparationPanelAction: async (projectId: string) => {
    const [preparation, profiles, pageTriage, chatGpt] = await Promise.all([actions.load(projectId), actions.profiles(), actions.triageAvailability(projectId), actions.chatGpt()]);
    return { preparation, profiles, pageTriage, chatGpt, sheetCard: actions.sheetCard() };
  },
  loadTakeoffExecutionPreviewAction: actions.chatGpt,
  saveTakeoffPreparationAction: actions.save,
  confirmTakeoffPreparationAction: actions.confirm,
  assistTakeoffPreparationAction: actions.assist,
  saveTakeoffPreparationProfileAction: actions.saveProfile,
  getTakeoffPreparationSourcePreviewAction: actions.preview,
  proposeTakeoffPageTriageAction: actions.triage,
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const PREDECESSOR_ID = "22222222-2222-4222-8222-222222222222";
const PLAN_SET_ID = "33333333-3333-4333-8333-333333333333";
const SOURCE = takeoffPreparationSourceSchema.parse({ document_id: "plan-1", document_name: "Plan plomberie R+1.pdf", kind: "plan", revision: "A", source_version: "version-a", pages: [1], active: true, confirmed: true, plan_set_id: PLAN_SET_ID, page_count: 1 });
const SECOND_PLAN = { ...SOURCE, document_id: "plan-2", document_name: "Plan plomberie R+2.pdf" };
const relaunchPlans: RelaunchPlanChoice = {
  planSetId: PLAN_SET_ID, checkedPlanSetId: PLAN_SET_ID, eligiblePlanSetIds: [PLAN_SET_ID],
  currentIds: [SOURCE.document_id, SECOND_PLAN.document_id], defaultIds: [SOURCE.document_id, SECOND_PLAN.document_id],
  states: { [SOURCE.document_id]: "failed", [SECOND_PLAN.document_id]: "not_analysed" },
  readThrough: {}, stops: {}, unavailable: {}, withoutCopy: [],
};

function completePreparation(): TakeoffPreparation {
  const draft = createEmptyTakeoffPreparation();
  return { ...draft, processing: { level: "C", provider: "chatgpt" }, objective: "count", objective_confirmed: true, scope: { ...draft.scope, lots: ["Plomberie"], levels: ["R+1"], zones: ["Zone 1"], exclusions: ["RDC"], confirmed: true }, sources: [SOURCE], conventions: { ...draft.conventions, unit: "u", measurement_basis: "documented", confirmed: true }, destination: { kind: "analysis_only", estimate_version_id: null, reviewer: null, confirmed: true } };
}

function success<T>(data: T) { return { ok: true as const, data }; }

let stored: TakeoffPreparation;
let storedRevision: number;
let storedConfirmedAt: string | null;
let availableSources: TakeoffPreparation["sources"];
function state() {
  return { draft: structuredClone(stored), revision: storedRevision, availableSources, changedSourceIds: [], needsSave: false, confirmedAt: storedConfirmedAt, confirmedBy: storedConfirmedAt ? "user" : null, sourceFingerprint: "files-a", readiness: evaluateTakeoffPreparation(stored) };
}

beforeEach(() => {
  readPayment.mockReset().mockResolvedValue(NO_PAYMENT_OPTIONS);
  readBriefNotice.mockReset();
  relaunch.mockReset();
  // Reset rather than clear: a `*Once` queue left by a test that failed early must not answer this one.
  for (const mock of Object.values(actions)) mock.mockReset();
  stored = completePreparation();
  storedRevision = 5;
  storedConfirmedAt = null;
  availableSources = [SOURCE];
  actions.chatGpt.mockResolvedValue(null);
  actions.sheetCard.mockReturnValue(false);
  for (const mock of Object.values(sheetLooks)) mock.mockReset();
  actions.load.mockImplementation(async () => success(state()));
  actions.save.mockImplementation(async ({ draft, expectedRevision }) => {
    if (expectedRevision !== storedRevision) throw new Error("La préparation a changé.");
    stored = structuredClone(draft);
    storedRevision++;
    storedConfirmedAt = null;
    return success(state());
  });
  actions.confirm.mockImplementation(async ({ expectedRevision }) => {
    if (expectedRevision !== storedRevision) throw new Error("La préparation a changé.");
    if (!storedConfirmedAt) storedRevision++;
    storedConfirmedAt = "2026-10-29T12:00:00Z";
    return success({ ...state(), retainedPlanFileIds: stored.sources.filter(s => s.active && s.kind === "plan").map(s => s.document_id) });
  });
  actions.profiles.mockResolvedValue(success([]));
  actions.triageAvailability.mockResolvedValue(success({ status: "disabled", message: "Decisions n'est pas activé pour le métré.", model: "gpt-6-luna", max_pages: 60 }));
});
afterEach(cleanup);

const props = { projectId: PROJECT_ID, planSetId: PLAN_SET_ID };

const steps = () => screen.findByRole("navigation", { name: "Étapes de préparation du métré" });
const openStep = (title: string) => fireEvent.click(within(screen.getByRole("navigation", { name: "Étapes de préparation du métré" }))
  .getByRole("button", { name: new RegExp(`${title}$`) }));
const launchButton = () => screen.getByRole("button", { name: "Lancer le métré" });
const openAiSettings = () => fireEvent.click(within(screen.getByRole("region", { name: "Ce que vous lancez" })).getByRole("button", { name: /^Réglages IA / }));
const reading = (name: string) => screen.getByRole("combobox", { name: `Lecture de ${name}` });

/** The exclusions field, in the filters of the first step. */
function exclusions() {
  const filters = screen.getByRole("button", { name: /^Filtres, zones et exclusions/ });
  if (filters.getAttribute("aria-expanded") !== "true") fireEvent.click(filters);
  return screen.getByLabelText("Exclusions");
}

/** The last step, its one confirmation ticked. */
function validate() {
  openStep("Vérifier et lancer");
  const recap = screen.getByRole<HTMLInputElement>("checkbox", { name: "Je confirme ce récapitulatif" });
  if (!recap.checked) fireEvent.click(recap);
}

describe("TakeoffPreparationPanel", () => {
  it("saves an indicative estimation after switching from a specific measurement", async () => {
    stored.objective = null;
    stored.objective_confirmed = false;
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: /Postes et mesures$/ }));
    await user.click(screen.getByRole("radio", { name: /Choisir les mesures/ }));
    await user.click(screen.getByRole("checkbox", { name: "Compter les équipements" }));
    await user.click(screen.getByRole("radio", { name: /Produire une estimation avec hypothèses/ }));

    // The page saves on its own a moment after a change.
    await waitFor(() => expect(stored.objective).toBe("estimate"));
    expect(stored.conventions.uncertainty_policy).toBeUndefined();
  });

  it("returns to takeoff when the first preparation load fails", async () => {
    const message = "La préparation n'a pas pu être lue.";
    actions.load.mockResolvedValue({ ok: false, error: { status: 500, code: "INTERNAL_ERROR", retryable: true, message } });
    const onOptionsClose = vi.fn();
    render(<SWRConfig value={{ provider: () => new Map() }}>
      <AffaireTakeoffZone projectId={PROJECT_ID} initialOptionsOpen onOptionsClose={onOptionsClose}
        initialData={{ canOperate: true, confirmedWithoutRequest: false,
          request: null, dossierChangedSinceAnalysis: null, latestJob: null, latestReview: null, latestEnd: null,
          unrequestedRunning: false, viewer: { tenantId: "tenant", userId: "user" } }}
        dossier="confirmed" canOperate planFileCount={1}
        plansContext={{ defaultPlanSetId: PLAN_SET_ID, defaultPlanSetFileCount: 1, planSetCount: 1, planFileCount: 1,
          totalSizeBytes: 100, latestJob: null, coveragePercent: null, exceptionCount: null,
          openQuestionsCount: 0, failureReasonLabel: null }}
        onOpenOptions={vi.fn()} onReviewBrief={vi.fn()} onOpenDocuments={vi.fn()} onAddDocuments={vi.fn()} onChanged={vi.fn()} />
    </SWRConfig>);

    expect(await screen.findByText(message)).toBeVisible();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retour aux métrés" }));

    await waitFor(() => expect(onOptionsClose).toHaveBeenCalledOnce());
    expect(actions.save).not.toHaveBeenCalled();
  });

  it("shows recovery in the launch step instead of the disabled new-launch button", async () => {
    render(<TakeoffPreparationPanel {...props} launchDisabled onLaunch={vi.fn()}
      launchNotice="Le payeur a changé de clé API."
      launchRecovery={<button type="button">Confirmer la reprise</button>} />);

    await userEvent.setup().click(await screen.findByRole("button", { name: /Vérifier et lancer/ }));
    const launch = within(screen.getByRole("region", { name: "Lancement" }));
    expect(launch.getByRole("button", { name: "Confirmer la reprise" })).toBeVisible();
    expect(launch.queryByRole("button", { name: "Lancer le métré" })).not.toBeInTheDocument();
    expect(screen.getByText("Le payeur a changé de clé API.")).toBeVisible();
    expect(readPayment).not.toHaveBeenCalled();
  });

  it("keeps the existing preparation confirmation on an untouched ChatGPT default", async () => {
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("chatgpt_plan"));
    actions.chatGpt.mockResolvedValue({ model: "modele-forfait", reasoningEffort: "medium", fingerprint: "d".repeat(64) });
    const onLaunch = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    await steps();
    openStep("Vérifier et lancer");
    await waitFor(() => expect(launchButton()).toBeEnabled());
    fireEvent.click(launchButton());
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(6, 1));
    expect(actions.confirm).toHaveBeenCalledWith({ projectId: PROJECT_ID, expectedRevision: 5, expectedExecutionFingerprint: "d".repeat(64) });
  });

  // The dashboard renders with the payer of Mon profil: local launches require verified options.
  const UNREADABLE = { ok: false, error: { status: 500, code: "INTERNAL_ERROR", message: "Les réglages IA du métré n'ont pas pu être lus.", retryable: false } } as const;
  const PLAN_SUMMARY = { model: "modele-forfait", reasoningEffort: "medium", fingerprint: "d".repeat(64) };
  function renderInDashboard(page: AiBillingSource | null, onLaunch = vi.fn()) {
    const member = { id: "44444444-4444-4444-8444-444444444444", full_name: "Camille Fictive", phone: null, job_title: null, work_email: null,
      role: "buyer" as const, ui_mode: "expert" as const, tenant_id: "55555555-5555-4555-8555-555555555555", tenant_role: "engineer" as const };
    render(<UserProvider initialUserEmail="camille@example.test" initialProfile={member} aiDefaultSource={page}>
      <TakeoffPreparationPanel {...props} onLaunch={onLaunch} />
    </UserProvider>);
    return onLaunch;
  }

  it.each([
    ["cannot be read", () => Promise.resolve(UNREADABLE)],
    ["are still being read", () => new Promise<never>(() => {})],
  ] as const)("blocks launches on the plan when the payment options %s", async (label, read) => {
    readPayment.mockImplementation(read);
    actions.chatGpt.mockResolvedValue(PLAN_SUMMARY);
    const onLaunch = renderInDashboard("chatgpt_plan");
    await steps();
    openStep("Vérifier et lancer");
    expect(launchButton()).toBeDisabled();
    if (label === "cannot be read") {
      openAiSettings();
      expect(await screen.findByText(/n'ont pas pu être lus.*Rechargez les réglages/)).toBeVisible();
      expect(screen.getByRole("button", { name: "Recharger les réglages" })).toBeEnabled();
    }
    fireEvent.click(launchButton());
    expect(onLaunch).not.toHaveBeenCalled();
    expect(actions.confirm).not.toHaveBeenCalled();
    expect(actions.chatGpt).not.toHaveBeenCalledWith(expect.objectContaining({ paymentChoice: expect.anything() }));
  });

  it.each([["personal_api_key", /Votre source IA par défaut est votre clé API OpenAI/],
    [null, /Rechargez les réglages avant de lancer\./],
  ] as const)("does not launch on the plan in place of a profile on %s whose options cannot be read", async (page, message) => {
    readPayment.mockResolvedValue(UNREADABLE);
    actions.chatGpt.mockResolvedValue(PLAN_SUMMARY);
    const onLaunch = renderInDashboard(page);
    await steps();
    openStep("Vérifier et lancer");
    openAiSettings();
    expect(await screen.findByText(message)).toBeVisible();
    expect(launchButton()).toBeDisabled();
    fireEvent.click(launchButton());
    expect(actions.confirm).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Recharger les réglages" })).toBeEnabled();
  });

  it("relaunches only the reread plan with the newly shown profile choice and ceiling", async () => {
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("personal_api_key", 3100));
    const remaining = { ...relaunchPlans, currentIds: [SOURCE.document_id], defaultIds: [SOURCE.document_id] };
    readRelaunchPlans.mockReset().mockResolvedValue(success(remaining));
    relaunch.mockResolvedValue(success({ outcome: "admitted", jobId: "fictif" }));
    actions.chatGpt.mockImplementation(async (input) => input ? success({ fingerprint: "c".repeat(64) }) : null);
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <LaunchMetreDialog onClose={vi.fn()} projectId={PROJECT_ID}
        plansContext={{ defaultPlanSetId: PLAN_SET_ID, defaultPlanSetName: "Plans plomberie", defaultPlanSetFileCount: 1 }}
        launchMode={{ kind: "request", predecessorJobId: PREDECESSOR_ID, planDispatch: true, singlePlan: true }} />
    </SWRConfig>);
    await steps();
    expect(reading(SOURCE.document_name)).toHaveValue("whole");
    openStep("Vérifier et lancer");
    expect((await screen.findAllByText(/Plafond de .*31,00 \$ US/))[0]).toBeVisible();
    fireEvent.click(screen.getByLabelText("Je confirme ce récapitulatif"));
    const launch = screen.getByRole("button", { name: "Relancer 1 plan avec ma clé API" });
    await waitFor(() => expect(launch).toBeEnabled());
    fireEvent.click(launch);
    await waitFor(() => expect(relaunch).toHaveBeenCalledWith(expect.objectContaining({ predecessorJobId: PREDECESSOR_ID,
      planFileIds: [SOURCE.document_id], paymentChoice: { useProfile: true, model: "gpt-6.1-sol", effort: "medium",
        expectedConnectionId: FIXTURE_KEY_CONNECTION, expectedMaxCostCents: 3100 } })));
  });
  it("keeps the member's unticked plan and launch count during and after reconnecting", async () => {
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("chatgpt_plan"));
    actions.chatGpt.mockResolvedValue({ model: "modele-forfait", reasoningEffort: "medium", fingerprint: "d".repeat(64) });
    stored.sources = [SOURCE, SECOND_PLAN];
    availableSources = stored.sources;
    let completeRefresh!: (result: ReturnType<typeof success<RelaunchPlanChoice>>) => void;
    readRelaunchPlans.mockReset().mockResolvedValueOnce(success(relaunchPlans))
      .mockImplementationOnce(() => new Promise((resolve) => { completeRefresh = resolve; }));
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <LaunchMetreDialog onClose={vi.fn()} projectId={PROJECT_ID}
        plansContext={{ defaultPlanSetId: PLAN_SET_ID, defaultPlanSetName: "Plans plomberie", defaultPlanSetFileCount: 2 }}
        launchMode={{ kind: "request", predecessorJobId: PREDECESSOR_ID, planDispatch: true }} />
    </SWRConfig>);
    const plan = () => reading(SECOND_PLAN.document_name);
    const relaunchOne = () => screen.getByRole("button", { name: "Relancer 1 plan avec mon forfait" });
    await steps();
    expect(plan()).toHaveValue("whole");
    fireEvent.change(plan(), { target: { value: "excluded" } });
    expect(plan()).toHaveValue("excluded");
    openStep("Vérifier et lancer");
    expect(relaunchOne()).toBeDisabled();

    fireEvent(window, new Event("online"));
    await waitFor(() => expect(readRelaunchPlans).toHaveBeenCalledTimes(2));
    expect(relaunchOne()).toBeDisabled();

    await act(async () => { completeRefresh(success({ ...relaunchPlans, states: { ...relaunchPlans.states, [SOURCE.document_id]: "not_analysed" } })); });
    openStep("Plans et périmètre");
    expect(reading(SOURCE.document_name)).toHaveValue("whole");
    expect(plan()).toHaveValue("excluded");
    validate();
    await waitFor(() => expect(relaunchOne()).toBeEnabled());
  });

  // N26: a refused page entry holds the launch only for a plan this launch reads.
  it("lets a plan left out of the relaunch stop holding the launch with its refused pages", async () => {
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("chatgpt_plan"));
    actions.chatGpt.mockResolvedValue({ model: "modele-forfait", reasoningEffort: "medium", fingerprint: "d".repeat(64) });
    stored.sources = [SOURCE, { ...SECOND_PLAN, page_count: 3 }];
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} planChoice="required" relaunchPlans={relaunchPlans} onLaunch={vi.fn()} />);
    await steps();
    validate();
    expect(screen.getByRole("button", { name: "Relancer 2 plans avec mon forfait" })).toBeEnabled();
    openStep("Plans et périmètre");
    fireEvent.click(screen.getByRole("button", { name: `Choisir les pages de ${SECOND_PLAN.document_name}` }));
    fireEvent.change(screen.getByRole("textbox", { name: `Pages de ${SECOND_PLAN.document_name}` }), { target: { value: "x" } });
    openStep("Vérifier et lancer");
    expect(screen.getByRole("button", { name: "Relancer 2 plans avec mon forfait" })).toBeDisabled();
    openStep("Plans et périmètre");
    // Left out (the choice asks the recap again, as any change of documents does): it holds no more.
    fireEvent.change(reading(SECOND_PLAN.document_name), { target: { value: "excluded" } });
    validate();
    await waitFor(() => expect(screen.getByRole("button", { name: "Relancer 1 plan avec mon forfait" })).toBeEnabled());
  });

  // TI-720 moved the list of business profiles from the scope step to the panel, which reads it once: a profile
  // saved on the step must stay listed when the step appears again, without a new read.
  it("keeps a profile saved on the scope step listed after leaving the step, without reading the list again", async () => {
    actions.saveProfile.mockImplementation(async ({ profile }) => success(profile));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    openStep("Postes et mesures");
    await user.click(screen.getByRole("button", { name: "Réglages avancés" }));
    await user.click(screen.getByText("Réutiliser un profil métier"));
    await user.type(screen.getByLabelText("Nom du nouveau profil"), "Plomberie R+1");
    await user.click(screen.getByRole("button", { name: "Enregistrer ce cadrage comme profil" }));
    expect(await screen.findByText(/Profil enregistré/)).toBeInTheDocument();
    openStep("Plans et périmètre");
    openStep("Postes et mesures");
    expect(screen.getByRole("option", { name: "Plomberie R+1 - version 1" })).toBeInTheDocument();
    expect(actions.profiles).toHaveBeenCalledTimes(1);
  });

  // TI-720: the panel's one read answers each part on its own. A refused profile list or page triage availability
  // names itself on its step and leaves the preparation usable.
  it("keeps the preparation usable and names the part that could not be read when one part of its read fails", async () => {
    actions.profiles.mockResolvedValue({ ok: false, error: { status: 503, code: "TAKEOFF_ACTION_UNAVAILABLE", message: "Impossible de charger les profils de préparation.", retryable: true } });
    actions.triageAvailability.mockResolvedValue({ ok: false, error: { status: 403, code: "FORBIDDEN", message: "Accès refusé.", retryable: false } });
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    expect(screen.getByRole("region", { name: "Tri des pages" })).toHaveTextContent("La disponibilité du tri des pages n'a pas pu être vérifiée.");
    expect(screen.queryByRole("button", { name: "Proposer le tri des pages" })).not.toBeInTheDocument();
    openStep("Postes et mesures");
    expect(screen.getByText("Impossible de charger les profils de préparation.")).toBeInTheDocument();
    openStep("Plans et périmètre");
    fireEvent.change(exclusions(), { target: { value: "Zone 2" } });
    expect(await screen.findByText("Préparation enregistrée")).toBeInTheDocument();
    expect(stored.scope.exclusions).toEqual(["Zone 2"]);
  });

  it("offers its save only once the preparation has loaded", async () => {
    const original = state();
    let finishLoad: (value: ReturnType<typeof success<typeof original>>) => void = () => undefined;
    actions.load.mockImplementation(() => new Promise((resolve) => { finishLoad = resolve; }));
    const onRegisterSave = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} onRegisterSave={onRegisterSave} />);
    await waitFor(() => expect(actions.load).toHaveBeenCalled());
    expect(onRegisterSave).not.toHaveBeenCalledWith(expect.any(Function));
    await act(async () => { finishLoad(success(original)); });
    await waitFor(() => expect(onRegisterSave).toHaveBeenLastCalledWith(expect.any(Function)));
  });

  it("keeps the selected pages and objective when an initial load arrives late", async () => {
    stored.sources = [{ ...SOURCE, page_count: 3 }];
    const original = state();
    const pending: Array<(value: ReturnType<typeof success<typeof original>>) => void> = [];
    actions.load.mockImplementation(() => new Promise((resolve) => { pending.push(resolve); }));
    render(<StrictMode><TakeoffPreparationPanel {...props} onLaunch={vi.fn()} /></StrictMode>);
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => { pending[0](success(original)); });

    expect(screen.queryByRole("navigation", { name: "Étapes de préparation du métré" })).not.toBeInTheDocument();
    await act(async () => { pending[1](success(original)); });
    await steps();
    fireEvent.click(screen.getByRole("button", { name: `Choisir les pages de ${SOURCE.document_name}` }));
    fireEvent.change(screen.getByLabelText(`Pages de ${SOURCE.document_name}`), { target: { value: "" } });
    openStep("Postes et mesures");
    fireEvent.click(screen.getByRole("radio", { name: /Choisir les mesures/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Mesurer les longueurs" }));

    expect(screen.getByRole("checkbox", { name: "Mesurer les longueurs" })).toBeChecked();
    openStep("Plans et périmètre");
    expect(screen.getByLabelText(`Pages de ${SOURCE.document_name}`)).toHaveValue("");
  });

  it("keeps edits made while recovering a preparation and does not silently replace them", async () => {
    actions.save.mockRejectedValueOnce(new Error("Save failed"));
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    fireEvent.change(exclusions(), { target: { value: "RDC, Zone 2" } });
    await screen.findByText(/L.enregistrement a échoué/);
    let finishReload: (value: ReturnType<typeof success<ReturnType<typeof state>>>) => void = () => undefined;
    const original = state();
    actions.load.mockImplementationOnce(() => new Promise((resolve) => { finishReload = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Reprendre la dernière préparation" }));
    fireEvent.change(exclusions(), { target: { value: "RDC, Zone 3" } });
    await act(async () => { finishReload(success(original)); });
    expect(exclusions()).toHaveValue("RDC, Zone 3");
    expect(screen.getByText(/modifiée pendant le chargement/)).toBeInTheDocument();
    expect(actions.save).toHaveBeenCalledTimes(1);
  });

  it("shows a deduced draft as unsaved and leaves source verification pending", async () => {
    stored = buildDeducedTakeoffPreparation({ sources: [{ ...SOURCE, confirmed: false }], planSetId: PLAN_SET_ID });
    actions.load.mockResolvedValue(success({ ...state(), revision: null, needsSave: true }));
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    expect(await screen.findByText("Préparation à enregistrer")).toBeInTheDocument();
    openStep("Vérifier et lancer");
    expect(screen.getByRole("checkbox", { name: "Je confirme ce récapitulatif" })).not.toBeChecked();
    expect(screen.queryByText("Préparation enregistrée")).not.toBeInTheDocument();
    expect(actions.save).not.toHaveBeenCalled();
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("keeps one version of a plan when the member's revision choices go round in a circle", async () => {
    const revisions = ["A", "B", "C"].map((index) => ({ ...SOURCE, document_id: `plan-${index}`, document_name: `Plan rev ${index}.pdf`,
      revision: index, source_version: `version-${index}`, content_hash: index.toLowerCase().repeat(64) }));
    availableSources = revisions;
    stored = buildDeducedTakeoffPreparation({ sources: revisions, planSetId: PLAN_SET_ID });
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    const pair = (left: string, right: string) => screen.getAllByRole("group", { name: "Quelle version retenir ?" })
      .find((group) => within(group).queryByText(new RegExp(`^Plan rev ${left}[.]pdf`)) && within(group).queryByText(new RegExp(`^Plan rev ${right}[.]pdf`)))!;
    fireEvent.click(within(pair("A", "B")).getByRole("button", { name: "Retenir Plan rev A.pdf" }));
    fireEvent.click(within(pair("B", "C")).getByRole("button", { name: "Retenir Plan rev B.pdf" }));
    fireEvent.click(within(pair("A", "C")).getByRole("button", { name: "Retenir Plan rev C.pdf" }));
    await waitFor(() => expect(actions.save).toHaveBeenCalled());
    const saved = actions.save.mock.lastCall![0].draft as TakeoffPreparation;
    expect(resolveDeducedPlanVersions(saved).sources.filter(({ active }) => active).map(({ document_name }) => document_name)).toEqual(["Plan rev C.pdf"]);
    expect(within(pair("B", "C")).getByRole("button", { name: "Retenir Plan rev B.pdf" })).toHaveAttribute("aria-pressed", "false");
  });

  it("asks for a new click when the ChatGPT selection changed after the recap, then confirms the new one", async () => {
    const shown = { model: "modele-a", reasoningEffort: "medium", fingerprint: "a".repeat(64) };
    const changed = { model: "modele-b", reasoningEffort: "high", fingerprint: "b".repeat(64) };
    actions.chatGpt.mockResolvedValueOnce(shown).mockResolvedValueOnce(success(changed));
    const message = "Le compte, le modèle ou l’effort ChatGPT a changé. Vérifiez la sélection affichée et confirmez de nouveau.";
    const confirmed = actions.confirm.getMockImplementation()!;
    actions.confirm.mockResolvedValueOnce({ ok: false, error: { status: 409, code: "TAKEOFF_CHATGPT_SELECTION_CHANGED", message, retryable: false } })
      .mockImplementation(confirmed);
    const onLaunch = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    await steps();
    openStep("Vérifier et lancer");
    fireEvent.click(launchButton());
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(actions.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ expectedExecutionFingerprint: shown.fingerprint }));
    expect(onLaunch).not.toHaveBeenCalled();
    await waitFor(() => expect(launchButton()).toBeEnabled());
    fireEvent.click(launchButton());
    await waitFor(() => expect(onLaunch).toHaveBeenCalled());
    expect(actions.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ expectedExecutionFingerprint: changed.fingerprint }));
  });

  it("shows a piece that left the dossier and removes it from the preparation", async () => {
    const other = { ...SOURCE, document_id: "plan-2", document_name: "Plan plomberie R+2.pdf", source_version: "version-b" };
    const missing = { ...SOURCE, source_version: "", content_hash: null, active: false };
    availableSources = [other];
    stored = buildDeducedTakeoffPreparation({ sources: [other], planSetId: PLAN_SET_ID });
    stored.sources = [missing, ...stored.sources];
    stored.plan_revision_decisions = [];
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    expect(screen.getByText("Cette pièce n'est plus dans le dossier.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: `Retirer ${SOURCE.document_name} de la préparation` }));
    expect(screen.queryByText("Cette pièce n'est plus dans le dossier.")).not.toBeInTheDocument();
    await waitFor(() => expect(actions.save).toHaveBeenCalled());
    const saved = actions.save.mock.lastCall![0].draft as TakeoffPreparation;
    expect(saved.sources.map(({ document_id }) => document_id)).toEqual(["plan-2"]);
    expect(screen.queryByRole("button", { name: `Retirer ${other.document_name} de la préparation` })).not.toBeInTheDocument();
  });

  it.each([["Garder l'indice A", { revision: "A", revision_reading_settled: "B" }], ["Retenir l'indice B", { revision: "B", revision_reading_settled: "B" }]] as const)(
    "lets the member settle a title-block index that differs from the retained one (%s)", async (choice, expected) => {
      stored = buildDeducedTakeoffPreparation({ sources: [{ ...SOURCE, plan_identity: { number: null, building: null, level: null, discipline: null, revision: "B" } }], planSetId: PLAN_SET_ID });
      render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
      await steps();
      const held = () => screen.queryByRole("list", { name: "Pour lancer le métré" });
      expect(held()).toHaveTextContent(/Le cartouche de « Plan plomberie R\+1[.]pdf » indique l’indice B/);
      fireEvent.click(screen.getByRole("button", { name: choice }));
        await waitFor(() => expect(actions.save).toHaveBeenCalled());
      const saved = (actions.save.mock.lastCall![0].draft as TakeoffPreparation).sources[0];
      expect(saved).toMatchObject(expected);
      expect(held()).not.toBeInTheDocument();
    });

  it("proposes the page triage of an untouched deduced draft without a manual save first", async () => {
    const storedPlan = { ...SOURCE, file_path: "tenant/plans/plan-1.pdf" };
    availableSources = [storedPlan];
    stored = buildDeducedTakeoffPreparation({ sources: [storedPlan], planSetId: PLAN_SET_ID });
    actions.load.mockResolvedValueOnce(success({ ...state(), revision: null, needsSave: true }));
    actions.triageAvailability.mockResolvedValue(success({ status: "available", message: "Tri disponible.", model: "gpt-6-luna", max_pages: 60 }));
    actions.triage.mockImplementation(async () => success({ state: state(), outcome: { message: "Pages proposées.", stop_reason: null } }));
    // The first save of a deduced draft has no revision to compare.
    actions.save.mockImplementationOnce(async ({ draft, expectedRevision }) => {
      if (expectedRevision !== null) throw new Error("La préparation a changé.");
      stored = structuredClone(draft);
      storedRevision = 6;
      return success(state());
    });
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    fireEvent.click(screen.getByRole("button", { name: "Proposer le tri des pages" }));
    await waitFor(() => expect(actions.triage).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 6, documentId: SOURCE.document_id })));
    expect(actions.save).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("La préparation n'est pas enregistrée.")).not.toBeInTheDocument();
  });

  it("says under each reference that the CCTP gives its prescription alone and the DPGF compares after the measure", async () => {
    const dpgf = takeoffPreparationSourceSchema.parse({ ...SOURCE, document_id: "dpgf-1", document_name: "DPGF plomberie.csv", kind: "dpgf",
      source_version: "dpgf-a" });
    const cctp = takeoffPreparationSourceSchema.parse({ ...SOURCE, document_id: "cctp-1", document_name: "CCTP plomberie.pdf", kind: "cctp",
      source_version: "cctp-a" });
    const prescription = "Seule sa prescription technique est transmise au lecteur de plans.";
    stored.sources = [SOURCE, cctp, dpgf];
    availableSources = [SOURCE, cctp, dpgf];
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    for (const role of [prescription,
      "Utilisée après la mesure pour comparer, une fois importée. Non transmise au lecteur de plans."]) {
      expect(screen.getAllByText(role)).toHaveLength(1);
    }
  });

  it("includes the selected building in the recap", async () => {
    stored.scope.buildings = ["Bâtiment Ouest"];
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    openStep("Vérifier et lancer");
    expect(screen.getByRole("region", { name: "Ce que vous lancez" })).toHaveTextContent("Bâtiment Ouest");
  });

  it("clears the displayed preparation immediately when the active tenant changes", async () => {
    const profile: UserProfile = { id: "user-a", full_name: "User", phone: null, job_title: null, work_email: null, role: "admin", ui_mode: "simplified", tenant_id: "tenant-a", tenant_role: "admin" };
    let resolveLoad: (value: unknown) => void = () => undefined;
    actions.load.mockResolvedValueOnce(success(state())).mockImplementationOnce(() => new Promise((resolve) => { resolveLoad = resolve; }));
    function SwitchTenant() {
      const { setProfile } = useUserContext();
      return <button type="button" onClick={() => setProfile({ ...profile, tenant_id: "tenant-b" })}>Changer d&apos;organisation</button>;
    }
    render(<UserProvider initialUserEmail="user@example.test" initialProfile={profile}><SwitchTenant /><TakeoffPreparationPanel {...props} onLaunch={vi.fn()} /></UserProvider>);
    expect(await steps()).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Changer d'organisation" }));
    expect(screen.queryByRole("navigation", { name: "Étapes de préparation du métré" })).not.toBeInTheDocument();
    expect(screen.getByText("Chargement de la préparation…")).toBeInTheDocument();
    resolveLoad({ ok: false, error: { status: 403, code: "FORBIDDEN", message: "Affaire inaccessible dans cette organisation.", retryable: false } });
    expect(await screen.findByText("Affaire inaccessible dans cette organisation.")).toBeInTheDocument();
    expect(actions.save).not.toHaveBeenCalled();
  });

  it("reuses the confirmed receipt for a retry and explicitly renews unchanged answers for an intentional new analysis", async () => {
    storedConfirmedAt = "2026-10-29T12:00:00Z";
    const original = structuredClone(stored);
    const onLaunch = vi.fn().mockRejectedValue(new Error("Traitement indisponible"));
    const { rerender } = render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    await steps();
    openStep("Vérifier et lancer");
    fireEvent.click(launchButton());
    await waitFor(() => expect(onLaunch).toHaveBeenLastCalledWith(5, 1));
    expect(actions.save).not.toHaveBeenCalled();
    expect(actions.confirm).toHaveBeenLastCalledWith({ projectId: PROJECT_ID, expectedRevision: 5 });
    fireEvent.click(screen.getByRole("button", { name: "Réglages avancés" }));
    expect(screen.getByText("Conserve vos réponses.")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Préparer une nouvelle analyse" }));
    await waitFor(() => expect(actions.save).toHaveBeenCalledTimes(1));
    expect(stored).toEqual({ ...original, objective_confirmed: false, sources: original.sources.map((source) => ({ ...source, confirmed: false })),
      scope: { ...original.scope, confirmed: false }, conventions: { ...original.conventions, confirmed: false }, destination: { ...original.destination, confirmed: false } });
    expect(storedConfirmedAt).toBeNull();
    expect(await screen.findByText(/Nouvelle préparation enregistrée/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Préparer une nouvelle analyse" })).not.toBeInTheDocument();

    openStep("Vérifier et lancer");
    expect(launchButton()).toBeDisabled();
    validate();
    fireEvent.click(launchButton());
    await waitFor(() => expect(onLaunch).toHaveBeenLastCalledWith(8, 1));
    expect(actions.confirm).toHaveBeenLastCalledWith({ projectId: PROJECT_ID, expectedRevision: 7 });
    expect(stored).toEqual(original);

    const nextSetId = "44444444-4444-4444-8444-444444444444";
    const nextDraft = buildDeducedTakeoffPreparation({ sources: [{ ...SOURCE, plan_set_id: nextSetId }], planSetId: nextSetId });
    actions.load.mockResolvedValueOnce(success({ ...state(), draft: nextDraft, confirmedAt: null, needsSave: true }));
    rerender(<TakeoffPreparationPanel {...props} planSetId={nextSetId} onLaunch={onLaunch} />);
    expect(await screen.findByText("Préparation à enregistrer")).toBeInTheDocument();
    expect(screen.queryByText(/Nouvelle préparation enregistrée/)).not.toBeInTheDocument();
  });

  it("keeps the confirmation revision after a failed launch, then saves new exclusions without a stale-write error", async () => {
    const onLaunch = vi.fn().mockRejectedValue(new Error("Traitement indisponible"));
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    await steps();
    openStep("Vérifier et lancer");
    fireEvent.click(launchButton());
    expect(await screen.findByText("Impossible de confirmer le lancement. Vos réponses sont conservées.")).toBeInTheDocument();
    openStep("Plans et périmètre");
    fireEvent.change(exclusions(), { target: { value: "RDC, Zone 2" } });
    await waitFor(() => expect(actions.save).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: 6, draft: expect.objectContaining({ scope: expect.objectContaining({ exclusions: ["RDC", "Zone 2"], confirmed: false }) }) })));
    openStep("Vérifier et lancer");
    expect(screen.getByRole("checkbox", { name: "Je confirme ce récapitulatif" })).not.toBeChecked();
  });

  // N26: « 1-2 » was read as an invalid page, saved as page -1, shown « p. -1 » and refused by the server as a whole.
  it("retains a range as its pages, and never saves an entry that names none nor lets it launch or be left", async () => {
    stored = { ...stored, sources: [{ ...SOURCE, page_count: 3 }] };
    availableSources = stored.sources;
    const onRegisterSave = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} onRegisterSave={onRegisterSave} />);
    await steps();
    openStep("Vérifier et lancer");
    expect(launchButton()).toBeEnabled();
    openStep("Plans et périmètre");
    fireEvent.click(screen.getByRole("button", { name: `Choisir les pages de ${SOURCE.document_name}` }));
    const pages = () => screen.getByRole("textbox", { name: `Pages de ${SOURCE.document_name}` });
    const savedPages = (from: number) => actions.save.mock.calls.slice(from).map(([{ draft }]) => draft.sources[0].pages);

    fireEvent.change(pages(), { target: { value: "1-2" } });
    expect(pages()).not.toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(savedPages(0).at(-1)).toEqual([1, 2]));
    const afterRange = actions.save.mock.calls.length;

    // Past the end of the piece, then not a page: the field says why, every save keeps pages 1 and 2, the launch waits.
    for (const [value, reason] of [["1-4", "« 1-4 » dépasse la dernière page de la pièce (3)."], ["1-2, x", "« x » n'est ni une page ni une plage de pages."]]) {
      fireEvent.change(pages(), { target: { value } });
      expect(pages()).toHaveValue(value);
      expect(pages()).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByText(`${reason} Corrigez la saisie pour lancer le métré.`)).toBeInTheDocument();
    }
    // Nothing changed since 1-2: no save is due, and any that went out kept 1 and 2.
    expect(savedPages(afterRange).every((saved) => JSON.stringify(saved) === "[1,2]")).toBe(true);
    expect(stored.sources[0]!.pages).toEqual([1, 2]);

    // Leaving, closing or resuming saves through the registered save: it refuses, names the field, and sends nothing.
    const registered = onRegisterSave.mock.calls.at(-1)![0] as () => Promise<number | null>;
    const before = actions.save.mock.calls.length;
    await expect(registered()).rejects.toThrow(`Pages de « ${SOURCE.document_name} » : « x » n'est ni une page ni une plage de pages. Corrigez ou videz ce champ pour continuer.`);
    expect(actions.save.mock.calls.length).toBe(before);

    // The recap confirmed again (a page change reopens it): the refused entry alone holds the launch, and says so.
    validate();
    expect(launchButton()).toBeDisabled();
    expect(screen.getByRole("list", { name: "Pour lancer le métré" }))
      .toHaveTextContent(`Pages de « ${SOURCE.document_name} » : « x » n'est ni une page ni une plage de pages.`);

    // Corrected, from another step: the field shows what was typed, the launch and the registered save are back.
    openStep("Plans et périmètre");
    expect(pages()).toHaveValue("1-2, x");
    fireEvent.change(pages(), { target: { value: "2 à 3" } });
    await waitFor(() => expect(savedPages(0).at(-1)).toEqual([2, 3]));
    await waitFor(() => expect(registered()).resolves.not.toThrow());
    validate();
    await waitFor(() => expect(launchButton()).toBeEnabled());
  });
});

describe("the AI card of a sheet, before the launch", () => {
  const offer = () => screen.queryByRole("button", { name: /^Fiche de l'IA/ });

  it("draws and reads nothing where the company does not have it", async () => {
    render(<SWRConfig value={{ provider: () => new Map() }}><TakeoffPreparationPanel {...props} onLaunch={vi.fn()} /></SWRConfig>);
    await steps();
    validate();
    expect(launchButton()).toBeEnabled();
    // Its code would have come by now: the other cases wait for it.
    await act(async () => { await import("./sheet-look/SheetCardOffer"); });
    expect(offer()).toBeNull();
    expect(sheetLooks.fetchSheetLooks).not.toHaveBeenCalled();
  });

  it.each([
    ["none was asked", [], null],
    ["one is under way", [{ id: PREDECESSOR_ID, planFileId: SOURCE.document_id, page: 1, state: "sent", failure: null, named: null, held: null, costEuroCents: null, finishedAt: null }], null],
    ["its price is being computed", [], () => new Promise(() => undefined)],
    ["its price could not be computed", [], () => Promise.reject(new Error("offline"))],
  ] as const)("never holds the launch: %s", async (_state, looks, price) => {
    actions.sheetCard.mockReturnValue(true);
    sheetLooks.fetchSheetLooks.mockResolvedValue(looks);
    const onLaunch = vi.fn().mockResolvedValue(undefined);
    render(<SWRConfig value={{ provider: () => new Map() }}><TakeoffPreparationPanel {...props} onLaunch={onLaunch} /></SWRConfig>);
    await steps();
    expect(offer()).toBeNull();
    validate();
    const line = await screen.findByRole("button", { name: /^Fiche de l'IA/ });
    expect(line).toHaveAttribute("aria-expanded", "false");
    if (price) {
      sheetLooks.previewSheetCards.mockImplementation(price);
      fireEvent.click(line);
      fireEvent.click(await screen.findByRole("button", { name: "Voir le prix" }));
      expect(sheetLooks.previewSheetCards).toHaveBeenCalledOnce();
    }
    expect(launchButton()).toBeEnabled();
    fireEvent.click(launchButton());
    await waitFor(() => expect(onLaunch).toHaveBeenCalledOnce());
  });

  it("keeps what is under way when the person goes back a step", async () => {
    actions.sheetCard.mockReturnValue(true);
    sheetLooks.fetchSheetLooks.mockResolvedValue([]);
    sheetLooks.previewSheetCards.mockReturnValue(new Promise(() => undefined));
    render(<SWRConfig value={{ provider: () => new Map() }}><TakeoffPreparationPanel {...props} onLaunch={vi.fn()} /></SWRConfig>);
    await steps();
    expect(sheetLooks.fetchSheetLooks).not.toHaveBeenCalled();
    openStep("Vérifier et lancer");
    fireEvent.click(await screen.findByRole("button", { name: /^Fiche de l'IA/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Voir le prix" }));
    openStep("Plans et périmètre");
    expect(offer()).toBeNull();
    openStep("Vérifier et lancer");
    expect(screen.getByRole("button", { name: /^Calcul du prix/ })).toBeVisible();
    expect(sheetLooks.previewSheetCards).toHaveBeenCalledOnce();
  });

  it("offers only the plans this launch reads", async () => {
    actions.sheetCard.mockReturnValue(true);
    sheetLooks.fetchSheetLooks.mockResolvedValue([]);
    stored.sources = availableSources = [SOURCE, SECOND_PLAN];
    render(<SWRConfig value={{ provider: () => new Map() }}><TakeoffPreparationPanel {...props} planChoice="required" relaunchPlans={{ ...relaunchPlans, defaultIds: [SECOND_PLAN.document_id] }} onLaunch={vi.fn()} /></SWRConfig>);
    await steps();
    openStep("Vérifier et lancer");
    fireEvent.click(await screen.findByRole("button", { name: /^Fiche de l'IA/ }));
    expect(within(screen.getByRole("list", { name: "Feuilles" })).getAllByRole("listitem").map((sheet) => sheet.textContent)).toEqual(["Plan plomberie R+2"]);
  });

  it("says that the card is for the next launch while a takeoff runs", async () => {
    actions.sheetCard.mockReturnValue(true);
    sheetLooks.fetchSheetLooks.mockResolvedValue([{ id: PREDECESSOR_ID, planFileId: SOURCE.document_id, page: 1, state: "sent", failure: null, named: null, held: null, costEuroCents: null, finishedAt: null }]);
    render(<SWRConfig value={{ provider: () => new Map() }}><TakeoffPreparationPanel {...props} onLaunch={vi.fn()} launchDisabled
      launchWaiting={{ label: "En cours", itemList: false, reason: null, running: { progress: null } }} /></SWRConfig>);
    await steps();
    openStep("Vérifier et lancer");
    expect(await screen.findByText(/La fiche servira au prochain métré/)).toBeVisible();
  });

  it("asks for its code only where the company has it, and launches without it when it does not come", async () => {
    vi.resetModules();
    const code = vi.fn(() => { throw new Error("offline"); });
    vi.doMock("./sheet-look/SheetCardOffer", code);
    try {
      const { TakeoffPreparationPanel: Panel } = await import("./TakeoffPreparationPanel");
      for (const offered of [false, true]) {
        actions.sheetCard.mockReturnValue(offered);
        render(<SWRConfig value={{ provider: () => new Map() }}><Panel {...props} onLaunch={vi.fn()} /></SWRConfig>);
        await steps();
        validate();
        if (!offered) expect(code).not.toHaveBeenCalled();
        // The panel asked for it just now: it hears in here that it does not come.
        else await act(() => expect(import("./sheet-look/SheetCardOffer")).rejects.toThrow());
        expect(launchButton()).toBeEnabled();
        cleanup();
      }
    } finally {
      vi.doUnmock("./sheet-look/SheetCardOffer");
      vi.resetModules();
    }
  });
});

describe("TakeoffPreparationPanel first load bound (#723)", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });

  function heldLoads() {
    const answers: Array<(value: unknown) => void> = [];
    actions.load.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    return answers;
  }

  async function passBound() {
    await act(async () => { vi.advanceTimersByTime(PREPARATION_LOAD_TIMEOUT_MS); });
  }

  it("offers its retry instead of loading forever when the first load does not answer", async () => {
    heldLoads();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    expect(screen.getByText("Chargement de la préparation…")).toBeInTheDocument();
    // A margin of one second: the fake clock also follows real time (shouldAdvanceTime).
    await act(async () => { vi.advanceTimersByTime(PREPARATION_LOAD_TIMEOUT_MS - 1_000); });
    expect(screen.getByText("Chargement de la préparation…")).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(1_000); });
    expect(screen.queryByText("Chargement de la préparation…")).not.toBeInTheDocument();
    expect(screen.getByText(PREPARATION_LOAD_TIMEOUT_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer le chargement" })).toBeInTheDocument();
    expect(actions.save).not.toHaveBeenCalled();
  });

  it("fills the panel with a first answer that arrives after the bound", async () => {
    const answers = heldLoads();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await waitFor(() => expect(answers).toHaveLength(1));
    await passBound();
    expect(screen.getByText(PREPARATION_LOAD_TIMEOUT_MESSAGE)).toBeInTheDocument();
    answers[0](success(state()));
    expect(await steps()).toBeInTheDocument();
    expect(screen.queryByText(PREPARATION_LOAD_TIMEOUT_MESSAGE)).not.toBeInTheDocument();
  });

  it("waits on retry for the first load still on its way rather than sending another", async () => {
    const answers = heldLoads();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await waitFor(() => expect(answers).toHaveLength(1));
    await passBound();
    fireEvent.click(screen.getByRole("button", { name: "Réessayer le chargement" }));
    expect(screen.getByText("Chargement de la préparation…")).toBeInTheDocument();
    answers[0](success(state()));
    expect(await steps()).toBeInTheDocument();
    expect(actions.load).toHaveBeenCalledTimes(1);
  });

  it("sends a new load on retry once the timed-out first one has answered with an error", async () => {
    const answers = heldLoads();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await waitFor(() => expect(answers).toHaveLength(1));
    await passBound();
    answers[0]({ ok: false, error: { status: 500, code: "LATE", message: "Réponse tardive du premier chargement.", retryable: true } });
    expect(await screen.findByText("Réponse tardive du premier chargement.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Réessayer le chargement" }));
    await waitFor(() => expect(answers).toHaveLength(2));
    answers[1](success(state()));
    expect(await steps()).toBeInTheDocument();
  });

  it("never bounds a reload of a panel that already shows a draft", async () => {
    actions.save.mockRejectedValueOnce(new Error("Save failed"));
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    expect(await steps()).toBeInTheDocument();
    fireEvent.change(exclusions(), { target: { value: "RDC, Zone 2" } });
    await screen.findByText(/L.enregistrement a échoué/);
    const answers = heldLoads();
    fireEvent.click(screen.getByRole("button", { name: "Reprendre la dernière préparation" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    await passBound();
    expect(screen.queryByText(PREPARATION_LOAD_TIMEOUT_MESSAGE)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Exclusions")).toBeInTheDocument();
  });

  it("leaves a loaded panel alone past the bound", async () => {
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    expect(await steps()).toBeInTheDocument();
    await passBound();
    await passBound();
    expect(screen.queryByText(PREPARATION_LOAD_TIMEOUT_MESSAGE)).not.toBeInTheDocument();
    expect(await steps()).toBeInTheDocument();
  });
});
