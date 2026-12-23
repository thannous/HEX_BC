import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PlanReadingDialog } from "./PlanReadingDialog";
import AnalysisResume from "@/components/dashboard/AnalysisResume";
import type { PlanAttempt, PlanSheet, PlanSheetRow } from "@/lib/takeoff/plan-sheet";

const { launch, receipt, payer, loadSheet } = vi.hoisted(() => ({
  loadSheet: vi.fn(),
  launch: vi.fn(),
  receipt: vi.fn(),
  payer: { personal: false },
}));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-estimate-outline", () => ({ outlinePlansAction: loadSheet }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({
  relaunchTakeoffAction: launch,
  readPlanReadingReceiptAction: receipt,
}));
vi.mock("@/lib/auth/user-context", () => ({
  useOptionalUserContext: () => ({
    tenantId: "entreprise",
    profile: { id: "membre" },
  }),
}));
vi.mock("./useTakeoffPaymentSettings", () => ({
  useTakeoffPaymentSettings: () => ({
    ready: true,
    choice: payer.personal ? { source: "personal_api_key", expectedConnectionId: "clé-fictive", expectedMaxCostCents: 25 }
      : { source: "chatgpt_plan", expectedConnectionId: "forfait-fictif" },
    value: { source: "chatgpt_plan" },
  }),
}));
vi.mock("./TakeoffPaymentFields", () => ({ TakeoffPaymentFields: () => null }));
afterEach(() => {
  cleanup();
  payer.personal = false;
  sessionStorage.clear();
  localStorage.clear();
  vi.clearAllMocks();
});

it("annonce le coût de la relecture des deux plans et scelle les pages de chacun à la confirmation", async () => {
  launch.mockResolvedValue({ ok: true, data: { outcome: "admitted" } });
  const second = {
    ...row,
    id: "33333333-3333-4333-8333-333333333333",
    name: "Feuille B",
    attempts: [],
    pages: [2],
  };
  render(
    <PlanReadingDialog
      projectId={plan}
      rows={[row, second]}
      sheet={sheet}
      all
      title="Tout relire"
      onClose={vi.fn()}
      onDone={vi.fn()}
    />,
  );
  expect(screen.getByText(/Les 2 plans du dossier seront relus/)).toBeVisible();
  expect(screen.getByText(/Coût facturé par clé API : 0 €/)).toBeVisible();
  expect(screen.getByLabelText(/Consigne du chiffreur/)).toHaveValue("");
  fireEvent.change(screen.getByLabelText(/Feuille A/), {
    target: { value: "1" },
  });
  fireEvent.change(screen.getByLabelText(/Consigne du chiffreur/), {
    target: { value: "Relever les dalles." },
  });
  expect(launch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirmer la lecture" }));
  await waitFor(() =>
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({
        planFileIds: [plan, second.id],
        expectedPlanRequests: { [plan]: item, [second.id]: null },
        choices: expect.objectContaining({
          instruction: "Relever les dalles.",
          pages: { [plan]: [1], [second.id]: [2] },
        }),
      }),
    ),
  );
});
const plan = "11111111-1111-4111-8111-111111111111";
const item = "22222222-2222-4222-8222-222222222222";
const choices = {
  objective: "measure_area",
  instruction: "Vérifier la dalle",
  itemIds: [item],
  pages: { [plan]: [2] },
  listRevisionId: item,
} as const;
const row: PlanSheetRow = {
  id: plan,
  key: plan,
  name: "Feuille A",
  confirmed: true,
  pageCount: 3,
  pages: [1, 2],
  hand: null,
  pending: 1,
  proposals: [],
  attempts: [{ choices, state: "succeeded", requestId: item } as unknown as PlanAttempt],
};
const sheet: PlanSheet = {
  planSetId: plan,
  revision: 2,
  objective: "count",
  predecessor: item,
  items: [{ id: item, label: "Dalle" }],
  listRevisionId: item,
  rows: [row],
  tokenCeiling: 10000,
  handOffered: false,
  objectsOffered: false,
  canPrepare: true,
  marker: null,
};

function openResume() {
  const reading = { mode: "automatic" as const, jobId: item, calls: 1, total: 2 };
  const done = vi.fn();
  const show = () => render(<AnalysisResume onClose={vi.fn()} onDone={done} onNavigate={vi.fn()} onBusyChange={vi.fn()}
    selection={{ projectId: plan, viewerKey: "entreprise:membre", name: "R+8", href: "/dashboard", reading }} />);
  const failed: PlanSheetRow = { ...row, attempts: [{ ...row.attempts[0], id: item, state: "failed",
    recovery: reading, choices: null, pages: [2] }] };
  const current = { ...sheet, rows: [failed], listRevisionId: null, items: [] };
  return { reading, failed, current, show, done };
}

