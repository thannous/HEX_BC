import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TakeoffPreparationPanel } from "@/components/takeoff/TakeoffPreparationPanel";
import { createEmptyTakeoffPreparation, evaluateTakeoffPreparation, takeoffPreparationSourceSchema, type TakeoffPreparation } from "@/lib/takeoff/preparation";
import { buildDeducedTakeoffPreparation, resolveDeducedPlanVersions } from "@/lib/takeoff/preparation-from-dossier";
import type { TakeoffPreparationAssistance } from "@/lib/takeoff/preparation-assistance";
import type { RelaunchPlanChoice } from "@/lib/takeoff/relaunch-plan-choice-server";
import { FIXTURE_KEY_CONNECTION, fixtureTakeoffPaymentOptions, NO_PAYMENT_OPTIONS } from "@/lib/takeoff/payment-settings.test-fixtures";

// The page mode of the preparation (« Préparer le métré » on the affaire): four numbered steps, « Ce métré » beside them,
// the launch button as the confirmation. The wizard of the dialog keeps its own tests (TakeoffPreparationPanel.test.tsx).

const readBriefNotice = vi.hoisted(() => vi.fn());
const readPayment = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ readTakeoffPaymentOptionsAction: readPayment }));
vi.mock("@/app/dashboard/affaires/_actions/intake", () => ({ readAffaireBriefChoices: readBriefNotice }));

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
vi.mock("@/lib/takeoff/page-contributions-client", () => ({
  fetchTakeoffJobPageContributions: vi.fn(),
  fetchLaunchPageContributions: vi.fn().mockResolvedValue({ version_id: null, pages: [], jobs: [], unidentified_item_ids: [], other_takeoff_line_count: 0 }),
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "22222222-2222-4222-8222-222222222222";
const PLAN_SET_ID = "33333333-3333-4333-8333-333333333333";
const SOURCE = takeoffPreparationSourceSchema.parse({ document_id: "plan-1", document_name: "Plan plomberie R+1.pdf", kind: "plan", revision: "A", source_version: "version-a", pages: [1], active: true, confirmed: false, plan_set_id: PLAN_SET_ID, page_count: 1 });
const SECOND_PLAN = { ...SOURCE, document_id: "plan-2", document_name: "Plan plomberie R+2.pdf", source_version: "version-b" };

function success<T>(data: T) { return { ok: true as const, data }; }

const ASSISTANCE: TakeoffPreparationAssistance = {
  status: "available", message: "Cadrage proposé.", proposals: [], questions: [],
  capabilities: { writing: { status: "available", provider: "chatgpt", billing: "chatgpt_plan", message: "Rédaction disponible." },
    decisions: { status: "available", billing: "separate_api", model: "gpt-6-luna", message: "Decisions disponible." } },
  provenance: { tenant_id: "t", project_id: PROJECT_ID, revision: 6, source_fingerprint: "s", preparation_fingerprint: "p",
    generated_at: "2026-12-04T12:00:00Z", provider: "chatgpt", model: null, prompt_version: "v1", token_count: null },
  decisions: { status: "available", message: "Prochaine étape proposée.", document_classifications: [], ordered_question_ids: [],
    next_action: null, request_fingerprint: null, model: null, usage: null },
};

let stored: TakeoffPreparation;
let storedRevision: number | null;
let storedConfirmedAt: string | null;
let needsSave: boolean;
let availableSources: TakeoffPreparation["sources"];
function state() {
  return { draft: structuredClone(stored), revision: storedRevision, availableSources, changedSourceIds: [], needsSave, confirmedAt: storedConfirmedAt, confirmedBy: storedConfirmedAt ? "user" : null, sourceFingerprint: "files-a", readiness: evaluateTakeoffPreparation(stored) };
}

/** What the server checks before sealing a page launch (preparation-server.ts, requireExplicitConfirmations). */
function serverAccepts(draft: TakeoffPreparation) {
  return evaluateTakeoffPreparation(resolveDeducedPlanVersions(draft, { combineIdenticalPlans: false }), { requireExplicitConfirmations: true });
}

function validatedDraft(draft: TakeoffPreparation): TakeoffPreparation {
  return { ...draft, sources: draft.sources.map((source) => ({ ...source, confirmed: true })), objective_confirmed: true,
    scope: { ...draft.scope, confirmed: true }, conventions: { ...draft.conventions, confirmed: true },
    destination: { ...draft.destination, confirmed: true } };
}

beforeEach(() => {
  readPayment.mockReset().mockResolvedValue(NO_PAYMENT_OPTIONS);
  readBriefNotice.mockReset();
  for (const mock of Object.values(actions)) mock.mockReset();
  stored = validatedDraft(buildDeducedTakeoffPreparation({ sources: [SOURCE], planSetId: PLAN_SET_ID }));
  storedRevision = 5;
  storedConfirmedAt = null;
  needsSave = true;
  availableSources = [SOURCE];
  actions.chatGpt.mockResolvedValue(null);
  actions.load.mockImplementation(async () => success(state()));
  actions.save.mockImplementation(async ({ draft, expectedRevision }) => {
    if (expectedRevision !== storedRevision) throw new Error("La préparation a changé.");
    stored = structuredClone(draft);
    storedRevision = (storedRevision ?? 0) + 1;
    storedConfirmedAt = null;
    needsSave = false;
    return success(state());
  });
  actions.confirm.mockImplementation(async ({ expectedRevision, planFileIds }) => {
    if (expectedRevision !== storedRevision) throw new Error("La préparation a changé.");
    const readiness = serverAccepts(planFileIds ? { ...stored, sources: stored.sources.map((source) =>
      source.kind === "plan" && !planFileIds.includes(source.document_id) ? { ...source, active: false } : source) } : stored);
    if (!readiness.can_launch) return { ok: false, error: { status: 409, code: "TAKEOFF_PREPARATION_CONFLICT", message: readiness.blockers[0].message, retryable: false } };
    storedRevision = (storedRevision ?? 0) + 1;
    storedConfirmedAt = "2026-12-04T12:00:00Z";
    return success({ ...state(), retainedPlanFileIds: planFileIds ?? stored.sources.filter((source) => source.active && source.kind === "plan").map((source) => source.document_id) });
  });
  actions.profiles.mockResolvedValue(success([]));
  actions.triageAvailability.mockResolvedValue(success({ status: "disabled", message: "Le tri des pages n’est pas activé.", model: "gpt-6-luna", max_pages: 60 }));
});
afterEach(cleanup);

const props = { projectId: PROJECT_ID, planSetId: PLAN_SET_ID, estimateVersionId: null, asPage: true, analysisOnly: true };
/** The step shown: every step stays mounted, the others hidden. */
const openStep = () => screen.getByRole("region", { name: /^\d\. / });
const advanced = () => within(openStep()).getByText("Réglages avancés").closest("details")!;
const missing = () => screen.getByRole("list", { name: "Pour lancer le métré" });
const steps = () => screen.findByRole("navigation", { name: "Étapes de préparation du métré" });
const step = (title: string) => within(screen.getByRole("navigation", { name: "Étapes de préparation du métré" }))
  .getByRole("button", { name: new RegExp(`${title}$`) });
const summary = () => screen.getByRole("complementary", { name: "Ce métré" });
const confirmations = [
  ["Mes documents", [/^Je confirme les documents/]],
  ["Ce que je veux mesurer", [/^Je confirme (cet objectif|ces objectifs)$/, /^Je confirme ce périmètre$/]],
  ["Points à préciser", [/^Je confirme les conventions/]],
  ["Vérifier et lancer", [/^Je confirme la destination/]],
] as const;

async function validatePreparation(user: ReturnType<typeof userEvent.setup>) {
  for (const [title, labels] of confirmations) {
    await user.click(step(title));
    for (const name of labels) {
      const checkbox = within(openStep()).getByRole("checkbox", { name });
      if (!(checkbox as HTMLInputElement).checked) await user.click(checkbox);
    }
  }
}

describe("TakeoffPreparationPanel as a page", () => {
  it("blocks the launch while any of the four steps is unconfirmed and sends the five explicit confirmations", async () => {
    stored = buildDeducedTakeoffPreparation({ sources: [SOURCE], planSetId: PLAN_SET_ID });
    const onLaunch = vi.fn();
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);

    await steps();
    expect(step("Mes documents")).toHaveAttribute("aria-current", "step");
    expect(within(summary()).getByText("Plans à lire").nextElementSibling).toHaveTextContent("1");
    expect(within(summary()).getByText("Mesures").nextElementSibling).toHaveTextContent("Tout mesurer");
    expect(screen.getByText("Non enregistré")).toBeVisible();
    expect(screen.getByRole("button", { name: "Enregistrer maintenant" })).toBeEnabled();
    const launch = () => screen.getByRole("button", { name: "Lancer le métré" });
    await user.click(step("Vérifier et lancer"));
    expect(launch()).toBeDisabled();
    await validatePreparation(user);
    for (const [title, labels] of confirmations) {
      for (const name of labels) {
        await user.click(step(title));
        await user.click(within(openStep()).getByRole("checkbox", { name }));
        await user.click(step("Vérifier et lancer"));
        expect(launch()).toBeDisabled();
        await user.click(launch());
        expect(actions.confirm).not.toHaveBeenCalled();
        await user.click(step(title));
        await user.click(within(openStep()).getByRole("checkbox", { name }));
      }
    }
    expect(launch()).toBeEnabled();
    await user.click(launch());

    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(7, 1));
    expect(actions.confirm).toHaveBeenCalledWith({ projectId: PROJECT_ID, expectedRevision: 6 });
    const saved = actions.save.mock.lastCall![0].draft as TakeoffPreparation;
    expect(saved).toMatchObject({ objective: "measure_all", objective_confirmed: true, scope: { confirmed: true },
      conventions: { confirmed: true, unit_mode: "per_item", unit: null }, destination: { kind: "analysis_only", estimate_version_id: null, confirmed: true },
      processing: { level: "C", provider: "chatgpt" }, sources: [{ document_id: SOURCE.document_id, confirmed: true }] });
    expect(serverAccepts(saved).can_launch).toBe(true);
  });

  it("requires confirmations from the brief and sends only the plans to read", async () => {
    stored = { ...createEmptyTakeoffPreparation(), processing: { level: "C", provider: "chatgpt" }, objective: "count",
      scope: { ...createEmptyTakeoffPreparation().scope, lots: ["Plomberie"] },
      conventions: { unit: "u", measurement_basis: "documented", calibration: null, purchase: null, confirmed: false },
      sources: [SOURCE, { ...SECOND_PLAN }] };
    availableSources = stored.sources;
    needsSave = false;
    const initial = structuredClone(stored);
    const first = { id: SOURCE.document_id, version: "b".repeat(64), name: SOURCE.document_name, state: "not_analysed" as const };
    const previous = { id: SECOND_PLAN.document_id, version: "c".repeat(64), name: SECOND_PLAN.document_name, state: "analysed" as const };
    const onLaunch = vi.fn();
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} briefConfirmation={{ plans: [first, previous], notice: null, onReload: vi.fn(), onLaunch }} />);

    await steps();
    await user.click(step("Mes documents"));
    expect(screen.getByLabelText(`Utiliser ${previous.name}`)).toBeDisabled();
    expect(screen.getByText(/Déjà analysé/)).toBeVisible();
    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    await validatePreparation(user);
    await user.click(screen.getByRole("button", { name: "Lancer le métré" }));

    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(6, "count", [{ id: first.id, version: first.version }], null, undefined));
    expect(stored).toEqual({ ...initial, objective_confirmed: true, scope: { ...initial.scope, confirmed: true },
      conventions: { ...initial.conventions, confirmed: true }, destination: { ...initial.destination, confirmed: true },
      sources: [{ ...initial.sources[0], confirmed: true }, initial.sources[1]] });
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("keeps the advanced settings closed by default and leads to a blocker they hold", async () => {
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Ce que je veux mesurer"));
    expect(advanced()).not.toHaveAttribute("open");
    expect(screen.getByRole("checkbox", { name: "Préparer les quantités d’achat", hidden: true })).not.toBeVisible();

    await user.click(within(openStep()).getByText("Réglages avancés"));
    await user.click(screen.getByRole("checkbox", { name: "Préparer les quantités d’achat" }));
    expect(screen.getByRole("group", { name: /Conventions d.achat/ })).toBeVisible();
    expect(step("Ce que je veux mesurer")).toHaveAccessibleDescription(expect.stringContaining("À compléter"));
    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    // « Ce métré » names what is missing and leads to it, opening the step and the settings that hold it.
    await user.click(within(missing()).getByRole("button", { name: /Les achats nécessitent/ }));
    expect(step("Ce que je veux mesurer")).toHaveAttribute("aria-current", "step");
    expect(advanced()).toHaveAttribute("open");
    await waitFor(() => expect(screen.getByRole("group", { name: /Conventions d.achat/ })).toHaveFocus());
  });

  it("opens the advanced settings by themselves on a blocker they hold", async () => {
    stored.objective = ["count", "prepare_purchase"];
    stored.conventions = { unit: null, unit_mode: "per_item", uncertainty_policy: "report_missing", measurement_basis: "documented", calibration: null, purchase: null, confirmed: false };
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    // The preparation opens on the step that holds the blocker.
    await steps();
    expect(step("Ce que je veux mesurer")).toHaveAttribute("aria-current", "step");
    expect(advanced()).toHaveAttribute("open");
    expect(screen.getByRole("group", { name: /Conventions d.achat/ })).toBeVisible();
  });

  it("opens the advanced settings at once when a saved preparation holds a downstream usage", async () => {
    stored.objective = ["count", "compare_dpgf"];
    stored.conventions = { unit: null, unit_mode: "per_item", uncertainty_policy: "report_missing", measurement_basis: "documented", calibration: null, purchase: null, confirmed: false };
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await userEvent.setup().click(step("Ce que je veux mesurer"));
    expect(advanced()).toHaveAttribute("open");
    expect(screen.getByRole("checkbox", { name: "Comparer les quantités à la DPGF" })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Choisir les mesures/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Compter les équipements" })).toBeChecked();
  });

  it("shows the plan scale next to a chosen length and blocks while the chosen calibration is incomplete", async () => {
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Ce que je veux mesurer"));
    // « Tout mesurer » offers the scale without a basis to choose; counts alone need none.
    const offered = screen.getByRole("group", { name: "Échelle du plan" });
    expect(within(offered).getByRole("button", { name: "Vérifier l’échelle sur le plan" })).toBeVisible();
    expect(within(offered).queryByRole("combobox", { name: "Base de mesure" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /Choisir les mesures/ }));
    expect(screen.queryByRole("group", { name: "Échelle du plan" })).not.toBeInTheDocument();
    expect(within(missing()).getByRole("button", { name: "Choisissez le résultat attendu du métré." })).toBeVisible();
    await user.click(screen.getByRole("checkbox", { name: "Mesurer les longueurs" }));
    const scale = screen.getByRole("group", { name: "Échelle du plan" });
    // Read from the dossier, the sheets' ratios lead; the cote waits for its basis, a page check stays folded.
    expect(within(scale).getByRole("button", { name: "Lire les échelles" })).toBeVisible();
    expect(within(scale).queryByRole("heading", { name: "Échelle par une cote" })).not.toBeInTheDocument();
    await user.click(within(scale).getByText("Vérifier l’échelle sur une page"));
    expect(within(scale).getByRole("button", { name: "Vérifier l’échelle sur le plan" })).toBeVisible();
    expect(missing()).not.toHaveTextContent(/référence et une distance de calibration/);

    await user.selectOptions(within(scale).getByRole("combobox", { name: "Base de mesure" }), "calibrated");
    expect(within(scale).getByRole("heading", { name: "Échelle par une cote" })).toBeVisible();
    expect(within(scale).getAllByRole("button", { name: "Vérifier l’échelle sur le plan" })).toHaveLength(1);
    const item = within(missing()).getByRole("button", { name: /Renseignez une référence et une distance de calibration/ });
    await user.click(item);
    expect(scale).toHaveFocus();
    await user.click(within(scale).getByText("Saisir une référence déjà mesurée"));
    await user.selectOptions(within(scale).getByRole("combobox", { name: "Plan de calibration" }), SOURCE.document_id);
    await user.type(within(scale).getByRole("spinbutton", { name: "Page de calibration" }), "1");
    await user.type(within(scale).getByRole("spinbutton", { name: "Longueur de référence" }), "2");
    await user.selectOptions(within(scale).getByRole("combobox", { name: "Unité de la référence" }), "m");
    await user.selectOptions(within(scale).getByRole("combobox", { name: "Unité de portée sur le plan" }), "pdf_points");
    await user.type(within(scale).getByRole("spinbutton", { name: /Portée mesurée sur le plan/ }), "144");
    await validatePreparation(user);
    await waitFor(() => expect(screen.queryByRole("list", { name: "Pour lancer le métré" })).not.toBeInTheDocument());
    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeEnabled();
  });

  it("leads from calibration to the plan and page selection, then offers point picking", async () => {
    stored.sources = [{ ...SOURCE, pages: [1, 2], page_count: 2 }, SECOND_PLAN];
    availableSources = stored.sources;
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Ce que je veux mesurer"));

    await user.click(screen.getByRole("button", { name: "Choisir le plan à calibrer" }));
    expect(screen.getByRole("heading", { name: "Plans à lire" })).toHaveFocus();
    expect(screen.getByRole("checkbox", { name: `Utiliser ${SECOND_PLAN.document_name}` })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: `Utiliser ${SECOND_PLAN.document_name}` }));
    await user.click(step("Ce que je veux mesurer"));

    await user.click(screen.getByRole("button", { name: "Choisir la page à calibrer" }));
    expect(advanced()).toHaveAttribute("open");
    const pages = screen.getByRole("textbox", { name: `Pages de ${SOURCE.document_name}` });
    await user.clear(pages);
    await user.type(pages, "2");
    await user.click(step("Ce que je veux mesurer"));

    expect(screen.getByRole("button", { name: "Vérifier l’échelle sur le plan" })).toBeEnabled();
  });

  it("links the revision blocker to the plans and requires reconfirmation after resolving it", async () => {
    stored = validatedDraft(buildDeducedTakeoffPreparation({ sources: [{ ...SOURCE, plan_identity: { number: null, building: null, level: null, discipline: null, revision: "B" } }], planSetId: PLAN_SET_ID }));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await screen.findByRole("heading", { name: "Plans à lire" });
    expect(step("Mes documents")).toHaveAccessibleDescription(expect.stringContaining("À compléter"));
    const list = missing();
    expect(list.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(list).toHaveTextContent("Le cartouche de « Plan plomberie R+1.pdf » indique l’indice B, la préparation retient l’indice A. Choisissez l’indice à garder.");
    expect(list).not.toHaveTextContent(/Confirmez|Mes documents|Vérifier et lancer/);

    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    await user.click(within(list).getByRole("button"));
    expect(screen.getByRole("heading", { name: "Plans à lire" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Garder l’indice A" }));
    expect(missing()).toHaveTextContent("Confirmez les documents et les pages à analyser.");
    expect(missing()).not.toHaveTextContent(/Le cartouche/);
    await user.click(screen.getByRole("checkbox", { name: /^Je confirme les documents/ }));
    expect(step("Mes documents")).toHaveAccessibleDescription(expect.stringContaining("Prêt"));
  });

  it("keeps identical copies visible and asks to keep one, with the pages of each in the advanced settings", async () => {
    const content_hash = "f".repeat(64);
    stored.sources = [{ ...SOURCE, page_count: 2, content_hash }, { ...SECOND_PLAN, page_count: 2, pages: [2], content_hash }];
    availableSources = stored.sources;
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    expect(await screen.findByText(/ont le même contenu/)).toBeVisible();
    expect(advanced()).toHaveAttribute("open");
    expect(screen.getByLabelText(`Pages de ${SOURCE.document_name}`)).toHaveValue("1");
    expect(screen.getByLabelText(`Pages de ${SECOND_PLAN.document_name}`)).toHaveValue("2");
    expect(missing()).toHaveTextContent(/ont le même contenu/);
    await user.click(screen.getByLabelText(`Utiliser ${SECOND_PLAN.document_name}`));
    await user.click(screen.getByRole("checkbox", { name: /^Je confirme les documents/ }));
    expect(screen.queryByRole("list", { name: "Pour lancer le métré" })).not.toBeInTheDocument();
    expect(screen.getByLabelText(`Pages de ${SOURCE.document_name}`)).toHaveValue("1");
  });

  it("sends a preparation made for an estimate back to the analysis alone before launching it", async () => {
    stored.destination = { kind: "estimate_review", estimate_version_id: VERSION_ID, reviewer: null, confirmed: true };
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Analyser sans devis" })).toBeVisible();
    expect(advanced()).toHaveAttribute("open");
    expect(missing()).toHaveTextContent("Cette préparation visait une version de devis : choisissez « Analyser sans devis ».");
    await user.click(screen.getByRole("button", { name: "Analyser sans devis" }));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /^Je confirme la destination/ }));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeEnabled();
  });

  it("shows a failed save beside the steps, whatever the step, and says it beside the title", async () => {
    actions.save.mockRejectedValueOnce(new Error("Save failed"));
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    fireEvent.click(step("Ce que je veux mesurer"));
    fireEvent.click(screen.getByText("Restreindre"));
    fireEvent.change(screen.getByLabelText("Exclusions"), { target: { value: "RDC" } });
    const alert = await screen.findByRole("alert", {}, { timeout: 3000 });
    expect(alert).toHaveTextContent(/L.enregistrement a échoué/);
    expect(summary()).toContainElement(alert);
    expect(screen.getByRole("button", { name: "Reprendre la dernière préparation" })).toBeVisible();
    expect(screen.getByText("Non enregistré")).toBeVisible();
    expect(screen.getByRole("button", { name: "Enregistrer maintenant" })).toBeEnabled();
  });

  it("names the exclusions in the collapsed scope and in its step", async () => {
    stored.scope = { ...stored.scope, exclusions: ["RDC"] };
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    expect(step("Ce que je veux mesurer")).toHaveAccessibleDescription(expect.stringContaining("tous les ouvrages des plans retenus, sauf RDC"));
    await userEvent.setup().click(step("Ce que je veux mesurer"));
    expect(screen.getByText("Périmètre : tous les ouvrages des plans retenus, sauf RDC")).toBeVisible();
  });

  it("keeps the revision choices still while a launch saves and seals the preparation", async () => {
    const revisions = ["A", "B"].map((index) => ({ ...SOURCE, document_id: `plan-${index}`, document_name: `Plan rev ${index}.pdf`,
      revision: index, source_version: `version-${index}`, content_hash: index.toLowerCase().repeat(64) }));
    availableSources = revisions;
    stored = buildDeducedTakeoffPreparation({ sources: revisions, planSetId: PLAN_SET_ID });
    actions.confirm.mockImplementation(() => new Promise(() => undefined));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Retenir Plan rev B.pdf" }));
    await validatePreparation(user);
    const launch = screen.getByRole("button", { name: "Lancer le métré" });
    await waitFor(() => expect(launch).toBeEnabled());
    await user.click(launch);
    await waitFor(() => expect(actions.confirm).toHaveBeenCalled());
    // Until the launch settles, every step still opens and reads, and none of its fields can change what it confirms;
    // what only reads (a plan's preview) stays usable, as before the steps.
    const reads = /^(Retour|Continuer|Voir le plan .*)$/;
    for (const title of ["Mes documents", "Ce que je veux mesurer", "Points à préciser", "Vérifier et lancer"]) {
      await user.click(step(title));
      const shown = openStep();
      expect(shown).toHaveAccessibleName(new RegExp(title));
      const fields = (["textbox", "radio", "checkbox", "combobox", "spinbutton"] as const).flatMap((role) => within(shown).queryAllByRole(role));
      const actionsOfStep = within(shown).queryAllByRole("button").filter((button) => !reads.test(button.getAttribute("aria-label") ?? button.textContent ?? ""));
      expect([...fields, ...actionsOfStep].length).toBeGreaterThan(0);
      for (const control of [...fields, ...actionsOfStep]) expect(control).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: "Retenir Plan rev A.pdf", hidden: true })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ce sont deux plans distincts", hidden: true })).toBeDisabled();
  });

  // The second review: the steps wrapped whole in a disabled fieldset, so a locked preparation also lost what only reads
  // or chooses where to look, which the page left usable before (the plan set, a plan's preview, the proposed triage).
  it("leaves what only reads usable while the preparation is locked, and launches nothing", async () => {
    const triage = { source_version: "version-a", page_count: 2, questions_fingerprint: "a".repeat(64), model: "gpt-6-luna",
      prompt_version: "takeoff-page-triage-v1", usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 }, generated_at: "2026-11-03T10:00:00.000Z",
      accepted: false, pages: [1, 2].map((page) => ({ page, request_fingerprint: "b".repeat(64), type: "reseau" as const, level: null, zone: null,
        confidence: 0.9, proposal: page === 1 ? "keep" as const : "exclude" as const, status: "proposed" as const, reason: null })) };
    stored.sources = stored.sources.map((source) => ({ ...source, page_count: 2, file_path: "tenant/set/plan-1.pdf", page_triage: triage }));
    actions.triageAvailability.mockResolvedValue(success({ status: "available", message: "Tri disponible.", model: "gpt-6-luna", max_pages: 60 }));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} disabled documentControls={(
      <label>Jeu de plans à analyser <select defaultValue="a"><option value="a">Jeu A</option><option value="b">Jeu B</option></select></label>
    )} />);
    await steps();
    await user.click(step("Mes documents"));
    expect(within(openStep()).getByRole("combobox", { name: "Jeu de plans à analyser" })).toBeEnabled();
    expect(within(openStep()).getByRole("button", { name: /^Voir le plan Plan plomberie R\+1\.pdf/ })).toBeEnabled();
    expect(within(openStep()).getByRole("checkbox", { name: "Utiliser Plan plomberie R+1.pdf" })).toBeDisabled();
    expect(within(openStep()).getByRole("button", { name: "Accepter le tri de Plan plomberie R+1.pdf" })).toBeDisabled();

    await user.click(step("Vérifier et lancer"));
    const launch = screen.getByRole("region", { name: "Lancement" });
    expect(within(launch).getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    await user.click(within(launch).getByRole("button", { name: "Voir le tri proposé" }));
    expect(step("Mes documents")).toHaveAttribute("aria-current", "step");
  });

  it("opens the scope filters only when one is already set", async () => {
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Ce que je veux mesurer"));
    expect(screen.getByText("Restreindre").closest("details")).not.toHaveAttribute("open");
    cleanup();
    stored.scope = { ...stored.scope, levels: ["R+1"] };
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Ce que je veux mesurer"));
    expect(screen.getByText("Restreindre").closest("details")).toHaveAttribute("open");
    expect(screen.getByText(/Périmètre : R\+1/)).toBeVisible();
  });

  it("launches nothing from options shown while another analysis waits, and says why from every step", async () => {
    const notice = "Une analyse est en cours : les options sont enregistrées pour elle.";
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} launchDisabled launchNotice={notice} />);
    await steps();
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    // The « En attente » of the last step never stands without its reason, whatever the step shown.
    expect(step("Vérifier et lancer")).toHaveAccessibleDescription(expect.stringContaining("En attente"));
    for (const title of ["Mes documents", "Ce que je veux mesurer", "Points à préciser", "Vérifier et lancer"]) {
      await user.click(step(title));
      expect(screen.getAllByText(notice)).toHaveLength(1);
      expect(screen.getByText(notice)).toBeVisible();
      expect(screen.getByText(notice).closest("[role='status']")).not.toBeNull();
    }
  });

  it("opens on an unanswered page triage, reads it « À vérifier » and names it beside the launch, without blocking it", async () => {
    const triage = { source_version: "version-a", page_count: 2, questions_fingerprint: "a".repeat(64), model: "gpt-6-luna",
      prompt_version: "takeoff-page-triage-v1", usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 }, generated_at: "2026-11-03T10:00:00.000Z",
      accepted: false, pages: [1, 2].map((page) => ({ page, request_fingerprint: "b".repeat(64), type: "reseau" as const, level: null, zone: null,
        confidence: 0.9, proposal: page === 1 ? "keep" as const : "exclude" as const, status: "proposed" as const, reason: null })) };
    stored.sources = stored.sources.map((source) => ({ ...source, page_count: 2, file_path: "tenant/set/plan-1.pdf", page_triage: triage }));
    actions.triageAvailability.mockResolvedValue(success({ status: "available", message: "Tri disponible.", model: "gpt-6-luna", max_pages: 60 }));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();

    expect(step("Mes documents")).toHaveAttribute("aria-current", "step");
    expect(step("Mes documents")).toHaveAccessibleDescription(expect.stringContaining("À vérifier"));
    expect(within(openStep()).getByRole("region", { name: "Tri des pages" })).toBeVisible();
    expect(screen.getByText("Proposition à accepter")).toBeVisible();

    await user.click(step("Vérifier et lancer"));
    const launch = screen.getByRole("region", { name: "Lancement" });
    expect(within(launch).getByText(/Un tri des pages proposé attend votre réponse/)).toBeVisible();
    expect(within(launch).getByRole("button", { name: "Lancer le métré" })).toBeEnabled();
    await user.click(within(launch).getByRole("button", { name: "Voir le tri proposé" }));
    expect(step("Mes documents")).toHaveAttribute("aria-current", "step");
    await waitFor(() => expect(within(openStep()).getByRole("region", { name: "Tri des pages" }).parentElement).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "Accepter le tri de Plan plomberie R+1.pdf" }));
    expect(step("Mes documents")).toHaveAccessibleDescription(expect.stringContaining("À compléter"));
    await user.click(screen.getByRole("checkbox", { name: /^Je confirme les documents/ }));
    expect(step("Mes documents")).toHaveAccessibleDescription(expect.stringContaining("Prêt"));
    await user.click(step("Vérifier et lancer"));
    expect(screen.queryByText(/Un tri des pages proposé attend votre réponse/)).not.toBeInTheDocument();
  });

  it("leads the assistance's proposed conventions to their fields, opened and in view", async () => {
    actions.assist.mockResolvedValue(success({ ...ASSISTANCE, decisions: { ...ASSISTANCE.decisions, next_action: "conventions" } }));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(screen.getByRole("button", { name: "Proposer un cadrage" }));
    await user.click(await screen.findByRole("button", { name: "Voir la prochaine étape proposée" }));
    expect(step("Ce que je veux mesurer")).toHaveAttribute("aria-current", "step");
    expect(advanced()).toHaveAttribute("open");
    await waitFor(() => expect(within(advanced()).getByRole("checkbox", { name: "Comparer les quantités à la DPGF" }).closest("fieldset")).toHaveFocus());
  });

  it("only transmits the interpreted scope after explicit acceptance and hides stale suggestions", async () => {
    stored.scope.confirmed = false;
    const instruction = "Ne pas considérer les locaux techniques.";
    actions.assist.mockResolvedValue(success({ ...ASSISTANCE, proposals: [{
      id: "proposal:scope", field: "scope.exclusions", values: ["Locaux techniques"],
      source_document_ids: [], origin: "instruction", explanation: "Exclusion demandée dans la consigne.", status: "proposed",
    }] }));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    const assistance = screen.getByRole("region", { name: "Assistance au cadrage" });
    const guidance = within(assistance).getByRole("textbox", { name: "Consigne pour le métré" });
    await user.type(guidance, instruction);
    await user.click(within(assistance).getByRole("button", { name: "Analyser la consigne" }));
    const proposals = await within(assistance).findByRole("list", { name: "Propositions de cadrage" });
    expect(within(proposals).getByText("Locaux techniques")).toBeVisible();
    expect(within(assistance).getByText("Via le forfait ChatGPT")).toBeVisible();
    expect(actions.assist).toHaveBeenLastCalledWith(expect.objectContaining({ instruction }));
    expect(step("Ce que je veux mesurer")).not.toHaveAccessibleDescription(expect.stringContaining("Locaux techniques"));
    expect(stored.scope.exclusions).toEqual([]);

    await user.type(guidance, " Hors sous-sol.");
    expect(within(assistance).queryByRole("button", { name: "Ajouter « Locaux techniques »" })).not.toBeInTheDocument();
    expect(within(assistance).getByText("Consigne ou cadrage modifié : relancez l’analyse.")).toBeVisible();
    await user.clear(guidance);
    await user.type(guidance, instruction);
    await user.click(within(assistance).getByRole("button", { name: "Ajouter « Locaux techniques »" }));

    expect(within(assistance).getByText("Ajouté")).toBeVisible();
    expect(step("Ce que je veux mesurer")).toHaveAccessibleDescription(expect.stringContaining("sauf Locaux techniques"));
    await waitFor(() => expect(stored.scope.exclusions).toEqual(["Locaux techniques"]));
    expect(stored.scope.confirmed).toBe(false);
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("says in one line which AI is missing and keeps manual exclusions available", async () => {
    const unavailable = "Connectez ChatGPT dans Mon profil.";
    const withheld = "Exclure les postes chiffrés à 120 €";
    stored.scope.exclusions = [withheld];
    actions.assist.mockResolvedValue(success({ ...ASSISTANCE, status: "unavailable", message: unavailable,
      capabilities: { ...ASSISTANCE.capabilities, writing: { status: "unavailable", provider: "chatgpt", billing: "chatgpt_plan", message: unavailable } },
    }));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    const assistance = screen.getByRole("region", { name: "Assistance au cadrage" });
    expect(within(assistance).getByText("Certaines exclusions ne sont pas transmises au lecteur de plans.")).toBeVisible();
    await user.type(within(assistance).getByRole("textbox", { name: "Consigne pour le métré" }), "Exclure les locaux techniques.");
    await user.click(within(assistance).getByRole("button", { name: "Analyser la consigne" }));
    const line = await within(assistance).findByText(unavailable, { exact: false });
    expect(within(line).getByRole("link", { name: "Mon profil" })).toHaveAttribute("href", "/dashboard/profile");
    expect(within(assistance).queryByText(/indisponible|n’a pas été analysée/)).not.toBeInTheDocument();
    expect(within(assistance).queryByText(/^Via /)).not.toBeInTheDocument();

    await user.click(within(assistance).getByRole("button", { name: "Ajouter une exclusion" }));
    await user.type(within(assistance).getByRole("textbox", { name: "Exclusion à ajouter" }), "Locaux techniques{Enter}");
    expect(within(assistance).getByRole("status")).toHaveTextContent("Exclusion ajoutée au métré.");
    expect(step("Ce que je veux mesurer")).toHaveAccessibleDescription(expect.stringContaining("Locaux techniques"));
    await waitFor(() => expect(stored.scope.exclusions).toEqual([withheld, "Locaux techniques"]));
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("keeps a typed and unsaved value when the step changes", async () => {
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Points à préciser"));
    await user.click(within(openStep()).getByText("Ajouter un point à préciser"));
    await user.type(screen.getByRole("textbox", { name: "Nouveau point à préciser" }), "Hauteur sous plafond du R+1 ?");
    await user.click(step("Mes documents"));
    await user.click(step("Points à préciser"));
    expect(screen.getByRole("textbox", { name: "Nouveau point à préciser" })).toHaveValue("Hauteur sous plafond du R+1 ?");
  });

  it("shows the notice for the selected API settings and hands the approval to the brief", async () => {
    stored = { ...stored, destination: { kind: "analysis_only", estimate_version_id: null, reviewer: null, confirmed: false } };
    const plan = { name: SOURCE.document_name, id: SOURCE.document_id, version: "b".repeat(64), state: "not_analysed" as const };
    const notice = { digest: "a".repeat(64), message: "Vérifiez votre forfait ChatGPT." };
    const keyNotice = { digest: "d".repeat(64), message: "Le métré utilisera votre clé personnelle OpenAI." };
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("personal_api_key"));
    readBriefNotice.mockResolvedValue({ plans: [plan], notice: keyNotice });
    const onLaunch = vi.fn();
    render(<TakeoffPreparationPanel {...props} briefConfirmation={{ plans: [plan], notice, onReload: vi.fn(), onLaunch }} />);
    const user = userEvent.setup();
    await steps();
    await validatePreparation(user);
    expect(await screen.findByText(keyNotice.message)).toBeVisible();
    const { paymentChoice } = readBriefNotice.mock.lastCall?.[0] ?? {};
    expect(paymentChoice).toMatchObject({ source: "personal_api_key", expectedConnectionId: FIXTURE_KEY_CONNECTION });
    await user.click(screen.getByRole("button", { name: "Lancer le métré" }));
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(storedRevision, "measure_all", [{ id: plan.id, version: plan.version }], keyNotice.digest, paymentChoice));
  });

  it("shows the target version among the advanced settings of a launch on a version, and names it beside the launch", async () => {
    stored.destination = { kind: "estimate_review", estimate_version_id: VERSION_ID, reviewer: null, confirmed: false };
    render(<TakeoffPreparationPanel {...props} analysisOnly={false} estimateVersionId={VERSION_ID} onLaunch={vi.fn()}
      destinationSummary="Un nouveau brouillon sera créé depuis V1 avant lancement."
      destinationControls={<label>Version cible<select defaultValue={VERSION_ID}><option value={VERSION_ID}>V2</option></select></label>} />);
    await steps();
    expect(within(summary()).getByText("Destination").nextElementSibling).toHaveTextContent("Revue du devis");
    expect(screen.getByRole("combobox", { name: "Version cible", hidden: true })).not.toBeVisible();
    expect(within(screen.getByRole("region", { name: "Lancement" })).getByText("Destination : Un nouveau brouillon sera créé depuis V1 avant lancement.")).toBeVisible();
    fireEvent.click(within(openStep()).getByText("Réglages avancés"));
    expect(screen.getByRole("combobox", { name: "Version cible" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Destination des résultats" })).toHaveValue("estimate_review");
    fireEvent.click(screen.getByRole("checkbox", { name: /^Je confirme la destination/ }));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeEnabled();
  });

  it("reopens the destination confirmation when the target version changes", async () => {
    stored.destination = { kind: "estimate_review", estimate_version_id: VERSION_ID, reviewer: null, confirmed: true };
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    const panel = (estimateVersionId: string) => <TakeoffPreparationPanel {...props} analysisOnly={false} estimateVersionId={estimateVersionId} onLaunch={onLaunch} />;
    const { rerender } = render(panel(VERSION_ID));
    const launch = await screen.findByRole("button", { name: "Lancer le métré" });
    expect(launch).toBeEnabled();
    rerender(panel("44444444-4444-4444-8444-444444444444"));
    const confirmation = screen.getByRole("checkbox", { name: /^Je confirme la destination/ });
    expect(confirmation).not.toBeChecked();
    expect(launch).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Utiliser la version cible sélectionnée" }));
    expect(launch).toBeDisabled();
    await user.click(confirmation);
    expect(launch).toBeEnabled();
  });
});

describe("TakeoffPreparationPanel as a page, paying with the member's API key", () => {
  it("shows the key's ceiling above the launch without opening the advanced settings", async () => {
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("personal_api_key"));
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    const launchBar = within(await screen.findByRole("region", { name: "Lancement" }));
    expect(await launchBar.findByText(/Plafond pour cette demande avec votre clé API OpenAI/)).toBeVisible();
    expect(advanced()).not.toHaveAttribute("open");
    expect(launchBar.getByRole("button", { name: "Lancer le métré" })).toBeEnabled();
  });
});

describe("TakeoffPreparationPanel as a page, for a relaunch", () => {
  const relaunchPlans: RelaunchPlanChoice = {
    planSetId: PLAN_SET_ID, checkedPlanSetId: PLAN_SET_ID, eligiblePlanSetIds: [PLAN_SET_ID],
    currentIds: [SOURCE.document_id, SECOND_PLAN.document_id], defaultIds: [SOURCE.document_id, SECOND_PLAN.document_id],
    states: { [SOURCE.document_id]: "failed", [SECOND_PLAN.document_id]: "not_analysed" },
    readThrough: {}, stops: {}, unavailable: {}, withoutCopy: [],
  };

  it("chooses the plans to relaunch from their reading state, refreshes them before relaunching, then relaunches the choice", async () => {
    stored = buildDeducedTakeoffPreparation({ sources: [SOURCE, SECOND_PLAN], planSetId: PLAN_SET_ID });
    availableSources = [SOURCE, SECOND_PLAN];
    const refresh = vi.fn().mockResolvedValueOnce({ ...relaunchPlans, states: { ...relaunchPlans.states, [SOURCE.document_id]: "analysed" } })
      .mockResolvedValue({ ...relaunchPlans, states: { ...relaunchPlans.states, [SOURCE.document_id]: "analysed" } });
    const onLaunch = vi.fn();
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} planChoice="required" relaunchPlans={relaunchPlans} onRefreshRelaunchPlans={refresh} onLaunch={onLaunch} />);

    await steps();
    expect(within(summary()).getByText("Plans à relancer").nextElementSibling).toHaveTextContent("2");
    await user.click(step("Mes documents"));
    expect(screen.getByRole("heading", { name: "Plans à relancer" })).toBeVisible();
    const second = screen.getByRole("checkbox", { name: /Plan plomberie R\+2\.pdf.*Non lu/ });
    expect(screen.getByRole("checkbox", { name: /Plan plomberie R\+1\.pdf.*Échec|Plan plomberie R\+1\.pdf.*échou/i })).toBeChecked();
    expect(second).toBeChecked();
    await validatePreparation(user);
    await user.click(screen.getByRole("button", { name: "Relancer 2 plans avec mon forfait" }));
    expect(await screen.findByText(/La sélection a été actualisée/)).toBeVisible();
    expect(actions.confirm).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
    await user.click(step("Mes documents"));
    expect(screen.getByRole("checkbox", { name: /Plan plomberie R\+1\.pdf/ })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /^Je confirme les documents/ })).not.toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: /^Je confirme les documents/ }));
    await user.click(step("Vérifier et lancer"));
    await user.click(screen.getByRole("button", { name: "Relancer 1 plan avec mon forfait" }));
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(expect.any(Number), 1, [SECOND_PLAN.document_id]));
    expect(actions.confirm).toHaveBeenCalledWith(expect.objectContaining({ planFileIds: [SECOND_PLAN.document_id] }));
  });

  it("chooses, in one click, a plan the preparation had left aside", async () => {
    stored = buildDeducedTakeoffPreparation({ sources: [SOURCE, SECOND_PLAN], planSetId: PLAN_SET_ID });
    stored.sources = stored.sources.map((source) => source.document_id === SECOND_PLAN.document_id ? { ...source, active: false } : source);
    availableSources = [SOURCE, SECOND_PLAN];
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} planChoice="required" relaunchPlans={{ ...relaunchPlans, defaultIds: [SOURCE.document_id] }}
      onRefreshRelaunchPlans={vi.fn().mockResolvedValue(relaunchPlans)} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Mes documents"));
    const second = screen.getByRole("checkbox", { name: `Utiliser ${SECOND_PLAN.document_name}` });
    expect(second).not.toBeChecked();
    await user.click(second);
    expect(screen.getByRole("checkbox", { name: /Plan plomberie R\+2\.pdf/ })).toBeChecked();
    await validatePreparation(user);
    expect(screen.getByRole("button", { name: "Relancer 2 plans avec mon forfait" })).toBeEnabled();
  });

  it("asks for at least one plan when every plan is unticked", async () => {
    stored = buildDeducedTakeoffPreparation({ sources: [SOURCE], planSetId: PLAN_SET_ID });
    const single = { ...relaunchPlans, currentIds: [SOURCE.document_id], defaultIds: [SOURCE.document_id] };
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} planChoice="required" relaunchPlans={single} onRefreshRelaunchPlans={vi.fn()} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Mes documents"));
    await user.click(screen.getByRole("checkbox", { name: /Plan plomberie R\+1\.pdf/ }));
    expect(missing()).toHaveTextContent("Cochez au moins un plan à relancer.");
    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Relancer 0 plan avec mon forfait" })).toBeDisabled();
  });
});
