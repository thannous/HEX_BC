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
  launchPreparedTakeoffFromPlanSetAction: vi.fn(),
  launchPreparedTakeoffFromSourceVersionPlanSetAction: vi.fn(),
  relaunchTakeoffAction: relaunch,
}));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({}) }));
vi.mock("@/app/dashboard/affaires/_actions/intake", () => ({ readAffaireBriefChoices: readBriefNotice }));
vi.mock("@/lib/takeoff/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/takeoff/client")>(),
  fetchPlanSetsForProject: async () => [],
}));

// Each part of the panel's one read has its own mock, as each part fails on its own on the server.
const actions = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), confirm: vi.fn(), assist: vi.fn(), profiles: vi.fn(), saveProfile: vi.fn(), preview: vi.fn(), triageAvailability: vi.fn(), chatGpt: vi.fn(), triage: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-preparation", () => ({
  loadTakeoffPreparationPanelAction: async (projectId: string) => {
    const [preparation, profiles, pageTriage, chatGpt] = await Promise.all([actions.load(projectId), actions.profiles(), actions.triageAvailability(projectId), actions.chatGpt()]);
    return { preparation, profiles, pageTriage, chatGpt };
  },
  loadTakeoffExecutionPreviewAction: actions.chatGpt,
  saveTakeoffPreparationAction: actions.save,
  confirmTakeoffPreparationAction: actions.confirm,
  assistTakeoffPreparationAction: actions.assist,
  saveTakeoffPreparationProfileAction: actions.saveProfile,
  getTakeoffPreparationSourcePreviewAction: actions.preview,
  proposeTakeoffPageTriageAction: actions.triage,
}));

