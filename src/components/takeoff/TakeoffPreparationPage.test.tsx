import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DirectChoices, type DirectSelection } from "./direct-choices";
import { useRefreshItemList } from "@/components/takeoff/TakeoffItemListActions";
import { TakeoffPreparationPanel } from "@/components/takeoff/TakeoffPreparationPanel";
import { UserProvider, useUserContext, type UserProfile } from "@/lib/auth/user-context";
import { createEmptyTakeoffPreparation, evaluateTakeoffPreparation, takeoffPreparationSchema, takeoffPreparationSourceSchema, type TakeoffPreparation } from "@/lib/takeoff/preparation";
import { buildDeducedTakeoffPreparation, resolveDeducedPlanVersions } from "@/lib/takeoff/preparation-from-dossier";
import { planLabel } from "./preparation-plan-list";
import { pageType } from "./TakeoffViewReview";
import type { TakeoffPreparationAssistance } from "@/lib/takeoff/preparation-assistance";
import type { RelaunchPlanChoice } from "@/lib/takeoff/relaunch-plan-choice-server";
import { FIXTURE_KEY_CONNECTION, fixtureTakeoffPaymentOptions, NO_PAYMENT_OPTIONS } from "@/lib/takeoff/payment-settings.test-fixtures";

// The preparation page groups its editable rows and one confirmation in the
// recap and its one confirmation before the launch button. The wizard of the dialog keeps its own tests (TakeoffPreparationPanel.test.tsx).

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
// The plan viewer of the scale check is replaced by one cote: 10 mm on the sheet, one metre at 1/100.
const POINTED = vi.hoisted(() => ({ span: 10 / (25.4 / 72), sha256: "c".repeat(64) }));
vi.mock("@/components/takeoff/TakeoffCalibrationReferencePicker", () => ({
  TakeoffCalibrationReferencePicker: ({ onInspect, onMeasure, zones, page, workspace }: {
    workspace?: import("./TakeoffCalibrationReferencePicker").PlanWorkspace;
    onInspect: (reading: unknown) => void; page: number;
    onMeasure: (span: number, points: { x: number; y: number }[]) => void;
    zones?: import("@/components/affaires/PlanZoneEditor").PlanScaleSource;
  }) => <>
    {workspace?.drawing && <>
      {(["include", "exclude"] as const).map(mode => <button key={mode} type="button"
        aria-pressed={workspace.drawing!.mode === mode} onClick={() => workspace.drawing!.onMode(mode)}>
        {mode === "include" ? "Inclure" : "Exclure"}
      </button>)}
      {workspace.drawing.mode === "exclude" && <span>Toute la page sera mesurée, sauf les zones exclues.</span>}
    </>}
    <button type="button" onClick={() => {
      onInspect({ hash: POINTED.sha256, pageCount: 2, multiple: false, candidates: [], denominator: null });
      onMeasure(POINTED.span, [{ x: 0, y: 0 }, { x: POINTED.span, y: 0 }]);
    }}>Pointer la cote d’essai</button>
    <button type="button" onClick={() => onInspect({ hash: POINTED.sha256, pageCount: 2, multiple: true, candidates: [25, 50], denominator: null })}>
      Lire les deux vues
    </button>
    {zones && <button type="button" onClick={() => zones.onRetain?.(POINTED.sha256, {
      width: 200, height: 100, page,
      zones: [25, 50].map((ratio, index) => {
        const x = 100 * index;
        return { bounds: { x0: x, y0: 0, x1: x + 90, y1: 100 }, ratio, include: true,
          reference: { from: { x: x + 5, y: 5 }, to: { x: x + 77, y: 5 }, metres: 0.0254 * ratio } };
      }),
    })}>Retenir les vues</button>}
  </>,
}));
const readItemList = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/takeoff-dossier-item-list", () => ({
  readPreparationItemListAction: readItemList, prepareDossierItemListAction: vi.fn(),
}));
// A list applied from the page reads the step again and refreshes the server-rendered parts of the page.
vi.mock("next/navigation", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/navigation")>(),
  useRouter: () => ({ refresh: vi.fn() }),
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "22222222-2222-4222-8222-222222222222";
const PLAN_SET_ID = "33333333-3333-4333-8333-333333333333";
const SOURCE = takeoffPreparationSourceSchema.parse({ document_id: "plan-1", document_name: "Plan plomberie R+1.pdf", kind: "plan", revision: "A", source_version: "version-a", pages: [1], active: true, confirmed: false, plan_set_id: PLAN_SET_ID, page_count: 1 });
const SECOND_PLAN = { ...SOURCE, document_id: "plan-2", document_name: "Plan plomberie R+2.pdf", source_version: "version-b" };

function success<T>(data: T) { return { ok: true as const, data }; }
/** A value held until the case lets it go. */
function hold<T>() {
  let release!: (value: T) => void;
  const held = new Promise<T>((resolve) => { release = resolve; });
  return { held, release };
}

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
let validatedPlanIds: string[] | undefined;
function state() {
  return { draft: structuredClone(stored), revision: storedRevision, availableSources, validatedPlanIds, changedSourceIds: [], needsSave, confirmedAt: storedConfirmedAt, confirmedBy: storedConfirmedAt ? "user" : null, sourceFingerprint: "files-a", briefUpdatedAt: "2026-12-01T00:00:00Z", readiness: evaluateTakeoffPreparation(stored) };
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
  validatedPlanIds = undefined;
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
  actions.triageAvailability.mockResolvedValue(success({ status: "disabled", message: "Le tri des pages n'est pas activé.", model: "gpt-6-luna", max_pages: 60 }));
});
afterEach(cleanup);

const props = { projectId: PROJECT_ID, planSetId: PLAN_SET_ID };
/** The step shown: every step stays mounted, the others hidden. */
const openStep = () => screen.getByRole("region", { name: /^\d\. / });
const advancedRow = () => within(openStep()).getByRole("button", { name: "Réglages avancés" });
const advanced = () => advancedRow().closest<HTMLElement>("[data-slot='disclosure']")!;
const missing = () => screen.getByRole("list", { name: "Pour lancer le métré" });
const steps = () => screen.findByRole("navigation", { name: "Étapes de préparation du métré" });
const step = (title: string) => within(screen.getByRole("navigation", { name: "Étapes de préparation du métré" }))
  .getByRole("button", { name: new RegExp(`${title}$`) });
const row = (label: string) => within(recap()).getByRole("button", { name: new RegExp(`^${label} `) });
/** The one confirmation of the page, under « Ce que vous lancez ». */
const recapConfirmation = () => screen.getByRole("checkbox", { name: "Je confirme ce récapitulatif" });
const recap = () => screen.getByRole("region", { name: "Ce que vous lancez" });

async function validatePreparation(user: ReturnType<typeof userEvent.setup>) {
  await user.click(step("Vérifier et lancer"));
  if (!(recapConfirmation() as HTMLInputElement).checked) await user.click(recapConfirmation());
}

const reading = (name: string) => screen.getByRole("combobox", { name: "Lecture de " + name });
const toList = () => screen.getByRole("button", { name: "Liste des plans" });
const reviewPage = () => screen.getByRole("combobox", { name: "Page du plan" });

