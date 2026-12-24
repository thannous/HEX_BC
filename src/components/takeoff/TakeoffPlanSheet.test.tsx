import userEvent from "@testing-library/user-event";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PlanSheet } from "@/lib/takeoff/plan-sheet";
import { rememberPlanReviewProgress } from "@/lib/takeoff/plan-review-navigation";
import { rememberReviewedPlan } from "./last-reviewed-plan";
import { TakeoffPlanSheet } from "./TakeoffPlanSheet";

import { TakeoffZoneShown } from "./takeoff-zone-shown";

const { readLine, adopt, refresh, resume, finds } = vi.hoisted(() => ({ finds: vi.fn(), readLine: vi.fn(), adopt: vi.fn(), refresh: vi.fn(), resume: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ adoptPlanProposalAction: adopt, assumeTakeoffLaunchRequestAction: resume }));
vi.mock("./useTakeoffPaymentSettings", () => ({ useTakeoffPaymentSettings: () => ({
  ready: true, choice: { source: "personal_api_key" }, value: { source: "personal_api_key" },
  checkProfilePlan: async () => true,
}) }));
vi.mock("./TakeoffPaymentFields", () => ({ TakeoffPaymentFields: () => null }));
vi.mock("@/lib/takeoff/item-table-client", () => ({ fetchItemLine: readLine, fetchUnlistedFinds: finds }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), useSearchParams: () => new URLSearchParams(window.location.search) }));
vi.mock("./useTakeoffActivityFeed", () => ({
  useTakeoffActivityFeed: () => ({}), useFollowTakeoffActivity: () => {}, viewerOfKey: () => ({}),
}));
afterEach(() => { cleanup(); finds.mockReset(); vi.clearAllMocks(); localStorage.clear(); window.history.replaceState(null, "", "/"); });

function openProposal(pages: number[]) {
  const sheet: PlanSheet = {
    planSetId: null, revision: 1, objective: "count", predecessor: null, items: [],
    listRevisionId: null, marker: null, tokenCeiling: 10000, handOffered: false, objectsOffered: false, canPrepare: false,
    rows: [{ id: "copie", key: "plan-a", name: "Feuille fictive", pages: [], pageCount: 2,
      confirmed: true, attempts: [], pending: 1, hand: null,
      proposals: [{ jobId: "job", id: "réponse", itemId: "poste", label: "Robinet", quantity: 3, unit: "u", pages }],
    }],
  };
  render(<TakeoffPlanSheet sheet={sheet} projectId="affaire" viewerKey="membre" canLaunch={false} />);
  fireEvent.click(screen.getByText("Propositions (1)"));
  fireEvent.click(screen.getByRole("button", { name: "Retenir cette proposition" }));
}

const measured = {
  canReview: true, line: { readings: [
    { planKey: "plan-a", answer: { answerId: "ancienne", outcome: "measured", quantity: { quantity: 7, unit: "u" },
      searchedPages: [1, 2], observations: [] } },
  ], targets: { answers: [{ answerId: "ancienne", entryRevision: 0, decisionRevision: 2, marksRevision: 1 }] } },
};

it("confirme le total de toutes les pages quand la proposition porte sur une seule", async () => {
  readLine.mockResolvedValue(measured);
  adopt.mockResolvedValue({ ok: true, data: "applied" });
  openProposal([2]);
  expect(await screen.findByText("Quantité actuelle · 7 u · Pages 1, 2")).toBeVisible();
  expect(screen.getByText("Quantité proposée · 3 u · Pages 2")).toBeVisible();
  const confirm = screen.getByRole("button", { name: "Confirmer le total" });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Total de ce poste sur le plan/), { target: { value: "9" } });
  fireEvent.click(confirm);
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(adopt).toHaveBeenCalledWith({ projectId: "affaire", proposalId: "réponse", retainedId: "ancienne",
    planTotal: 9, entryRevision: 0, decisionRevision: 2, marksRevision: 1 });
});

