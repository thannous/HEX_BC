import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PlanSheet } from "@/lib/takeoff/plan-sheet";
import { TakeoffPlanSheet } from "./TakeoffPlanSheet";

const readLine = vi.hoisted(() => vi.fn());
vi.mock("@/lib/takeoff/item-table-client", () => ({ fetchItemLine: readLine }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}), useSearchParams: () => new URLSearchParams() }));
vi.mock("./useTakeoffActivityFeed", () => ({
  useTakeoffActivityFeed: () => ({}), useFollowTakeoffActivity: () => {}, viewerOfKey: () => ({}),
}));
vi.mock("./item-table/EntryDialog", () => ({
  EntryDialog: ({ values, fixedPlan }: { values: { quantity: number }[]; fixedPlan: string }) =>
    <p>Quantité à confirmer sur {fixedPlan} · {values[0].quantity}</p>,
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function openProposal(pages: number[]) {
  const sheet: PlanSheet = {
    planSetId: null, revision: 1, objective: "count", predecessor: null, items: [],
    listRevisionId: null, marker: null, tokenCeiling: 10000, handOffered: false, canPrepare: false,
    rows: [{ id: "copie", key: "plan-a", name: "Feuille fictive", pages: [], pageCount: 2,
      confirmed: true, attempts: [], pending: 1, hand: null,
      proposals: [{ jobId: "job", id: "réponse", itemId: "poste", label: "Robinet", quantity: 3, unit: "u", pages }],
    }],
  };
  render(<TakeoffPlanSheet sheet={sheet} projectId="affaire" viewerKey="membre" canLaunch={false} />);
  fireEvent.click(screen.getByText("Propositions (1)"));
  fireEvent.click(screen.getByRole("button", { name: "Retenir cette proposition" }));
}

it("demande le total des deux pages avant de retenir la proposition d’une seule page", async () => {
  readLine.mockResolvedValue({ canReview: true, line: { readings: [
    { planKey: "plan-a", entry: { quantity: 7, unit: "u" } },
  ] } });
  openProposal([2]);
  expect(await screen.findByText(/Dernière saisie sur ce plan · 7 u/)).toBeVisible();
  const confirm = screen.getByRole("button", { name: "Vérifier le total" });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Total de ce poste sur le plan, toutes pages comprises"), { target: { value: "9" } });
  fireEvent.click(confirm);
  expect(screen.getByText("Quantité à confirmer sur plan-a · 9")).toBeVisible();
});

it("soumet une proposition portant sur le plan entier à la confirmation individuelle", async () => {
  readLine.mockResolvedValue({ canReview: true, line: { readings: [] } });
  openProposal([1, 2]);
  expect(await screen.findByText("Quantité à confirmer sur plan-a · 3")).toBeVisible();
  expect(readLine).toHaveBeenCalledWith("affaire", "poste", true);
});

it("respecte les droits de saisie au moment de retenir la proposition", async () => {
  readLine.mockResolvedValue({ canReview: false });
  openProposal([1, 2]);
  expect(await screen.findByText("Vous n’avez pas accès à la saisie de ce poste.")).toBeVisible();
  expect(screen.queryByText(/Quantité à confirmer/)).toBeNull();
});

it("la mesure manuelle d’un plan analysé suit l’autorisation de l’entreprise", () => {
  const job = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const sheet: PlanSheet = {
    planSetId: null, revision: 1, objective: "count", predecessor: job, items: [],
    listRevisionId: null, marker: null, tokenCeiling: 10000, handOffered: true, canPrepare: false,
    rows: [{ id: "copie", key: "plan-a", name: "Feuille fictive", pages: [], pageCount: 2,
      confirmed: true, pending: 0, proposals: [], hand: {state:"analysed",job_id:job,plan_file_id:"copie",plan_key:"plan-a",
        name:"Feuille fictive",page_count:2,pages:null,reason:null},
      attempts: [{id:job, createdAt:"2026-10-12", endedAt:null, state:"succeeded", versionId:null, requestId:null,
        listRevisionId:null,reason:null,revision:1,objective:"count",sendAction:null,itemLabels:[],choices:null,pages:[]}]
    }],
  };
  const display = (data: PlanSheet) => <TakeoffPlanSheet sheet={data} projectId="affaire" viewerKey="membre" canLaunch={false} />;
  const view = render(display(sheet));
  expect(screen.getByRole("link", { name: "Mesurer ce plan à la main" })).toHaveAttribute("href",expect.stringContaining(job));
  view.rerender(display({...sheet, handOffered:false}));
  expect(screen.queryByText("Mesurer ce plan à la main")).toBeNull();
  expect(screen.getByRole("link", { name:"Ouvrir le plan" })).toBeVisible();
});