describe("TakeoffPreparationPanel as a page", () => {
  it("selects pages in the PDF, guards the last one and returns to the same selection in the register", async () => {
    stored.sources = [{ ...SOURCE, page_count: 2, pages: [] }];
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    const user = userEvent.setup();
    await steps();
    await user.click(screen.getByRole("button", { name: "Passer en revue" }));
    const currentPage = () => screen.getByRole("checkbox", { name: /^Retenir cette page/ });
    await user.click(currentPage());
    expect(currentPage()).not.toBeChecked();
    await user.selectOptions(reviewPage(), "2");
    expect(currentPage()).toBeChecked();
    expect(currentPage()).toBeDisabled();
    await user.click(toList());
    await user.click(screen.getByRole("button", { name: /^Choisir les pages de / }));
    expect(screen.getByLabelText(`Pages de ${SOURCE.document_name}`)).toHaveValue("2");
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("undoes only the filtered batch on previously confirmed sources and asks for confirmation again", async () => {
    stored.sources = [SOURCE, SECOND_PLAN].map(source => ({ ...source, confirmed: true }));
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    const user = userEvent.setup();
    await steps();
    await user.click(screen.getByRole("button", { name: "En lot" }));
    await user.click(screen.getByRole("checkbox", { name: "Sélectionner tous les plans affichés" }));
    const search = screen.getByRole("searchbox", { name: "Rechercher un plan" });
    await user.type(search, "R+2");
    await user.selectOptions(screen.getByLabelText("Lecture des plans du lot"), "excluded");
    await user.clear(search);
    expect(reading(SOURCE.document_name)).toHaveValue("whole");
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("excluded");
    await user.click(screen.getByRole("button", { name: "Annuler" }));
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("whole");
    await user.click(step("Vérifier et lancer"));
    expect(recapConfirmation()).not.toBeChecked();
  });

  it("includes the selected pages of annexes and purchase details in the read-only recap", async () => {
    stored.objective = "prepare_purchase";
    stored.conventions.purchase = { deductions: "Trémies", waste_percent: 5, packaging: "Barres de 3 m", rounding: "Au colis" };
    stored.sources = [SOURCE, { ...SECOND_PLAN, kind: "cctp", document_name: "Cahier.pdf", pages: [2], page_count: 6 }];
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    const user = userEvent.setup();
    await steps();
    await user.click(step("Vérifier et lancer"));
    await user.click(row("Plans"));
    await user.click(row("Achats"));
    const summary = within(recap());
    expect(summary.getByText(/Cahier.pdf - p. 2/)).toBeVisible();
    expect(summary.getByText("Conditionnement - Barres de 3 m")).toBeVisible();
    await user.click(summary.getByRole("button", { name: "Modifier la pièce Cahier.pdf" }));
    expect(screen.getByRole("listitem", { name: "Cahier.pdf" })).toHaveFocus();
  });

  it("orders the list and review by floor, then zone, without editing the preparation", async () => {
    const names = ["Schéma", "R+10", "Bat_SS1_Z10", "Bat_SS1_Z2", "A_SS1_Z2", "Bat_TOI_Z1", "RDC", "N2", "SS4", "R+2 à R+6"];
    stored.sources = names.map((name, i) => ({ ...SOURCE, document_id: "id-" + i, document_name: name + ".pdf" }));
    stored.sources[3].plan_scope = "reference";
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    const user = userEvent.setup();
    await steps();
    const list = within(screen.getByRole("list", { name: "Plans à lire" }));
    const order = () => list.getAllByRole("combobox", { name: /^Lecture de / }).map(control => control.getAttribute("aria-label"));
    const labels = (indices: number[]) => indices.map(i => "Lecture de " + names[i] + ".pdf");
    expect(order()).toEqual(labels([8, 3, 4, 2, 6, 7, 1, 5, 0, 9]));
    await user.click(screen.getByRole("button", { name: "Trier par nom de plan" }));
    expect(order()[0]).toBe(labels([4])[0]);
    await user.click(screen.getByRole("button", { name: "Trier par nom de plan" }));
    expect(order()).toEqual(labels(names.map((_, i) => i)));
    await user.click(screen.getByRole("button", { name: "Niveau - Trier du sous-sol au toit" }));
    await user.click(screen.getByRole("button", { name: "Niveau - Trier du toit au sous-sol" }));
    const descending = [5, 1, 7, 6, 3, 4, 2, 8, 0, 9];
    expect(order()).toEqual(labels(descending));
    expect(reading("Bat_SS1_Z2.pdf")).toHaveValue("reference");
    expect(actions.save).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Passer en revue" }));
    const review = within(await screen.findByRole("dialog"));
    const options = review.getByLabelText("Plan").querySelectorAll("option");
    expect(Array.from(options, option => option.value)).toEqual(descending.map(i => "id-" + i));
  });

  it("uses only the pages kept by the reader, including overrides and pages to review", () => {
    const entry = { request_fingerprint: null, type: "reseau" as const, confidence: 1, reason: null, status: "corrected" as const };
    const plan = { ...SOURCE, page_count: 3, pages: [2, 3], page_triage: {
      source_version: SOURCE.source_version, page_count: 3, questions_fingerprint: "a".repeat(64), model: "test",
      prompt_version: "test", usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 }, generated_at: "2026-01-01T10:00:00.000Z",
      accepted: true, pages: [
        { ...entry, page: 1, level: "R+1", zone: "Z1", proposal: "keep" as const },
        { ...entry, page: 2, level: "R+2", zone: "Z2", proposal: "exclude" as const },
        { ...entry, page: 3, level: "R+2", zone: "Z2", proposal: "review" as const, status: "to_review" as const },
      ],
    } };
    expect(planLabel(plan)).toMatchObject({ level: "R+2", rank: 2, zone: "2" });
    expect(planLabel({ ...plan, pages: [2] })).toMatchObject({ rank: 2, zone: "2" });
    expect(planLabel({ ...plan, pages: [3] })).toMatchObject({ rank: 2, zone: "2" });
    expect(planLabel({ ...plan, pages: [] }).rank).toBeNull();
    expect(planLabel({ ...plan, active: false }).level).toBe("R+1");
  });

  it("keeps the floor order after confirmation when a title block contains a phase or a generic label", () => {
    const restored = (level: string, document_name: string) => planLabel({
      ...SOURCE, confirmed: true, document_name,
      plan_identity: { level, building: null, discipline: null, number: null, revision: null },
    });
    const basement = restored("exe", "Projet_EXE_SS3_Z2.pdf");
    expect(basement.zone).toBe("2");
    expect(basement.rank).toBeLessThan(restored("SS2", "Projet.pdf").rank!);
    expect(restored("type", "Projet_N4_Z1.pdf")).toMatchObject({ rank: 4, zone: "1" });
    expect(restored("R+5", "Projet_N4_Z1.pdf")).toMatchObject({ rank: 5 });
    expect(restored("R+1 et R+2", "Projet_N4_Z1.pdf").rank).toBeNull();
    expect(restored("exe", "Synoptique.pdf").rank).toBeNull();
  });

  it("reads normalized floor and roof codes in the title block", () => {
    const label = (level: string) => planLabel({ ...SOURCE,
      plan_identity: { level, building: null, discipline: null, number: null, revision: null } });
    expect(label("n0")).toMatchObject({ level: "RDC", rank: 0 });
    expect(label("n2")).toMatchObject({ level: "R+2", rank: 2 });
    expect(label("toi").level).toBe("TOITURE");
    expect(label("toi").rank).toBeGreaterThan(label("n10").rank!);
  });

  it("prefers accepted page data of the current file, then the title block, then the filename", async () => {
    const triage = { source_version: "version-a", page_count: 1, questions_fingerprint: "a".repeat(64), model: "test",
      prompt_version: "test", usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 }, generated_at: "2026-01-01T10:00:00.000Z",
      accepted: true, pages: [{ page: 1, request_fingerprint: null, type: "reseau" as const, level: "R+2", zone: "Z3",
        confidence: 1, proposal: "keep" as const, status: "corrected" as const, reason: null }] };
    const plan_identity = { level: "SS2", building: null, discipline: null, number: null, revision: null };
    stored.sources = [
      { ...SOURCE, document_name: "Plan Z1.pdf", plan_identity, page_triage: triage },
      { ...SOURCE, document_id: "alt", document_name: "Bat_N2_Z2 - R+2 Z2.pdf" },
      { ...SECOND_PLAN, document_name: "Plan R+5.pdf", plan_identity, page_triage: triage },
    ];
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    const list = within(screen.getByRole("list", { name: "Plans à lire" }));
    expect(list.getAllByRole("combobox", { name: /^Lecture de / }).map(el => el.getAttribute("aria-label")))
      .toEqual(["Lecture de Plan R+5.pdf", "Lecture de Bat_N2_Z2 - R+2 Z2.pdf", "Lecture de Plan Z1.pdf"]);
  });

  it("filters and edits only visible retained plans, then restores the selection without opening a PDF", async () => {
    stored.sources = [SOURCE, SECOND_PLAN, { ...SECOND_PLAN, document_id: "autre", document_name: "Atelier SS1.pdf", active: false }];
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    const user = userEvent.setup();
    await steps();
    const search = screen.getByRole("searchbox", { name: "Rechercher un plan" });
    await user.type(search, "R+2");
    expect(screen.queryByRole("checkbox", { name: /pour le lot/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "En lot" }));
    const pickAll = () => screen.getByRole("checkbox", { name: "Sélectionner tous les plans affichés" });
    const bulk = () => screen.getByRole("combobox", { name: "Lecture des plans du lot" });
    expect(bulk()).toBeDisabled();
    await user.click(pickAll());
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("whole");
    await user.selectOptions(bulk(), "reference");
    await user.clear(search);
    expect(reading(SOURCE.document_name)).toHaveValue("whole");
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("reference");
    expect(reading("Atelier SS1.pdf")).toHaveValue("excluded");
    await user.click(screen.getByRole("button", { name: "Annuler" }));
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("whole");
    await user.click(screen.getByRole("button", { name: "En lot" }));
    await user.click(pickAll());
    expect(reading("Atelier SS1.pdf")).toHaveValue("excluded");
    await user.selectOptions(bulk(), "restore");
    expect(reading("Atelier SS1.pdf")).toHaveValue("whole");
    expect(actions.preview).not.toHaveBeenCalled();
  });

  it("reviews only outstanding PDFs and keeps a partial note until the user decides to discard it", async () => {
    stored.sources = [SOURCE, { ...SECOND_PLAN, reviewed_views: [{ page: 1, kind: "implantation" }] }];
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    const user = userEvent.setup();
    await steps();
    await user.click(screen.getByRole("button", { name: "Choisir le parcours de revue" }));
    await user.click(screen.getByRole("button", { name: "À vérifier uniquement" }));
    const review = within(await screen.findByRole("dialog"));
    expect(review.getByLabelText("Plan").querySelectorAll("option")).toHaveLength(1);
    await user.click(review.getByRole("button", { name: "Consignes" }));
    await user.type(review.getByLabelText("Nouveau point à préciser"), "Hauteur du local ?");
    await user.click(toList());
    await user.click(review.getByRole("button", { name: "Rester" }));
    expect(review.getByLabelText("Nouveau point à préciser")).toHaveValue("Hauteur du local ?");
    await user.click(review.getByRole("button", { name: "Ajouter" }));
    await user.click(toList());
    await waitFor(() => expect(stored.unknowns).toContainEqual(expect.objectContaining({ source_document_id: SOURCE.document_id, page: 1 })));
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("clears an empty zone request when its last measurement page becomes a section", async () => {
    const plan = { ...SOURCE, document_name: "Atelier.pdf", plan_scope: "zone" as const };
    stored.sources = [plan, SECOND_PLAN];
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    const user = userEvent.setup();
    await steps();
    expect(reading(plan.document_name)).toHaveValue("zone");
    await user.click(screen.getByRole("button", { name: /^Voir le plan Atelier/ }));
    await user.click(screen.getByRole("button", { name: "Vérification" }));
    await user.selectOptions(screen.getByRole("combobox", { name: /^Type de plan de Atelier/ }), "coupe");
    await user.click(screen.getByRole("button", { name: "Valider" }));
    await waitFor(() => expect(stored.sources[0].reviewed_views).toEqual([{ page: 1, kind: "coupe" }]));
    expect(stored.sources[0].plan_scope).toBeUndefined();
    await user.click(toList());
    expect(reading(plan.document_name)).toHaveValue("reference");
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("whole");
  });

  it("keeps confirmed categories, reference-only schematics and local corrections on reopening", async () => {
    const plan = { ...SOURCE, document_name: "Atelier.pdf", drawing_view: { kind: "implantation" as const } };
    const scheme = { ...SECOND_PLAN, document_name: "Principe.pdf", page_count: 3, pages: [],
      drawing_view: { kind: "synoptique" as const, pages: [{ page: 1, kind: "synoptique" as const }] } };
    stored.sources = [plan, scheme];
    availableSources = stored.sources;
    validatedPlanIds = stored.sources.map(s => s.document_id);
    const open = () => render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    const view = open();
    const user = userEvent.setup();
    await steps();
    expect(screen.queryByText("Type à valider")).toBeNull();
    expect(screen.getAllByText("Type validé")).toHaveLength(2);
    expect(reading(plan.document_name)).toHaveValue("whole");
    expect(reading(scheme.document_name)).toHaveValue("reference");
    await user.click(screen.getByRole("button", { name: /^Voir le plan Atelier/ }));
    await user.click(screen.getByRole("button", { name: "Vérification" }));
    expect(screen.queryByRole("button", { name: /^Valider le type/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Corriger le type/ }));
    await user.selectOptions(screen.getByRole("combobox", { name: /^Type de plan/ }), "coupe");
    await user.click(screen.getByRole("button", { name: "Valider" }));
    await waitFor(() => expect(stored.sources[0].reviewed_views).toEqual([{ page: 1, kind: "coupe" }]));
    view.unmount();
    open();
    await steps();
    expect(reading(plan.document_name)).toHaveValue("reference");
    expect(reading(scheme.document_name)).toHaveValue("reference");
    expect(screen.queryByText("Type à valider")).toBeNull();
    expect(stored.sources[0].drawing_view).toEqual(plan.drawing_view);
    expect(stored.sources[1].reviewed_views).toBeUndefined();
  });

  it("only inherits an unambiguous type on the page concerned", () => {
    const plan = { ...SOURCE, drawing_view: { kind: "implantation" as const } };
    expect(pageType(plan, 1, undefined, false).saved).toBeUndefined();
    expect(pageType(SOURCE, 1, undefined, true).saved).toBeUndefined();
    expect(pageType({ ...plan, drawing_view: { kind: "autre" } }, 1, undefined, true).saved).toBeUndefined();
    expect(pageType(plan, 1, { kind: "coupe", multiple: false, count: 1 }, true).saved).toBeUndefined();
    const pages = [{ page: 1, kind: "coupe" as const }];
    expect(pageType({ ...plan, drawing_view: { ...plan.drawing_view, pages } }, 1, undefined, true).saved).toBeUndefined();
    const mixed = { ...plan, page_count: 2, drawing_view: { kind: "mixte" as const, pages } };
    expect(pageType(mixed, 1, undefined, true).saved).toBe("coupe");
    expect(pageType(mixed, 2, undefined, true).saved).toBeUndefined();
    expect(pageType({ ...mixed, reviewed_views: [{ page: 1, kind: "detail" }] }, 1, undefined, true).saved).toBe("detail");
  });

  it("reviews only the unresolved page of a mixed PDF even before the page count is sealed", async () => {
    const mixed = { ...SOURCE, document_name: "Atelier.pdf", page_count: null, pages: [],
      drawing_view: { kind: "mixte" as const, pages: [{ page: 1, kind: "implantation" as const }, { page: 2, kind: "coupe" as const }] } };
    const pending = { ...SECOND_PLAN, document_name: "Annexe.pdf", page_count: null, pages: [],
      drawing_view: { kind: "mixte" as const, pages: [{ page: 1, kind: "implantation" as const }, { page: 2, kind: "autre" as const }] } };
    stored.sources = [mixed, pending];
    availableSources = stored.sources;
    validatedPlanIds = stored.sources.map(s => s.document_id);
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    const user = userEvent.setup();
    await steps();
    expect(screen.getByText("Type validé")).toBeVisible();
    expect(screen.getByText("Type à valider")).toBeVisible();
    expect(screen.queryByText("0 vérifié")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Vérifier 1 plan" }));
    const review = within(await screen.findByRole("dialog"));
    expect(review.getByLabelText("Plan").querySelectorAll("option")).toHaveLength(1);
    expect(reviewPage()).toHaveValue("2");
    expect(pageType({ ...mixed, drawing_view: { kind: "mixte" } }, 1, undefined, true).saved).toBeUndefined();
  });

  it("proposes the plan type, leaves the dossier intact and applies a correction to just the reviewed page", async () => {
    const plan = { ...SOURCE, document_name: "Atelier.pdf", page_count: 2, pages: [1, 2],
      drawing_view: { kind: "autre" as const, suggestions: [{ page: 1, kind: "coupe" as const }] } };
    stored.sources = [plan];
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    const user = userEvent.setup();
    await steps();
    expect(screen.queryByText("Vues à préciser")).toBeNull();
    expect(reading(plan.document_name)).toHaveValue("whole");
    await user.click(screen.getByRole("button", { name: "Type à valider" }));
    expect(screen.getByText("Type proposé - Plan de coupe")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /^Valider le type/ }));
    await waitFor(() => expect(stored.sources[0].reviewed_views).toEqual([{ page: 1, kind: "coupe" }]));
    await user.click(screen.getByRole("button", { name: /^Corriger le type/ }));
    await user.selectOptions(screen.getByRole("combobox", { name: /^Type de plan/ }), "implantation");
    await user.click(screen.getByRole("button", { name: "Valider" }));
    await waitFor(() => expect(stored.sources[0].reviewed_views).toEqual([{ page: 1, kind: "implantation" }]));
    expect(stored.sources[0].drawing_view).toEqual(plan.drawing_view);
    await user.selectOptions(reviewPage(), "2");
    expect(screen.getByRole("combobox", { name: /^Type de plan/ })).toHaveValue("");
    await user.click(toList());
    await user.click(step("Vérifier et lancer"));
    expect(row("Plans")).not.toHaveTextContent("à vérifier");
  });

  it("avertit du remplacement d’une cote manuelle uniquement sur la page concernée", async () => {
    stored.sources = [{ ...SOURCE, document_name: "Atelier.pdf", pages: [1, 2], page_count: 2,
      drawing_view: { kind: "mixte", pages: [{ page: 1, kind: "mixte" }, { page: 2, kind: "mixte" }] } }];
    stored.conventions.calibration = { document_id: SOURCE.document_id, page: 2, reference_length: 1, reference_unit: "m",
      measured_span: 10, measured_span_unit: "paper_mm" };
    stored.conventions.measurement_basis = "calibrated";
    availableSources = stored.sources;
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(screen.getByRole("button", { name: "Vues à préciser" }));
    const warning = /vous remplacez l'échelle de cette page/;
    expect(within(await screen.findByRole("dialog")).queryByText(warning)).toBeNull();
    await user.selectOptions(reviewPage(), "2");
    expect(await screen.findByText(warning)).toBeVisible();
  });

  it("keeps the reminder until the selected PDF page has verified frames, without changing the requested measures", async () => {
    stored.sources = [{ ...SOURCE, document_name: "Atelier.pdf", pages: [1, 2, 3], page_count: 3,
      drawing_view: { kind: "mixte", pages: [{ page: 1, kind: "mixte" }, { page: 2, kind: "mixte" }, { page: 3, kind: "coupe" }] } }];
    availableSources = stored.sources;
    const user = userEvent.setup();
    const objective = stored.objective;
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    const review = () => screen.getByRole("button", { name: "Vues à préciser" });
    await user.click(review());
    await user.selectOptions(reviewPage(), "2");
    const dialog = within(await screen.findByRole("dialog", { name: "Préparation du plan" }));
    expect(dialog.getByText(/Atelier.pdf - page 2/)).toBeVisible();
    await user.click(toList());
    await user.click(step("Vérifier et lancer"));
    expect(row("Plans")).toHaveTextContent("2 pages à vérifier");
    await user.click(row("Plans"));
    await user.click(screen.getByRole("button", { name: "Modifier Plans" }));
    await user.click(review());
    await user.selectOptions(reviewPage(), "2");
    await user.click(await screen.findByText("Lire les deux vues"));
    await user.click(screen.getByText("Retenir les vues"));
    await user.click(toList());
    expect(await screen.findByText("Vues à préciser")).toBeVisible();
    await user.click(step("Vérifier et lancer"));
    expect(row("Plans")).toHaveTextContent("1 page à vérifier");
    await waitFor(() => expect(stored.sources[0].view_scales?.sheets.map(sheet => sheet.page)).toEqual([2]));
    expect(stored.objective).toEqual(objective);
    await user.click(step("Plans et périmètre"));
    await user.click(review());
    await user.click(await screen.findByText("Lire les deux vues"));
    await user.click(screen.getByText("Retenir les vues"));
    await user.click(toList());
    await user.click(step("Vérifier et lancer"));
    expect(row("Plans")).not.toHaveTextContent("à vérifier");
    expect(screen.queryByText("Vues à préciser")).toBeNull();
  });

  it("offers full sheets by default and only requires a drawing after an explicit zone choice", async () => {
    stored.sources = [{ ...SOURCE, drawing_view: { kind: "synoptique" } },
      { ...SECOND_PLAN, pages: [2, 4], page_count: 5, drawing_view: { kind: "mixte", pages: [{ page: 2, kind: "coupe" }] } }];
    stored.scope.instruction = { mode: "areas", text: "Atelier uniquement" };
    availableSources = stored.sources;
    actions.preview.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("whole");
    expect(screen.queryByRole("button", { name: /^Tracer une zone sur/ })).toBeNull();
    expect(reading(SOURCE.document_name)).toHaveValue("reference");
    expect(screen.queryByRole("button", { name: /^Délimiter sur le plan/ })).toBeNull();
    await user.selectOptions(reading(SECOND_PLAN.document_name), "zone");
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("combobox", { name: "Plan" })).toHaveValue(SECOND_PLAN.document_id);
    expect(dialog.getByRole("combobox", { name: "Page du plan" })).toHaveValue("4");
    expect(dialog.getByRole("button", { name: "Inclure" })).toHaveAttribute("aria-pressed", "true");
    await user.keyboard("{Escape}");
    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    await user.click(within(missing()).getByRole("button", { name: /^Délimiter sur le plan/ }));
    expect(within(await screen.findByRole("dialog")).getByLabelText("Page du plan")).toHaveValue("4");
    await user.keyboard("{Escape}");
    expect(actions.assist).not.toHaveBeenCalled();
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("keeps one saved contour alongside a whole plan and a reference before the brief is confirmed", async () => {
    const hash = "a".repeat(64);
    stored.sources = [{ ...SOURCE, content_hash: hash },
      { ...SECOND_PLAN, page_count: 4, pages: [2, 4], drawing_view: { kind: "mixte", pages: [
        { page: 2, kind: "coupe" }, { page: 4, kind: "implantation" },
      ] } },
      { ...SOURCE, document_id: "plan-3", document_name: "Schéma de principe.pdf", drawing_view: { kind: "synoptique", manual: true } }];
    stored.scope.instruction = { mode: "areas", text: "Atelier technique uniquement" };
    stored.scope.plan_areas = [{ id: "c540bbf4-7037-411b-870c-33fe9c06a30c", label: "Atelier", mode: "include",
      document_id: SOURCE.document_id, page: 1, source_sha256: hash,
      outline: [{ x: 0.1, y: 0.1 }, { x: 0.7, y: 0.1 }, { x: 0.7, y: 0.5 }, { x: 0.1, y: 0.5 }] }];
    availableSources = stored.sources;
    actions.preview.mockReturnValue(new Promise(() => {}));
    const onLaunch = vi.fn();
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} launchDisabled onLaunch={onLaunch} />);
    expect(within(await steps()).getAllByRole("button")).toHaveLength(3);
    await user.click(screen.getByText("Filtres, zones et exclusions"));
    expect(screen.getByRole("region", { name: "Périmètre retenu" })).toBeVisible();
    // The zones are listed once, where they are changed.
    const zones = within(screen.getByRole("region", { name: "Zones délimitées sur plan" }));
    expect(zones.getByRole("list")).toHaveTextContent(SOURCE.document_name);
    const plans = within(within(openStep()).getByRole("list", { name: "Plans à lire" }));
    expect(plans.getAllByRole("listitem")).toHaveLength(3);
    expect(reading(SOURCE.document_name)).toHaveValue("zone");
    const open = () => screen.getByRole("button", { name: "Voir le plan " + SOURCE.document_name + " - page 1" });
    await user.click(open());
    const row = within(await screen.findByRole("dialog"));
    expect(row.getByText("Atelier - p. 1")).toBeVisible();
    expect(row.getByText("Tracé enregistré")).toBeVisible();
    await user.click(row.getByRole("button", { name: "Retirer le tracé de Atelier, page 1" }));
    expect(row.getByText("La page 1 sera mesurée en entier.")).toBeVisible();
    await user.click(row.getByRole("button", { name: "Annuler" }));
    await user.click(toList());
    expect(reading(SOURCE.document_name)).toHaveValue("zone");
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("whole");
    const reference = reading("Schéma de principe.pdf");
    expect(reference).toHaveValue("reference");
    expect(within(reference).getByRole("option", { name: "Plan entier" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /^Voir le plan Schéma/ }));
    await user.click(screen.getByRole("button", { name: "Vérification" }));
    const schema = within(screen.getByRole("dialog"));
    expect(schema.getAllByText(/Synoptique/)[0]).toBeVisible();
    expect(schema.getByText("Recoupement - sans comptage autonome")).toBeVisible();
    await user.click(toList());
    expect(screen.queryByRole("button", { name: /^Délimiter sur le plan/ })).toBeNull();
    await user.selectOptions(reading(SOURCE.document_name), "whole");
    expect(zones.queryByRole("list")).toBeNull();
    await user.click(open());
    expect(screen.queryByText("Tracé enregistré")).toBeNull();
    await user.click(toList());
    await user.selectOptions(reading(SOURCE.document_name), "zone");
    expect(zones.getByRole("list")).toHaveTextContent("Atelier");
    await user.click(zones.getByRole("button", { name: "Modifier la zone Atelier" }));
    const existing = within(await screen.findByRole("dialog"));
    expect(existing.getByLabelText("Plan")).toHaveValue(SOURCE.document_id);
    expect(existing.getByLabelText("Plan")).toBeDisabled();
    expect(existing.getByLabelText("Nom de la zone")).toHaveValue("Atelier");
    await user.keyboard("{Escape}");
    expect(step("Plans et périmètre")).toHaveAttribute("aria-current", "step");
    expect(screen.queryByRole("button", { name: /^Délimiter sur le plan/ })).toBeNull();
    expect(actions.confirm).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
  });

  it("keeps a contour reclassified as a check until a deliberate decision and blocks both launch and silent reuse", async () => {
    stored.sources = [SOURCE, { ...SECOND_PLAN, drawing_view: { kind: "synoptique", manual: true } }];
    stored.scope.plan_areas = [{ id: "c540bbf4-7037-411b-870c-33fe9c06a30c", label: "Ancien tracé", mode: "include",
      document_id: SECOND_PLAN.document_id, page: 1, source_sha256: "a".repeat(64),
      outline: [{ x: 0.1, y: 0.1 }, { x: 0.7, y: 0.1 }, { x: 0.7, y: 0.5 }, { x: 0.1, y: 0.5 }] }];
    availableSources = stored.sources;
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    await user.click(within(missing()).getByRole("button", { name: /Ancien tracé.*vue de recoupement/ }));
    expect(screen.getByRole("button", { name: "Modifier la zone Ancien tracé" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Retirer la zone Ancien tracé" }));
    await user.click(step("Vérifier et lancer"));
    expect(recapConfirmation()).not.toBeChecked();
    expect(screen.queryByText(/Ancien tracé.*vue de recoupement/)).not.toBeInTheDocument();
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("prépare une exclusion ou une deuxième zone sur le bon plan et conserve le brouillon si on annule", async () => {
    stored.sources = [SOURCE, { ...SECOND_PLAN, pages: [2], page_count: 2 }];
    availableSources = stored.sources;
    actions.preview.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.selectOptions(reading(SECOND_PLAN.document_name), "zone");
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "Exclure" }));
    expect(dialog.getByRole("button", { name: "Exclure" })).toHaveAttribute("aria-pressed", "true");
    expect(dialog.getByLabelText("Page du plan")).toHaveValue("2");
    expect(dialog.getByText(/Toute la page sera mesurée/)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Inclure" }));
    expect(dialog.getByRole("button", { name: "Inclure" })).toHaveAttribute("aria-pressed", "true");
    await user.keyboard("{Escape}");
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("zone");
    expect(screen.getByRole("button", { name: "Zone à tracer" })).toBeVisible();
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("keeps the other suggestions and corrections after applying one role, without another request", async () => {
    stored = buildDeducedTakeoffPreparation({ sources: [SOURCE, SECOND_PLAN], planSetId: PLAN_SET_ID });
    stored.scope.instruction = { mode: "areas", text: "Atelier uniquement" };
    availableSources = stored.sources;
    actions.assist.mockResolvedValue(success({ ...ASSISTANCE, document_roles: { id: "roles:fixture", rows: [
      { document_id: SOURCE.document_id, role: "measure", explanation: "Atelier" },
      { document_id: SECOND_PLAN.document_id, role: "consult", explanation: "Ne pas compter" },
    ] } }));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(screen.getByRole("button", { name: "Proposer les rôles avec l'IA" }));
    const first = () => screen.getByRole("combobox", { name: `Suggestion IA pour ${SOURCE.document_name}` });
    await user.selectOptions(first(), "zone");
    await user.click(screen.getByRole("button", { name: `Appliquer la suggestion de ${SECOND_PLAN.document_name}` }));
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("excluded");
    expect(reading(SOURCE.document_name)).toHaveValue("whole");
    expect(first()).toHaveValue("zone");
    await user.click(screen.getByRole("button", { name: "Appliquer au brouillon" }));
    expect(reading(SOURCE.document_name)).toHaveValue("zone");
    expect(actions.assist).toHaveBeenCalledTimes(1);
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("previews roles on request and asks for a contour only when the zone proposal is accepted", async () => {
    stored = buildDeducedTakeoffPreparation({ sources: [SOURCE, SECOND_PLAN], planSetId: PLAN_SET_ID });
    stored.scope.instruction = { mode: "areas", text: "Atelier uniquement, conserver le plan du R+2 pour information" };
    availableSources = stored.sources;
    // The first save serializes the scope in schema order, including a freshly attached instruction.
    actions.save.mockImplementation(async ({ draft }) => {
      stored = takeoffPreparationSchema.parse(draft);
      storedRevision = (storedRevision ?? 0) + 1;
      needsSave = false;
      return success(state());
    });
    actions.assist.mockResolvedValue(success({ ...ASSISTANCE, document_roles: { id: "roles:fixture", rows: [
      { document_id: SOURCE.document_id, role: "zone", explanation: "Atelier à délimiter" },
      { document_id: SECOND_PLAN.document_id, role: "review", explanation: "Garder ce niveau pour information ?" },
    ] } }));
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    await steps();
    await user.click(step("Plans et périmètre"));
    const second = () => reading(SECOND_PLAN.document_name);
    const ask = () => screen.getByRole("button", { name: "Proposer les rôles avec l'IA" });
    expect(actions.assist).not.toHaveBeenCalled();
    await user.click(ask());
    expect(actions.assist).toHaveBeenCalledWith({ projectId: PROJECT_ID, expectedRevision: 6, briefReview: { documentIds: ["plan-1", "plan-2"], sourceFingerprint: "files-a", briefUpdatedAt: "2026-12-01T00:00:00Z", instruction: stored.scope.instruction } });
    const apply = () => screen.getByRole("button", { name: "Appliquer au brouillon" });
    expect(await screen.findByText("Précisez le rôle de chaque pièce.")).toBeVisible();
    expect(apply()).toBeDisabled();
    await user.selectOptions(screen.getByRole("combobox", { name: `Suggestion IA pour ${SECOND_PLAN.document_name}` }), "consult");
    expect(second()).toHaveValue("whole");
    await user.click(screen.getByRole("button", { name: "Ignorer" }));
    expect(second()).toHaveValue("whole");
    await user.click(ask());
    await user.selectOptions(second(), "excluded");
    expect(await screen.findByText(/Redemandez une proposition/)).toBeVisible();
    expect(screen.queryByText("Appliquer au brouillon")).toBeNull();
    // Restore the implicit scope. An explicit "Plan entier" protects the plan from later AI changes.
    await user.click(screen.getByRole("button", { name: "En lot" }));
    await user.click(screen.getByRole("checkbox", { name: `Sélectionner ${SECOND_PLAN.document_name} pour le lot` }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Lecture des plans du lot" }), "restore");
    await user.click(ask());
    await user.selectOptions(await screen.findByRole("combobox", { name: `Suggestion IA pour ${SECOND_PLAN.document_name}` }), "consult");
    await user.selectOptions(screen.getByRole("combobox", { name: `Suggestion IA pour ${SOURCE.document_name}` }), "consult");
    expect(apply()).toBeDisabled();
    await user.selectOptions(screen.getByRole("combobox", { name: `Suggestion IA pour ${SOURCE.document_name}` }), "zone");
    await user.click(apply());
    expect(second()).toHaveValue("excluded");
    expect(within(missing()).getByText(/Vérifier le périmètre|Délimiter sur le plan/)).toBeVisible();
    expect(actions.confirm).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
  });

  it("blocks the launch even with the recap checked until the brief restriction is met", async () => {
    stored.scope.instruction = { mode: "filters", text: "Atelier uniquement" };
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    await steps();
    await validatePreparation(user);
    expect(within(missing()).getByText(/Vérifier le périmètre|Délimiter sur le plan/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /^Vérifier le périmètre/ }));
    await user.type(screen.getByLabelText("Zones"), "Atelier");
    await validatePreparation(user);
    expect(screen.queryByText("Vérifier le périmètre")).toBeNull();
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeEnabled();
    expect(onLaunch).not.toHaveBeenCalled();
  });

  it("opens one detail or all details without editing, saving or confirming the preparation", async () => {
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Vérifier et lancer"));
    const summary = within(recap());
    const plans = summary.getByRole("button", { name: /^Plans 1 plan/ });
    const measures = summary.getByRole("button", { name: /^Quantités / });
    const detail = document.getElementById(plans.getAttribute("aria-controls")!);
    const before = (recapConfirmation() as HTMLInputElement).checked;
    const saves = actions.save.mock.calls.length;
    expect(detail).not.toBeVisible();
    plans.focus();
    await user.keyboard("{Enter}");
    expect(detail).toBeVisible();
    expect(detail).toHaveTextContent(SOURCE.document_name);
    expect(measures).toHaveAttribute("aria-expanded", "false");
    await user.click(summary.getByRole("button", { name: "Tout déplier" }));
    expect(measures).toHaveAttribute("aria-expanded", "true");
    expect(summary.queryByRole("button", { name: "Modifier Plans" })).toBeVisible();
    expect(summary.queryByRole("combobox", { name: "Lecture de " + SOURCE.document_name })).toBeNull();
    await user.click(summary.getByRole("button", { name: "Tout replier" }));
    expect(plans).toHaveAttribute("aria-expanded", "false");
    expect(detail).not.toBeVisible();
    expect((recapConfirmation() as HTMLInputElement).checked).toBe(before);
    expect(actions.save).toHaveBeenCalledTimes(saves);
  });

  it("opens only rows that have something to show: a launch without a version says all of its estimate on the row", async () => {
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Vérifier et lancer"));
    const summary = within(recap());
    expect(summary.getByText("Devis").nextElementSibling).toHaveTextContent("Aucun lié - destinataire choisi à l'envoi");
    expect(summary.queryByRole("button", { name: /^Devis / })).toBeNull();
    const folded = summary.getAllByRole("button", { expanded: false }).filter((button) => button.textContent !== "Ouvrir l'assistant");
    expect(folded.length).toBeGreaterThan(2);
    for (const button of folded) {
      await user.click(button);
      expect(document.getElementById(button.getAttribute("aria-controls")!)?.textContent, button.textContent!).not.toBe("");
    }
    // Every row that opens is open: the command now folds them back.
    expect(summary.getByRole("button", { name: "Tout replier" })).toBeVisible();
  });

  it("holds the launch until the recap is confirmed, then sends the five explicit confirmations", async () => {
    stored = buildDeducedTakeoffPreparation({ sources: [SOURCE], planSetId: PLAN_SET_ID });
    const onLaunch = vi.fn();
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);

    await steps();
    // Only the confirmation is missing: no step before the last one waits for it.
    expect(step("Plans et périmètre")).toHaveAttribute("aria-current", "step");
    await user.click(step("Vérifier et lancer"));
    for (const title of ["Plans et périmètre", "Postes et mesures"]) {
      expect(step(title)).toHaveAccessibleDescription(expect.stringContaining("Prêt"));
    }
    expect(screen.queryByRole("checkbox", { name: /^Je confirme (les documents|cet objectif|ce périmètre|les conventions|la destination)/, hidden: true }))
      .not.toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Ce métré" })).toBeNull();
    expect(row("Quantités")).toHaveTextContent("Tout mesurer");
    expect(screen.getByText("Préparation à enregistrer")).toBeVisible();
    expect(screen.getByRole("button", { name: "Enregistrer maintenant" })).toBeEnabled();
    const launch = () => screen.getByRole("button", { name: "Lancer le métré" });
    expect(launch()).toBeDisabled();
    expect(screen.queryByText("À finaliser")).not.toBeInTheDocument();
    expect(step("Vérifier et lancer")).toHaveAccessibleDescription(expect.stringContaining("À compléter"));
    expect(within(recap()).getByText("Plans").nextElementSibling).toHaveTextContent("1 plan");
    // The estimate is said once: none linked, the receiving one chosen at the send.
    expect(within(recap()).getByText("Devis").nextElementSibling).toHaveTextContent("Aucun lié - destinataire choisi à l'envoi");
    expect(screen.queryByText("Réglages du métré")).toBeNull();
    expect(screen.queryByText(/Le métré lit ces plans|1 plan - Tout mesurer/)).not.toBeInTheDocument();
    expect(recapConfirmation().closest("label")?.nextElementSibling).toContainElement(launch());

    await user.click(recapConfirmation());
    expect(launch()).toBeEnabled();
    await user.click(recapConfirmation());
    expect(launch()).toBeDisabled();
    await user.click(recapConfirmation());
    // An edit reopens its own confirmation, which unticks the recap.
    await user.click(row("Périmètre"));
    await user.click(screen.getByRole("button", { name: "Modifier Périmètre" }));
    expect(step("Plans et périmètre")).toHaveAttribute("aria-current", "step");
    await user.type(screen.getByLabelText("Exclusions"), "RDC");
    await user.click(step("Vérifier et lancer"));
    expect(recap()).toHaveTextContent("sauf RDC");

    expect(screen.queryByRole("textbox", { name: "Exclusions" })).toBeNull();
    expect(recapConfirmation()).not.toBeChecked();
    expect(launch()).toBeDisabled();
    await user.click(recapConfirmation());
    expect(launch()).toBeEnabled();
    await user.click(launch());

    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(expect.any(Number), 1));
    expect(actions.confirm).toHaveBeenCalledWith({ projectId: PROJECT_ID, expectedRevision: storedRevision! - 1 });
    const saved = actions.save.mock.lastCall![0].draft as TakeoffPreparation;
    expect(saved).toMatchObject({ objective: "measure_all", objective_confirmed: true, scope: { confirmed: true, exclusions: ["RDC"] },
      conventions: { confirmed: true, unit_mode: "per_item", unit: null }, destination: { kind: "analysis_only", estimate_version_id: null, confirmed: true },
      processing: { level: "C", provider: "chatgpt" }, sources: [{ document_id: SOURCE.document_id, confirmed: true }] });
    expect(serverAccepts(saved).can_launch).toBe(true);
  });

  it("keeps a whole plan ready while the brief cannot read its launch choices", async () => {
    const notice = "L'état du métré de cette affaire n'est pas encore connu.";
    const brief = { notice: null, onReload: vi.fn(), onLaunch: vi.fn() };
    const user = userEvent.setup();
    const { rerender } = render(<TakeoffPreparationPanel {...props} briefConfirmation={brief} launchDisabled launchNotice={notice} />);
    await steps();
    expect(reading(SOURCE.document_name)).toHaveValue("whole");
    expect(step("Plans et périmètre")).toHaveAccessibleDescription(expect.stringContaining("Prêt"));
    expect(step("Vérifier et lancer")).toHaveAccessibleDescription(expect.stringContaining("En attente"));
    await user.click(step("Vérifier et lancer"));
    expect(screen.getByText(notice)).toBeVisible();
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();

    // A real answer with no available plans still rules out the selection.
    rerender(<TakeoffPreparationPanel {...props} briefConfirmation={{ ...brief, plans: [] }} launchDisabled />);
    expect(step("Plans et périmètre")).toHaveAccessibleDescription(expect.stringContaining("À compléter"));
    expect(screen.getByText("Retenez au moins un plan disponible.")).toBeVisible();
  });

  it.each([0, 20, 21])("checks the draft count of %i plans when the brief has no launch choices yet", async (count) => {
    stored.objective = "extract_quantities";
    stored.sources = [{ ...SOURCE, document_id: "cctp", kind: "cctp", document_name: "CCTP.pdf", plan_set_id: null },
      ...Array.from({ length: count }, (_, i) => ({ ...SOURCE, document_id: "plan-" + i, document_name: "Niveau " + i + ".pdf" }))];
    stored = validatedDraft(stored);
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} launchDisabled
      briefConfirmation={{ notice: null, onReload: vi.fn(), onLaunch: vi.fn() }} />);
    await steps();
    expect(step("Plans et périmètre")).toHaveAccessibleDescription(expect.stringContaining(count === 20 ? "Prêt" : "À compléter"));
  });

  it("still asks for a missing outline while the brief launch is unavailable", async () => {
    stored.sources[0]!.plan_scope = "zone";
    render(<TakeoffPreparationPanel {...props} launchDisabled
      briefConfirmation={{ notice: null, onReload: vi.fn(), onLaunch: vi.fn() }} />);
    await steps();
    expect(step("Plans et périmètre")).toHaveAccessibleDescription(expect.stringContaining("À compléter"));
    expect(within(missing()).getByRole("button", { name: /^Délimiter sur le plan/ })).toBeVisible();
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
    await user.click(step("Plans et périmètre"));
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
    await user.click(step("Postes et mesures"));
    expect(advancedRow()).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("checkbox", { name: "Préparer les quantités d'achat", hidden: true })).not.toBeVisible();

    await user.click(advancedRow());
    await user.click(screen.getByRole("checkbox", { name: "Préparer les quantités d'achat" }));
    expect(screen.getByRole("group", { name: /Conventions d.achat/ })).toBeVisible();
    expect(step("Postes et mesures")).toHaveAccessibleDescription(expect.stringContaining("À compléter"));
    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    // A blocker returns to its only editor, where the advanced settings stay open.
    await user.click(within(missing()).getByRole("button", { name: /Les achats nécessitent/ }));
    expect(step("Postes et mesures")).toHaveAttribute("aria-current", "step");
    expect(advancedRow()).toHaveAttribute("aria-expanded", "true");

    await waitFor(() => expect(screen.getByRole("group", { name: /Conventions d.achat/ })).toHaveFocus());
  });

  it("opens the advanced settings by themselves on a blocker they hold", async () => {
    stored.objective = ["count", "prepare_purchase"];
    stored.conventions = { unit: null, unit_mode: "per_item", uncertainty_policy: "report_missing", measurement_basis: "documented", calibration: null, purchase: null, confirmed: false };
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    fireEvent.click(step("Postes et mesures"));
    expect(step("Postes et mesures")).toHaveAttribute("aria-current", "step");
    expect(advancedRow()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("group", { name: /Conventions d.achat/ })).toBeVisible();
  });

  it("opens the advanced settings at once when a saved preparation holds a downstream usage", async () => {
    stored.objective = ["count", "compare_dpgf"];
    stored.conventions = { unit: null, unit_mode: "per_item", uncertainty_policy: "report_missing", measurement_basis: "documented", calibration: null, purchase: null, confirmed: false };
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await userEvent.setup().click(step("Postes et mesures"));
    expect(advancedRow()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("checkbox", { name: "Comparer les quantités à la DPGF" })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Choisir les mesures/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Compter les équipements" })).toBeChecked();
  });

  it("counts a mixed PDF once and names only its selected supporting pages, even before reading scales", async () => {
    stored.sources = [{ ...SOURCE, pages: [1, 2, 3], page_count: 4, drawing_view: { kind: "mixte", pages: [
      { page: 1, kind: "implantation" }, { page: 2, kind: "coupe" }, { page: 3, kind: "coupe" }, { page: 4, kind: "detail" },
    ] } }, { ...SECOND_PLAN, active: false }];
    availableSources = stored.sources;
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await userEvent.setup().click(step("Postes et mesures"));
    const scale = within(screen.getByRole("group", { name: "Échelles des plans" }));
    expect(scale.getByText("1 document retenu - 1 échelle à vérifier")).toBeVisible();
    expect(scale.getByText(/p. 2-3 - Coupe - contrôle des niveaux/)).toBeVisible();
    expect(scale.queryByText(/Détail - contrôle/)).toBeNull();
    expect(scale.queryByText(SECOND_PLAN.document_name)).toBeNull();
    expect(scale.getByRole("button", { name: "Lire les échelles" })).toBeEnabled();
  });

  it("shows the plan scale next to a chosen length and blocks while the chosen calibration is incomplete", async () => {
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Postes et mesures"));
    // « Tout mesurer » offers the scale without a basis to choose; counts alone need none.
    const offered = screen.getByRole("group", { name: "Échelles des plans" });
    expect(within(offered).getByRole("button", { name: /^Vérifier - .*page 1$/ })).toBeVisible();
    expect(within(offered).queryByRole("combobox", { name: "Base de mesure" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /Choisir les mesures/ }));
    expect(screen.queryByRole("group", { name: "Échelles des plans" })).not.toBeInTheDocument();
    expect(within(missing()).getByRole("button", { name: "Choisissez le résultat attendu du métré." })).toBeVisible();
    await user.click(screen.getByRole("checkbox", { name: "Mesurer les longueurs" }));
    const scale = screen.getByRole("group", { name: "Échelles des plans" });
    expect(within(scale).getByRole("button", { name: "Lire les échelles" })).toBeVisible();
    expect(within(scale).queryByText("Vérifier l'échelle sur une page")).toBeNull();
    expect(within(scale).getAllByRole("button", { name: /^Vérifier -/ })).toHaveLength(1);
    expect(screen.queryByText(/référence et une distance de calibration/)).not.toBeInTheDocument();
    await user.click(within(scale).getByRole("button", { name: /Méthode de mesure/ }));
    await user.selectOptions(within(scale).getByRole("combobox", { name: "Base de mesure" }), "calibrated");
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

  it("can clear outdated ratios after switching to counts without changing the measurement basis", async () => {
    const plan = { ...SOURCE, sheet_scales: { sha256: POINTED.sha256, pages: [{ page: 1, denominator: 50, basis: "confirmed" as const }] } };
    stored = validatedDraft(buildDeducedTakeoffPreparation({ sources: [plan], planSetId: PLAN_SET_ID }));
    stored.objective = "count";
    stored.conventions = { unit: "u", measurement_basis: "documented", calibration: null, purchase: null, confirmed: false };
    availableSources = stored.sources;
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Postes et mesures"));
    await user.click(screen.getByRole("button", { name: `Retirer les échelles de ${plan.document_name}` }));
    await waitFor(() => expect(actions.save).toHaveBeenCalled());
    const changed = actions.save.mock.lastCall?.[0].draft as TakeoffPreparation;
    expect(changed.sources[0].sheet_scales).toBeUndefined();
    expect(changed.conventions.measurement_basis).toBe("documented");
  });

  it("retains for a sheet the ratio checked by a pointed cote, without typing it again in the sheets' list", async () => {
    // Two retained pages: no single page to calibrate, the check is the only pointing offered.
    const plan = { ...SOURCE, document_id: "44444444-4444-4444-8444-444444444444", pages: [1, 2], page_count: 2, content_hash: POINTED.sha256,
      sheet_scales: { sha256: POINTED.sha256, pages: [{ page: 1, denominator: 50, basis: "cartouche_format" as const }] } };
    stored = validatedDraft(buildDeducedTakeoffPreparation({ sources: [plan], planSetId: PLAN_SET_ID }));
    availableSources = stored.sources;
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Postes et mesures"));
    const scale = screen.getByRole("group", { name: "Échelles des plans" });
    await user.click(within(scale).getByRole("button", { name: /^Vérifier - .*page 2$/ }));
    const check = within(await screen.findByRole("dialog", { name: "Vérifier l'échelle du plan" }));
    await user.click(check.getByRole("button", { name: "Cote connue" }));
    await user.type(check.getByRole("textbox", { name: "Échelle indiquée sur le plan (facultatif)" }), "100");
    await user.click(check.getByRole("button", { name: "Pointer la cote d’essai" }));
    await user.type(check.getByRole("textbox", { name: "Longueur réelle de la référence" }), "1");
    await user.click(check.getByRole("button", { name: "Retenir cette échelle" }));

    expect(within(scale).getByRole("button", { name: /^Retenue - .*page 2$/ })).toBeVisible();
    expect(within(scale).getByText("1/100")).toBeVisible();
    await user.click(step("Vérifier et lancer"));
    await waitFor(() => expect((actions.save.mock.lastCall?.[0].draft as TakeoffPreparation | undefined)?.sources[0].sheet_scales).toEqual({
      sha256: POINTED.sha256,
      pages: [{ page: 1, denominator: 50, basis: "cartouche_format" }, { page: 2, denominator: 100, basis: "confirmed" }],
    }));
    const saved = actions.save.mock.lastCall![0].draft as TakeoffPreparation;
    await user.click(within(recap()).getByRole("button", { name: /Échelles des feuilles/ }));
    expect(screen.getByText("p. 1 - 1/50 - Cartouche et format")).toBeVisible();
    expect(screen.getByText("p. 2 - 1/100 - Confirmation manuelle")).toBeVisible();
    // The server reads a sheet's retained ratio on these bases only.
    expect(saved.conventions.measurement_basis).toBe("dimensioned");
    // A ratio changes what the launch reads: the recap is confirmed again.
    expect(recapConfirmation()).not.toBeChecked();
  });

  it("replaces only the reviewed page with two verified views and can restore the dossier for this page", async () => {
    const plan = { ...SOURCE, pages: [1, 2], page_count: 2, content_hash: POINTED.sha256,
      sheet_scales: { sha256: POINTED.sha256, pages: [1, 2].map(page => ({ page, denominator: 100, basis: "confirmed" as const })) } };
    stored = validatedDraft(buildDeducedTakeoffPreparation({ sources: [plan], planSetId: PLAN_SET_ID }));
    availableSources = stored.sources;
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Postes et mesures"));
    const open = () => user.click(screen.getByRole("button", { name: /^Retenue - .*page 2$/ }));
    await open();
    await user.click(await screen.findByText("Lire les deux vues"));
    expect(screen.getByRole("button", { name: "Cartouche" })).toBeDisabled();
    await user.click(screen.getByText("Retenir les vues"));
    expect(await screen.findByText("1/25 - 1/50")).toBeVisible();
    await user.click(step("Vérifier et lancer"));
    await waitFor(() => {
      const saved = (actions.save.mock.lastCall?.[0].draft as TakeoffPreparation | undefined)?.sources[0];
      expect(saved?.sheet_scales?.pages).toEqual([plan.sheet_scales.pages[0]]);
      expect(saved?.view_scales?.sheets[0]?.zones.map(zone => zone.ratio)).toEqual([25, 50]);
      expect(saved?.drawing_view?.scaleSheets).toBeUndefined();
    });
    await user.click(step("Postes et mesures"));
    await open();
    await user.click(await screen.findByText("Retirer les vues de cette page"));
    await user.click(screen.getByRole("button", { name: "Retirer les vues" }));
    expect(await screen.findByRole("button", { name: /^Vérifier - .*page 2$/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /^Retenue - .*page 1$/ })).toBeVisible();
  });

  it("leads from calibration to the plan and page selection, then offers point picking", async () => {
    stored.sources = [{ ...SOURCE, pages: [1, 2], page_count: 2 }, SECOND_PLAN];
    availableSources = stored.sources;
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Postes et mesures"));

    await user.click(screen.getByRole("button", { name: /Méthode de mesure/ }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Base de mesure" }), "calibrated");
    await user.click(screen.getByRole("button", { name: "Choisir le plan à calibrer" }));
    expect(step("Plans et périmètre")).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("heading", { name: "Plans à lire" })).toHaveFocus();
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("whole");
    await user.selectOptions(reading(SECOND_PLAN.document_name), "excluded");
    await user.click(step("Postes et mesures"));

    await user.click(screen.getByRole("button", { name: "Choisir la page à calibrer" }));
    expect(screen.getByRole("button", { name: `Choisir les pages de ${SOURCE.document_name}` })).toHaveAttribute("aria-expanded", "true");
    const pages = screen.getByRole("textbox", { name: `Pages de ${SOURCE.document_name}` });
    await user.clear(pages);
    await user.type(pages, "2");
    await user.click(step("Postes et mesures"));

    expect(screen.getByRole("button", { name: /^Vérifier - .*page 2$/ })).toBeEnabled();
  });

  it("links the revision blocker to the plans and requires reconfirmation after resolving it", async () => {
    stored = validatedDraft(buildDeducedTakeoffPreparation({ sources: [{ ...SOURCE, plan_identity: { number: null, building: null, level: null, discipline: null, revision: "B" } }], planSetId: PLAN_SET_ID }));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await screen.findByRole("heading", { name: "Plans à lire" });
    expect(step("Plans et périmètre")).toHaveAccessibleDescription(expect.stringContaining("À compléter"));
    const list = missing();
    expect(list.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(list).toHaveTextContent("Le cartouche de « Plan plomberie R+1.pdf » indique l’indice B, la préparation retient l’indice A. Choisissez l’indice à garder.");
    expect(list).not.toHaveTextContent(/Confirmez|Mes documents|Vérifier et lancer/);

    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    await user.click(within(missing()).getByRole("button"));
    expect(step("Plans et périmètre")).toHaveAttribute("aria-current", "step");
    expect(reading(SOURCE.document_name).closest("li")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Garder l'indice A" }));
    // The documents are settled; their confirmation is the recap's, on the last step.
    expect(step("Plans et périmètre")).toHaveAccessibleDescription(expect.stringContaining("Prêt"));
    expect(screen.queryByRole("list", { name: "Pour lancer le métré" })).not.toBeInTheDocument();
    await user.click(step("Vérifier et lancer"));
    expect(step("Vérifier et lancer")).toHaveAttribute("aria-current", "step");
    expect(recapConfirmation()).not.toBeChecked();
    await user.click(recapConfirmation());
    expect(screen.queryByRole("list", { name: "Pour lancer le métré" })).not.toBeInTheDocument();
  });

  it("keeps identical copies visible and asks to keep one, with page selection on each row", async () => {
    const content_hash = "f".repeat(64);
    stored.sources = [{ ...SOURCE, page_count: 2, content_hash }, { ...SECOND_PLAN, page_count: 2, pages: [2], content_hash }];
    availableSources = stored.sources;
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    expect(await screen.findByText(/ont le même contenu/)).toBeVisible();
    expect(advancedRow()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText(`Pages de ${SOURCE.document_name}`)).toHaveValue("1");
    expect(screen.getByLabelText(`Pages de ${SECOND_PLAN.document_name}`)).toHaveValue("2");
    expect(missing()).toHaveTextContent(/ont le même contenu/);
    await user.selectOptions(reading(SECOND_PLAN.document_name), "excluded");
    expect(screen.queryByText(/ont le même contenu/)).not.toBeInTheDocument();
    await validatePreparation(user);
    expect(screen.queryByRole("list", { name: "Pour lancer le métré" })).not.toBeInTheDocument();
    expect(screen.getByLabelText(`Pages de ${SOURCE.document_name}`)).toHaveValue("1");
  });

  it("sends a preparation made for an estimate back to the analysis alone before launching it", async () => {
    stored.destination = { kind: "estimate_review", estimate_version_id: VERSION_ID, reviewer: null, confirmed: true };
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(within(missing()).getByText(/Cette préparation visait/));
    expect(await screen.findByRole("button", { name: "Analyser sans devis" })).toBeVisible();
    expect(row("Devis")).toHaveAttribute("aria-expanded", "true");
    expect(missing()).toHaveTextContent("Cette préparation visait une version de devis : choisissez « Analyser sans devis ».");
    await user.click(screen.getByRole("button", { name: "Analyser sans devis" }));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    await user.click(recapConfirmation());
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeEnabled();
  });

  it("shows a failed save beside the steps, whatever the step, and says it beside the title", async () => {
    actions.save.mockRejectedValueOnce(new Error("Save failed"));
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    fireEvent.click(screen.getByText("Filtres, zones et exclusions"));
    fireEvent.change(screen.getByLabelText("Exclusions"), { target: { value: "RDC" } });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/L.enregistrement a échoué/);
    expect(openStep()).toContainElement(alert);
    expect(screen.getByRole("button", { name: "Reprendre la dernière préparation" })).toBeVisible();
    expect(screen.getByText("Échec de l'enregistrement")).toBeVisible();
    expect(screen.getByRole("button", { name: "Enregistrer maintenant" })).toBeEnabled();
  });

  it("names the exclusions in the collapsed scope and in its step", async () => {
    stored.scope = { ...stored.scope, exclusions: ["RDC"] };
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    expect(screen.getByRole("button", { name: /^Filtres, zones et exclusions/ })).toHaveTextContent("Tous les ouvrages des plans retenus, sauf RDC");
    await userEvent.setup().click(step("Postes et mesures"));
    expect(screen.queryByRole("region", { name: "Périmètre retenu" })).toBeNull();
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
    expect(screen.getByText(/^1 plan retenu$/)).toBeVisible();
    const omitted = screen.getByRole("checkbox", { name: "Utiliser Plan rev A.pdf" });
    expect(omitted).not.toBeChecked();
    expect(omitted).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Passer en revue" }));
    const queue = screen.getByRole("combobox", { name: "Plan" });
    expect(within(queue).getAllByRole("option")).toHaveLength(1);
    expect(queue).toHaveValue("plan-B");
    await user.click(screen.getByRole("button", { name: "Liste des plans" }));
    await validatePreparation(user);
    const launch = screen.getByRole("button", { name: "Lancer le métré" });
    await waitFor(() => expect(launch).toBeEnabled());
    await user.click(launch);
    await waitFor(() => expect(actions.confirm).toHaveBeenCalled());
    // Until the launch settles, every step still opens and reads, and none of its fields can change what it confirms;
    // what only reads (a plan's preview) stays usable, as before the steps.
    const reads = /^(Retour|Continuer|Voir le plan .*|Préparer .*|Échelle de .*|Plan|.* à vérifier|.* vérifiés?|Passer en revue|Recherche et filtres des plans|Choisir le parcours de revue|Trier par nom de plan|Niveau - Trier du toit au sous-sol|Niveau - Trier du sous-sol au toit|Ignoré|Non revu|Type à valider|Modifier .*|Choisir les pages.*|Plan · Méthode de lecture de .*|Tout déplier)$/;
    for (const title of ["Plans et périmètre", "Postes et mesures", "Vérifier et lancer"]) {
      await user.click(step(title));
      const shown = openStep();
      expect(shown).toHaveAccessibleName(new RegExp(title));
      if (title === "Plans et périmètre") {
        const plan = within(shown).getByRole("combobox", { name: "Lecture de Plan rev B.pdf" }).closest("li")!;
        expect(within(plan).getByRole("button", { name: /Voir le plan Plan rev B.pdf/ })).toBeEnabled();
        expect(within(plan).getByRole("combobox", { name: /^Lecture de / })).toBeDisabled();
      }
      const fields = (["textbox", "radio", "checkbox", "combobox", "spinbutton"] as const).flatMap((role) => within(shown).queryAllByRole(role));
      const actionsOfStep = within(shown).queryAllByRole("button").filter((button) =>
        !button.matches('[data-slot="disclosure"] > button') && !reads.test(button.getAttribute("aria-label") ?? button.textContent ?? ""));
      expect([...fields, ...actionsOfStep].length).toBeGreaterThan(0);
      for (const control of [...fields, ...actionsOfStep]) if (control.getAttribute("aria-label") !== "Filtrer les plans") expect(control).toBeDisabled();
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
    await user.click(step("Plans et périmètre"));
    expect(within(openStep()).getByRole("combobox", { name: "Jeu de plans à analyser" })).toBeEnabled();
    expect(within(openStep()).getByRole("button", { name: /^Voir le plan Plan plomberie R\+1\.pdf/ })).toBeEnabled();
    expect(reading(SOURCE.document_name)).toBeDisabled();
    expect(within(openStep()).getByRole("button", { name: "Accepter le tri de Plan plomberie R+1.pdf" })).toBeDisabled();

    await user.click(step("Vérifier et lancer"));
    const launch = screen.getByRole("region", { name: "Lancement" });
    expect(within(launch).getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    await user.click(within(launch).getByRole("button", { name: "Voir le tri proposé" }));
    expect(step("Plans et périmètre")).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("button", { name: "Accepter le tri de Plan plomberie R+1.pdf" })).toBeDisabled();
    await user.click(step("Vérifier et lancer"));
    await user.click(row("Plans"));
    expect(row("Plans")).toHaveFocus();
  });

  it("keeps the filters folded and shows saved restrictions before opening them", async () => {
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    expect(screen.getByRole("button", { name: /^Filtres, zones et exclusions/ })).toHaveAttribute("aria-expanded", "false");
    cleanup();
    stored.scope = { ...stored.scope, levels: ["R+1"] };
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    expect(screen.getByRole("button", { name: /^Filtres, zones et exclusions/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: /^Filtres, zones et exclusions/ })).toHaveTextContent("R+1");
    await user.click(screen.getByText("Filtres, zones et exclusions"));
    expect(screen.getByLabelText("Niveaux")).toHaveValue("R+1");
  });

  it("launches nothing from options shown while another analysis waits, and says why from every step", async () => {
    const notice = "Une analyse est en cours : les options sont enregistrées pour elle.";
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} launchDisabled launchNotice={notice} />);
    await steps();
    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    // The « En attente » of the last step never stands without its reason, whatever the step shown.
    expect(step("Vérifier et lancer")).toHaveAccessibleDescription(expect.stringContaining("En attente"));
    for (const title of ["Plans et périmètre", "Postes et mesures", "Vérifier et lancer"]) {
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

    expect(step("Plans et périmètre")).toHaveAttribute("aria-current", "step");
    expect(step("Plans et périmètre")).toHaveAccessibleDescription(expect.stringContaining("À vérifier"));
    expect(within(openStep()).getByRole("region", { name: "Tri des pages" })).toBeVisible();
    expect(screen.getByText("Proposition à accepter")).toBeVisible();

    await user.click(step("Vérifier et lancer"));
    const launch = screen.getByRole("region", { name: "Lancement" });
    expect(within(launch).getByText(/Un tri des pages attend votre réponse/)).toBeVisible();
    expect(within(launch).getByRole("button", { name: "Lancer le métré" })).toBeEnabled();
    await user.click(within(launch).getByRole("button", { name: "Voir le tri proposé" }));
    expect(step("Plans et périmètre")).toHaveAttribute("aria-current", "step");
    await waitFor(() => expect(reading(SOURCE.document_name).closest("li")).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "Accepter le tri de Plan plomberie R+1.pdf" }));
    // The pages changed: the recap asks to be confirmed again, the documents themselves are ready.
    expect(step("Plans et périmètre")).toHaveAccessibleDescription(expect.stringContaining("Prêt"));
    expect(step("Vérifier et lancer")).toHaveAccessibleDescription(expect.stringContaining("À compléter"));
    await user.click(step("Vérifier et lancer"));
    expect(recapConfirmation()).not.toBeChecked();
    expect(screen.queryByText(/Un tri des pages attend votre réponse/)).not.toBeInTheDocument();
  });

  it("leads the assistance's proposed conventions to their fields, opened and in view", async () => {
    actions.assist.mockResolvedValue(success({ ...ASSISTANCE, decisions: { ...ASSISTANCE.decisions, next_action: "conventions" } }));
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(screen.getByText("Ouvrir l'assistant"));
    await user.click(screen.getByRole("button", { name: "Proposer un cadrage" }));
    await user.click(await screen.findByRole("button", { name: "Voir la prochaine étape proposée" }));
    expect(step("Postes et mesures")).toHaveAttribute("aria-current", "step");
    expect(advancedRow()).toHaveAttribute("aria-expanded", "true");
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
    await user.click(screen.getByText("Ouvrir l'assistant"));
    const assistance = screen.getByRole("region", { name: "Assistance au cadrage" });
    const guidance = within(assistance).getByRole("textbox", { name: "Consigne pour le métré" });
    await user.type(guidance, instruction);
    await user.click(within(assistance).getByRole("button", { name: "Analyser la consigne" }));
    const proposals = await within(assistance).findByRole("list", { name: "Propositions de cadrage" });
    expect(within(proposals).getByText("Locaux techniques")).toBeVisible();
    expect(within(assistance).getByText("Via le forfait ChatGPT")).toBeVisible();
    expect(actions.assist).toHaveBeenLastCalledWith(expect.objectContaining({ instruction }));
    expect(screen.getByRole("button", { name: /^Filtres, zones et exclusions/ })).not.toHaveTextContent("Locaux techniques");
    expect(stored.scope.exclusions).toEqual([]);

    await user.type(guidance, " Hors sous-sol.");
    expect(within(assistance).queryByRole("button", { name: "Ajouter « Locaux techniques »" })).not.toBeInTheDocument();
    expect(within(assistance).getByText("Consigne ou cadrage modifié : relancez l'analyse.")).toBeVisible();
    await user.clear(guidance);
    await user.type(guidance, instruction);
    await user.click(within(assistance).getByRole("button", { name: "Ajouter « Locaux techniques »" }));

    expect(within(assistance).getByText("Ajouté")).toBeVisible();
    expect(screen.getByRole("button", { name: /^Filtres, zones et exclusions/ })).toHaveTextContent("sauf Locaux techniques");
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
    await user.click(screen.getByText("Ouvrir l'assistant"));
    const assistance = screen.getByRole("region", { name: "Assistance au cadrage" });
    expect(within(assistance).getByText("Certaines exclusions ne sont pas transmises au lecteur de plans.")).toBeVisible();
    await user.type(within(assistance).getByRole("textbox", { name: "Consigne pour le métré" }), "Exclure les locaux techniques.");
    await user.click(within(assistance).getByRole("button", { name: "Analyser la consigne" }));
    const line = await within(assistance).findByText(unavailable, { exact: false });
    expect(within(line).getByRole("link", { name: "Mon profil" })).toHaveAttribute("href", "/dashboard/profile");
    expect(within(assistance).queryByText(/indisponible|n'a pas été analysée/)).not.toBeInTheDocument();
    expect(within(assistance).queryByText(/^Via /)).not.toBeInTheDocument();

    await user.click(within(assistance).getByRole("button", { name: "Ajouter une exclusion" }));
    await user.type(within(assistance).getByRole("textbox", { name: "Exclusion à ajouter" }), "Locaux techniques{Enter}");
    expect(within(assistance).getByRole("status")).toHaveTextContent("Exclusion ajoutée au métré.");
    expect(screen.getByRole("button", { name: /^Filtres, zones et exclusions/ })).toHaveTextContent("Locaux techniques");
    await waitFor(() => expect(stored.scope.exclusions).toEqual([withheld, "Locaux techniques"]));
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("keeps a typed and unsaved value when the step changes", async () => {
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Postes et mesures"));
    await user.type(screen.getByRole("textbox", { name: "Nouveau point à préciser" }), "Hauteur sous plafond du R+1 ?");
    await user.click(step("Plans et périmètre"));
    await user.click(step("Postes et mesures"));
    expect(screen.getByRole("textbox", { name: "Nouveau point à préciser" })).toHaveValue("Hauteur sous plafond du R+1 ?");
  });

  it("keeps an unavailable profile key out of the brief, without offering or announcing the plan, then reloads the profile", async () => {
    const plan = { name: SOURCE.document_name, id: SOURCE.document_id, version: "b".repeat(64), state: "not_analysed" as const };
    const notice = { digest: "a".repeat(64), message: "Avec votre forfait ChatGPT" };
    const options = fixtureTakeoffPaymentOptions();
    if (!options.ok) throw new Error("Missing test fixture");
    options.data.options.personal_api_key = { ok: false, reason: "source_unavailable", message: "Vérifiez la clé du profil." };
    readPayment.mockResolvedValueOnce(options).mockResolvedValue(fixtureTakeoffPaymentOptions());
    readBriefNotice.mockResolvedValue({ plans: [plan], notice: { digest: "b".repeat(64), message: "Clé personnelle et plafond vérifiés." } });
    render(<TakeoffPreparationPanel {...props} briefConfirmation={{ plans: [plan], notice, onReload: vi.fn(), onLaunch: vi.fn() }} />);
    const user = userEvent.setup();
    await steps();
    await validatePreparation(user);
    const launch = screen.getByRole("button", { name: "Lancer le métré" });
    expect(launch).toBeDisabled();
    expect(screen.queryByText("À finaliser")).not.toBeInTheDocument();
    await user.click(row("Réglages IA"));
    expect(within(recap()).getByText("Vérifiez la clé du profil.")).toBeVisible();
    expect(within(recap()).getByRole("link", { name: /Mon profil/ })).toHaveAttribute("href", "/dashboard/profile#section-cle-api");
    expect(screen.queryByText(notice.message)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Source IA")).not.toBeInTheDocument();
    expect(readBriefNotice).not.toHaveBeenCalled();
    await user.click(within(recap()).getByRole("button", { name: "Recharger les réglages" }));
    expect(await screen.findByText(/Plafond de 23,11 €/)).toBeVisible();
    await waitFor(() => expect(recapConfirmation()).toBeEnabled());
    expect(launch).toBeDisabled();
    await user.click(recapConfirmation());
    expect(launch).toBeEnabled();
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
    expect(await screen.findByText(/Plafond de 23,11 €/)).toBeVisible();
    expect(screen.queryByText(keyNotice.message)).not.toBeInTheDocument();
    const { paymentChoice } = readBriefNotice.mock.lastCall?.[0] ?? {};
    expect(paymentChoice).toMatchObject({ expectedConnectionId: FIXTURE_KEY_CONNECTION, expectedMaxCostCents: 2500 });
    expect(paymentChoice).not.toHaveProperty("source");
    await user.click(screen.getByRole("button", { name: "Lancer le métré" }));
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(storedRevision, "measure_all", [{ id: plan.id, version: plan.version }], keyNotice.digest, paymentChoice));
  });
});

describe("TakeoffPreparationPanel as a page, paying with the member's API key", () => {
  it("uses the refreshed fingerprint on the next confirmation after the profile effort changes", async () => {
    const updated = fixtureTakeoffPaymentOptions("chatgpt_plan");
    if (!updated.ok || !updated.data.planSetting) throw new Error("Missing test fixture");
    updated.data.planSetting.reasoningEffort = "high";
    readPayment.mockResolvedValueOnce(fixtureTakeoffPaymentOptions("chatgpt_plan")).mockResolvedValue(updated);
    actions.chatGpt.mockResolvedValueOnce({ fingerprint: "old" }).mockResolvedValue(success({ fingerprint: "fresh" }));
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    fireEvent.click(step("Vérifier et lancer"));
    const launch = () => screen.getByRole("button", { name: "Lancer le métré" });
    fireEvent.click(launch());
    expect(await screen.findByText(/Aucun métré n'a été lancé/)).toBeVisible();
    expect(actions.confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(launch()).toBeEnabled());
    fireEvent.click(launch());
    await waitFor(() => expect(actions.confirm).toHaveBeenCalledWith(expect.objectContaining({ expectedExecutionFingerprint: "fresh" })));
  });

  it("stops an old plan launch when another tab has switched Mon profil to the key", async () => {
    readPayment.mockResolvedValueOnce(fixtureTakeoffPaymentOptions("chatgpt_plan"))
      .mockResolvedValue(fixtureTakeoffPaymentOptions("personal_api_key"));
    const onLaunch = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    await steps();
    fireEvent.click(step("Vérifier et lancer"));
    expect(await screen.findByText(/Forfait ChatGPT -/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Lancer le métré" }));
    expect(await screen.findByText(/Aucun métré n'a été lancé/)).toBeVisible();
    expect(await screen.findByText(/Plafond de 23/)).toBeVisible();
    expect(actions.confirm).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
  });

  it("reads Mon profil again on return without requesting a live catalogue or keeping the previous key", async () => {
    readPayment.mockResolvedValueOnce(fixtureTakeoffPaymentOptions("personal_api_key"))
      .mockResolvedValue(fixtureTakeoffPaymentOptions("chatgpt_plan"));
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    fireEvent.click(step("Vérifier et lancer"));
    expect(await screen.findByText(/Plafond de 23/)).toBeVisible();
    fireEvent.click(row("Réglages IA"));
    fireEvent.click(within(recap()).getByRole("link", { name: /Mon profil/ }));
    fireEvent.focus(window);
    await waitFor(() => expect(recap()).toHaveTextContent("Forfait ChatGPT -"));
    expect(recap()).not.toHaveTextContent("Plafond de 23");
    fireEvent.focus(window);
    expect(readPayment).toHaveBeenCalledTimes(2);
    expect(readPayment.mock.lastCall?.[0]).not.toHaveProperty("live");
  });

  it("confirms only the last valid ceiling and sends the same one to preview, confirmation and launch", async () => {
    const settings = fixtureTakeoffPaymentOptions("personal_api_key", 541);
    if (!settings.ok) throw new Error("Missing test fixture");
    readPayment.mockResolvedValue(success({ ...settings.data, tenantMaxCostCents: 2500 }));
    actions.chatGpt.mockResolvedValueOnce(null).mockResolvedValue(success({ fingerprint: "key-preview" }));
    const onLaunch = vi.fn();
    render(<TakeoffPreparationPanel {...props} onLaunch={onLaunch} />);
    await steps();
    fireEvent.click(step("Vérifier et lancer"));
    fireEvent.click(row("Réglages IA"));
    const input = screen.getByRole("textbox", { name: /Plafond pour ce métré/ });
    const change = (value: string) => fireEvent.change(input, { target: { value } });
    const launch = screen.getByRole("button", { name: "Lancer le métré" });
    fireEvent.click(recapConfirmation());
    expect(launch).toBeEnabled();
    change("0");
    expect(recapConfirmation()).not.toBeChecked();
    expect(launch).toBeDisabled();
    expect(input).toHaveAttribute("aria-invalid", "true");
    change("30");
    expect(screen.getByText(/La limite de l'entreprise/)).toBeVisible();
    expect(launch).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Rétablir 5,00 €" }));
    expect(input).toHaveValue("5,00");
    change("10,00");
    expect(row("Réglages IA")).toHaveTextContent("10,00 € (10,82 $ US)");
    expect(launch).toBeDisabled();
    fireEvent.click(recapConfirmation());
    fireEvent.click(launch);
    const paymentChoice = expect.objectContaining({ expectedMaxCostCents: 1082, customCeiling: { euroCents: 1000, expectedDefaultCostCents: 541 } });
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(expect.any(Number), 1, undefined, paymentChoice));
    expect(actions.chatGpt).toHaveBeenCalledWith(expect.objectContaining({ paymentChoice }));
    expect(actions.confirm).toHaveBeenCalledWith(expect.objectContaining({ paymentChoice }));
  });

  it("shows the key's ceiling above the launch without opening the advanced settings", async () => {
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("personal_api_key"));
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    fireEvent.click(step("Vérifier et lancer"));
    const launchBar = within(await screen.findByRole("region", { name: "Lancement" }));
    const ai = row("Réglages IA");
    expect(ai).toHaveAttribute("aria-expanded", "false");
    expect(ai).toHaveTextContent("Clé API OpenAI - gpt-6.1-sol - Effort moyen - Plafond de 23,11 € (25,00 $ US)");
    const assistant = launchBar.getByRole("button", { name: "Ouvrir l'assistant" });
    expect(assistant.closest('[data-slot="disclosure"]')?.nextElementSibling).toContainElement(recapConfirmation());
    fireEvent.click(ai);
    expect(screen.getByRole("textbox", { name: /Plafond pour ce métré/ })).toHaveValue("23,11");

    expect(launchBar.queryByLabelText("Source IA")).not.toBeInTheDocument();

    expect(launchBar.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    fireEvent.click(recapConfirmation());
    expect(launchBar.getByRole("button", { name: "Lancer le métré" })).toBeEnabled();
  });
});

describe("TakeoffPreparationPanel as a page, for a relaunch", () => {
  beforeEach(() => {
    readPayment.mockResolvedValue(fixtureTakeoffPaymentOptions("chatgpt_plan"));
    actions.chatGpt.mockResolvedValue({ fingerprint: "test-plan", model: "modele-forfait", reasoningEffort: "medium" });
  });

  const relaunchPlans: RelaunchPlanChoice = {
    planSetId: PLAN_SET_ID, checkedPlanSetId: PLAN_SET_ID, eligiblePlanSetIds: [PLAN_SET_ID],
    currentIds: [SOURCE.document_id, SECOND_PLAN.document_id], defaultIds: [SOURCE.document_id, SECOND_PLAN.document_id],
    // Unstarted plans are absent from the relaunch history.
    states: { [SOURCE.document_id]: "failed" },
    readThrough: {}, stops: {}, unavailable: {}, withoutCopy: [],
  };

  it("remembers a temporary choice only in the same open affaire, revision and reading", async () => {
    availableSources = [SOURCE, SECOND_PLAN];
    stored = buildDeducedTakeoffPreparation({ sources: availableSources, planSetId: PLAN_SET_ID });
    let selection: DirectSelection | undefined;
    let save: (() => Promise<number | null>) | null = null;
    const mount = (origin: string) => render(<DirectChoices.Provider value={{ selection, rememberSelection: next => { selection = next; } }}>
      <TakeoffPreparationPanel {...props} planChoice="required" choiceOrigin={origin} relaunchPlans={relaunchPlans}
        onRegisterSave={callback => { save = callback; }} onLaunch={vi.fn()} />
    </DirectChoices.Provider>);
    const first = mount("first");
    await steps();
    const user = userEvent.setup();
    await user.selectOptions(reading(SECOND_PLAN.document_name), "excluded");
    await save!();
    first.unmount();
    const reopened = mount("first");
    await steps();
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("excluded");
    reopened.unmount();
    mount("second");
    await steps();
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("whole");
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("never promises a relaunch with the plan when the default key cannot be used", async () => {
    const settings = fixtureTakeoffPaymentOptions();
    if (!settings.ok) throw new Error("Missing test fixture");
    settings.data.options.personal_api_key = { ok: false, reason: "source_unavailable", message: "Vérifiez votre clé." };
    readPayment.mockResolvedValue(settings);
    availableSources = [SOURCE, SECOND_PLAN];
    stored = buildDeducedTakeoffPreparation({ sources: availableSources, planSetId: PLAN_SET_ID });
    render(<TakeoffPreparationPanel {...props} relaunchPlans={relaunchPlans} onLaunch={vi.fn()} />);
    await steps();
    fireEvent.click(step("Vérifier et lancer"));
    fireEvent.click(row("Réglages IA"));
    expect(await screen.findByText("Vérifiez votre clé.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Relancer 2 plans" })).toBeDisabled();
  });

  it("chooses the plans to relaunch from their reading state, refreshes them before relaunching, then relaunches the choice", async () => {
    stored = buildDeducedTakeoffPreparation({ sources: [SOURCE, SECOND_PLAN], planSetId: PLAN_SET_ID });
    availableSources = [SOURCE, SECOND_PLAN];
    const refresh = vi.fn().mockResolvedValueOnce({ ...relaunchPlans, states: { ...relaunchPlans.states, [SOURCE.document_id]: "analysed" } })
      .mockResolvedValue({ ...relaunchPlans, states: { ...relaunchPlans.states, [SOURCE.document_id]: "analysed" } });
    const onLaunch = vi.fn();
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} planChoice="required" relaunchPlans={relaunchPlans} onRefreshRelaunchPlans={refresh} onLaunch={onLaunch} />);

    await steps();
    expect(step("Plans et périmètre")).toHaveAccessibleDescription(expect.stringContaining("2 plans à relancer"));
    await user.click(step("Plans et périmètre"));
    expect(screen.getByRole("heading", { name: "Plans à relancer" })).toBeVisible();
    // Undo must not turn a default selection into an explicit re-read after a concurrent analysis.
    await user.click(screen.getByRole("button", { name: "En lot" }));
    await user.click(screen.getByRole("checkbox", { name: "Sélectionner tous les plans affichés" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Lecture des plans du lot" }), "excluded");
    await user.click(screen.getByRole("button", { name: "Annuler" }));
    expect(reading(SOURCE.document_name)).toHaveValue("whole");
    const second = reading(SECOND_PLAN.document_name);
    const sign = (label: string) => screen.getByText(label).previousElementSibling;
    expect(sign("Dernière lecture en échec")).toHaveAttribute("data-kind", "blocking");
    expect(sign("Non lu")).toHaveAttribute("data-kind", "manual");
    await user.selectOptions(second, "excluded");
    expect(second).toHaveValue("excluded");
    expect(sign("Non lu")).toHaveAttribute("data-kind", "manual");
    await user.selectOptions(second, "whole");
    expect(reading(SOURCE.document_name)).toHaveValue("whole");
    expect(second).toHaveValue("whole");
    await validatePreparation(user);
    await user.click(screen.getByRole("button", { name: "Relancer 2 plans avec mon forfait" }));
    expect(await screen.findByText(/La sélection a été actualisée/)).toBeVisible();
    expect(actions.confirm).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
    await user.click(step("Plans et périmètre"));
    expect(reading(SOURCE.document_name)).toHaveValue("excluded");
    await user.click(step("Vérifier et lancer"));
    expect(recapConfirmation()).not.toBeChecked();
    await user.click(recapConfirmation());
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
    await user.click(step("Plans et périmètre"));
    const second = reading(SECOND_PLAN.document_name);
    expect(second).toHaveValue("excluded");
    await user.selectOptions(second, "whole");
    expect(reading(SECOND_PLAN.document_name)).toHaveValue("whole");
    await validatePreparation(user);
    expect(screen.getByRole("button", { name: "Relancer 2 plans avec mon forfait" })).toBeEnabled();
  });

  it("asks for at least one plan when every plan is unticked", async () => {
    stored = buildDeducedTakeoffPreparation({ sources: [SOURCE], planSetId: PLAN_SET_ID });
    const single = { ...relaunchPlans, currentIds: [SOURCE.document_id], defaultIds: [SOURCE.document_id] };
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} planChoice="required" relaunchPlans={single} onRefreshRelaunchPlans={vi.fn()} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Plans et périmètre"));
    await user.selectOptions(reading(SOURCE.document_name), "excluded");
    expect(missing()).toHaveTextContent("Retenez au moins un plan à relancer.");
    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Relancer 0 plan avec mon forfait" })).toBeDisabled();
  });
});

describe("TakeoffPreparationPanel as a page, its points to clarify", () => {
  it("decides a point in three ways, keeps the decision while its answer is edited, and says what a decision lacks", async () => {
    stored.unknowns = [{ id: "manual:hauteur", question: "Hauteur sous plafond ?", impact: "reservation", status: "open", answer: null,
      responsible: null, source_document_id: SOURCE.document_id, page: 1 },
    { id: "assist:gaine", question: "Gaine technique au R+1 ?", impact: "blocking", status: "open", answer: null, responsible: null,
      source_document_id: null, page: null }];
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    expect(step("Postes et mesures")).toHaveAccessibleDescription(expect.stringContaining("2 points ouverts sur 2"));
    await user.click(step("Postes et mesures"));
    const point = within(screen.getByRole("group", { name: "Hauteur sous plafond ?" }));
    expect(point.getByText(/Ajouté par vous - Plan plomberie R\+1\.pdf, page 1/)).toBeVisible();
    expect(point.getByRole("button", { name: /^Voir le plan Plan plomberie R\+1\.pdf/ })).toBeVisible();
    // A point whose answer is required cannot be kept in reserve.
    expect(within(screen.getByRole("group", { name: "Décision pour Gaine technique au R+1 ?" })).queryByRole("button", { name: "Garder en réserve" }))
      .not.toBeInTheDocument();
    expect(screen.getByText(/Proposé par l'assistance/)).toBeVisible();

    const decisions = within(point.getByRole("group", { name: "Décision pour Hauteur sous plafond ?" }));
    await user.click(decisions.getByRole("button", { name: "Garder en réserve" }));
    expect(decisions.getByRole("button", { name: "Garder en réserve" })).toHaveAttribute("aria-pressed", "true");
    expect(point.getByText("Ajoutez la réponse et qui décide.")).toBeVisible();
    await user.type(point.getByRole("textbox", { name: "Réponse retenue à Hauteur sous plafond ?" }), "2,50 m");
    await user.type(point.getByRole("textbox", { name: "Décidé par, pour Hauteur sous plafond ?" }), "Bureau d’études");
    expect(decisions.getByRole("button", { name: "Garder en réserve" })).toHaveAttribute("aria-pressed", "true");
    expect(point.queryByText("Ajoutez la réponse et qui décide.")).not.toBeInTheDocument();
    expect(step("Postes et mesures")).toHaveAccessibleDescription(expect.stringContaining("1 point ouvert sur 2"));
    await waitFor(() => expect(stored.unknowns[0]).toMatchObject({ status: "accepted", answer: "2,50 m", responsible: "Bureau d’études" }));
    await user.click(step("Vérifier et lancer"));
    expect(within(recap()).getByText("Points").nextElementSibling).toHaveTextContent("1 réserve - 1 ouvert");
    await user.click(step("Postes et mesures"));
    // Choosing the decision shown again reopens the point.
    await user.click(decisions.getByRole("button", { name: "Garder en réserve" }));
    expect(decisions.getByRole("button", { name: "Garder en réserve" })).toHaveAttribute("aria-pressed", "false");
    expect(step("Postes et mesures")).toHaveAccessibleDescription(expect.stringContaining("2 points ouverts sur 2"));
  });

  it("asks the confirmation again when a point changes after it", async () => {
    stored.unknowns = [{ id: "manual:hauteur", question: "Hauteur sous plafond ?", impact: "reservation", status: "accepted", answer: "2,50 m",
      responsible: "Bureau d’études", source_document_id: null, page: null }];
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Vérifier et lancer"));
    if (!(recapConfirmation() as HTMLInputElement).checked) await user.click(recapConfirmation());
    expect(recapConfirmation()).toBeChecked();
    await user.click(step("Postes et mesures"));
    await user.type(screen.getByRole("textbox", { name: "Réponse retenue à Hauteur sous plafond ?" }), " mini");
    await user.click(step("Vérifier et lancer"));
    expect(recapConfirmation()).not.toBeChecked();
  });

  it("rewrites or removes a point added by hand, and leaves the assistance's points to their decisions", async () => {
    stored.unknowns = [{ id: "manual:locaux", question: "Locaux technique hors d'eau.", impact: "reservation", status: "answered",
      answer: "locaux techniques hors lot", responsible: "Max", source_document_id: null, page: null },
    { id: "assist:gaine", question: "Gaine technique au R+1 ?", impact: "blocking", status: "open", answer: null, responsible: null,
      source_document_id: null, page: null }];
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Postes et mesures"));
    expect(screen.queryByRole("button", { name: "Modifier le point Gaine technique au R+1 ?" })).not.toBeInTheDocument();

    // Échap leaves the wording as it was; Entrée keeps the new one, with the answer and its decision.
    await user.click(screen.getByRole("button", { name: "Modifier le point Locaux technique hors d'eau." }));
    await user.type(screen.getByRole("textbox", { name: "Libellé du point Locaux technique hors d'eau." }), " brouillon{Escape}");
    expect(screen.getByRole("group", { name: "Locaux technique hors d'eau." })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Modifier le point Locaux technique hors d'eau." }));
    const wording = screen.getByRole("textbox", { name: "Libellé du point Locaux technique hors d'eau." });
    await user.clear(wording);
    await user.type(wording, "Locaux techniques hors d'eau ?{Enter}");
    const point = within(screen.getByRole("group", { name: "Locaux techniques hors d'eau ?" }));
    expect(point.getByRole("textbox", { name: "Réponse retenue à Locaux techniques hors d'eau ?" })).toHaveValue("locaux techniques hors lot");
    await waitFor(() => expect(stored.unknowns[0]).toMatchObject({ question: "Locaux techniques hors d'eau ?", status: "answered" }));

    // Removing asks once, on the point; « Garder » keeps it.
    const confirmation = () => within(screen.getByRole("group", { name: "Confirmer la suppression de Locaux techniques hors d'eau ?" }));
    await user.click(point.getByRole("button", { name: "Supprimer le point Locaux techniques hors d'eau ?" }));
    await user.click(confirmation().getByRole("button", { name: "Garder" }));
    await user.click(point.getByRole("button", { name: "Supprimer le point Locaux techniques hors d'eau ?" }));
    await user.click(confirmation().getByRole("button", { name: "Supprimer" }));
    expect(screen.queryByRole("group", { name: "Locaux techniques hors d'eau ?" })).not.toBeInTheDocument();
    await waitFor(() => expect(stored.unknowns.map((unknown) => unknown.id)).toEqual(["assist:gaine"]));
  });

  it("adds a point from its always shown row, as a reservation on the piece chosen", async () => {
    stored.unknowns = [];
    const user = userEvent.setup();
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Postes et mesures"));
    expect(within(openStep()).getByText("Aucun point ouvert.")).toBeVisible();
    expect(within(openStep()).queryByRole("combobox", { name: "Impact du point" })).not.toBeInTheDocument();
    const question = screen.getByRole("textbox", { name: "Nouveau point à préciser" });
    expect(question).toHaveAttribute("placeholder", "Ex. Attentes en gaine au lot plomberie ?");
    expect(screen.getByRole("combobox", { name: "Pièce concernée" })).toHaveDisplayValue("Toutes les pièces");
    expect(screen.getByRole("button", { name: "Ajouter" })).toBeDisabled();
    await user.type(question, "Attentes en gaine ?");
    await user.selectOptions(screen.getByRole("combobox", { name: "Pièce concernée" }), SOURCE.document_id);
    await user.click(screen.getByRole("button", { name: "Ajouter" }));
    expect(question).toHaveValue("");
    expect(screen.getByRole("group", { name: "Attentes en gaine ?" })).toBeVisible();
    await waitFor(() => expect(stored.unknowns).toEqual([expect.objectContaining({ question: "Attentes en gaine ?", impact: "reservation",
      status: "open", source_document_id: SOURCE.document_id })]));
  });
});

describe("TakeoffPreparationPanel as a page, its items to measure", () => {
  const LIST = { ready: false, current: null, dpgf: { state: "prepare" as const, reason: "mapping_draft" as const }, canWrite: true,
    canProposeFromPlans: false, revision: 0, planSets: [] };
  const original = window.location.href;
  afterEach(() => window.history.replaceState(null, "", original));
  /** Each test reads the list afresh: SWR's cache would keep the previous test's answer under the same key. */
  const renderFresh = (element: ReactElement) => render(<SWRConfig value={{ provider: () => new Map() }}>{element}</SWRConfig>);

  it("garde les postes accessibles après un retour aux plans et l’enregistrement des zones", async () => {
    readItemList.mockReset().mockResolvedValue(success({ ...LIST, dpgf: { state: "none" } }));
    const user = userEvent.setup();
    renderFresh(<TakeoffPreparationPanel {...props} itemListOrder onLaunch={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Détailler les postes et mesures" }));
    await user.click(step("Plans et périmètre"));
    await user.click(screen.getByText("Filtres, zones et exclusions"));
    fireEvent.change(screen.getByLabelText("Zones"), { target: { value: "Local technique" } });
    await waitFor(() => expect(stored.scope.zones).toEqual(["Local technique"]));
    await user.click(step("Postes et mesures"));
    expect(step("Postes et mesures")).toHaveAttribute("aria-current", "step");
  });

  it("détecte les ouvrages sans liste en l’absence de DPGF et demande une nouvelle confirmation", async () => {
    readItemList.mockReset().mockResolvedValue(success({ ...LIST, dpgf: { state: "none" } }));
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    renderFresh(<TakeoffPreparationPanel {...props} itemListOrder onLaunch={onLaunch} />);
    await steps();
    const details = await screen.findByRole("button", { name: "Détailler les postes et mesures" });
    expect(details).toBeEnabled();
    expect(within(await steps()).getAllByRole("button")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Voir le récapitulatif" }));
    expect(step("Vérifier et lancer")).toHaveAttribute("aria-current", "step");
    expect(screen.queryByText("Choisissez les postes à mesurer.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Proposer depuis les plans" })).toBeNull();
    expect(within(recap()).getByText("Méthode").nextElementSibling).toHaveTextContent(/Métré automatique/);
    expect(recapConfirmation()).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    await user.click(recapConfirmation());
    await waitFor(() => expect(stored.measurement_method).toEqual({ kind: "automatic", list_revision: 0 }));
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeEnabled();
    expect(onLaunch).not.toHaveBeenCalled();
    await user.click(row("Méthode"));
    await user.click(screen.getByRole("button", { name: "Modifier Méthode" }));
    expect(await screen.findByRole("radio", { name: /^Métré automatique/ })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: /^Utiliser une liste de postes/ }));
    await user.click(step("Vérifier et lancer"));
    expect(recapConfirmation()).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
  });

  it("conserve le gabarit déjà choisi sans DPGF", async () => {
    readItemList.mockReset().mockResolvedValue(success({ ...LIST, ready: true, revision: 2, dpgf: { state: "none" },
      current: { origin: "Gabarit Atelier", revision: 2, itemCount: 8 } }));
    const user = userEvent.setup();
    renderFresh(<TakeoffPreparationPanel {...props} itemListOrder onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Postes et mesures"));
    expect(await screen.findByRole("radio", { name: /^Utiliser une liste de postes/ })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: /^Métré automatique/ }));
    await validatePreparation(user);
    await waitFor(() => expect(stored.measurement_method).toEqual({ kind: "automatic", list_revision: 2 }));
  });

  it("demande l’enregistrement avant de proposer des postes sans lancer l’IA", async () => {
    readItemList.mockReset().mockResolvedValue(success({ ...LIST, canProposeFromPlans: true, dpgf: { state: "none" },
      planSets: [{ id: PLAN_SET_ID, name: "Atelier" }] }));
    // Start with a saved choice and a perimeter that has not been persisted yet.
    // Changing the method here would instead exercise the debounced automatic save.
    stored.measurement_method = { kind: "item_list", list_revision: 0 };
    const user = userEvent.setup();
    renderFresh(<TakeoffPreparationPanel {...props} itemListOrder onLaunch={vi.fn()} />);
    await steps();
    await user.click(step("Postes et mesures"));
    await user.click(await screen.findByRole("button", { name: "Proposer depuis les plans" }));
    const propose = () => screen.getByRole("button", { name: "Proposer les postes depuis les plans" });
    expect(propose()).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Enregistrer la préparation" }));
    await waitFor(() => expect(propose()).toBeEnabled());
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it("holds the launch until a list of items is retained, and says so in its own step", async () => {
    readItemList.mockReset().mockResolvedValue(success(LIST));
    const user = userEvent.setup();
    renderFresh(<TakeoffPreparationPanel {...props} itemListOrder onLaunch={vi.fn()} />);
    await steps();
    await waitFor(() => expect(step("Postes et mesures")).toHaveAccessibleDescription(expect.stringContaining("À compléter")));
    expect(readItemList).toHaveBeenCalledWith(PROJECT_ID, [{ document_id: SOURCE.document_id, plan_set_id: PLAN_SET_ID,
      content_hash: null, pages: [1], scope_digest: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
    await validatePreparation(user);
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    expect(within(recap()).getByText("Postes").nextElementSibling).toHaveTextContent("Liste de postes à choisir");
    await user.click(within(missing()).getByRole("button", { name: "Choisissez les postes à mesurer." }));
    expect(step("Postes et mesures")).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("heading", { name: "Postes à mesurer" })).toBeVisible();
    const shown = within(openStep());
    expect(shown.queryByRole("radio", { name: /^Métré automatique/ })).toBeNull();
    expect(shown.getByText(/la correspondance des colonnes n'est pas validée/)).toBeVisible();
    expect(shown.getByRole("link", { name: "Ouvrir le dossier" })).toBeVisible();
    expect(shown.getByText("Proposée depuis les plans")).toBeVisible();
    expect(shown.getByText("Un gabarit")).toBeVisible();
    expect(shown.queryByText(/Liste retenue/)).not.toBeInTheDocument();
    expect(shown.queryByRole("link", { name: "Voir la liste" })).not.toBeInTheDocument();
  });

  it("lets the launch go once a list is retained, and names it in the recap", async () => {
    readItemList.mockReset().mockResolvedValue(success({ ...LIST, ready: true, dpgf: { state: "usable", filename: "DPGF lot 13.xlsx" },
      current: { origin: "DPGF « DPGF lot 13.xlsx »", revision: 2, itemCount: 42 } }));
    const user = userEvent.setup();
    renderFresh(<TakeoffPreparationPanel {...props} itemListOrder onLaunch={vi.fn()} />);
    await steps();
    await waitFor(() => expect(step("Postes et mesures")).toHaveAccessibleDescription(expect.stringContaining("Prêt")));
    await validatePreparation(user);
    expect(within(recap()).getByText("Postes").nextElementSibling).toHaveTextContent("DPGF « DPGF lot 13.xlsx » - 42 postes");
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeEnabled();
    await user.click(step("Postes et mesures"));
    expect(within(openStep()).getByRole("link", { name: "Voir la liste" })).toHaveAttribute("href", `/dashboard/affaires/${PROJECT_ID}/takeoff?postes=liste#postes-a-mesurer`);
  });

  it("holds the launch while the list is read for other plans, whatever the previous plans' list said", async () => {
    stored = validatedDraft(buildDeducedTakeoffPreparation({ sources: [SOURCE, SECOND_PLAN], planSetId: PLAN_SET_ID }));
    availableSources = [SOURCE, SECOND_PLAN];
    const READY = { ...LIST, ready: true, current: { origin: "Saisie à la main", revision: 1, itemCount: 3 } };
    const reread = hold<typeof LIST>();
    readItemList.mockReset().mockImplementation(async (_project: string, plans: unknown[]) =>
      success(plans.length === 2 ? READY : await reread.held));
    const user = userEvent.setup();
    renderFresh(<TakeoffPreparationPanel {...props} itemListOrder onLaunch={vi.fn()} />);
    await steps();
    await waitFor(() => expect(step("Postes et mesures")).toHaveAccessibleDescription(expect.stringContaining("Prêt")));
    await validatePreparation(user);
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeEnabled();

    // One plan less: the list read for both says nothing of this one, held until its own list is read.
    await user.click(step("Plans et périmètre"));
    await user.selectOptions(reading(SECOND_PLAN.document_name), "excluded");
    await waitFor(() => expect(readItemList).toHaveBeenLastCalledWith(PROJECT_ID, [expect.objectContaining({ document_id: SOURCE.document_id })]));
    await validatePreparation(user);
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();

    reread.release(LIST);
    await waitFor(() => expect(within(missing()).getByRole("button", { name: "Choisissez les postes à mesurer." })).toBeVisible());
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
  });

  it("holds the launch when the list cannot be read, and reads it again on demand", async () => {
    readItemList.mockReset()
      .mockResolvedValueOnce({ ok: false, error: { status: 503, code: "TAKEOFF_UNAVAILABLE", message: "La liste des postes n'a pas pu être lue.", retryable: true } })
      .mockResolvedValue(success({ ...LIST, ready: true, current: { origin: "Saisie à la main", revision: 1, itemCount: 3 } }));
    const user = userEvent.setup();
    renderFresh(<TakeoffPreparationPanel {...props} itemListOrder onLaunch={vi.fn()} />);
    await steps();
    await validatePreparation(user);
    await waitFor(() => expect(within(missing()).getByRole("button", { name: "Relisez la liste des postes." })).toBeVisible());
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
    expect(within(openStep()).getByText("La liste des postes n'a pas pu être lue.")).toBeVisible();

    await user.click(within(openStep()).getByRole("button", { name: "Relire la liste des postes" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeEnabled());
    expect(screen.queryByText("La liste des postes n'a pas pu être lue.")).not.toBeInTheDocument();
  });

  it("reads the step again when a list is applied from the page", async () => {
    readItemList.mockReset().mockResolvedValue(success(LIST));
    function ApplyList() {
      const refresh = useRefreshItemList(PROJECT_ID);
      return <button type="button" onClick={() => void refresh()}>Appliquer une liste</button>;
    }
    const user = userEvent.setup();
    renderFresh(<><ApplyList /><TakeoffPreparationPanel {...props} itemListOrder onLaunch={vi.fn()} /></>);
    await steps();
    await waitFor(() => expect(step("Postes et mesures")).toHaveAccessibleDescription(expect.stringContaining("À compléter")));
    readItemList.mockResolvedValue(success({ ...LIST, ready: true, current: { origin: "Saisie à la main", revision: 1, itemCount: 3 } }));
    await user.click(screen.getByRole("button", { name: "Appliquer une liste" }));
    await waitFor(() => expect(step("Postes et mesures")).toHaveAccessibleDescription(expect.stringContaining("Prêt")));
  });

  it("never shows a member the list answer read for another member signed in before them in this browser", async () => {
    const camille: UserProfile = { id: "member-a", full_name: "Camille", phone: null, job_title: null, work_email: null, role: "admin",
      ui_mode: "simplified", tenant_id: "tenant-a", tenant_role: "admin" };
    const ownList = { ...LIST, ready: true, canWrite: true, current: { origin: "Gabarit personnel Réseaux de Camille", revision: 1, itemCount: 3 },
      templateOptions: [] };
    const nextRead = hold<typeof LIST>();
    readItemList.mockReset().mockResolvedValueOnce(success(ownList)).mockImplementation(async () => success(await nextRead.held));
    function SignInAsAnotherMember() {
      const { setProfile } = useUserContext();
      return <button type="button" onClick={() => setProfile({ ...camille, id: "member-b", full_name: "Dominique", role: "site_manager",
        tenant_role: "viewer" })}>Se connecter comme Dominique</button>;
    }
    const user = userEvent.setup();
    // One cache for the whole browser, as the app's: a sign-in through the same tab does not clear it.
    renderFresh(<UserProvider initialUserEmail="camille@example.test" initialProfile={camille}>
      <SignInAsAnotherMember /><TakeoffPreparationPanel {...props} itemListOrder onLaunch={vi.fn()} />
    </UserProvider>);
    await steps();
    await waitFor(() => expect(step("Postes et mesures")).toHaveAccessibleDescription(expect.stringContaining("Prêt")));
    await user.click(step("Postes et mesures"));
    expect(within(openStep()).getByText(/Gabarit personnel Réseaux de Camille/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Se connecter comme Dominique" }));
    await steps();
    await waitFor(() => expect(readItemList).toHaveBeenCalledTimes(2));
    // Their own list is being read: nothing of Camille's answer stands in for it, and the step waits for it.
    expect(screen.queryByText(/Réseaux de Camille/)).not.toBeInTheDocument();
    expect(within(await steps()).getAllByRole("button")).toHaveLength(3);
    expect(screen.queryByRole("heading", { name: "Postes à mesurer", hidden: true })).not.toBeInTheDocument();

    nextRead.release({ ...LIST, canWrite: false });
    await waitFor(() => expect(step("Postes et mesures")).toHaveAccessibleDescription(expect.stringContaining("À compléter")));
    await user.click(step("Postes et mesures"));
    expect(within(openStep()).queryByText(/Liste retenue/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Réseaux de Camille/)).not.toBeInTheDocument();
    // The one reason that holds both ways is said once.
    expect(within(openStep()).getAllByText("Réservé à qui peut modifier la liste des postes de l'affaire.")).toHaveLength(1);
  });

  it("keeps all three steps where no launch reads a list", async () => {
    readItemList.mockReset().mockResolvedValue(success(null));
    renderFresh(<TakeoffPreparationPanel {...props} itemListOrder onLaunch={vi.fn()} />);
    await steps();
    await waitFor(() => expect(readItemList).toHaveBeenCalled());
    expect(within(await steps()).queryByRole("button", { name: /Postes à mesurer$/ })).not.toBeInTheDocument();
  });

  it("opens on the step its address names", async () => {
    window.history.replaceState(null, "", "?metreEtape=questions");
    render(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} />);
    await steps();
    expect(step("Postes et mesures")).toHaveAttribute("aria-current", "step");
    await waitFor(() => expect(screen.getByRole("heading", { name: "Points à préciser" })).toHaveFocus());
  });

  it("names a métré already launched and says it waits for its list, leading to the step that sets it", async () => {
    readItemList.mockReset().mockResolvedValue(success(LIST));
    const user = userEvent.setup();
    renderFresh(<TakeoffPreparationPanel {...props} itemListOrder onLaunch={vi.fn()} launchDisabled
      launchNotice="Le métré de l'affaire n'a pas encore démarré : il reprendra vos options à son démarrage."
      launchWaiting={{ label: "En attente", itemList: true, reason: null }} />);
    await steps();
    expect(step("Vérifier et lancer")).toHaveAccessibleDescription(expect.stringContaining("En attente"));
    await user.click(step("Vérifier et lancer"));
    const launch = within(screen.getByRole("region", { name: "Lancement" }));
    expect(launch.getByText(/Le métré lancé attend la liste des postes\./)).toBeVisible();
    await waitFor(() => expect(launch.getByRole("button", { name: "Choisir les postes" })).toBeVisible());
    await user.click(launch.getByRole("button", { name: "Choisir les postes" }));
    expect(step("Postes et mesures")).toHaveAttribute("aria-current", "step");
    expect(within(openStep()).getByRole("link", { name: "Ouvrir le dossier" })).toBeVisible();
  });

  // « Annuler ce lancement » is said beside why the launch is held, from every step; never once the launch is offered.
  it("offers the cancel of a launch that waits beside why it waits, whatever the step", async () => {
    const notice = "Le métré de l'affaire n'a pas encore démarré : il reprendra vos options à son démarrage.";
    const cancel = <button type="button">Annuler ce lancement</button>;
    const user = userEvent.setup();
    const { rerender } = renderFresh(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} launchDisabled launchNotice={notice}
      launchWaiting={{ label: "En attente", itemList: false, reason: null, cancel }} />);
    await steps();
    expect(screen.getByText(notice)).toBeVisible();
    expect(screen.getByRole("button", { name: "Annuler ce lancement" })).toBeVisible();
    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Annuler ce lancement" })).toBeVisible();
    // Canceled, the page launches again: nothing is held, nothing is canceled.
    rerender(<SWRConfig value={{ provider: () => new Map() }}><TakeoffPreparationPanel {...props} onLaunch={vi.fn()} /></SWRConfig>);
    await steps();
    expect(screen.queryByRole("button", { name: "Annuler ce lancement" })).not.toBeInTheDocument();
    expect(screen.queryByText(notice)).not.toBeInTheDocument();
  });

  // A métré that runs is said as such from every step, with its stop beside it; the launch row never offers a held
  // « Lancer le métré » the member could take for one that still launches.
  it("says a running métré and offers its stop, whatever the step, instead of a held launch", async () => {
    const stop = <button type="button">Arrêter le reste du métré</button>;
    const user = userEvent.setup();
    renderFresh(<TakeoffPreparationPanel {...props} onLaunch={vi.fn()} launchDisabled
      launchNotice="Une analyse de l'affaire est en cours : vos options s'appliqueront à la prochaine analyse."
      launchWaiting={{ label: "En cours", itemList: false, reason: null, running: { progress: "11 plans à lire", stop } }} />);
    await steps();
    expect(screen.getByText(/^Métré en cours - 11 plans à lire\. Les changements faits ici serviront au prochain lancement\.$/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Arrêter le reste du métré" })).toBeVisible();
    expect(step("Vérifier et lancer")).toHaveAccessibleDescription(expect.stringContaining("En cours"));
    await user.click(step("Vérifier et lancer"));
    expect(screen.getByRole("button", { name: "Arrêter le reste du métré" })).toBeVisible();
    expect(screen.getAllByText(/serviront au prochain lancement/)).toHaveLength(1);
    expect(within(openStep()).getByText("Métré en cours")).toBeVisible();
    expect(within(openStep()).queryByRole("button", { name: /Lancer le métré/ })).not.toBeInTheDocument();
  });

  it("shows the step a métré waiting on its list leads to while the list is read", async () => {
    const read = hold<typeof LIST>();
    readItemList.mockReset().mockImplementation(async () => success(await read.held));
    const user = userEvent.setup();
    renderFresh(<TakeoffPreparationPanel {...props} itemListOrder onLaunch={vi.fn()} launchDisabled
      launchWaiting={{ label: "En attente", itemList: true, reason: null }} />);
    await steps();
    await user.click(step("Vérifier et lancer"));
    const launch = within(screen.getByRole("region", { name: "Lancement" }));
    await user.click(launch.getByRole("button", { name: "Choisir les postes" }));
    expect(step("Postes et mesures")).toHaveAttribute("aria-current", "step");
    expect(within(openStep()).getByText("Lecture de la liste des postes…")).toHaveAttribute("role", "status");
    read.release(LIST);
    expect(await within(openStep()).findByRole("link", { name: "Ouvrir le dossier" })).toBeVisible();
  });
});