it("préremplit le total du plan entier et demande de recharger un poste qui a changé", async () => {
  readLine.mockResolvedValue(measured);
  adopt.mockResolvedValue({ ok: true, data: "stale" });
  openProposal([1, 2]);
  expect(await screen.findByLabelText(/Total de ce poste sur le plan/)).toHaveValue("3");
  fireEvent.click(screen.getByRole("button", { name: "Confirmer le total" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Le poste a changé");
  expect(screen.queryByRole("button", { name: "Confirmer le total" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Recharger le poste" }));
  expect(refresh).toHaveBeenCalledOnce();
});

it("respecte les droits de saisie au moment de retenir la proposition", async () => {
  readLine.mockResolvedValue({ canReview: false });
  openProposal([1, 2]);
  expect(await screen.findByText("Vous n’avez pas accès à la saisie de ce poste.")).toBeVisible();
  expect(screen.queryByText(/Quantité à confirmer/)).toBeNull();
});

it("la mesure manuelle d’un plan analysé suit l’autorisation de l’entreprise", async () => {
  const job = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const sheet: PlanSheet = {
    planSetId: null, revision: 1, objective: "count", predecessor: job, items: [],
    listRevisionId: null, marker: null, tokenCeiling: 10000, handOffered: true, objectsOffered: false, canPrepare: false,
    rows: [{ id: "copie", key: "plan-a", name: "Feuille fictive", pages: [], pageCount: 2,
      confirmed: true, pending: 0, proposals: [], hand: {state:"analysed",job_id:job,plan_file_id:"copie",plan_key:"plan-a",
        name:"Feuille fictive",page_count:2,pages:null,reason:null},
      attempts: [{id:job, createdAt:"2026-10-12", endedAt:null, state:"succeeded", versionId:null, requestId:null,
        listRevisionId:null,reason:null,revision:1,objective:"count",sendAction:null,itemLabels:[],choices:null,pages:[]}]
    }],
  };
  const display = (data: PlanSheet) => <TakeoffPlanSheet sheet={data} projectId="affaire" viewerKey="membre" canLaunch={false} />;
  const view = render(display(sheet));
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Actions du plan Feuille fictive" }));
  expect(await screen.findByRole("menuitem", { name: "Mesurer ce plan à la main" })).toHaveAttribute("href", expect.stringContaining(job));
  view.rerender(display({...sheet, handOffered:false}));
  expect(screen.getByRole("menuitem", { name: "Historique (1)" })).toBeVisible();
  expect(screen.queryByText("Mesurer ce plan à la main")).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Relancer ce plan" })).toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("link", { name:"Ouvrir le plan" })).toBeVisible();
});

const fresh: PlanSheet = {
  planSetId: "jeu", revision: 1, objective: null, predecessor: null, items: [],
  listRevisionId: null, marker: null, tokenCeiling: 10000, handOffered: false, objectsOffered: false, canPrepare: true,
  rows: [{ id: "copie", key: "plan-a", name: "Feuille fictive", pages: [], pageCount: 2,
    confirmed: false, attempts: [], pending: null, hand: null, proposals: [] }],
};

it("range la mesure à la main dans le menu d’un plan en échec, à côté de sa seule relance", async () => {
  const sheet: PlanSheet = { ...fresh, handOffered: true, rows: [{ ...fresh.rows[0], confirmed: true,
    hand: { state: "open", job_id: null, plan_file_id: "copie", plan_key: "plan-a", name: "Feuille fictive", page_count: 2, pages: null, reason: null },
    attempts: [{ id: "lecture", createdAt: "2026-10-12", endedAt: null, state: "failed", versionId: null, requestId: null,
      listRevisionId: null, reason: "Lecture interrompue", revision: 1, objective: "count", sendAction: null, itemLabels: [], choices: null, pages: [] }] }] };
  render(<TakeoffPlanSheet sheet={sheet} projectId="affaire" viewerKey="membre" canLaunch />);
  expect(screen.getByRole("button", { name: "Relancer ce plan" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Mesurer ce plan à la main" })).toBeNull();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Actions du plan Feuille fictive" }));
  await user.click(await screen.findByRole("menuitem", { name: "Mesurer ce plan à la main" }));
  expect(await screen.findByRole("alertdialog", { name: "Mesurer ce plan à la main ?" })).toBeVisible();
});

it("propose de préparer la première lecture et explique les actions en lecture seule", () => {
  const view = render(<TakeoffPlanSheet sheet={fresh} projectId="affaire" viewerKey="membre" canLaunch />);
  expect(screen.getByRole("link", { name: "Préparer le métré" })).toHaveAttribute("href", "/dashboard/affaires/affaire?view=takeoff&metreOptions=1#metre");
  expect(screen.queryByRole("button", { name: "Analyser ce plan" })).toBeNull();
  view.rerender(<TakeoffPlanSheet sheet={{ ...fresh, rows: [{ ...fresh.rows[0], confirmed: true }] }} projectId="affaire" viewerKey="membre" canLaunch />);
  expect(screen.getByRole("button", { name: "Analyser ce plan" })).toBeVisible();
  view.rerender(<TakeoffPlanSheet sheet={{ ...fresh, canPrepare: false }} projectId="affaire" viewerKey="membre" canLaunch={false} />);
  expect(screen.getByText("La lecture est réservée aux membres habilités.")).toBeVisible();
});

it("explique une seule fois la lecture indisponible pour les plans affichés", () => {
  const rows = [fresh.rows[0], { ...fresh.rows[0], id: "copie-b", name: "Annexe", location: "Annexe" }];
  const reader = <TakeoffPlanSheet sheet={{ ...fresh, rows, canPrepare: false }} projectId="projet" viewerKey="tenant:member" canLaunch={false} />;
  const view = render(reader);
  const hint = "La lecture est réservée aux membres habilités.";
  expect(screen.getByText(hint)).toBeVisible();
  expect(screen.getByRole("table", { name: "Plans du métré" })).toHaveAccessibleDescription(hint);
  expect(screen.getByRole("rowheader", { name: "Annexe" })).toBeVisible();
  // A member who can prepare has the action itself.
  view.rerender(plans(rows));
  expect(screen.queryByText(hint)).toBeNull();
  expect(screen.getByRole("link", { name: "Préparer le métré" })).toBeVisible();
  view.rerender(plans(rows.map((row) => ({ ...row, confirmed: true }))));
  expect(screen.queryByText(hint)).toBeNull();
  expect(screen.getAllByRole("button", { name: "Analyser ce plan" })).toHaveLength(2);
});

it("reprend la demande du payeur avec sa clé et laisse la commande à la zone lorsqu’elle est affichée", async () => {
  const held = { requestId: "demande", action: { kind: "resume" as const, label: "Reprendre avec mon forfait", mandateRevision: 7 },
    reason: { code: "CHATGPT_NOT_CONNECTED", message: "Forfait ChatGPT non connecté." } };
  const page = <TakeoffPlanSheet sheet={{ ...fresh, held }} projectId="affaire" viewerKey="membre" canLaunch />;
  const view = render(page);
  expect(screen.getByRole("group", { name: "Métré en attente" })).toBeVisible();
  expect(screen.queryByText("La lecture attend la préparation du métré.")).toBeNull();
  expect(screen.queryByRole("link", { name: "Préparer le métré" })).toBeNull();
  expect(screen.queryByRole("link", { name: /Connecter mon forfait/ })).toBeNull();
  resume.mockResolvedValue({ ok: true, data: null });
  fireEvent.click(screen.getByRole("button", { name: "Reprendre avec ma clé API" }));
  await waitFor(() => expect(resume).toHaveBeenCalledWith({ projectId: "affaire", requestId: "demande", seenRevision: 7,
    action: "resume", paymentChoice: { source: "personal_api_key" } }));
  view.rerender(<TakeoffZoneShown.Provider value>{page}</TakeoffZoneShown.Provider>);
  expect(screen.queryByRole("button", { name: "Reprendre avec ma clé API" })).toBeNull();
});

it("garde les raccourcis nommés et distingue zéro poste d’un décompte inconnu", async () => {
  const name = "Atelier — niveau supérieur.pdf";
  const row: PlanSheet["rows"][number] = {
    ...fresh.rows[0], name, confirmed: true, pending: 0,
    attempts: [{
      id: "lecture", createdAt: "2026-10-12", endedAt: null, state: "succeeded", versionId: null,
      requestId: null, listRevisionId: null, reason: null, revision: 1, objective: "count",
      sendAction: "send", itemLabels: [], choices: null, pages: [],
    }],
  };
  const display = (pending: number | null) => (
    <TakeoffPlanSheet sheet={{ ...fresh, rows: [{ ...row, pending }] }} projectId="affaire" viewerKey="membre" canLaunch />
  );
  const view = render(display(0));
  expect(screen.getByRole("cell", { name: "0" })).toBeVisible();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: `Actions du plan ${name}` }));
  for (const action of ["Bâtiment et niveau", "Envoyer ce plan au devis", "Relancer ce plan", "Historique (1)"]) {
    expect(await screen.findByRole("menuitem", { name: action })).toBeVisible();
  }
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "À vérifier" })).toBeVisible();
  view.rerender(display(7));
  expect(screen.getByRole("button", { name: "À vérifier 1" })).toBeVisible();
  expect(screen.getByRole("cell", { name: "7" })).toBeVisible();
  view.rerender(display(null));
  expect(screen.getByRole("button", { name: "À vérifier" })).toBeVisible();
  expect(screen.getByRole("cell", { name: "Indéterminé" })).toBeVisible();
});