it("vérifie la reprise dans le suivi, garde la mesure et attend une seule confirmation", async () => {
  const { current, reading, show, done } = openResume();
  loadSheet.mockResolvedValueOnce({ ok: true, data: { sheet: current, dispatch: true } });
  launch.mockResolvedValueOnce({ ok: true, data: { outcome: "admitted" } });
  show();
  const confirm = await screen.findByRole("button", { name: "Confirmer la reprise" });
  expect(loadSheet).toHaveBeenCalledWith(plan, "entreprise:membre");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByLabelText(/Consigne du chiffreur/)).toBeNull();
  expect(launch).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(launch).toHaveBeenCalledOnce();
  expect(launch.mock.calls[0][0]).toMatchObject({ planFileIds: [plan], choices: { resumeFrom: reading, pages: { [plan]: [2] } } });
});

it("ne transforme jamais une notification ancienne en relecture complète", async () => {
  const { current, failed, show } = openResume();
  const newer = { ...row.attempts[0], id: "nouveau" };
  loadSheet.mockResolvedValueOnce({ ok: true, data: { dispatch: true, sheet: {
    ...current, rows: [{ ...failed, attempts: [newer, ...failed.attempts] }],
  } } });
  show();
  expect(await screen.findByRole("alert")).toHaveTextContent("Aucune lecture lancée");
  expect(screen.queryByRole("button", { name: /Confirmer/ })).toBeNull();
  expect(launch).not.toHaveBeenCalled();
});