const pageContributions = vi.hoisted(() => ({ job: vi.fn(), launch: vi.fn() }));
vi.mock("@/lib/takeoff/page-contributions-client", () => ({
  fetchTakeoffJobPageContributions: pageContributions.job,
  fetchLaunchPageContributions: pageContributions.launch,
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "22222222-2222-4222-8222-222222222222";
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
  const draft = createEmptyTakeoffPreparation({ estimateVersionId: VERSION_ID });
  return { ...draft, processing: { level: "C", provider: "chatgpt" }, objective: "count", objective_confirmed: true, scope: { ...draft.scope, lots: ["Plomberie"], levels: ["R+1"], zones: ["Zone 1"], exclusions: ["RDC"], confirmed: true }, sources: [SOURCE], conventions: { ...draft.conventions, unit: "u", measurement_basis: "documented", confirmed: true }, destination: { ...draft.destination, kind: "estimate_review", reviewer: "Chargé d'affaires", confirmed: true } };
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
  for (const mock of [...Object.values(actions), ...Object.values(pageContributions)]) mock.mockReset();
  pageContributions.launch.mockResolvedValue({ version_id: VERSION_ID, pages: [], jobs: [], unidentified_item_ids: [], other_takeoff_line_count: 0 });
  stored = completePreparation();
  storedRevision = 5;
  storedConfirmedAt = null;
  availableSources = [SOURCE];
  actions.chatGpt.mockResolvedValue(null);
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
  actions.triageAvailability.mockResolvedValue(success({ status: "disabled", message: "Decisions n’est pas activé pour le métré.", model: "gpt-6-luna", max_pages: 60 }));
});
afterEach(cleanup);

const props = { projectId: PROJECT_ID, planSetId: PLAN_SET_ID, estimateVersionId: VERSION_ID };

async function openOptions() {
  const options = await screen.findByRole("button", { name: "Options du métré" });
  if (options.getAttribute("aria-expanded") !== "true") fireEvent.click(options);
}

async function validateDialog(user: ReturnType<typeof userEvent.setup>) {
  const steps = [
    [/Mes documents/, /^Je confirme les documents/],
    [/Ce que je veux mesurer/, /^Je confirme (cet objectif|ces objectifs)$/, /^Je confirme ce périmètre$/],
    [/Points à préciser/, /^Je confirme l’unité, la base de mesure/],
    [/Vérifier et lancer/, /^Je confirme : résultats/],
  ];
  for (const [title, ...labels] of steps) {
    await user.click(screen.getByRole("button", { name: title }));
    for (const name of labels) {
      const checkbox = screen.getByRole<HTMLInputElement>("checkbox", { name });
      if (!checkbox.checked) await user.click(checkbox);
    }
  }
}

describe("TakeoffPreparationPanel", () => {
  it("saves an indicative estimation after switching from a specific measurement", async () => {
    stored.objective = null;
    stored.objective_confirmed = false;
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} asPage onLaunch={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: /Postes et mesures$/ }));
    await user.click(screen.getByRole("radio", { name: /Choisir les mesures/ }));
    await user.click(screen.getByRole("checkbox", { name: "Compter les équipements" }));
    await user.click(screen.getByRole("radio", { name: /Produire une estimation avec hypothèses/ }));

    // The page saves on its own a moment after a change.
    await waitFor(() => expect(stored.objective).toBe("estimate"), { timeout: 3000 });
    expect(stored.conventions.uncertainty_policy).toBeUndefined();
  });

  it("returns to takeoff when the first preparation load fails", async () => {
    const message = "La préparation n’a pas pu être lue.";
    actions.load.mockResolvedValue({ ok: false, error: { status: 500, code: "INTERNAL_ERROR", retryable: true, message } });
    const onOptionsClose = vi.fn();
    render(<SWRConfig value={{ provider: () => new Map() }}>
      <AffaireTakeoffZone projectId={PROJECT_ID} initialOptionsOpen onOptionsClose={onOptionsClose}
        initialData={{ active: false, canOperate: true, confirmedWithoutRequest: false,
          request: null, dossierChangedSinceAnalysis: null, latestJob: null, latestReview: null, latestEnd: null,
          unrequestedRunning: false, viewer: { tenantId: "tenant", userId: "user" } }}
        dossier="confirmed" canOperate planFileCount={1} availableVersions={[]}
        currentVersion={{ id: VERSION_ID, status: "draft", versionNumber: 1 }}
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
    render(<TakeoffPreparationPanel {...props} asPage launchDisabled onLaunch={vi.fn()}
      launchNotice="Le payeur a changé de clé API."
      launchRecovery={<button type="button">Confirmer la reprise</button>} />);

    await userEvent.setup().click(await screen.findByRole("button", { name: /Vérifier et lancer/ }));
    const launch = within(screen.getByRole("region", { name: "Lancement" }));
    expect(launch.getByRole("button", { name: "Confirmer la reprise" })).toBeVisible();
    expect(launch.queryByRole("button", { name: "Lancer le métré" })).not.toBeInTheDocument();
    expect(screen.getByText("Le payeur a changé de clé API.")).toBeVisible();
    expect(readPayment).not.toHaveBeenCalled();
  });

  it("shows the key profile defaults and seals the changed model and effort for one launch", async () => {
    const defaults = fixtureTakeoffPaymentOptions();
    readPayment.mockResolvedValue(defaults);
    actions.chatGpt.mockImplementation(async (input) => input ? success({ fingerprint: "c".repeat(64) }) : null);
    const onLaunch = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    expect(await screen.findByLabelText("Source IA")).toHaveValue("personal_api_key");
    expect(screen.getByLabelText("Modèle")).toHaveValue("gpt-6.1-sol");
    expect(screen.getByText(/Plafond pour cette demande.*25.*US/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Modèle"), { target: { value: "gpt-6.2-sol" } });
    fireEvent.change(screen.getByLabelText(/effort|raisonnement/i), { target: { value: "high" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmer et lancer le métré" }));
    const choice = { source: "personal_api_key", model: "gpt-6.2-sol", effort: "high", expectedConnectionId: FIXTURE_KEY_CONNECTION, expectedMaxCostCents: 2500 };
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(6, 1, undefined, choice));
    expect(actions.confirm).toHaveBeenCalledWith(expect.objectContaining({ paymentChoice: choice, expectedExecutionFingerprint: "c".repeat(64) }));
    expect(actions.saveProfile).not.toHaveBeenCalled();
    cleanup();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    expect(await screen.findByLabelText("Modèle")).toHaveValue("gpt-6.1-sol");
  });

  it("keeps the existing preparation confirmation on an untouched ChatGPT default", async () => {
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("chatgpt_plan"));
    actions.chatGpt.mockResolvedValue({ model: "modele-forfait", reasoningEffort: "medium", fingerprint: "d".repeat(64) });
    const onLaunch = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    expect(await screen.findByLabelText("Source IA")).toHaveValue("chatgpt_plan");
    fireEvent.click(screen.getByRole("button", { name: "Confirmer et lancer le métré" }));
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(6, 1));
    expect(actions.confirm).toHaveBeenCalledWith({ projectId: PROJECT_ID, expectedRevision: 5, expectedExecutionFingerprint: "d".repeat(64), combineIdenticalPlans: true });
  });

  // The dashboard renders with the payer of Mon profil: a launch on the plan never depends on reading the options.
  const UNREADABLE = { ok: false, error: { status: 500, code: "INTERNAL_ERROR", message: "Les réglages IA du métré n’ont pas pu être lus.", retryable: false } } as const;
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
  ] as const)("launches on the plan exactly as before when the payment options %s", async (label, read) => {
    readPayment.mockImplementation(read);
    actions.chatGpt.mockResolvedValue(PLAN_SUMMARY);
    const onLaunch = renderInDashboard("chatgpt_plan");
    const launch = await screen.findByRole("button", { name: "Confirmer et lancer le métré" });
    await waitFor(() => expect(launch).toBeEnabled());
    expect(screen.getByText(/modele-forfait · Effort moyen\./)).toBeVisible();
    if (label === "cannot be read") {
      expect(await screen.findByText(/n’ont pas pu être lus\. Vous pouvez lancer avec votre forfait ChatGPT/)).toBeVisible();
      expect(screen.getByRole("button", { name: "Recharger les réglages" })).toBeEnabled();
    }
    fireEvent.click(launch);
    // The calls a launch made before the settings existed: no payment choice anywhere.
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(6, 1));
    expect(actions.confirm).toHaveBeenCalledWith({ projectId: PROJECT_ID, expectedRevision: 5, expectedExecutionFingerprint: "d".repeat(64), combineIdenticalPlans: true });
    expect(actions.chatGpt).not.toHaveBeenCalledWith(expect.objectContaining({ paymentChoice: expect.anything() }));
  });

  it.each([["personal_api_key", "Analyse détaillée avec votre clé API OpenAI", /Votre source IA par défaut est votre clé API OpenAI/],
    [null, "Analyse détaillée avec votre forfait ChatGPT", /Rechargez les réglages avant de lancer\./],
  ] as const)("does not launch on the plan in place of a profile on %s whose options cannot be read", async (page, title, message) => {
    readPayment.mockResolvedValue(UNREADABLE);
    actions.chatGpt.mockResolvedValue(PLAN_SUMMARY);
    const onLaunch = renderInDashboard(page);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByText(title)).toBeVisible();
    const launch = screen.getByRole("button", { name: "Confirmer et lancer le métré" });
    expect(launch).toBeDisabled();
    fireEvent.click(launch);
    expect(actions.confirm).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Recharger les réglages" })).toBeEnabled();
  });

  it("shows the same effort in the summary and in the selector for an untouched plan: the one the launch sends", async () => {
    const shown = fixtureTakeoffPaymentOptions("chatgpt_plan");
    if (!shown.ok || !shown.data.options.chatgpt_plan?.ok) throw new Error("fixture");
    const plan = shown.data.options.chatgpt_plan;
    // Mon profil keeps « medium », which this model no longer offers: the validated setting is automatic.
    plan.models = plan.models.map((model) => ({ ...model, reasoningEfforts: ["low", "high"], defaultReasoningEffort: null })) as typeof plan.models;
    plan.preferences = { model: "modele-forfait", reasoningEffort: null };
    shown.data.planSetting = { model: "modele-forfait", reasoningEffort: "medium" };
    readPayment.mockResolvedValue(shown);
    actions.chatGpt.mockResolvedValue(PLAN_SUMMARY);
    const onLaunch = renderInDashboard("chatgpt_plan");
    const effort = await screen.findByLabelText("Effort de raisonnement");
    expect(effort).toHaveValue("medium");
    expect(screen.getByText(/modele-forfait · Effort moyen\./)).toBeVisible();
    // Another effort is a choice of its own: the profile's summary leaves, the selector says what is sent.
    fireEvent.change(effort, { target: { value: "high" } });
    expect(screen.queryByText(/Effort moyen/)).toBeNull();
    fireEvent.change(effort, { target: { value: "auto" } });
    actions.chatGpt.mockImplementation(async (input) => input ? success({ fingerprint: "e".repeat(64) }) : PLAN_SUMMARY);
    fireEvent.click(screen.getByRole("button", { name: "Confirmer et lancer le métré" }));
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(6, 1, undefined, expect.objectContaining({ source: "chatgpt_plan", effort: null })));
  });

  it("relaunches only the reread plan with the newly shown profile choice and ceiling", async () => {
    stored.destination = { kind: "analysis_only", estimate_version_id: null, reviewer: null, confirmed: true };
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("personal_api_key", 3100));
    const remaining = { ...relaunchPlans, currentIds: [SOURCE.document_id], defaultIds: [SOURCE.document_id] };
    readRelaunchPlans.mockReset().mockResolvedValue(success(remaining));
    relaunch.mockResolvedValue(success({ outcome: "admitted", jobId: "fictif" }));
    actions.chatGpt.mockImplementation(async (input) => input ? success({ fingerprint: "c".repeat(64) }) : null);
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <LaunchMetreDialog open onOpenChange={vi.fn()} projectId={PROJECT_ID} currentVersion={null}
        plansContext={{ defaultPlanSetId: PLAN_SET_ID }} availablePlanSets={[{ id: PLAN_SET_ID, name: "Plans plomberie", fileCount: 1 }]}
        launchMode={{ kind: "request", predecessorJobId: VERSION_ID, planDispatch: true, singlePlan: true }} />
    </SWRConfig>);
    expect(await screen.findByLabelText("Source IA")).toHaveValue("personal_api_key");
    expect(screen.getByText(/Plafond pour cette demande.*31.*US/)).toBeVisible();
    expect(screen.getByRole("checkbox", { name: /Plan plomberie R\+1/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Relancer 1 plan avec ma clé API" }));
    await waitFor(() => expect(relaunch).toHaveBeenCalledWith(expect.objectContaining({ predecessorJobId: VERSION_ID,
      planFileIds: [SOURCE.document_id], paymentChoice: { source: "personal_api_key", model: "gpt-6.1-sol", effort: "medium",
        expectedConnectionId: FIXTURE_KEY_CONNECTION, expectedMaxCostCents: 3100 } })));
  });
  it("keeps the member's unticked plan and launch count during and after reconnecting", async () => {
    stored.destination = { kind: "analysis_only", estimate_version_id: null, reviewer: null, confirmed: true };
    stored.sources = [SOURCE, SECOND_PLAN];
    availableSources = stored.sources;
    let completeRefresh!: (result: ReturnType<typeof success<RelaunchPlanChoice>>) => void;
    readRelaunchPlans.mockReset().mockResolvedValueOnce(success(relaunchPlans))
      .mockImplementationOnce(() => new Promise((resolve) => { completeRefresh = resolve; }));
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <LaunchMetreDialog open onOpenChange={vi.fn()} projectId={PROJECT_ID} currentVersion={null}
        plansContext={{ defaultPlanSetId: PLAN_SET_ID }}
        availablePlanSets={[{ id: PLAN_SET_ID, name: "Plans plomberie", fileCount: 2 }]}
        launchMode={{ kind: "request", predecessorJobId: VERSION_ID, planDispatch: true }} />
    </SWRConfig>);
    const plan = () => screen.getByRole("checkbox", { name: /Plan plomberie R\+2\.pdf\s*Non lu/ });
    await screen.findByRole("button", { name: "Relancer 2 plans avec mon forfait" });
    await userEvent.setup().click(plan());
    expect(plan()).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Relancer 1 plan avec mon forfait" })).toBeDisabled();

    fireEvent(window, new Event("online"));
    await waitFor(() => expect(readRelaunchPlans).toHaveBeenCalledTimes(2));
    expect(plan()).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Relancer 1 plan avec mon forfait" })).toBeDisabled();

    await act(async () => { completeRefresh(success({ ...relaunchPlans, states: { ...relaunchPlans.states, [SOURCE.document_id]: "not_analysed" } })); });
    expect(screen.getByRole("checkbox", { name: /Plan plomberie R\+1\.pdf\s*Non lu/ })).toBeChecked();
    expect(plan()).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Relancer 1 plan avec mon forfait" })).toBeDisabled();
    await openOptions();
    await validateDialog(userEvent.setup());
    expect(screen.getByRole("button", { name: "Relancer 1 plan avec mon forfait" })).toBeEnabled();
  });

  // N26: a refused page entry holds the launch only for a plan this launch reads.
  it("lets a plan left out of the relaunch stop holding the launch with its refused pages", async () => {
    const user = userEvent.setup();
    stored.sources = [SOURCE, SECOND_PLAN];
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} planChoice="required" relaunchPlans={relaunchPlans} onLaunch={vi.fn()} />);
    await screen.findByRole("button", { name: "Relancer 2 plans avec mon forfait" });
    await openOptions();
    await validateDialog(user);
    expect(screen.getByRole("button", { name: "Relancer 2 plans avec mon forfait" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: /Mes documents/ }));
    fireEvent.change(screen.getByRole("textbox", { name: `Pages de ${SECOND_PLAN.document_name}` }), { target: { value: "x" } });
    await user.click(screen.getByRole("button", { name: /Vérifier et lancer/ }));
    expect(screen.getByRole("button", { name: "Relancer 2 plans avec mon forfait" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /Mes documents/ }));
    // Left out (the choice reopens the documents' confirmation, as any change of documents does): it holds no more.
    await user.click(screen.getByRole("checkbox", { name: /Plan plomberie R\+2\.pdf\s*Non lu/ }));
    await user.click(screen.getByRole("checkbox", { name: /^Je confirme les documents/ }));
    await user.click(screen.getByRole("button", { name: /Vérifier et lancer/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Relancer 1 plan avec mon forfait" })).toBeEnabled());
  });

  it("keeps unsaved options when an updated selection asks for a new click", async () => {
    stored.sources = [SOURCE, SECOND_PLAN];
    availableSources = stored.sources;
    const refresh = vi.fn().mockResolvedValue({ ...relaunchPlans, defaultIds: [SECOND_PLAN.document_id],
      states: { ...relaunchPlans.states, [SOURCE.document_id]: "analysed" } });
    const onLaunch = vi.fn();
    render(<TakeoffPreparationPanel {...props} planChoice="required" relaunchPlans={relaunchPlans}
      onRefreshRelaunchPlans={refresh} onLaunch={onLaunch} />);
    await openOptions();
    fireEvent.click(screen.getByRole("button", { name: /Ce que je veux mesurer/ }));
    fireEvent.change(screen.getByLabelText("Exclusions"), { target: { value: "RDC, Zone 3" } });
    fireEvent.click(screen.getByLabelText("Je confirme ce périmètre"));
    fireEvent.click(screen.getByRole("button", { name: /Vérifier et lancer/ }));
    fireEvent.click(screen.getByRole("button", { name: "Relancer 2 plans avec mon forfait" }));
    await screen.findByText(/La sélection a été actualisée/);
    expect(actions.confirm).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Ce que je veux mesurer/ }));
    expect(screen.getByLabelText("Exclusions")).toHaveValue("RDC, Zone 3");
  });

  // TI-682 lot D, PR 1: at the launch, the plan pages the target version already holds from an earlier takeoff are
  // named; the launch stays possible. Written before the notice existed.
  it("names the pages of the chosen plans the target version already holds, and keeps the launch open", async () => {
    pageContributions.launch.mockResolvedValue({ version_id: VERSION_ID, other_takeoff_line_count: 4, unidentified_item_ids: [],
      jobs: [{ id: "66666666-6666-4666-8666-666666666666", estimate_version_id: VERSION_ID, created_at: "2026-11-10T09:30:00.000Z", source_file_name: SOURCE.document_name }],
      pages: [{ file_name: SOURCE.document_name, page: 1, item_ids: [], earlier: [{ job_id: "66666666-6666-4666-8666-666666666666", line_count: 4, takeoff_item_ids: [] }], own_line_count: 0 }] });
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    const notice = await screen.findByRole("region", { name: "Pages déjà au devis" });
    expect(notice).toHaveTextContent("Plan plomberie R+1.pdf, page 1 : déjà au devis par le métré du 10/11/2026");
    expect(pageContributions.launch).toHaveBeenCalledWith({ estimate_version_id: VERSION_ID, documents: [
      { plan_file_id: null, content_hash: null, logical_document_id: null, file_name: SOURCE.document_name, pages: [1] }] }, expect.anything());
    expect(screen.getByRole("button", { name: "Confirmer et lancer le métré" })).toBeEnabled();
  });

  // TI-720 moved the list of business profiles from the scope step to the panel, which reads it once: a profile
  // saved on the step must stay listed when the step appears again, without a new read.
  it("keeps a profile saved on the scope step listed after leaving the step, without reading the list again", async () => {
    actions.saveProfile.mockImplementation(async ({ profile }) => success(profile));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await openOptions();
    await user.click(await screen.findByRole("button", { name: /Ce que je veux mesurer/ }));
    await user.click(screen.getByText("Réutiliser un profil métier"));
    await user.type(screen.getByLabelText("Nom du nouveau profil"), "Plomberie R+1");
    await user.click(screen.getByRole("button", { name: "Enregistrer ce cadrage comme profil" }));
    expect(await screen.findByText(/Profil enregistré/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Mes documents/ }));
    await user.click(screen.getByRole("button", { name: /Ce que je veux mesurer/ }));
    expect(screen.getByRole("option", { name: "Plomberie R+1 · version 1" })).toBeInTheDocument();
    expect(actions.profiles).toHaveBeenCalledTimes(1);
  });

  // TI-720: the panel's one read answers each part on its own. A refused profile list or page triage availability
  // names itself on its step and leaves the preparation usable.
  it("keeps the preparation usable and names the part that could not be read when one part of its read fails", async () => {
    actions.profiles.mockResolvedValue({ ok: false, error: { status: 503, code: "TAKEOFF_ACTION_UNAVAILABLE", message: "Impossible de charger les profils de préparation.", retryable: true } });
    actions.triageAvailability.mockResolvedValue({ ok: false, error: { status: 403, code: "FORBIDDEN", message: "Accès refusé.", retryable: false } });
    stored.scope = { ...stored.scope, confirmed: false };
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await openOptions();
    await user.click(await screen.findByRole("button", { name: /Mes documents/ }));
    expect(screen.getByRole("region", { name: "Tri des pages" })).toHaveTextContent("La disponibilité du tri des pages n’a pas pu être vérifiée.");
    expect(screen.getByRole("button", { name: "Proposer le tri des pages" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /Ce que je veux mesurer/ }));
    expect(screen.getByText("Impossible de charger les profils de préparation.")).toBeInTheDocument();
    await user.click(screen.getByLabelText("Je confirme ce périmètre"));
    await user.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    expect(await screen.findByText("Préparation enregistrée · révision 6")).toBeInTheDocument();
    expect(stored.scope.confirmed).toBe(true);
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
    const original = state();
    const pending: Array<(value: ReturnType<typeof success<typeof original>>) => void> = [];
    actions.load.mockImplementation(() => new Promise((resolve) => { pending.push(resolve); }));
    render(<StrictMode><TakeoffPreparationPanel {...props} onLaunch={vi.fn()} /></StrictMode>);
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => { pending[0](success(original)); });

    expect(screen.queryByRole("button", { name: "Options du métré" })).not.toBeInTheDocument();
    await act(async () => { pending[1](success(original)); });
    await openOptions();
    fireEvent.click(await screen.findByRole("button", { name: /Mes documents/ }));
    fireEvent.change(screen.getByLabelText(`Pages de ${SOURCE.document_name}`), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /Ce que je veux mesurer/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Lire des quantités documentaires" }));

    expect(screen.getByRole("checkbox", { name: "Lire des quantités documentaires" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /Mes documents/ }));
    expect(screen.getByLabelText(`Pages de ${SOURCE.document_name}`)).toHaveValue("");
  });

  it("keeps edits made while recovering a preparation and does not silently replace them", async () => {
    actions.save.mockRejectedValueOnce(new Error("Save failed"));
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Confirmer et lancer le métré" })).toBeEnabled();
    expect(screen.queryByRole("region", { name: "Tri des pages" })).not.toBeInTheDocument();
    await openOptions();
    fireEvent.click(screen.getByRole("button", { name: /Ce que je veux mesurer/ }));
    fireEvent.change(screen.getByLabelText("Exclusions"), { target: { value: "RDC, Zone 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    await screen.findByText(/L.enregistrement a échoué/);
    let finishReload: (value: ReturnType<typeof success<ReturnType<typeof state>>>) => void = () => undefined;
    const original = state();
    actions.load.mockImplementationOnce(() => new Promise((resolve) => { finishReload = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Reprendre la dernière préparation" }));
    fireEvent.change(screen.getByLabelText("Exclusions"), { target: { value: "RDC, Zone 3" } });
    await act(async () => { finishReload(success(original)); });
    expect(screen.getByLabelText("Exclusions")).toHaveValue("RDC, Zone 3");
    expect(screen.getByText(/modifiée pendant le chargement/)).toBeInTheDocument();
    expect(actions.save).toHaveBeenCalledTimes(1);
  });

  it("blocks deduced options until the member validates them in the dialog", async () => {
    stored = buildDeducedTakeoffPreparation({ sources: [SOURCE], planSetId: PLAN_SET_ID });
    actions.load.mockImplementation(async () => success({ ...state(), needsSave: true }));
    const onLaunch = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    const launch = await screen.findByRole("button", { name: "Confirmer et lancer le métré" });
    expect(screen.getByText("Tout mesurer")).toBeInTheDocument();
    expect(screen.getByText(/Unité par ouvrage/)).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(actions.save).not.toHaveBeenCalled();
    expect(launch).toBeDisabled();
    await openOptions();
    const user = userEvent.setup();
    await validateDialog(user);
    await user.click(screen.getByRole("button", { name: "Confirmer et lancer le métré" }));
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(7, 1));
    expect(actions.save).toHaveBeenCalledTimes(1);
  });

  it("shows a deduced draft as unsaved and leaves source verification pending", async () => {
    stored = buildDeducedTakeoffPreparation({ sources: [{ ...SOURCE, confirmed: false }], planSetId: PLAN_SET_ID });
    actions.load.mockResolvedValue(success({ ...state(), revision: null, needsSave: true }));
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    expect(await screen.findByText("Préparation à enregistrer")).toBeInTheDocument();
    await openOptions();
    expect(screen.getByText("Préparation à enregistrer")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /^Je confirme les documents/ })).not.toBeChecked();
    expect(screen.queryByText(/Préparation complète|Préparation enregistrée/)).not.toBeInTheDocument();
    expect(actions.save).not.toHaveBeenCalled();
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("reopens document confirmation when a grouped copy contributes different pages", async () => {
    const content_hash = "a".repeat(64);
    stored = { ...stored, provenance: buildDeducedTakeoffPreparation({ sources: [SOURCE], planSetId: PLAN_SET_ID }).provenance,
      sources: [{ ...SOURCE, content_hash, page_count: 3 }, { ...SECOND_PLAN, content_hash, page_count: 3, pages: [2] }] };
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Confirmer et lancer le métré" })).toBeEnabled();
    await openOptions();
    fireEvent.click(screen.getByRole("button", { name: /Mes documents/ }));
    const confirmation = screen.getByRole("checkbox", { name: /^Je confirme les documents/ });
    expect(confirmation).toBeChecked();
    fireEvent.change(screen.getByLabelText(`Pages de ${SECOND_PLAN.document_name}`), { target: { value: "3" } });
    expect(confirmation).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /Vérifier et lancer/ }));
    expect(screen.getByRole("button", { name: "Confirmer et lancer le métré" })).toBeDisabled();
  });

  // N26: an identical copy adds its pages to the plan read for it, so a refused entry there holds the launch and the
  // registered save as one on the plan itself would.
  it("holds the launch on a refused page entry of an identical copy, whose pages the launch reads", async () => {
    const content_hash = "a".repeat(64);
    stored = { ...stored, provenance: buildDeducedTakeoffPreparation({ sources: [SOURCE], planSetId: PLAN_SET_ID }).provenance,
      sources: [{ ...SOURCE, content_hash, page_count: 3 }, { ...SECOND_PLAN, content_hash, page_count: 3, pages: [2] }] };
    availableSources = stored.sources;
    const onRegisterSave = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} onRegisterSave={onRegisterSave} />);
    expect(await screen.findByRole("button", { name: "Confirmer et lancer le métré" })).toBeEnabled();
    await openOptions();
    fireEvent.click(screen.getByRole("button", { name: /Mes documents/ }));
    fireEvent.change(screen.getByLabelText(`Pages de ${SECOND_PLAN.document_name}`), { target: { value: "2, x" } });
    expect(screen.getByRole("checkbox", { name: /^Je confirme les documents/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /Vérifier et lancer/ }));
    expect(screen.getByRole("button", { name: "Confirmer et lancer le métré" })).toBeDisabled();
    expect(screen.getByText(`Pages de « ${SECOND_PLAN.document_name} » : « x » n’est ni une page ni une plage de pages.`)).toBeInTheDocument();
    const registered = onRegisterSave.mock.calls.at(-1)![0] as () => Promise<number | null>;
    await expect(registered()).rejects.toThrow(/Corrigez ou videz ce champ pour continuer/);
  });

  it("keeps one version of a plan when the member's revision choices go round in a circle", async () => {
    const revisions = ["A", "B", "C"].map((index) => ({ ...SOURCE, document_id: `plan-${index}`, document_name: `Plan rev ${index}.pdf`,
      revision: index, source_version: `version-${index}`, content_hash: index.toLowerCase().repeat(64) }));
    availableSources = revisions;
    stored = buildDeducedTakeoffPreparation({ sources: revisions, planSetId: PLAN_SET_ID });
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await openOptions();
    fireEvent.click(await screen.findByRole("button", { name: /Mes documents/ }));
    const pair = (left: string, right: string) => screen.getAllByRole("group", { name: "Quelle version retenir ?" })
      .find((group) => within(group).queryByText(new RegExp(`^Plan rev ${left}[.]pdf`)) && within(group).queryByText(new RegExp(`^Plan rev ${right}[.]pdf`)))!;
    fireEvent.click(within(pair("A", "B")).getByRole("button", { name: "Retenir Plan rev A.pdf" }));
    fireEvent.click(within(pair("B", "C")).getByRole("button", { name: "Retenir Plan rev B.pdf" }));
    fireEvent.click(within(pair("A", "C")).getByRole("button", { name: "Retenir Plan rev C.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    await waitFor(() => expect(actions.save).toHaveBeenCalled());
    const saved = actions.save.mock.lastCall![0].draft as TakeoffPreparation;
    expect(resolveDeducedPlanVersions(saved).sources.filter(({ active }) => active).map(({ document_name }) => document_name)).toEqual(["Plan rev C.pdf"]);
    expect(within(pair("B", "C")).getByRole("button", { name: "Retenir Plan rev B.pdf" })).toHaveAttribute("aria-pressed", "false");
  });

  it("asks for a new click and shows the new ChatGPT selection when it changed after the recap", async () => {
    const shown = { model: "modele-a", reasoningEffort: "medium", fingerprint: "a".repeat(64) };
    const changed = { model: "modele-b", reasoningEffort: "high", fingerprint: "b".repeat(64) };
    actions.chatGpt.mockResolvedValueOnce(shown).mockResolvedValueOnce(success(changed));
    const message = "Le compte, le modèle ou l’effort ChatGPT a changé. Vérifiez la sélection affichée et confirmez de nouveau.";
    const confirmed = actions.confirm.getMockImplementation()!;
    actions.confirm.mockResolvedValueOnce({ ok: false, error: { status: 409, code: "TAKEOFF_CHATGPT_SELECTION_CHANGED", message, retryable: false } })
      .mockImplementation(confirmed);
    const onLaunch = vi.fn();
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    expect(await screen.findByText(/^modele-a · Effort moyen[.]/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirmer et lancer le métré" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByText(/^modele-b · Effort élevé[.]/)).toBeInTheDocument();
    expect(actions.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ expectedExecutionFingerprint: shown.fingerprint }));
    expect(onLaunch).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Confirmer et lancer le métré" }));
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
    await openOptions();
    fireEvent.click(await screen.findByRole("button", { name: /Mes documents/ }));
    expect(screen.getByText("Cette pièce n’est plus dans le dossier.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: `Retirer ${SOURCE.document_name} de la préparation` }));
    expect(screen.queryByLabelText(`Utiliser ${SOURCE.document_name}`)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    await waitFor(() => expect(actions.save).toHaveBeenCalled());
    const saved = actions.save.mock.lastCall![0].draft as TakeoffPreparation;
    expect(saved.sources.map(({ document_id }) => document_id)).toEqual(["plan-2"]);
    expect(screen.queryByRole("button", { name: `Retirer ${other.document_name} de la préparation` })).not.toBeInTheDocument();
  });

  it.each([["Garder l’indice A", { revision: "A", revision_reading_settled: "B" }], ["Retenir l’indice B", { revision: "B", revision_reading_settled: "B" }]] as const)(
    "lets the member settle a title-block index that differs from the retained one (%s)", async (choice, expected) => {
      stored = buildDeducedTakeoffPreparation({ sources: [{ ...SOURCE, plan_identity: { number: null, building: null, level: null, discipline: null, revision: "B" } }], planSetId: PLAN_SET_ID });
      render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
      expect(await screen.findByText(/^Le cartouche de « Plan plomberie R\+1[.]pdf » indique l’indice B/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Confirmer et lancer le métré" })).toBeDisabled();
      await openOptions();
      fireEvent.click(await screen.findByRole("button", { name: /Mes documents/ }));
      fireEvent.click(screen.getByRole("button", { name: choice }));
      fireEvent.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
      await waitFor(() => expect(actions.save).toHaveBeenCalled());
      const saved = (actions.save.mock.lastCall![0].draft as TakeoffPreparation).sources[0];
      expect(saved).toMatchObject(expected);
      fireEvent.click(screen.getByRole("button", { name: /Vérifier et lancer/ }));
      expect(screen.queryByText(/^Le cartouche de/)).not.toBeInTheDocument();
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
    await openOptions();
    fireEvent.click(await screen.findByRole("button", { name: /Mes documents/ }));
    fireEvent.click(screen.getByRole("button", { name: "Proposer le tri des pages" }));
await waitFor(() => expect(actions.triage).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 6, documentId: SOURCE.document_id })));
    expect(actions.save).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("La préparation n’est pas enregistrée.")).not.toBeInTheDocument();
  });

  it("says under each piece and in the recap that the plan measures, the CCTP gives its prescription alone and the DPGF compares after the measure", async () => {
    const dpgf = takeoffPreparationSourceSchema.parse({ ...SOURCE, document_id: "dpgf-1", document_name: "DPGF plomberie.csv", kind: "dpgf",
      source_version: "dpgf-a" });
    const cctp = takeoffPreparationSourceSchema.parse({ ...SOURCE, document_id: "cctp-1", document_name: "CCTP plomberie.pdf", kind: "cctp",
      source_version: "cctp-a" });
    const prescription = "Seule sa prescription technique est transmise au lecteur de plans.";
    stored.sources = [SOURCE, cctp, dpgf];
    availableSources = [SOURCE, cctp, dpgf];
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await openOptions();
    fireEvent.click(await screen.findByRole("button", { name: /Mes documents/ }));
    const piece = (name: string) => within(screen.getByLabelText(`Utiliser ${name}`).closest("label")!.parentElement!);
    expect(piece(SOURCE.document_name).getByText("Utilisé pour mesurer")).toBeInTheDocument();
    expect(piece(cctp.document_name).getByText(prescription)).toBeInTheDocument();
    expect(piece(SOURCE.document_name).queryByText(prescription)).not.toBeInTheDocument();
    expect(piece(dpgf.document_name).getByText("Utilisée après la mesure pour comparer, une fois importée. Non transmise au lecteur de plans.")).toBeInTheDocument();
    expect(piece(dpgf.document_name).queryByText("Utilisé pour mesurer")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Vérifier et lancer/ }));
    expect(await screen.findByText(`${SOURCE.document_name} · A · pages 1 · Utilisé pour mesurer ; `
      + `${cctp.document_name} · A · pages 1 · ${prescription} ; `
      + `${dpgf.document_name} · A · pages 1 · Utilisée après la mesure pour comparer, une fois importée. Non transmise au lecteur de plans.`)).toBeInTheDocument();
  });

  it("includes the selected building in the closed-options recap", async () => {
    stored.scope.buildings = ["Bâtiment Ouest"];
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await screen.findByRole("button", { name: "Confirmer et lancer le métré" });
    expect(screen.getByText(/Bâtiment Ouest/)).toBeInTheDocument();
  });

  it("clears the displayed preparation immediately when the active tenant changes", async () => {
    const profile: UserProfile = { id: "user-a", full_name: "User", phone: null, job_title: null, work_email: null, role: "admin", ui_mode: "simplified", tenant_id: "tenant-a", tenant_role: "admin" };
    let resolveLoad: (value: unknown) => void = () => undefined;
    actions.load.mockResolvedValueOnce(success(state())).mockImplementationOnce(() => new Promise((resolve) => { resolveLoad = resolve; }));
    function SwitchTenant() {
      const { setProfile } = useUserContext();
      return <button type="button" onClick={() => setProfile({ ...profile, tenant_id: "tenant-b" })}>Changer d’organisation</button>;
    }
    render(<UserProvider initialUserEmail="user@example.test" initialProfile={profile}><SwitchTenant /><TakeoffPreparationPanel {...props} onLaunch={vi.fn()} /></UserProvider>);
    expect(await screen.findByText(/Analyse détaillée avec votre forfait ChatGPT/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Changer d’organisation" }));
    expect(screen.queryByText(/Analyse détaillée avec votre forfait ChatGPT/)).not.toBeInTheDocument();
    expect(screen.getByText("Chargement de la préparation…")).toBeInTheDocument();
    resolveLoad({ ok: false, error: { status: 403, code: "FORBIDDEN", message: "Affaire inaccessible dans cette organisation.", retryable: false } });
    expect(await screen.findByText("Affaire inaccessible dans cette organisation.")).toBeInTheDocument();
    expect(actions.save).not.toHaveBeenCalled();
  });

  it("reuses the confirmed receipt for a retry and explicitly renews unchanged answers for an intentional new analysis", async () => {
    storedConfirmedAt = "2026-10-29T12:00:00Z";
    const original = structuredClone(stored);
    const user = userEvent.setup();
    const onLaunch = vi.fn().mockRejectedValue(new Error("Traitement indisponible"));
    const { rerender } = render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    const launch = await screen.findByRole("button", { name: "Confirmer et lancer le métré" });
    await openOptions();
    await user.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    expect(actions.save).not.toHaveBeenCalled();
    await user.click(launch);
    await waitFor(() => expect(onLaunch).toHaveBeenLastCalledWith(5, 1));
    expect(actions.save).not.toHaveBeenCalled();
    expect(actions.confirm).toHaveBeenLastCalledWith({ projectId: PROJECT_ID, expectedRevision: 5, combineIdenticalPlans: true });
    expect(screen.getByText("Conserve vos réponses et ouvre une nouvelle préparation.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Préparer une nouvelle analyse" }));
    await waitFor(() => expect(actions.save).toHaveBeenCalledTimes(1));
    expect(stored).toEqual({ ...original, objective_confirmed: false, sources: original.sources.map((source) => ({ ...source, confirmed: false })),
      scope: { ...original.scope, confirmed: false }, conventions: { ...original.conventions, confirmed: false }, destination: { ...original.destination, confirmed: false } });
    expect(storedConfirmedAt).toBeNull();
    expect(await screen.findByText(/Nouvelle préparation enregistrée/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Préparer une nouvelle analyse" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    expect(actions.save).toHaveBeenCalledTimes(1);

    expect(screen.getByRole("button", { name: "Confirmer et lancer le métré" })).toBeDisabled();
    await validateDialog(user);
    await user.click(screen.getByRole("button", { name: "Confirmer et lancer le métré" }));
    await waitFor(() => expect(onLaunch).toHaveBeenLastCalledWith(8, 1));
    expect(actions.confirm).toHaveBeenLastCalledWith({ projectId: PROJECT_ID, expectedRevision: 7, combineIdenticalPlans: true });
    expect(stored).toEqual(original);

    const nextSetId = "44444444-4444-4444-8444-444444444444";
    const nextDraft = buildDeducedTakeoffPreparation({ sources: [{ ...SOURCE, plan_set_id: nextSetId }], planSetId: nextSetId });
    actions.load.mockResolvedValueOnce(success({ ...state(), draft: nextDraft, confirmedAt: null, needsSave: true }));
    rerender(<TakeoffPreparationPanel {...props} planSetId={nextSetId} onLaunch={onLaunch} />);
    expect(await screen.findByText("Préparation à enregistrer")).toBeInTheDocument();
    expect(screen.queryByText(/Nouvelle préparation enregistrée/)).not.toBeInTheDocument();
  });

  it("reopens a confirmed source-version request on its current fork without changing its destination or revision", async () => {
    storedConfirmedAt = "2026-10-29T12:00:00Z";
    const forkVersionId = "44444444-4444-4444-8444-444444444444";
    const original = structuredClone(stored);
    const user = userEvent.setup();
    const onLaunch = vi.fn().mockRejectedValue(new Error("Réponse interrompue"));
    render(<TakeoffPreparationPanel {...props} estimateVersionId={forkVersionId} onLaunch={onLaunch} />);
    await openOptions();
    await user.click(await screen.findByRole("button", { name: "Enregistrer maintenant" }));
    expect(actions.save).not.toHaveBeenCalled();
    expect(stored.destination.estimate_version_id).toBe(VERSION_ID);
    expect(screen.getByText("La destination de la préparation diffère de la version cible sélectionnée.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirmer et lancer le métré" }));
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(5, 1));
    expect(actions.confirm).toHaveBeenCalledWith({ projectId: PROJECT_ID, expectedRevision: 5, combineIdenticalPlans: true });
    expect(stored).toEqual(original);
    expect(actions.save).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Ce que je veux mesurer/ }));
    await user.type(screen.getByRole("textbox", { name: "Exclusions" }), ", Zone 2");
    await user.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    await waitFor(() => expect(stored.scope.exclusions).toEqual(["RDC", "Zone 2"]));
    expect(stored.destination.estimate_version_id).toBe(VERSION_ID);
  });

  it("invalidates a specialized destination when the operator explicitly binds a different version", async () => {
    storedConfirmedAt = "2026-10-29T12:00:00Z";
    const chosenVersionId = "44444444-4444-4444-8444-444444444444";
    const user = userEvent.setup();
    const view = render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await screen.findByRole("button", { name: "Confirmer et lancer le métré" });
    view.rerender(<TakeoffPreparationPanel {...props} estimateVersionId={chosenVersionId} onLaunch={vi.fn()} />);
    await openOptions();
    await user.click(screen.getByRole("button", { name: "Utiliser la version cible sélectionnée" }));
    expect(await screen.findByLabelText(/^Je confirme : résultats/)).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    await waitFor(() => expect(actions.save).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 5, draft: expect.objectContaining({ destination: expect.objectContaining({ estimate_version_id: chosenVersionId, confirmed: false }) }) })));
    expect(screen.getByRole("button", { name: "Confirmer et lancer le métré" })).toBeDisabled();
  });

  it("keeps the confirmation revision after a failed launch, then saves new exclusions without a stale-write error", async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn().mockRejectedValue(new Error("Traitement indisponible"));
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    await user.click(await screen.findByRole("button", { name: "Confirmer et lancer le métré" }));
    expect(await screen.findByText("Impossible de confirmer le lancement. Vos réponses sont conservées.")).toBeInTheDocument();
    await openOptions();
    await user.click(screen.getByRole("button", { name: /Ce que je veux mesurer/ }));
    const exclusions = screen.getByRole("textbox", { name: "Exclusions" });
    await user.clear(exclusions);
    await user.type(exclusions, "RDC, Zone 2");
    expect(exclusions).toHaveValue("RDC, Zone 2");
    await user.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    await waitFor(() => expect(actions.save).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: 6, draft: expect.objectContaining({ scope: expect.objectContaining({ exclusions: ["RDC", "Zone 2"], confirmed: false }) }) })));
    expect(screen.getByLabelText("Je confirme ce périmètre")).not.toBeChecked();
  });

  it("blocks an uncalibrated length and preserves unknown calibration numbers as null", async () => {
    stored.objective = "measure_length";
    stored.conventions.unit = "m";
    stored.conventions.measurement_basis = "unknown";
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await openOptions();
    await user.click(await screen.findByRole("button", { name: /Vérifier et lancer/ }));
    expect(screen.getByRole("button", { name: "Confirmer et lancer le métré" })).toBeDisabled();
    expect(screen.getByText(/Une mesure géométrique nécessite/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Points à préciser/ }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Base de mesure" }), "calibrated");
    await user.selectOptions(screen.getByRole("combobox", { name: "Plan de calibration" }), SOURCE.document_id);
    await user.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    await waitFor(() => expect(stored.conventions.calibration).toEqual(expect.objectContaining({ document_id: SOURCE.document_id, page: null, reference_length: null, measured_span: null, measured_span_unit: null })));
  });

  it("keeps malformed page input visible and blocks its confirmation instead of broadening to all pages", async () => {
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await openOptions();
    await user.click(await screen.findByRole("button", { name: /Mes documents/ }));
    const pages = screen.getByRole("textbox", { name: `Pages de ${SOURCE.document_name}` });
    fireEvent.change(pages, { target: { value: "1, invalid" } });
    expect(pages).toHaveValue("1, invalid");
    expect(pages).toHaveAttribute("aria-invalid", "true");
    await user.click(screen.getByRole("button", { name: /Vérifier et lancer/ }));
    expect(screen.getByRole("button", { name: "Confirmer et lancer le métré" })).toBeDisabled();
  });

  // N26: « 1-2 » was read as an invalid page, saved as page -1, shown « p. -1 » and refused by the server as a whole.
  it("retains a range as its pages, and never saves an entry that names none nor lets it launch or be left", async () => {
    const user = userEvent.setup();
    stored = { ...stored, sources: [{ ...SOURCE, page_count: 3 }] };
    availableSources = stored.sources;
    const onRegisterSave = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} onRegisterSave={onRegisterSave} />);
    const launch = await screen.findByRole("button", { name: "Confirmer et lancer le métré" });
    expect(launch).toBeEnabled();
    await openOptions();
    await user.click(screen.getByRole("button", { name: /Mes documents/ }));
    const pages = screen.getByRole("textbox", { name: `Pages de ${SOURCE.document_name}` });
    const savedPages = (from: number) => actions.save.mock.calls.slice(from).map(([{ draft }]) => draft.sources[0].pages);

    fireEvent.change(pages, { target: { value: "1-2" } });
    expect(pages).not.toHaveAttribute("aria-invalid", "true");
    await user.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    await waitFor(() => expect(savedPages(0).at(-1)).toEqual([1, 2]));
    const afterRange = actions.save.mock.calls.length;

    // Past the end of the piece, then not a page: the field says why, every save keeps pages 1 and 2, the launch waits.
    for (const [value, reason] of [["1-4", "« 1-4 » dépasse la dernière page de la pièce (3)."], ["1-2, x", "« x » n’est ni une page ni une plage de pages."]]) {
      fireEvent.change(pages, { target: { value } });
      expect(pages).toHaveValue(value);
      expect(pages).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByText(`${reason} Corrigez la saisie pour lancer le métré.`)).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    }
    // Nothing changed since 1-2: no save is due, and any that went out kept 1 and 2.
    expect(savedPages(afterRange).every((saved) => JSON.stringify(saved) === "[1,2]")).toBe(true);
    expect(stored.sources[0]!.pages).toEqual([1, 2]);

    // Leaving, closing or resuming saves through the registered save: it refuses, names the field, and sends nothing.
    const registered = onRegisterSave.mock.calls.at(-1)![0] as () => Promise<number | null>;
    const before = actions.save.mock.calls.length;
    await expect(registered()).rejects.toThrow(`Pages de « ${SOURCE.document_name} » : « x » n’est ni une page ni une plage de pages. Corrigez ou videz ce champ pour continuer.`);
    expect(actions.save.mock.calls.length).toBe(before);

    // The documents confirmed again (a page change reopens them): the refused entry alone holds the launch, and says so.
    await user.click(screen.getByRole("checkbox", { name: /^Je confirme les documents/ }));
    await user.click(screen.getByRole("button", { name: /Vérifier et lancer/ }));
    expect(screen.getByRole("button", { name: "Confirmer et lancer le métré" })).toBeDisabled();
    expect(screen.getByText(`Pages de « ${SOURCE.document_name} » : « x » n’est ni une page ni une plage de pages.`)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Mes documents/ })).not.toHaveTextContent(/Prêt/);

    // Corrected, from another step: the field shows what was typed, the launch and the registered save are back.
    await user.click(screen.getByRole("button", { name: /Mes documents/ }));
    expect(screen.getByRole("textbox", { name: `Pages de ${SOURCE.document_name}` })).toHaveValue("1-2, x");
    fireEvent.change(screen.getByRole("textbox", { name: `Pages de ${SOURCE.document_name}` }), { target: { value: "2 à 3" } });
    await user.click(screen.getByRole("checkbox", { name: /^Je confirme les documents/ }));
    await user.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
    await waitFor(() => expect(savedPages(0).at(-1)).toEqual([2, 3]));
    await waitFor(() => expect(registered()).resolves.not.toThrow());
    await user.click(screen.getByRole("button", { name: /Vérifier et lancer/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Confirmer et lancer le métré" })).toBeEnabled());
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
    expect(await screen.findByRole("button", { name: "Confirmer et lancer le métré" })).toBeInTheDocument();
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
    expect(await screen.findByRole("button", { name: "Confirmer et lancer le métré" })).toBeInTheDocument();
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
    expect(await screen.findByRole("button", { name: "Confirmer et lancer le métré" })).toBeInTheDocument();
  });

  it("never bounds a reload of a panel that already shows a draft", async () => {
    actions.save.mockRejectedValueOnce(new Error("Save failed"));
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Confirmer et lancer le métré" })).toBeEnabled();
    await openOptions();
    fireEvent.click(screen.getByRole("button", { name: /Ce que je veux mesurer/ }));
    fireEvent.change(screen.getByLabelText("Exclusions"), { target: { value: "RDC, Zone 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer maintenant" }));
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
    expect(await screen.findByRole("button", { name: "Confirmer et lancer le métré" })).toBeInTheDocument();
    await passBound();
    await passBound();
    expect(screen.queryByText(PREPARATION_LOAD_TIMEOUT_MESSAGE)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirmer et lancer le métré" })).toBeInTheDocument();
  });
});