const jobId = "11111111-1111-4111-8111-111111111111";
const itemId = "22222222-2222-4222-8222-222222222222";
const fileId = "33333333-3333-4333-8333-333333333333";

function reviewed(name: string, pending: number | null, id = jobId, anchor?: string): PlanSheet["rows"][number] {
  return {
    ...fresh.rows[0], id: name, name, pending, confirmed: true,
    attempts: [{
      id, anchor: anchor ? { id: anchor, name } : null,
      createdAt: "2026-10-12", endedAt: null, state: "succeeded", versionId: null,
      requestId: null, listRevisionId: null, reason: null, revision: 1, objective: "count",
      sendAction: null, itemLabels: [], choices: null, pages: [],
    }],
  };
}

function plans(rows: PlanSheet["rows"], viewerKey = "tenant:member", projectId = "projet") {
  return <TakeoffPlanSheet sheet={{ ...fresh, rows }} projectId={projectId} viewerKey={viewerKey} canLaunch />;
}

it("filtre en conservant l’ordre, la vue et le périmètre de Tout relire, puis permet de sortir d’un filtre vide", () => {
  window.history.replaceState(null, "", "/affaire?view=takeoff&postes=liste#metre");
  const rows = [reviewed("RDC", 3), reviewed("Annexe", null), reviewed("Hall", 0), fresh.rows[0], reviewed("Étage", 1)];
  const view = render(plans(rows));
  fireEvent.click(screen.getByRole("button", { name: "À vérifier 2" }));
  expect(location.search).toContain("plansAVerifier=1");
  view.rerender(plans(rows));
  expect(screen.getAllByRole("rowheader").map((row) => row.querySelector("span")?.textContent)).toEqual(["RDC", "Étage"]);
  expect(screen.getByRole("button", { name: "Tout relire (5)" })).toBeVisible();
  expect(screen.getAllByRole("link", { name: "Ouvrir le plan" })[0]).toHaveAttribute("href", expect.stringContaining("plansAVerifier%3D1"));
  view.rerender(plans([reviewed("Hall", 0)]));
  expect(screen.getByRole("status")).toHaveTextContent("Aucun plan avec des postes à vérifier");
  fireEvent.click(screen.getByRole("button", { name: "Voir tous les plans" }));
  expect(location.pathname + location.search + location.hash).toBe("/affaire?view=takeoff&postes=liste#metre");
});