it("distingue le reçu d’un autre plan de la reprise choisie", async () => {
  launch.mockRejectedValueOnce(new Error("réponse perdue"));
  const first = render(<PlanReadingDialog projectId={plan} rows={[row]} sheet={sheet} all={false}
    title="Relancer ce plan" onClose={vi.fn()} onDone={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Confirmer la lecture" }));
  await screen.findByText(/Le reçu de la lecture est indisponible/);
  first.unmount();
  const { current, show, done } = openResume();
  loadSheet.mockResolvedValueOnce({ ok: true, data: { sheet: current, dispatch: true } });
  receipt.mockResolvedValueOnce({ ok: true, data: { outcome: "admitted" } });
  show();
  expect(await screen.findByRole("button", { name: "Confirmer la reprise" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Retrouver le reçu" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Ce plan n’a pas été relancé");
  expect(done).not.toHaveBeenCalled();
  expect(launch).toHaveBeenCalledOnce();
});

it("ne réutilise que la clé de la reprise si un ancien contenu du navigateur est incohérent", async () => {
  const { current, show } = openResume();
  loadSheet.mockResolvedValueOnce({ ok: true, data: { sheet: current, dispatch: true } });
  launch.mockRejectedValueOnce(new Error("réponse perdue"));
  receipt.mockResolvedValueOnce({ ok: true, data: null });
  show();
  const confirm = await screen.findByRole("button", { name: "Confirmer la reprise" });
  fireEvent.click(confirm);
  await screen.findByText(/Le reçu de la lecture est indisponible/);
  const storageKey = Object.keys(localStorage).find(key => key.startsWith("mergeone:takeoff-launch-command"))!;
  const stale = JSON.parse(localStorage.getItem(storageKey)!);
  stale.outstanding.originalReading.choices.pages[plan] = [3];
  stale.outstanding.originalReading.paymentChoice.expectedConnectionId = "autre";
  localStorage.setItem(storageKey, JSON.stringify(stale));
  launch.mockResolvedValueOnce({ ok: true, data: { outcome: "admitted" } });
  fireEvent.click(confirm);
  await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
  expect(launch.mock.calls[1][0]).toEqual(launch.mock.calls[0][0]);
});

it("reprend les choix du plan, revient aux réglages de l’affaire et envoie uniquement le choix confirmé", async () => {
  launch.mockResolvedValue({ ok: true, data: { outcome: "admitted" } });
  render(
    <PlanReadingDialog
      projectId={plan}
      rows={[row]}
      sheet={sheet}
      all={false}
      title="Relancer ce plan"
      onClose={vi.fn()}
      onDone={vi.fn()}
    />,
  );
  const instruction = screen.getByRole("textbox", {
    name: /Consigne du chiffreur/,
  });
  const pages = screen.getByRole("textbox", { name: /Feuille A/ });
  expect(instruction).toHaveValue("Vérifier la dalle");
  expect(instruction).toHaveAttribute("maxlength", "2000");
  expect(pages).toHaveValue("2");
  expect(screen.getByRole("checkbox", { name: "Dalle" })).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Repartir des réglages de l’affaire" }));
  expect(pages).toHaveValue("1, 2");
  expect(instruction).toHaveValue("");
  fireEvent.change(pages, { target: { value: "4" } });
  const submit = screen.getByRole("button", { name: "Confirmer la lecture" });
  expect(submit).toBeDisabled();
  fireEvent.change(pages, { target: { value: "3" } });
  fireEvent.change(instruction, {
    target: { value: " Vérifier les percements " },
  });
  expect(launch).not.toHaveBeenCalled();
  fireEvent.click(submit);
  await waitFor(() =>
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({
        planFileIds: [plan],
        choices: {
          objective: null,
          itemIds: null,
          listRevisionId: item,
          pages: { [plan]: [3] },
          instruction: "Vérifier les percements",
        },
      }),
    ),
  );
});

it("retrouve le reçu après la perte de la réponse et un changement de prédécesseur", async () => {
  const done = vi.fn();
  const props = {
    projectId: plan,
    rows: [row],
    all: false,
    title: "Relancer ce plan",
    onClose: vi.fn(),
    onDone: done,
  };
  const button = () => screen.getByRole("button", { name: "Confirmer la lecture" });
  launch.mockRejectedValueOnce(new Error("réponse perdue"));
  const first = render(<PlanReadingDialog {...props} sheet={sheet} />);
  fireEvent.click(button());
  await screen.findByText(/Le reçu de la lecture est indisponible/);
  const original = launch.mock.calls[0][0].intentKey;
  first.unmount();
  receipt.mockResolvedValueOnce({
    ok: true,
    data: { outcome: "replayed", job_id: plan },
  });
  render(<PlanReadingDialog {...props} sheet={{ ...sheet, predecessor: plan }} />);
  fireEvent.click(button());
  await waitFor(() => expect(done).toHaveBeenCalledWith(expect.stringContaining("Reçu retrouvé")));
  expect(receipt).toHaveBeenCalledWith(plan, original);
  expect(launch).toHaveBeenCalledTimes(1);
});

it.each(["revision", "listRevisionId"] as const)(
  "demande de rouvrir si %s a changé depuis le préremplissage",
  (key) => {
    const opening = { ...row, pages: [2], attempts: [], pageCount: 9 };
    const fresh = { ...opening, pages: [7] };
    const latest = {
      ...sheet,
      [key]: key === "revision" ? 3 : plan,
      rows: [fresh],
    };
    const dialog = (data: PlanSheet, r: PlanSheetRow) => (
      <PlanReadingDialog
        projectId={plan}
        rows={[r]}
        all={false}
        title="Relancer ce plan"
        onClose={vi.fn()}
        onDone={vi.fn()}
        sheet={data}
      />
    );
    const first = render(dialog(sheet, opening));
    first.rerender(dialog(latest, fresh));
    expect(screen.getByLabelText(/Feuille A/)).toHaveValue("2");
    expect(screen.getByRole("alert")).toHaveTextContent("Fermez puis rouvrez");
    expect(screen.getByRole("button", { name: "Confirmer la lecture" })).toBeDisabled();
    first.unmount();
    render(dialog(latest, fresh));
    expect(screen.getByLabelText(/Feuille A/)).toHaveValue("7");
    expect(screen.getByRole("button", { name: "Confirmer la lecture" })).toBeEnabled();
    expect(launch).not.toHaveBeenCalled();
  },
);

it("affiche le refus du reçu retrouvé et permet une confirmation avec une nouvelle clé", async () => {
  const done = vi.fn();
  const confirm = () => screen.getByRole("button", { name: "Confirmer la lecture" });
  launch.mockRejectedValueOnce(new Error("réponse perdue"));
  render(<PlanReadingDialog projectId={plan} rows={[row]} sheet={sheet} all={false} title="Relancer ce plan"
    onClose={vi.fn()} onDone={done} />);
  fireEvent.click(confirm());
  await screen.findByText(/Le reçu de la lecture est indisponible/);
  const original = launch.mock.calls[0][0].intentKey;
  receipt.mockResolvedValueOnce({ ok: true, data: { outcome: "already_running" } });
  fireEvent.click(screen.getByRole("button", { name: "Retrouver le reçu" }));
  await screen.findByText(/Une analyse est déjà en cours/);
  expect(done).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Retrouver le reçu" })).toBeNull();
  launch.mockResolvedValueOnce({ ok: true, data: { outcome: "admitted" } });
  fireEvent.click(confirm());
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(launch.mock.calls[1][0].intentKey).not.toBe(original);
});

it("conserve la demande vue à l’ouverture et propose de rouvrir après la relance d’un autre onglet", async () => {
  const done = vi.fn();
  const props = { projectId: plan, sheet, all: false, title: "Relancer ce plan", onClose: vi.fn(), onDone: done };
  const view = render(<PlanReadingDialog {...props} rows={[row]} />);
  const refreshed = { ...row, attempts: [{ ...row.attempts[0], requestId: plan }] };
  view.rerender(<PlanReadingDialog {...props} rows={[refreshed]} sheet={{...sheet, rows: [refreshed]}} />);
  launch.mockResolvedValueOnce({ ok: true, data: { outcome: "stale" } });
  const button = screen.getByRole("button", { name: "Confirmer la lecture" });
  fireEvent.click(button);
  await screen.findByText(/relancé entre-temps/);
  expect(launch.mock.calls[0][0].expectedPlanRequests).toEqual({[plan]: item});
  expect(done).not.toHaveBeenCalled();
  expect(button).toBeDisabled();
  expect(screen.getByRole("button", { name: "Rouvrir la lecture" })).toBeEnabled();
});


it("réessaie le contenu initial après rechargement même quand les pages, le plan, la consigne et le paiement ont changé", async () => {
  const props = { projectId: plan, all: false, title: "Relancer ce plan", onClose: vi.fn(), onDone: vi.fn() };
  launch.mockRejectedValueOnce(new Error("réponse perdue"));
  const first = render(<PlanReadingDialog {...props} rows={[row]} sheet={sheet} />);
  fireEvent.click(screen.getByRole("button", { name: "Confirmer la lecture" }));
  await screen.findByText(/Le reçu de la lecture est indisponible/);
  const original = launch.mock.calls[0][0];
  first.unmount();
  payer.personal = true;
  const other = { ...row, id: item, attempts: [], pages: [3] };
  render(<PlanReadingDialog {...props} rows={[other]} sheet={{ ...sheet, predecessor: plan }} />);
  fireEvent.change(screen.getByLabelText(/Consigne du chiffreur/), { target: { value: "Autre consigne" } });
  expect(screen.getByText(/Les choix affichés diffèrent/)).toBeVisible();
  receipt.mockResolvedValue({ ok: true, data: null });
  fireEvent.click(screen.getByRole("button", { name: "Retrouver le reçu" }));
  await screen.findByText(/Aucun reçu/);
  expect(launch).toHaveBeenCalledTimes(1);
  launch.mockResolvedValueOnce({ ok: true, data: { outcome: "replayed" } });
  fireEvent.click(screen.getByRole("button", { name: "Réessayer la demande initiale" }));
  await waitFor(() => expect(props.onDone).toHaveBeenCalledOnce());
  expect(launch.mock.calls[1][0]).toEqual(original);
});

it("ne commande que le complément après rattachement et confirmation explicite, et bloque si la version change", async () => {
  const reserve = vi.fn().mockRejectedValueOnce(new Error("copie modifiée")).mockResolvedValueOnce(undefined);
  const added = { ...row, attempts: [], pending: null };
  launch.mockResolvedValue({ ok: true, data: { outcome: "admitted" } });
  render(<PlanReadingDialog projectId={plan} rows={[added]} sheet={sheet} all={false}
    title="Lire le complément" onClose={vi.fn()} onDone={vi.fn()} beforeLaunch={reserve} />);
  expect(launch).not.toHaveBeenCalled();
  const confirm = screen.getByRole("button", { name: "Confirmer la lecture" });
  fireEvent.click(confirm);
  await screen.findByText(/Rattachement non confirmé/);
  expect(launch).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
  expect(launch.mock.calls[0][0]).toMatchObject({ planFileIds: [plan], expectedPlanRequests: { [plan]: null },
    paymentChoice: { source: "chatgpt_plan" } });
  expect(reserve).toHaveBeenLastCalledWith(launch.mock.calls[0][0].intentKey, plan, sheet.revision);
});

it("demande confirmation avant de reprendre au contrôle et verrouille les pages de la mesure", async () => {
  const recovery = { mode: "automatic" as const, jobId: item, calls: 1, total: 2 };
  const failed: PlanSheetRow = { ...row, attempts: [{ ...row.attempts[0], id: item, state: "failed",
    recovery, pages: [2], choices: null }] };
  launch.mockResolvedValue({ ok: true, data: { outcome: "admitted" } });
  render(<PlanReadingDialog projectId={plan} rows={[failed]} sheet={{ ...sheet, rows: [failed], listRevisionId: null, items: [] }}
    all={false} title="Relancer ce plan" onClose={vi.fn()} onDone={vi.fn()} />);
  expect(screen.getByLabelText(/Feuille A/)).toHaveValue("2");
  expect(screen.getByLabelText(/Feuille A/)).toBeDisabled();
  expect(launch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirmer la reprise" }));
  await waitFor(() => expect(launch).toHaveBeenCalledWith(expect.objectContaining({
    planFileIds: [plan], choices: expect.objectContaining({ resumeFrom: recovery, pages: { [plan]: [2] } }),
  })));
});
