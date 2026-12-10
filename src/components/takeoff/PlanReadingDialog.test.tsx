import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PlanReadingDialog } from "./PlanReadingDialog";
import type { PlanAttempt, PlanSheet, PlanSheetRow } from "@/lib/takeoff/plan-sheet";

const launch = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ relaunchTakeoffAction: launch }));
vi.mock("@/lib/auth/user-context", () => ({
  useOptionalUserContext: () => ({ tenantId: "entreprise", profile: { id: "membre" } }),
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
  vi.clearAllMocks();
});

it("annonce le coût de la relecture des deux plans et scelle les pages de chacun à la confirmation", async () => {
  launch.mockResolvedValue({ ok: true, data: { outcome: "admitted" } });
  const second = { ...row, id: "33333333-3333-4333-8333-333333333333", name: "Feuille B", pages: [2] };
  render(<PlanReadingDialog projectId={plan} rows={[row, second]} sheet={sheet} all
    title="Tout relire" onClose={vi.fn()} onDone={vi.fn()} />);
  expect(screen.getByText(/Les 2 plans du dossier seront relus/)).toBeVisible();
  expect(screen.getByText(/Coût facturé par clé API : 0 €/)).toBeVisible();
  expect(screen.getByLabelText(/Consigne du chiffreur/)).toHaveValue("");
  fireEvent.change(screen.getByLabelText(/Feuille A/), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText(/Consigne du chiffreur/), { target: { value: "Relever les dalles." } });
  expect(launch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirmer la lecture" }));
  await waitFor(() => expect(launch).toHaveBeenCalledWith(expect.objectContaining({
    planFileIds: [plan, second.id],
    choices: expect.objectContaining({ instruction: "Relever les dalles.", pages: { [plan]: [1], [second.id]: [2] } }),
  })));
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
  const instruction = screen.getByRole("textbox", { name: /Consigne du chiffreur/ });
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
  fireEvent.change(instruction, { target: { value: " Vérifier les percements " } });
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