it("retrouve le poste du dernier plan même terminé sans le réintroduire dans la liste filtrée", () => {
  window.history.replaceState(null, "", "?plansAVerifier=1");
  rememberPlanReviewProgress("tenant:member", "projet", `job:${jobId}`, { jobId, itemId });
  rememberReviewedPlan("tenant:member", "projet", jobId);
  const rows = [reviewed("Plan A", 0), reviewed("Plan B", 5, fileId)];
  const view = render(plans(rows));
  expect(screen.getByRole("link", { name: "Reprendre Plan A" })).toHaveAttribute("href", expect.stringContaining(`posteRepris=${itemId}`));
  expect(screen.getByRole("rowheader")).toHaveTextContent("Plan B");
  for (const other of [plans(rows, "tenant:other"), plans(rows, "tenant:member", "autre"), plans(rows.slice(1))]) {
    view.rerender(other);
    expect(screen.queryByRole("link", { name: /Reprendre/ })).toBeNull();
  }
});

it("identifie le bon PDF d’une lecture groupée et écarte les liens obsolètes", () => {
  rememberReviewedPlan("tenant:member", "projet", jobId, fileId);
  const view = render(plans([reviewed("Est", 1, jobId, itemId), reviewed("Ouest", 0, jobId, fileId)]));
  const link = screen.getByRole("link", { name: "Reprendre Ouest" });
  expect(link).toHaveAttribute("href", expect.stringContaining(`planLu=${fileId}`));
  expect(link.getAttribute("href")).not.toContain("posteRepris");
  view.rerender(plans([reviewed("Ouest", 1, itemId, fileId)]));
  expect(screen.queryByRole("link", { name: /Reprendre/ })).toBeNull();
});

