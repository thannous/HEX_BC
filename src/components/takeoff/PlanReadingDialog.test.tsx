import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PlanReadingDialog } from "./PlanReadingDialog";
import type { PlanAttempt, PlanSheet, PlanSheetRow } from "@/lib/takeoff/plan-sheet";

const { launch, receipt } = vi.hoisted(() => ({
  launch: vi.fn(),
  receipt: vi.fn(),
}));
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
    choice: { source: "chatgpt_plan" },
    value: { source: "chatgpt_plan" },
  }),
}));
vi.mock("./TakeoffPaymentFields", () => ({ TakeoffPaymentFields: () => null }));
afterEach(() => {
  cleanup();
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
  attempts: [{ choices, state: "succeeded" } as unknown as PlanAttempt],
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
  canPrepare: true,
  marker: null,
};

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