it("actualise la reprise entre onglets sans accepter une cible arbitraire", () => {
  rememberReviewedPlan("tenant:member", "projet", jobId);
  render(plans([reviewed("Est", 2), reviewed("Ouest", 4, fileId)]));
  expect(screen.getByRole("link", { name: "Reprendre Est" })).toBeVisible();
  const key = localStorage.key(0)!;
  localStorage.setItem(key, `${fileId}/`);
  fireEvent(window, new Event("storage"));
  expect(screen.getByRole("link", { name: "Reprendre Ouest" })).toBeVisible();
  localStorage.setItem(key, "https://example.org/");
  fireEvent(window, new Event("storage"));
  expect(screen.queryByRole("link", { name: /Reprendre/ })).toBeNull();
});

it("propose la mesure manuelle déjà ouverte seulement si elle reste proposée au membre", async () => {
  const manual: PlanSheet = { ...fresh, handOffered: true, rows: [{
    ...fresh.rows[0], hand: { state: "analysed", job_id: jobId, plan_file_id: "copie", plan_key: "plan-a",
      name: "Feuille fictive", page_count: 2, pages: null, reason: null },
  }] };
  rememberReviewedPlan("tenant:member", "projet", jobId);
  const view = render(<TakeoffPlanSheet sheet={manual} projectId="projet" viewerKey="tenant:member" canLaunch />);
  const href = screen.getByRole("link", { name: "Reprendre Feuille fictive" }).getAttribute("href");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Actions du plan Feuille fictive" }));
  expect(await screen.findByRole("menuitem", { name: "Mesurer ce plan à la main" })).toHaveAttribute("href", href);
  await user.keyboard("{Escape}");
  view.rerender(plans(manual.rows));
  expect(screen.queryByRole("link", { name: /Reprendre/ })).toBeNull();
});

it("ouvre « Compter les objets » depuis le menu d’un plan, seulement si l’entreprise l’a", async () => {
  const user = userEvent.setup();
  const view = render(<TakeoffPlanSheet sheet={{ ...fresh, objectsOffered: true }} projectId="projet" viewerKey="tenant:member" canLaunch />);
  await user.click(screen.getByRole("button", { name: "Actions du plan Feuille fictive" }));
  expect(await screen.findByRole("menuitem", { name: "Compter les objets" })).toHaveAttribute("href", "/dashboard/affaires/projet/takeoff?objets=copie&page=1");
  await user.keyboard("{Escape}");
  view.rerender(<TakeoffPlanSheet sheet={fresh} projectId="projet" viewerKey="tenant:member" canLaunch />);
  const menu = screen.queryByRole("button", { name: "Actions du plan Feuille fictive" });
  if (menu) await user.click(menu);
  expect(screen.queryByRole("menuitem", { name: "Compter les objets" })).toBeNull();
});

it("distingue la liste actuelle des alertes par plan et suit la fin de la relance", async () => {
  const a = reviewed("Étage.pdf", 4);
  const b = reviewed("RDC.pdf", 8, fileId);
  a.attempts[0].listRevisionId = "ancienne";
  a.location = "Aile Ouest · R+1";
  a.attempts[0].revision = 0;
  b.key = "plan-b";
  const notice = { planKey: a.key, total: 23, missing: 22, outside: 8, truncated: false };
  finds.mockResolvedValueOnce({ notices: [notice, notice, { ...notice, planKey: b.key, missing: 11 }] })
    .mockResolvedValueOnce({ notices: [] });
  const list = (marker: string) => <TakeoffPlanSheet viewerKey="tenant:member" projectId="alertes" canLaunch
    sheet={{ ...fresh, marker, rows: [a, b], listRevisionId: "actuelle", items: [{ id: itemId, label: "Évier" }] }} />;
  const view = render(list("en-cours"));
  expect(await screen.findByText(/22\/23 postes non trouvés/)).toHaveTextContent("8 hors liste");
  expect(screen.getByText("Aile Ouest · R+1")).toBeVisible();
  expect(screen.getByText(/1 plan analysé avant le changement des réglages/)).toBeVisible();
  fireEvent.change(screen.getByRole("combobox", { name: "Trier les plans" }), { target: { value: "remaining" } });
  view.rerender(list("en-cours"));
  expect(screen.getAllByRole("rowheader")[0]).toHaveTextContent("RDC.pdf");
  fireEvent.click(screen.getByRole("button", { name: "Anomalies 1" }));
  view.rerender(list("en-cours"));
  expect(screen.getByRole("rowheader")).toHaveTextContent("Étage.pdf");
  expect(screen.getByRole("link", { name: "Ouvrir le plan" })).toHaveAttribute("href",
    expect.stringContaining("plansAnomalies%3D1%26triPlans%3Dpostes"));
  expect(finds).toHaveBeenCalledTimes(1);
  view.rerender(list("terminé"));
  expect(await screen.findByText(/Aucune anomalie signalée/)).toBeVisible();
  expect(finds).toHaveBeenCalledTimes(2);
});

it("signale un contrôle indisponible sur les lectures historiques, puis permet de réessayer", async () => {
  const a = reviewed("Toit", 1);
  a.attempts[0].listRevisionId = "ancienne";
  finds.mockRejectedValueOnce(new Error("lecture impossible")).mockResolvedValueOnce({
    notices: [{ planKey: a.key, total: 4, missing: 2, outside: 1, truncated: true }],
  });
  window.history.replaceState(null, "", "/?plansAnomalies=1&triPlans=anomalies");
  render(plans([a], "tenant:member", "anciennes"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Alertes de correspondance indisponibles");
  expect(screen.queryByText(/Aucune anomalie signalée/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
  expect(await screen.findByText(/Relevé des ouvrages hors liste incomplet/)).toBeVisible();
  expect(screen.queryByText(/Liste à contrôler/)).toBeNull();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Actions du plan Toit" }));
  await user.click(await screen.findByRole("menuitem", { name: "Historique (1)" }));
  expect(await screen.findByRole("dialog", { name: "Historique du plan" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Consulter cette lecture" })).toHaveAttribute("href",
    expect.stringContaining("plansAnomalies=1&triPlans=anomalies"));
});

it("affiche le poste de reprise et les décisions restantes sans garder un ancien libellé", () => {
  rememberPlanReviewProgress("tenant:member", "projet", `job:${jobId}`, { jobId, itemId });
  rememberReviewedPlan("tenant:member", "projet", jobId);
  const rows = [reviewed("A.pdf", 1)];
  const view = render(<TakeoffPlanSheet sheet={{ ...fresh, rows, reviewList: { revisionId: "liste", items: [{ id: itemId, label: "Évier" }] } }}
    viewerKey="tenant:member" projectId="projet" canLaunch />);
  const link = screen.getByRole("link", { name: "Reprendre A.pdf" });
  expect(link).toHaveTextContent("Évier");
  expect(link).toHaveTextContent("1 poste à vérifier");
  view.rerender(plans(rows));
  expect(link).not.toHaveTextContent("Évier");
  expect(link).toHaveTextContent("1 poste à vérifier");
});

it("trie les décisions, y compris les ex æquo, sans confondre un zéro avec une lecture absente", () => {
  const rows = [reviewed("Sans décompte", null), reviewed("SS1", 0), reviewed("RDC", 3),
    { ...reviewed("R+1", 3), uncertainCoverage: true }, reviewed("R+2", 6)];
  const view = render(plans(rows));
  const names = () => screen.getAllByRole("rowheader").map((row) => row.textContent);
  for (const [value, ordered] of [
    ["remaining", ["R+2", "RDC", "R+1", "SS1", "Sans décompte"]],
    ["alerts", ["R+1", "Sans décompte", "SS1", "RDC", "R+2"]],
    ["level", rows.map((row) => row.name)],
  ] as const) {
    fireEvent.change(screen.getByRole("combobox", { name: "Trier les plans" }), { target: { value } });
    view.rerender(plans(rows));
    expect(names()).toEqual(ordered);
  }
});

it("conserve le tri et le filtre même si les deux gestes précèdent le rendu du routeur", () => {
  const rows = [reviewed("RDC", 1), reviewed("SS1", 2)];
  const view = render(plans(rows));
  fireEvent.change(screen.getByRole("combobox", { name: "Trier les plans" }), { target: { value: "remaining" } });
  fireEvent.click(screen.getByRole("button", { name: "À vérifier 2" }));
  view.rerender(plans(rows));
  expect(screen.getByRole("combobox", { name: "Trier les plans" })).toHaveValue("remaining");
  expect(screen.getByRole("button", { name: "À vérifier 2" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getAllByRole("rowheader")[0]).toHaveTextContent("SS1");
});
