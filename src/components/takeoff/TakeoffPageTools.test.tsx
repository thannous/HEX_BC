import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { itemTableLineDetailHref } from "@/lib/takeoff/item-detail-address";
import { summarizeItemAudit } from "@/lib/takeoff/item-audit";
import { fetchItemAudit, fetchItemLine, fetchItemProofs, fetchItemTable } from "@/lib/takeoff/item-table-client";
import {
  FIXTURE_ITEM_PROJECT, fixtureAnswer, fixtureItemId, fixtureItemTable, fixturePoste, fixtureReading,
} from "@/lib/takeoff/item-table.test-fixtures";
import type { WebMcpTool } from "@/lib/webmcp/model-context";

import { AssistantDockContext } from "@/components/assistant/dock-context";

import { TakeoffToolsProvider as TakeoffPageTools } from "./TakeoffToolsProvider";
import { createTakeoffReviewController } from "./takeoff-review-controller";
import { createAtelierPlanVisits, createAtelierReviewNavigation } from "./atelier-review-navigation";
import {
  createTakeoffToolViewStore, type TakeoffToolActions, type TakeoffToolGesture, type TakeoffToolQueue, type TakeoffToolViews, useTakeoffToolView,
} from "./takeoff-tool-view";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/lib/takeoff/item-table-client", () => ({ fetchItemAudit: vi.fn(), fetchItemProofs: vi.fn(), fetchItemLine: vi.fn(), fetchItemTable: vi.fn() }));

const base = `/dashboard/affaires/${FIXTURE_ITEM_PROJECT}/takeoff`;
const FIXTURE_TENANT = "00000000-0000-4000-8000-0000000000a1";
const filterTool = "filtrer_ecarts_metre";
const detailTool = "ouvrir_preuve_ecart";
const nextTool = "poste_suivant";
const prepareTool = "preparer_decision_poste";
const dpgfTool = "proposer_quantite_dpgf";
const contextTool = "lire_contexte_metre";
const auditTool = "auditer_metre";
const ALL_TOOLS = [contextTool, auditTool, filterTool, "lister_preuves_poste", detailTool, "commander_plan_metre", "cadrer_zone_plan", "comparer_cote_plan", nextTool, prepareTool, dpgfTool, "lister_gabarits", "lire_gabarit", "ouvrir_apercu_gabarit"];
const fixture = fixtureItemTable({
  items: [
    fixturePoste(1, "Lavabo", { origin: "dpgf", referenceQuantity: 1, dpgfReference: "3.1.2" }),
    fixturePoste(2, "Dalle", { sectionPath: ["Gros œuvre"] }),
  ],
  readings: [fixtureReading(1, "plan-rdc", fixtureAnswer("measured", 3))],
});
const lavabo = fixture.page.lines[0];
const expected = { poste: fixtureItemId(1), libelle: "Lavabo", unite: "u", dpgf: 1, mesure: 3, retenu: null, ecart: 2, ecartPct: 200 };

function fakeModelContext() {
  const tools = new Map<string, WebMcpTool>();
  const context = {
    tools,
    registerTool: vi.fn(async (tool: WebMcpTool, { signal }: { signal: AbortSignal }) => {
      tools.set(tool.name, tool);
      signal.addEventListener("abort", () => tools.delete(tool.name), { once: true });
    }),
    executeTool: (name: string, input: unknown, signal = new AbortController().signal) => tools.get(name)!.execute(input, { signal }),
  };
  Object.defineProperty(document, "modelContext", { configurable: true, value: context });
  return context;
}

function Screen({ table, detail, plan, atelierScope, atelier, atelierSdk }: Partial<TakeoffToolViews>) {
  useTakeoffToolView("table", table ?? null);
  useTakeoffToolView("detail", detail ?? null);
  useTakeoffToolView("plan", plan ?? null);
  useTakeoffToolView("atelierScope", atelierScope ?? null);
  useTakeoffToolView("atelier", atelier ?? null);
  useTakeoffToolView("atelierSdk", atelierSdk ?? null);
  return null;
}

const page = (children?: ReactNode, enabled = true) => (
  <TakeoffPageTools enabled={enabled} projectId={FIXTURE_ITEM_PROJECT} tenantId={FIXTURE_TENANT} userId="fixture-member">{children}</TakeoffPageTools>
);
const overview = () => ({ ...fixture, hasDpgfReference: true });
const query = () => new URLSearchParams(window.location.search).toString();
const item = { ...fixture, line: lavabo };
const filtered = () => ({ total: 1, lines: [{ line: lavabo }] });
/** What a detail publishes besides its line: its place in the list, the member's right and its actions. */
const detailFacts = () => ({ queue: null as TakeoffToolQueue | null, canDecide: false, confirming: false, offered: [] as readonly TakeoffToolGesture[],
  actions: { move: vi.fn<TakeoffToolActions["move"]>(), prepare: vi.fn<TakeoffToolActions["prepare"]>(() => false),
    evidence: vi.fn<TakeoffToolActions["evidence"]>() } });

beforeEach(() => {
  window.history.replaceState(null, "", base);
  router.push.mockImplementation((url: string) => window.history.pushState(null, "", url));
  router.replace.mockImplementation((url: string) => window.history.replaceState(null, "", url));
  vi.mocked(fetchItemTable).mockResolvedValue(overview());
  vi.mocked(fetchItemLine).mockResolvedValue(item);
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "modelContext");
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

async function mountTools() {
  const context = fakeModelContext();
  const view = render(page());
  await waitFor(() => expect([...context.tools.keys()]).toEqual(ALL_TOOLS));
  return { ...context, ...view };
}

describe("Outils WebMCP du métré", () => {
  it("retrouve le maximum hors filtre même quand le libellé est tronqué et périme sa référence", async () => {
    window.history.replaceState(null, "", `${base}?posteSection=Autre`);
    const { executeTool, rerender, tools } = await mountTools();
    const revisionId = fixture.list!.revisionId;
    const table = { query: query(), revisionId, page: { lines: [], total: 0 } };
    rerender(page(<Screen table={table} />));
    const line = { ...lavabo, label: "Équipement ".repeat(18) + "en sous-sol" };
    const bilan = summarizeItemAudit([line], true);
    vi.mocked(fetchItemAudit).mockResolvedValue({ projectId: FIXTURE_ITEM_PROJECT, revisionId, section: null, bilan });
    const report = await executeTool(auditTool, {});
    expect(z.fromJSONSchema(tools.get(auditTool)!.outputSchema!).safeParse(report).success).toBe(true);
    expect(report).toMatchObject({ plusGrandEcartEnAttente: { ...expected, partiel: false, libelle: expect.stringContaining("…") } });
    vi.mocked(fetchItemProofs).mockResolvedValue({ status: "found", projectId: FIXTURE_ITEM_PROJECT, revisionId, line,
      proofPlanNames: {}, proofPlanRevisions: {} });
    const read = () => executeTool("lister_preuves_poste", { poste: line.itemId, avecLecture: true });
    expect(await read()).toMatchObject({ mesure: 3, preuves: [{ lecture: "symboles relevés" }] });
    expect(fetchItemProofs).toHaveBeenCalledWith(FIXTURE_ITEM_PROJECT, { itemId: line.itemId }, expect.any(AbortSignal));
    expect(fetchItemTable).not.toHaveBeenCalled();
    expect(query()).toBe("posteSection=Autre");
    rerender(page(<Screen table={{ ...table, revisionId: "autre" }} />));
    expect(await read()).toHaveProperty("erreur");
    expect(fetchItemProofs).toHaveBeenCalledTimes(1);
  });

  it("refuse de justifier un ancien maximum après une correction ou une décision sur la même liste", async () => {
    const { executeTool, rerender } = await mountTools();
    const revisionId = fixture.list!.revisionId;
    rerender(page(<Screen table={{ query: query(), revisionId, page: filtered() }} />));
    vi.mocked(fetchItemAudit).mockResolvedValue({ projectId: FIXTURE_ITEM_PROJECT, revisionId, section: null,
      bilan: summarizeItemAudit([lavabo], true) });
    const read = (debut = 0) => executeTool("lister_preuves_poste", { poste: lavabo.itemId, debut });
    const found = { status: "found" as const, projectId: FIXTURE_ITEM_PROJECT, revisionId, line: lavabo,
      proofPlanNames: {}, proofPlanRevisions: {} };
    await executeTool(auditTool, {});
    vi.mocked(fetchItemProofs).mockResolvedValueOnce(found);
    expect(await read()).toHaveProperty("preuves");
    for (const change of [{ observed: { quantity: 6, unit: "u", partial: false } }, { decision: "accepted" as const }]) {
      await executeTool(auditTool, {});
      expect(await read(1)).toHaveProperty("erreur");
      vi.mocked(fetchItemProofs).mockResolvedValueOnce({ ...found, line: { ...lavabo, ...change } });
      expect(await read()).toMatchObject({ erreur: expect.stringContaining("auditer_metre") });
    }
  });

  it("limite les extraits aux contributions demandées et signale les coupures sans révéler de lien", async () => {
    const { executeTool, rerender, tools } = await mountTools();
    const revisionId = fixture.list!.revisionId;
    rerender(page(<Screen table={{ query: query(), revisionId, page: filtered() }} />));
    const line = structuredClone(lavabo);
    const answer = line.readings[0].answer!;
    const obs = answer.observations[0];
    answer.observations = [
      { ...obs, evidence: "Sur deux tronçons\n" + "🧱".repeat(220) },
      { ...obs, evidence: "https://exemple.fr/storage/v1/secret" },
      { ...obs, role: "alternative", evidence: "alternative confidentielle" },
      { ...obs, role: "candidate", evidence: "indice confidentiel" },
    ];
    vi.mocked(fetchItemProofs).mockResolvedValue({ status: "found", projectId: FIXTURE_ITEM_PROJECT, revisionId, line,
      proofPlanNames: {}, proofPlanRevisions: {} });
    const read = (avecLecture?: boolean) => executeTool("lister_preuves_poste", { libelle: "Lavabo", avecLecture });
    expect(JSON.stringify(await read())).not.toContain("lecture");
    const result = await read(true);
    expect(z.fromJSONSchema(tools.get("lister_preuves_poste")!.outputSchema!).safeParse(result).success).toBe(true);
    expect(result).toMatchObject({ preuves: expect.arrayContaining([expect.objectContaining({
      lecture: expect.stringMatching(/^Sur deux tronçons 🧱/), lectureTronquee: true,
    })]) });
    expect(JSON.stringify(result)).not.toMatch(/secret|confidentiel/);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(1500);
  });

  it("distingue la contribution brute, la valeur revue et une exclusion", async () => {
    const { executeTool, rerender } = await mountTools();
    const revisionId = fixture.list!.revisionId;
    rerender(page(<Screen table={{ query: query(), revisionId, page: filtered() }} />));
    const line = structuredClone(lavabo);
    const answer = line.readings[0].answer!;
    const obs = answer.observations[0];
    answer.observations = [
      { ...obs, quantity: 2, row: { ...obs.row!, quantity: 1 } },
      { ...obs, quantity: 1, row: { ...obs.row!, quantity: 1, isExcluded: true }, evidence: "extrait exclu" },
    ];
    line.gap = { quantity: -4, percent: -80, requiresReview: true, unit: "u" };
    line.reference = { quantity: 5, dpgfReference: null };
    expect(summarizeItemAudit([line], true).plusGrandEcartEnAttente).toMatchObject({
      mesure: 3, dpgf: 5, retenu: null, quantiteComparee: 1, ecart: -4, ecartPct: -80,
    });
    vi.mocked(fetchItemProofs).mockResolvedValue({ status: "found", projectId: FIXTURE_ITEM_PROJECT, revisionId, line,
      proofPlanNames: {}, proofPlanRevisions: {} });
    const result = await executeTool("lister_preuves_poste", { libelle: "Lavabo", avecLecture: true });
    expect(result).toMatchObject({ mesure: 3, preuves: [
      { quantite: 2, quantiteRevisee: 1, uniteRevisee: "u", exclue: false }, { quantite: 1, exclue: true },
    ] });
    expect(JSON.stringify(result)).not.toContain("extrait exclu");
  });

  it("justifie un poste hors filtre sans parcourir ni déplacer le tableau et périme ses preuves au changement de vue", async () => {
    window.history.replaceState(null, "", `${base}?posteSection=Autre`);
    const { executeTool, rerender } = await mountTools();
    const revisionId = fixture.list!.revisionId;
    const table = { query: query(), revisionId, page: { lines: [], total: 0 } };
    rerender(page(<Screen table={table} />));
    vi.mocked(fetchItemProofs).mockResolvedValue({ status: "found", projectId: FIXTURE_ITEM_PROJECT, revisionId, line: lavabo,
      proofPlanNames: { [lavabo.readings[0].answer!.answerId]: "Plan scellé" }, proofPlanRevisions: {} });
    const read = (input: object) => executeTool("lister_preuves_poste", input);
    for (const input of [{}, { selection: true }, { section: "Lot" }, { poste: lavabo.itemId, libelle: "Lavabo" },
      { selection: true, libelle: "Lavabo" }, { libelle: "Lavabo", debut: 1 }]) expect(await read(input)).toHaveProperty("erreur");
    expect(fetchItemProofs).not.toHaveBeenCalled();
    const result = await read({ libelle: " Lavabo " }) as { poste: string; preuves: { preuve: string }[] };
    expect(result).toMatchObject({ poste: lavabo.itemId, mesure: 3, libelle: "Lavabo", preuves: [{ plan: "Plan scellé" }] });
    expect(fetchItemProofs).toHaveBeenCalledWith(FIXTURE_ITEM_PROJECT, { label: "Lavabo" }, expect.any(AbortSignal));
    expect(fetchItemTable).not.toHaveBeenCalled();
    expect(query()).toBe("posteSection=Autre");
    const proof = result.preuves[0].preuve;
    expect(proof).toBeTruthy();
    expect(await executeTool(detailTool, { poste: fixtureItemId(2), preuve: proof })).toHaveProperty("erreur");
    rerender(page(<Screen table={{ ...table, revisionId: "nouvelle" }} />));
    expect(await executeTool(detailTool, { poste: lavabo.itemId, preuve: proof })).toHaveProperty("erreur");
    expect(await read({ libelle: "Lavabo" })).toHaveProperty("erreur");
    expect(router.push).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("associe la lecture à la fiche ouverte et refuse une réponse différée sur une autre vue", async () => {
    window.history.replaceState(null, "", `${base}?poste=${lavabo.itemId}`);
    const { executeTool, rerender } = await mountTools();
    const detail = { ...detailFacts(), query: query(), line: lavabo, planName: "RDC", decision: { shown: true as const },
      planIdentity: { itemId: lavabo.itemId, planRequest: "plan-rdc", page: 1, documentKey: "pdf" } };
    rerender(page(<Screen detail={detail} />));
    vi.mocked(fetchItemProofs).mockResolvedValue({ status: "found", projectId: FIXTURE_ITEM_PROJECT,
      revisionId: fixture.list!.revisionId, line: lavabo, proofPlanNames: {}, proofPlanRevisions: {} });
    expect(await executeTool("lister_preuves_poste", { selection: true })).toMatchObject({ mesure: 3 });
    expect(fetchItemProofs).toHaveBeenCalledWith(FIXTURE_ITEM_PROJECT, { itemId: lavabo.itemId }, expect.any(AbortSignal));
    const changed = structuredClone(lavabo);
    changed.readings[0].answer!.revision = "f".repeat(64);
    vi.mocked(fetchItemProofs).mockResolvedValueOnce({ status: "found", projectId: FIXTURE_ITEM_PROJECT,
      revisionId: fixture.list!.revisionId, line: changed, proofPlanNames: {}, proofPlanRevisions: {} });
    expect(await executeTool("lister_preuves_poste", { selection: true })).toHaveProperty("erreur");
    const extended = { ...lavabo, readings: [...lavabo.readings, { ...lavabo.readings[0], planKey: "nouveau-plan" }] };
    vi.mocked(fetchItemProofs).mockResolvedValueOnce({ status: "found", projectId: FIXTURE_ITEM_PROJECT,
      revisionId: fixture.list!.revisionId, line: extended, proofPlanNames: {}, proofPlanRevisions: {} });
    expect(await executeTool("lister_preuves_poste", { selection: true })).toHaveProperty("erreur");
    const result = executeTool("lister_preuves_poste", { selection: true });
    rerender(page(<Screen detail={{ ...detail, confirming: true }} />));
    expect(await result).toHaveProperty("erreur");
    expect(await executeTool("lister_preuves_poste", { selection: true })).toHaveProperty("erreur");
    expect(fetchItemProofs).toHaveBeenCalledTimes(4);
  });

  it("lit le contexte et l’audit d’un lot sans déplacer la vue ni exporter les identifiants", async () => {
    window.history.replaceState(null, "", `${base}?posteSection=Plomberie&posteGap=review`);
    const { tools, executeTool, rerender } = await mountTools();
    const revisionId = fixture.list!.revisionId;
    rerender(page(<Screen table={{ query: query(), selected: 2, revisionId, page: filtered() }} />));
    const context = await executeTool(contextTool, {});
    expect(context).toMatchObject({ vue: "tableau", lots: ["Plomberie"], selection: 2, filtreEcarts: true,
      totalVue: 1, premiereLigne: 1, lignesChargees: 1, feuille: null, actions: [auditTool, filterTool, "lister_preuves_poste", detailTool] });
    const bilan = summarizeItemAudit(fixture.page.lines);
    vi.mocked(fetchItemAudit).mockResolvedValue({ projectId: FIXTURE_ITEM_PROJECT, revisionId, section: "Plomberie", bilan });
    const report = await executeTool(auditTool, { section: "plomberié" });
    expect(report).toEqual({ portee: "lot", section: "Plomberie", ...bilan });
    for (const [name, result] of [[contextTool, context], [auditTool, report]] as const) {
      expect(z.fromJSONSchema(tools.get(name)!.outputSchema!).safeParse(result).success).toBe(true);
      expect(JSON.stringify(result)).not.toContain(FIXTURE_ITEM_PROJECT);
      expect(await executeTool(name, { poste: lavabo.itemId })).toHaveProperty("erreur");
    }
    expect(await executeTool(auditTool, { section: "Absent" })).toHaveProperty("erreur");
    expect(fetchItemAudit).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("refuse les vues et lectures périmées, même si les postes portent le même nom", async () => {
    const { executeTool, rerender } = await mountTools();
    const audit = { projectId: FIXTURE_ITEM_PROJECT, revisionId: fixture.list!.revisionId, section: null,
      bilan: summarizeItemAudit(fixture.page.lines) };
    rerender(page(<Screen table={{ query: query(), revisionId: "autre", page: filtered() }} />));
    vi.mocked(fetchItemAudit).mockResolvedValueOnce(audit);
    expect(await executeTool(auditTool, {})).toHaveProperty("erreur");
    vi.mocked(fetchItemAudit).mockImplementationOnce(async () => {
      window.history.replaceState(null, "", `${base}?posteSection=Plomberie`);
      return audit;
    });
    expect(await executeTool(auditTool, {})).toHaveProperty("erreur");
    expect(await executeTool(contextTool, {})).toHaveProperty("erreur");
    window.history.replaceState(null, "", "/dashboard");
    expect(await executeTool(auditTool, {})).toHaveProperty("erreur");
    expect(fetchItemAudit).toHaveBeenCalledTimes(2);
  });

  it("refuse les anciens outils de l’Atelier dès la sortie, avant la désinscription React", async () => {
    window.history.replaceState(null, "", `${base}?revue=affaire`);
    const model = fakeModelContext();
    render(<TakeoffPageTools enabled atelierMode="sdk" projectId={FIXTURE_ITEM_PROJECT} tenantId={FIXTURE_TENANT} userId="fixture-member">
      <Screen atelierScope={new AbortController().signal} />
    </TakeoffPageTools>);
    await waitFor(() => expect([...model.tools.keys()]).toEqual(ALL_TOOLS));
    window.history.replaceState(null, "", base);

    await expect(model.executeTool(filterTool, { section: "Autre affaire" })).resolves.toEqual({
      erreur: "Ouvrez le métré de cette affaire pour utiliser cet outil.",
    });
    await expect(model.executeTool(detailTool, { poste: fixtureItemId(1) })).resolves.toEqual({
      erreur: "Ouvrez le métré de cette affaire pour utiliser cet outil.",
    });
    expect(fetchItemTable).not.toHaveBeenCalled();
    expect(fetchItemLine).not.toHaveBeenCalled();
  });

  it("fait aboutir le premier appel publié lorsque le SDK du montage courant termine son chargement", async () => {
    const search = "revue=affaire&posteGap=review";
    window.history.replaceState(null, "", `${base}?${search}`);
    const model = fakeModelContext();
    const lifetime = new AbortController().signal;
    const view = createAtelierReviewNavigation({ projectId: FIXTURE_ITEM_PROJECT, query: search, lifetime: () => lifetime,
      location: () => new URL(window.location.href), data: { ...overview(), canReview: true, filter: { gap: "review" } },
      visits: createAtelierPlanVisits(), navigate: vi.fn(), canLeavePlan: () => true });
    const filter = vi.fn(async () => view.filter(true));
    const workshop = (ready: boolean) => <TakeoffPageTools enabled atelierMode="sdk" projectId={FIXTURE_ITEM_PROJECT} tenantId={FIXTURE_TENANT} userId="fixture-member">
      <Screen atelierScope={lifetime} atelier={view} atelierSdk={ready ? { navigation: view, filter, open: vi.fn() } : undefined} />
    </TakeoffPageTools>;
    const { rerender } = render(workshop(false));
    await waitFor(() => expect(model.tools.has(filterTool)).toBe(true));

    const result = model.executeTool(filterTool, {});
    rerender(workshop(true));

    await expect(result).resolves.toMatchObject({ total: 2, lignes: [{ libelle: "Lavabo" }, { libelle: "Dalle" }] });
    expect(filter).toHaveBeenCalledOnce();
    expect(fetchItemTable).not.toHaveBeenCalled();
  });

  it("annonce les résultats bornés du filtre et de la preuve, sans accepter de champs supplémentaires", async () => {
    const model = fakeModelContext();
    render(page());
    await waitFor(() => expect(model.tools.size).toBe(ALL_TOOLS.length));
    const filter = z.fromJSONSchema(model.tools.get(filterTool)!.outputSchema!);
    const proof = z.fromJSONSchema(model.tools.get(detailTool)!.outputSchema!);
    const row = { ...expected, plan: true };
    const result = { total: 1, lignes: [row], section: null, autres: 0, restants: 0, suivant: null, portee: "affaire", tri: "liste" };
    const sheet = { nom: "Niveau 1.pdf", page: 2, affiche: true };
    expect(filter.safeParse(result).success).toBe(true);
    expect(filter.safeParse({ ...result, lignes: Array(9).fill(row) }).success).toBe(false);
    expect(filter.safeParse({ ...result, lignes: [{ ...row, chemin: "privé" }] }).success).toBe(false);
    expect(proof.safeParse({ ...expected, dontLiaisonsVerticales: 1, plan: sheet }).success).toBe(true);
    expect(proof.safeParse({ ...expected, plan: null, planIndisponible: "Plan illisible" }).success).toBe(true);
    expect(proof.safeParse({ ...expected, plan: null }).success).toBe(false);
    expect(proof.safeParse({ ...expected, plan: { ...sheet, url: "interdit" } }).success).toBe(false);
    for (const schema of [filter, proof]) {
      expect(schema.safeParse({ erreur: "Accès refusé" }).success).toBe(true);
      expect(schema.safeParse({ erreur: "Accès refusé", poste: expected.poste }).success).toBe(false);
    }
  });

  it("ne déclare rien sans activation ou API, et retire les outils en quittant la page ou au démontage", async () => {
    const withoutApi = render(page());
    withoutApi.unmount();
    const model = fakeModelContext();
    const { rerender, unmount } = render(page(null, false));
    expect(model.registerTool).not.toHaveBeenCalled();
    rerender(page());
    await waitFor(() => expect(model.registerTool).toHaveBeenCalledTimes(ALL_TOOLS.length));
    for (const tool of model.tools.values()) {
      expect(tool.outputSchema).toBeDefined();
      expect(z.fromJSONSchema(tool.outputSchema!).safeParse({ erreur: "Lecture interrompue" }).success).toBe(true);
      expect(tool.annotations).toEqual([contextTool, auditTool, "lister_gabarits", "lire_gabarit", "lister_preuves_poste", "comparer_cote_plan"].includes(tool.name)
        ? { readOnlyHint: true, untrustedContentHint: true } : { untrustedContentHint: true });
      expect(tool.description.length).toBeLessThanOrEqual(500);
    }
    window.history.pushState(null, "", `${base}/job/review`);
    rerender(page());
    expect(model.tools.size).toBe(0);
    window.history.pushState(null, "", base);
    rerender(page());
    await waitFor(() => expect(model.tools.size).toBe(ALL_TOOLS.length));
    unmount();
    expect(model.tools.size).toBe(0);
  });

  // TI-745 : la revue guidée de l’assistant lit les vues de la page sans WebMCP.
  it("donne à l’assistant seul les vues de la page et sa revue, sans déclarer d’outil WebMCP", async () => {
    const model = fakeModelContext();
    const registerTakeoffReview = vi.fn<(value: { controller: { store: { read(): Partial<TakeoffToolViews> } } }) => () => void>(
      () => () => undefined);
    const detail = { ...detailFacts(), query: query(), line: lavabo, planName: "sanitaires.pdf",
      planIdentity: { itemId: lavabo.itemId, planRequest: "plan-rdc", page: 2, documentKey: null }, decision: { shown: true as const } };
    render(<AssistantDockContext.Provider value={{ registerTakeoffReview } as never}>
      {page(<Screen detail={detail} />, false)}
    </AssistantDockContext.Provider>);
    await waitFor(() => expect(registerTakeoffReview).toHaveBeenCalled());
    expect(registerTakeoffReview.mock.calls[0]![0].controller.store.read().detail).toMatchObject({ line: { itemId: lavabo.itemId } });
    expect(model.registerTool).not.toHaveBeenCalled();
  });

  it("retrouve une section sans accents ni casse et rend les faits de la page après son affichage", async () => {
    window.history.replaceState(null, "", `${base}?poste=${fixtureItemId(2)}&posteOffset=50&postePlan=plan-rdc&posteState=failed`);
    const { executeTool, rerender, registerTool } = await mountTools();
    const result = vi.fn();
    const call = executeTool(filterTool, { section: "  PLÔMBERIE " }).then(result);
    await waitFor(() => expect(query()).toBe("posteSection=Plomberie&posteGap=review"));
    expect(result).not.toHaveBeenCalled();
    rerender(page(<Screen table={{ query: "posteGap=review", page: filtered() }} />));
    expect(result).not.toHaveBeenCalled();
    rerender(page(<Screen table={{ query: query(), page: filtered() }} />));
    await call;
    expect(result).toHaveBeenCalledWith({ section: "Plomberie", total: 1, lignes: [{ ...expected, plan: true }], autres: 0, restants: 0, suivant: null, portee: "lot", tri: "liste" });
    expect(registerTool).toHaveBeenCalledTimes(ALL_TOOLS.length);
  });

  it("dit la part des liaisons verticales comptée dans le retenu, et rien quand elle n’y est pas", async () => {
    window.history.replaceState(null, "", `${base}?postePlan=plan-rdc`);
    const { executeTool, rerender } = await mountTools();
    // Invented: four units of slabs crossed, counted in the poste's total; then the same part withdrawn.
    const part = { id: "77777777-7777-4777-8777-777777777777", revision: 1, active: true, measure: "slabs" as const, quantity: 4,
      unit: "u", scope: { kind: "all" as const }, lines: [], verticals: 2, leftOut: 0, registerRevision: 1, stackRevision: 1, listRevision: 1,
      setBy: FIXTURE_TENANT, setAt: "2026-12-09T08:00:00Z" };
    for (const [status, extra] of [["counted", { dontLiaisonsVerticales: 4 }], ["withdrawn", {}]] as const) {
      const line = { ...lavabo, verticalPart: { ...part, active: status === "counted", status } };
      const result = vi.fn();
      const call = executeTool(filterTool, {}).then(result);
      await waitFor(() => expect(query()).toBe("posteGap=review"));
      rerender(page(<Screen table={{ query: query(), page: { total: 1, lines: [{ line }] } }} />));
      await call;
      expect(result).toHaveBeenCalledWith({ section: null, total: 1, lignes: [{ ...expected, ...extra, plan: true }], autres: 0,
        portee: "affaire", tri: "liste", restants: 0, suivant: null });
      rerender(page(<Screen />));
      window.history.replaceState(null, "", `${base}?postePlan=plan-rdc`);
    }
  });

  it("masque les faux écarts entre unités incompatibles et donne l’unité de la mesure", async () => {
    const { executeTool, rerender } = await mountTools();
    const call = executeTool(filterTool, { tri: "ecart_pct" });
    await waitFor(() => expect(query()).toContain("posteGap=review"));
    const line = { ...lavabo, expectedUnit: "ens", gap: { ...lavabo.gap!, unit: "u" } };
    rerender(page(<Screen table={{ query: query(), page: { version: "a".repeat(64), total: 1, lines: [{ line }] } }} />));
    expect(await call).toMatchObject({ lignes: [{ unite: "ens", uniteMesure: "u", mesure: 3, ecart: null, ecartPct: null }] });
  });

  it("refuse un audit sur une fiche remplacée et ignore le plan d’une autre identité", async () => {
    window.history.replaceState(null, "", `${base}?poste=${lavabo.itemId}`);
    const { executeTool, rerender } = await mountTools();
    const identity = { itemId: lavabo.itemId, planRequest: "plan-rdc", page: 2, documentKey: "pdf-b" };
    const detail = { ...detailFacts(), query: query(), line: lavabo, planName: "RDC", planIdentity: identity, revisionId: "ancienne",
      confirming: true, decision: { shown: true as const } };
    rerender(page(<Screen detail={detail} plan={{ query: query(), name: "Ancien", identity: { ...identity }, painted: true, unavailable: null }} />));
    expect(await executeTool(contextTool, {})).toMatchObject({ vue: "detail", feuille: null, actions: [auditTool] });
    vi.mocked(fetchItemAudit).mockResolvedValueOnce({ projectId: FIXTURE_ITEM_PROJECT, revisionId: fixture.list!.revisionId,
      section: null, bilan: summarizeItemAudit(fixture.page.lines) });
    expect(await executeTool(auditTool, {})).toHaveProperty("erreur");
    rerender(page(<Screen detail={{ query: query(), error: "Indisponible" }} />));
    expect(await executeTool(auditTool, {})).toHaveProperty("erreur");
    expect(fetchItemAudit).toHaveBeenCalledTimes(1);
  });

  it("renvoie les refus de section, d’absence de référence et de périmètre trop grand", async () => {
    const { executeTool, rerender } = await mountTools();
    await expect(executeTool(filterTool, { section: "Électricité" })).resolves.toEqual({
      erreur: "Section inconnue. Sections de l’affaire : Plomberie, Gros œuvre.",
    });
    vi.mocked(fetchItemTable).mockResolvedValueOnce({ ...overview(), facets: { ...fixture.facets, sections: undefined } });
    await expect(executeTool(filterTool, { section: "Électricité" })).resolves.toEqual({
      erreur: "Section inconnue. Cette affaire n’a aucune section.",
    });
    vi.mocked(fetchItemTable).mockResolvedValueOnce({ ...fixture, hasDpgfReference: false });
    await expect(executeTool(filterTool, {})).resolves.toEqual({ erreur: "Cette affaire ne contient aucune référence DPGF." });
    const call = executeTool(filterTool, {});
    await waitFor(() => expect(query()).toBe("posteGap=review"));
    rerender(page(<Screen table={{ query: query(), error: new TakeoffApiError("Choisissez une section pour chercher les écarts.",
      422, null, "TAKEOFF_ITEM_SELECTION_TOO_LARGE") }} />));
    await expect(call).resolves.toEqual({ erreur: "Précisez une section." });
  });

  it("reconnaît une ligature et borne le refus quand la liste des sections est longue", async () => {
    const { executeTool, rerender } = await mountTools();
    const call = executeTool(filterTool, { section: "GROS OEUVRE" });
    await waitFor(() => expect(new URLSearchParams(query()).get("posteSection")).toBe("Gros œuvre"));
    rerender(page(<Screen table={{ query: query(), page: { total: 0, lines: [] } }} />));
    await expect(call).resolves.toEqual({ section: "Gros œuvre", total: 0, lignes: [], autres: 0, restants: 0, suivant: null, portee: "lot", tri: "liste" });
    const sections = Array.from({ length: 40 }, (_, index) => ({ value: `Section ${index} ${"x".repeat(70)}`, count: 1 }));
    vi.mocked(fetchItemTable).mockResolvedValueOnce({ ...overview(), facets: { ...fixture.facets, sections } });
    const refusal = await executeTool(filterTool, { section: "Inconnue" });
    expect(JSON.stringify(refusal).length).toBeLessThanOrEqual(1_500);
    expect(refusal).toMatchObject({ erreur: expect.stringContaining(sections[0].value) });
  });

  it("refuse les types et propriétés inattendus, les identifiants hors affaire et les erreurs de lecture", async () => {
    const { executeTool } = await mountTools();
    for (const input of [{ section: 2 }, { section: " " }, { section: "Plomberie", autre: true }, []]) {
      await expect(executeTool(filterTool, input)).resolves.toEqual({ erreur: "Indiquez un nom de section valide ou omettez la section." });
    }
    for (const input of [{}, { poste: 42 }, { poste: "bad-id" }, { poste: fixtureItemId(1), autre: true }]) {
      await expect(executeTool(detailTool, input)).resolves.toEqual({ erreur: "L’identifiant du poste est invalide." });
    }
    expect(fetchItemTable).not.toHaveBeenCalled();
    expect(fetchItemLine).not.toHaveBeenCalled();
    vi.mocked(fetchItemLine).mockRejectedValueOnce(new TakeoffApiError("Poste introuvable.", 404, null, "NOT_FOUND"));
    await expect(executeTool(detailTool, { poste: fixtureItemId(2) })).resolves.toEqual({
      erreur: "Ce poste est introuvable dans la liste de l’affaire.",
    });
    vi.mocked(fetchItemTable).mockRejectedValueOnce(new Error("unexpected read error"));
    await expect(executeTool(filterTool, {})).resolves.toEqual({ erreur: "Impossible de lire les postes du métré." });
    router.push.mockImplementationOnce(() => { throw new Error("navigation failed"); });
    await expect(executeTool(detailTool, { poste: fixtureItemId(1) })).resolves.toEqual({ erreur: "Impossible de lire les postes du métré." });
  });

  it("n’annonce ni tri global ni lecture complète en l’absence de version côté serveur", async () => {
    const { executeTool, rerender } = await mountTools();
    const lines = [{ line: lavabo }];
    const first = executeTool(filterTool, { portee: "affaire", tri: "ecart_pct" });
    await waitFor(() => expect(query()).toContain("posteGapOrder=percent"));
    rerender(page(<Screen table={{ query: query(), page: { total: 61, lines } }} />));
    await expect(first).resolves.toMatchObject({ erreur: expect.stringContaining("tri global") });
    const next = executeTool(filterTool, {});
    await waitFor(() => expect(query()).toBe("posteGap=review"));
    rerender(page(<Screen table={{ query: query(), page: { total: 61, lines } }} />));
    await expect(next).resolves.toMatchObject({ avertissement: expect.stringContaining("partielle"), restants: 60, suivant: null });
  });

  it("lie la suite à la version, à la vue et à la sélection et ne saute pas les libellés longs", async () => {
    const { executeTool, rerender } = await mountTools();
    const read = (input: object) => executeTool(filterTool, input) as Promise<{
      lignes: Array<{ poste: string }>; suivant: string; restants: number;
    }>;
    const rows = Array.from({ length: 19 }, (_, n) => ({ line: { ...lavabo, itemId: fixtureItemId(n + 1), label: "x".repeat(120) } }));
    const show = (version: string) => rerender(page(<Screen table={{
      query: query(), page: { version, offset: 0, total: 19, lines: rows },
    }} />));
    const promise = read({});
    await waitFor(() => expect(query()).toBe("posteGap=review"));
    show("A");
    const first = await promise;
    expect(first.restants).toBe(19 - first.lignes.length);
    expect(first.suivant).toBeTruthy();
    await expect(read({ curseur: first.suivant, portee: "lot", section: "Plomberie" })).resolves.toHaveProperty("erreur");
    const second = await read({ curseur: first.suivant });
    expect(second.lignes[0].poste).toBe(rows[first.lignes.length].line.itemId);
    await expect(read({ curseur: first.suivant })).resolves.toHaveProperty("erreur");
    show("B");
    await expect(read({ curseur: second.suivant })).resolves.toMatchObject({ erreur: expect.stringContaining("Relancez") });
  });

  it("lie le contrôle au rendu courant et refuse une autre page, une unité inconnue et toute écriture", async () => {
    const { executeTool, rerender, tools } = await mountTools();
    const answer = fixtureAnswer("measured", 12, { quantity: { quantity: 12, unit: "m" } });
    const [observation] = answer.observations;
    Object.assign(observation, { page: 7, unit: "m", row: { ...observation.row!, unit: "m" } });
    const line = fixtureItemTable({
      items: [fixturePoste(1, "Gaine", { expectedUnit: "m", referenceQuantity: 100 })],
      readings: [fixtureReading(1, "plan-rdc", answer)],
    }).page.lines[0];
    const filter = executeTool(filterTool, { tri: "ecart_pct" });
    await waitFor(() => expect(query()).toContain("posteGap=review"));
    rerender(page(<Screen table={{ query: query(), page: { version: "v1", lines: [{ line }], total: 1 } }} />));
    expect(await filter).toMatchObject({ controlePrioritaire: { poste: line.itemId, outil: "lister_preuves_poste" },
      lignes: [{ cotesAVerifier: 1 }] });
    const opening = executeTool(detailTool, { poste: line.itemId });
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1));
    const identity = { itemId: line.itemId, planRequest: "plan", page: 7, documentKey: "pdf",
      answerId: answer.answerId, answerRevision: answer.revision };
    const detail = { ...detailFacts(), query: query(), line, planName: "A.pdf", planIdentity: identity, decision: { shown: true as const } };
    const plan = { query: query(), name: "A.pdf", identity, painted: true, unavailable: null };
    rerender(page(<Screen detail={detail} plan={plan} />));
    const result = await opening as { controleCote: { controle: string } };
    expect(result.controleCote).toMatchObject({ mesureFeuille: 12, unite: "m" });
    const { controle } = result.controleCote;
    const tool = "comparer_cote_plan";
    expect(tools.get(tool)?.browserOnly).toBe(true);
    const input = { controle, cote: 1400, unite: "cm" };
    const comparison = await executeTool(tool, input);
    expect(comparison).toMatchObject({ page: 7, mesureFeuille: 12, unite: "m", ecartCote: 2, constat: "ecart" });
    expect(JSON.stringify(comparison)).not.toContain(answer.answerId);
    expect(z.fromJSONSchema(tools.get(tool)!.outputSchema!).safeParse(comparison).success).toBe(true);
    for (const fields of [{ unite: "m²" }, { cote: -1 }, { cote: 0 }, { cote: 0.0001 },
      { cote: 12.000000000000002 }, { cote: 1e-20 }, { controle: fixtureItemId(1) }, { retenir: true }]) {
      expect(await executeTool(tool, { ...input, ...fields })).toHaveProperty("erreur");
    }
    for (const other of [{ ...plan, painted: false }, { ...plan, unavailable: "Indisponible" }, { ...plan }, undefined]) {
      rerender(page(<Screen detail={detail} plan={other} />));
      expect(await executeTool(tool, input)).toHaveProperty("erreur");
    }
    expect(detail.actions.prepare).not.toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  it("borne et identifie les contributions sans donner de clé interne ni additionner les alternatives", async () => {
    const { executeTool, rerender, tools } = await mountTools();
    const first = executeTool(filterTool, {});
    await waitFor(() => expect(query()).toBe("posteGap=review"));
    const answer = fixtureAnswer("measured", 3);
    answer.observations = Array.from({ length: 20 }, (_, n) => ({
      ...answer.observations[0], observationId: "secret-" + n, role: n ? "alternative" : "contribution", page: n || null,
    }));
    const line = fixtureItemTable({ items: [fixturePoste(1, "Lavabo")], readings: [fixtureReading(1, "plan-rdc", answer)] }).page.lines[0];
    const version = "a".repeat(64);
    rerender(page(<Screen table={{ query: query(), page: { version, lines: [{ line }], total: 1 } }} />));
    await first;
    vi.mocked(fetchItemTable).mockResolvedValue({ ...overview(), gapVersion: version, proofPlanNames: { [answer.answerId]: "Plomberie.pdf" },
      proofPlanRevisions: { [answer.answerId]: "C" } });
    const list = async (debut: number) => {
      const facts = await executeTool("lister_preuves_poste", { poste: line.itemId, debut });
      expect(z.fromJSONSchema(tools.get("lister_preuves_poste")!.outputSchema!).safeParse(facts).success).toBe(true);
      expect(JSON.stringify(facts).length).toBeLessThanOrEqual(1500);
      expect(JSON.stringify(facts)).not.toContain("secret-");
      expect(JSON.stringify(facts)).not.toContain(answer.answerId);
      return facts as { preuves: Array<{ page: number; preuve: string }>; suivant: number };
    };
    const part = await list(0);
    expect(part.preuves[0]).toMatchObject({ role: "contribution", page: null, preuve: null, indice: "C" });
    expect(part.preuves[1]).toMatchObject({ role: "alternative", page: 1, preuve: expect.any(String) });
    expect(part.suivant).toBe(part.preuves.length);
    expect((await list(part.suivant)).preuves[0].page).toBe(part.suivant);
    await expect(executeTool(detailTool, { poste: fixtureItemId(2), preuve: part.preuves[1].preuve })).resolves.toHaveProperty("erreur");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("ouvre une preuve hors du plan filtré et garde la version de devis de ce poste", async () => {
    const versionId = fixtureItemId(3);
    window.history.replaceState(null, "", `${base}?postePlan=ancien&posteAnalyse=${fixtureItemId(4)}&poste=${lavabo.itemId}&versionId=${versionId}`);
    const { executeTool, rerender } = await mountTools();
    const answer = lavabo.readings[0].answer!;
    const planIdentity = { itemId: lavabo.itemId, planRequest: "ancien", page: 1, documentKey: "ancien" };
    const detail = { ...detailFacts(), query: query(), line: { ...lavabo, readings: [] },
      planName: "Ancien", planIdentity, decision: { shown: true as const } };
    rerender(page(<Screen detail={detail} />));
    vi.mocked(fetchItemProofs).mockResolvedValue({ status: "found", projectId: FIXTURE_ITEM_PROJECT, revisionId: fixture.list!.revisionId,
      line: lavabo, proofPlanNames: {}, proofPlanRevisions: {} });
    const read = await executeTool("lister_preuves_poste", { selection: true }) as { preuves: { preuve: string }[] };
    const opening = executeTool(detailTool, { poste: lavabo.itemId, preuve: read.preuves[0].preuve });
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1));
    const params = new URLSearchParams(query());
    expect(Object.fromEntries(params)).toMatchObject({ versionId, poste: lavabo.itemId, plan: "plan-rdc", reponse: answer.answerId });
    expect(params.has("postePlan") || params.has("posteAnalyse")).toBe(false);
    const identity = { ...planIdentity, planRequest: "plan-rdc", answerId: answer.answerId, answerRevision: answer.revision,
      page: answer.observations[0].page! };
    rerender(page(<Screen detail={{ ...detail, query: query(), line: lavabo, planIdentity: identity }}
      plan={{ query: query(), identity, name: "RDC", painted: true, unavailable: null }} />));
    expect(await opening).toMatchObject({ plan: { nom: "RDC", affiche: true } });
  });

  it.each(["autre réponse", "autre révision", "même preuve"])("vérifie le PDF effectivement ouvert à page identique (%s)", async (variant) => {
    const { executeTool, rerender } = await mountTools();
    const result = executeTool(filterTool, {});
    await waitFor(() => expect(query()).toBe("posteGap=review"));
    const answer = fixtureAnswer("measured", 3);
    answer.observations = [{ ...answer.observations[0], page: 2 }];
    const line = fixtureItemTable({ items: [fixturePoste(1, "Lavabo")], readings: [fixtureReading(1, "plan-rdc", answer)] }).page.lines[0];
    const version = "c".repeat(64);
    rerender(page(<Screen table={{ query: query(), page: { version, lines: [{ line }], total: 1 } }} />));
    await result;
    vi.mocked(fetchItemTable).mockResolvedValue({ ...overview(), gapVersion: version });
    const list = await executeTool("lister_preuves_poste", { poste: line.itemId }) as { preuves: Array<{ preuve: string }> };
    const opening = executeTool(detailTool, { poste: line.itemId, preuve: list.preuves[0].preuve });
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1));
    const identity = { itemId: line.itemId, planRequest: "plan", page: 2, documentKey: "pdf",
      answerId: variant === "autre réponse" ? "autre" : answer.answerId,
      answerRevision: variant === "autre révision" ? "périmée" : answer.revision };
    const detail = { ...detailFacts(), query: query(), line, planName: "A.pdf", planIdentity: identity, decision: { shown: true as const } };
    const plan = { query: query(), name: "A.pdf", identity, painted: true, unavailable: null };
    rerender(page(<Screen detail={detail} plan={plan} />));
    if (variant === "même preuve") await expect(opening).resolves.toMatchObject({ plan: { page: 2, affiche: true } });
    else await expect(opening).resolves.toMatchObject({ erreur: expect.stringContaining("Relancez") });
  });

  it("borne les lignes renvoyées et compte seulement les autres lignes de la page", async () => {
    const { executeTool, rerender } = await mountTools();
    const call = executeTool(filterTool, {});
    await waitFor(() => expect(query()).toBe("posteGap=review"));
    const rows = Array.from({ length: 12 }, (_, index) => ({ ...lavabo, itemId: fixtureItemId(index + 1), label: "WC" }));
    const renderRows = (lines: typeof rows) => rerender(page(<Screen table={{ query: query(),
      page: { lines: lines.map((line) => ({ line })), total: 20 } }} />));
    renderRows(rows);
    await expect(call).resolves.toMatchObject({ section: null, total: 20, lignes: Array(8).fill(expect.objectContaining({ libelle: "WC" })), autres: 4 });
    renderRows(rows.map((row) => ({ ...row, label: "«".repeat(120) + " · Étage R+2", expectedUnit: "\u0001".repeat(50) })));
    const bounded = await executeTool(filterTool, {});
    expect(JSON.stringify(bounded).length).toBeLessThanOrEqual(1_500);
    expect(bounded).toMatchObject({ lignes: expect.arrayContaining([expect.objectContaining({ libelle: "«".repeat(39) + "…" + "«".repeat(8) + " · Étage R+2" })]) });
    renderRows([{ ...rows[0], label: "Réseau bleu en distribution basse · longueur du collecteur horizontal" }]);
    expect(await executeTool(filterTool, {})).toMatchObject({ lignes: [{ libelle: "Réseau bleu en distribution basse … du collecteur horizontal" }] });
  });

  it.each(["visible", "other query", "reloading"] as const)("uses only the current row for navigation and the reloaded detail for facts (%s)", async (source) => {
    window.history.replaceState(null, "", `${base}?posteGap=review`);
    const { executeTool, rerender } = await mountTools();
    const rows = source === "reloading" ? { total: 1, lines: [{ itemId: lavabo.itemId, label: lavabo.label, etat: "Poste à relire" }] } : filtered();
    rerender(page(<Screen table={{ query: source === "other query" ? "posteSection=Autre" : query(), page: rows }} />));
    const reply = vi.fn();
    const call = executeTool(detailTool, { poste: lavabo.itemId }).then(reply);
    await waitFor(() => expect(router.push).toHaveBeenCalledOnce());
    expect(fetchItemLine).toHaveBeenCalledTimes(source === "visible" ? 0 : 1);
    expect(reply).not.toHaveBeenCalled();
    if (source === "visible") {
      expect(new URLSearchParams(query()).get("lecture")).toBeNull();
      expect(new URLSearchParams(query()).get("plan")).toBeNull();
    }
    const identity = { itemId: lavabo.itemId, planRequest: "plan-rdc", page: 2, documentKey: "pdf-b" };
    const detail = { ...detailFacts(), query: query(), line: { ...lavabo, label: "Lu sur la fiche",
      readings: [fixtureReading(1, "plan-rdc", fixtureAnswer("measured", 4))] }, planName: "B", planIdentity: identity,
      decision: { shown: true } as const };
    rerender(page(<Screen detail={detail} plan={{ query: query(), name: "B", identity, painted: true, unavailable: null }} />));
    await call;
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ libelle: "Lu sur la fiche" }));
  });

  it.each(["painted", "unavailable", "timeout"] as const)("attend le plan du détail (%s) et garde les filtres", async (outcome) => {
    window.history.replaceState(null, "", `${base}?posteSection=Plomberie&posteGap=review`);
    const { executeTool, rerender, registerTool } = await mountTools();
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    const href = itemTableLineDetailHref(FIXTURE_ITEM_PROJECT, lavabo, window.location.search);
    const reply = vi.fn();
    const call = executeTool(detailTool, { poste: fixtureItemId(1) }).then(reply);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(href, { scroll: false }));
    const line = {
      ...lavabo,
      retained: { quantity: 2, unit: "u", source: "entered" as const, partial: false },
      gap: { quantity: 1, unit: "u", percent: 100, requiresReview: false },
    };
    const identity = { itemId: lavabo.itemId, planRequest: "plan-rdc", page: 2, documentKey: "pdf-b" };
    const decision = { shown: true } as const;
    const detail = { ...detailFacts(), query: query(), line, planName: "sanitaires.pdf", planIdentity: identity, decision };
    const plan = { query: query(), name: "sanitaires.pdf", identity, painted: false, unavailable: null };
    rerender(page(<Screen detail={detail} plan={plan} />));
    expect(reply).not.toHaveBeenCalled();
    const message = "Le plan ne peut pas être ouvert.";
    if (outcome === "timeout") timeout.abort();
    else rerender(page(<Screen detail={detail} plan={{ ...plan,
      painted: outcome === "painted", unavailable: outcome === "unavailable" ? message : null }} />));
    await call;
    expect(reply).toHaveBeenCalledWith({
      ...expected, retenu: 2, ecart: 1, ecartPct: 100, refDpgf: "3.1.2", ...(outcome === "unavailable" ? { plan: null, planIndisponible: message }
        : { plan: { nom: "sanitaires.pdf", page: 2, affiche: outcome === "painted" } }),
    });
    expect(registerTool).toHaveBeenCalledTimes(ALL_TOOLS.length);
  });

  it("masque l’unité et les quantités d’une ligne que le tableau relit", async () => {
    const { executeTool, rerender } = await mountTools();
    const call = executeTool(filterTool, {});
    await waitFor(() => expect(query()).toBe("posteGap=review"));
    const etat = "État inconnu · Relecture en cours…";
    const table = { query: query(), page: { total: 1, lines: [
      { itemId: lavabo.itemId, label: lavabo.label, etat },
    ] } };
    rerender(page(<Screen table={table} />));
    await expect(call).resolves.toMatchObject({
      lignes: [{ ...expected, unite: null, dpgf: null, mesure: null, retenu: null, ecart: null, ecartPct: null, plan: null, etat }],
    });
  });

  it.each([
    { pending: true, message: "Vérification de la décision sur cette mesure…" },
    { pending: false, message: "Impossible de vérifier la décision sur cette mesure." },
    { pending: true, message: "La décision sur cette mesure a changé. Relecture du poste…" },
  ])("masque la décision pendant « $message »", async ({ pending, message }) => {
    const { executeTool, rerender } = await mountTools();
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    const reply = vi.fn();
    const call = executeTool(detailTool, { poste: lavabo.itemId }).then(reply);
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    const identity = { itemId: lavabo.itemId, planRequest: "plan-rdc", page: 2, documentKey: "pdf-b" };
    const line = { ...lavabo, retained: { quantity: 2, unit: "u", source: "entered" as const, partial: false } };
    const detail = { ...detailFacts(), query: query(), line, planName: "sanitaires.pdf", planIdentity: identity,
      decision: { shown: false as const, pending, message } };
    const plan = { query: query(), name: "sanitaires.pdf", painted: true, unavailable: null, identity };
    await act(async () => rerender(page(<Screen detail={detail} plan={plan} />)));
    if (pending) {
      expect(reply).not.toHaveBeenCalled();
      timeout.abort();
    }
    await call;
    expect(reply).toHaveBeenCalledWith({
      ...expected, refDpgf: "3.1.2", retenu: null, ecart: null, ecartPct: null, decisionIndisponible: message,
      plan: { nom: "sanitaires.pdf", page: 2, affiche: true },
    });
  });

  it("garde la mesure numérique, la preuve et les contrôles manuels distincts sur la fiche", async () => {
    const { executeTool, rerender } = await mountTools();
    const call = executeTool(detailTool, { poste: lavabo.itemId });
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    const identity = { itemId: lavabo.itemId, planRequest: "plan-rdc", page: 2, documentKey: "pdf-b" };
    const plan = { query: query(), name: "sanitaires.pdf", painted: true, unavailable: null, identity };
    const actions = detailFacts().actions;
    rerender(page(<Screen plan={plan} detail={{
      ...detailFacts(), actions, query: query(), line: lavabo, planName: plan.name, planIdentity: identity, decision: { shown: true },
      canDecide: true, offered: ["accept_measured"],
      retention: { answerId: "private", revision: "r", quantity: 3, unit: "u", checks: ["preuve"], justification: false },
    }} />));
    expect(await call).toEqual({ ...expected, refDpgf: "3.1.2", plan: { nom: "sanitaires.pdf", page: 2, affiche: true },
      gestes: ["Retenir cette mesure"],
      retention: { quantite: 3, unite: "u", revision: "r", controles_manuels: ["preuve"], justification_requise: false } });
    expect(actions.prepare).not.toHaveBeenCalled();
  });

  it.each([false, true])("libère l’ouverture annulée et préserve la revue suivante · %s", async replace => {
    const store = createTakeoffToolViewStore();
    const controller = createTakeoffReviewController(FIXTURE_ITEM_PROJECT, router, store);
    const stop = new AbortController();
    const running = controller.start(null, { id: lavabo.itemId, gap: true, signal: stop.signal });
    expect(store.read().review?.opening).toBe(true);
    const next = { id: "suivante", opening: true, message: null, notice: null };
    if (replace) store.publish("review", next);
    stop.abort();
    await running;
    expect(store.read().review).toEqual(replace ? next : undefined);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("renvoie la décision affichée si la vérification aboutit avant le délai", async () => {
    const { executeTool, rerender } = await mountTools();
    const reply = vi.fn();
    const call = executeTool(detailTool, { poste: lavabo.itemId }).then(reply);
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    const identity = { itemId: lavabo.itemId, planRequest: "plan-rdc", page: 2, documentKey: "pdf-b" };
    const baseDetail = { ...detailFacts(), query: query(), line: lavabo, planName: "sanitaires.pdf", planIdentity: identity };
    const plan = { query: query(), name: "sanitaires.pdf", painted: true, unavailable: null, identity };
    await act(async () => rerender(page(<Screen plan={plan} detail={{ ...baseDetail, decision: {
      shown: false, pending: true, message: "Vérification de la décision sur cette mesure…",
    } }} />)));
    expect(reply).not.toHaveBeenCalled();
    rerender(page(<Screen plan={plan} detail={{ ...baseDetail, decision: { shown: true } }} />));
    await call;
    expect(reply).toHaveBeenCalledWith({
      ...expected, refDpgf: "3.1.2", plan: { nom: "sanitaires.pdf", page: 2, affiche: true },
    });
  });

  it("ignore l’échec d’un ancien poste même si la publication porte la nouvelle adresse", async () => {
    const { executeTool, rerender } = await mountTools();
    const reply = vi.fn();
    const call = executeTool(detailTool, { poste: lavabo.itemId }).then(reply);
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    const identity = { itemId: lavabo.itemId, planRequest: "plan-rdc", page: 2, documentKey: "pdf-b" };
    const detail = { ...detailFacts(), query: query(), line: lavabo, planName: "sanitaires.pdf", planIdentity: identity,
      decision: { shown: true as const } };
    const stalePlan = { query: query(), name: "ancien.pdf", painted: false, unavailable: "Ancien PDF indisponible",
      identity: { itemId: fixtureItemId(2), planRequest: "ancien-plan", page: 1, documentKey: "pdf-a" } };
    await act(async () => rerender(page(<Screen detail={detail} plan={stalePlan} />)));
    expect(reply).not.toHaveBeenCalled();
    const plan = { query: query(), name: "sanitaires.pdf", painted: true, unavailable: null, identity };
    rerender(page(<Screen detail={detail} plan={plan} />));
    await expect(call).resolves.toBeUndefined();
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ plan: { nom: "sanitaires.pdf", page: 2, affiche: true } }));
  });

  it("annule un appel en cours quand la déclaration est retirée", async () => {
    const { executeTool, unmount } = await mountTools();
    const call = executeTool(filterTool, {});
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    act(() => unmount());
    await expect(call).resolves.toEqual({ erreur: "La consultation a été interrompue." });
  });
});

// The guided review of the gaps (TI-745): the two tools act on the detail shown through what it published, as its
// « Suivant » and its keys do. Ways it could mislead: a decision written, a confirmation opened for a member who cannot
// decide or for a gesture the detail does not offer, a move past the last item.
describe("Outils WebMCP de la revue guidée des écarts", () => {
  const identity = { itemId: lavabo.itemId, planRequest: "plan-rdc", page: 2, documentKey: "pdf-b" };
  const shownDetail = (overrides: Partial<Pick<ReturnType<typeof detailFacts>, "canDecide" | "offered" | "queue" | "confirming"> & { line: typeof lavabo }> = {}) => ({
    ...detailFacts(), query: query(), line: lavabo, planName: "sanitaires.pdf", planIdentity: identity,
    decision: { shown: true as const }, queue: { index: 0, total: 2, gaps: true, settled: 0 }, ...overrides,
  });
  beforeEach(() => window.history.replaceState(null, "", `${base}?posteGap=review&poste=${lavabo.itemId}`));

  it("poste_suivant actionne le « Suivant » de la fiche et rend le poste affiché ensuite", async () => {
    const { executeTool, rerender } = await mountTools();
    const detail = shownDetail();
    rerender(page(<Screen detail={detail} />));
    const reply = vi.fn();
    const call = executeTool(nextTool, {}).then(reply);
    expect(detail.actions.move).toHaveBeenCalledWith(1);
    expect(reply).not.toHaveBeenCalled();
    const dalle = { ...lavabo, itemId: fixtureItemId(2), label: "Dalle" };
    rerender(page(<Screen detail={shownDetail({ line: dalle, queue: { index: 1, total: 2, gaps: true, settled: 0 } })} />));
    await call;
    expect(reply).toHaveBeenCalledWith({ libelle: "Dalle", position: 2, total: 2 });
  });

  it("poste_suivant refuse sans fiche affichée, au dernier poste et avec un paramètre", async () => {
    const { executeTool, rerender } = await mountTools();
    await expect(executeTool(nextTool, {})).resolves.toEqual({ erreur: "Ouvrez la fiche d’un poste de la revue des écarts." });
    const last = shownDetail({ queue: { index: 1, total: 2, gaps: true, settled: 0 } });
    rerender(page(<Screen detail={last} />));
    await expect(executeTool(nextTool, {})).resolves.toEqual({ erreur: "Aucun autre poste à vérifier dans cette liste." });
    await expect(executeTool(nextTool, { poste: lavabo.itemId })).resolves.toEqual({ erreur: "Cet outil ne prend aucun paramètre." });
    expect(last.actions.move).not.toHaveBeenCalled();
  });

  it("preparer_decision_poste ouvre la confirmation de la fiche préremplie, sans rien écrire", async () => {
    const { executeTool, rerender } = await mountTools();
    const detail = shownDetail({ canDecide: true, offered: ["set_aside", "enter_quantity"] });
    detail.actions.prepare.mockReturnValue(true);
    rerender(page(<Screen detail={detail} />));
    await expect(executeTool(prepareTool, { geste: "ecarter", motif: "doublon" })).resolves.toEqual({
      message: "La confirmation « Écarter » est ouverte à l’écran : le métreur vérifie et confirme lui-même." });
    expect(detail.actions.prepare).toHaveBeenLastCalledWith("set_aside", { reason: "duplicate" });
    // A quantity no member said: the dialog announces it as the agent's.
    await executeTool(prepareTool, { geste: "saisir_quantite", quantite: 12 });
    expect(detail.actions.prepare).toHaveBeenLastCalledWith("enter_quantity", { quantity: 12, fromAgent: true });
    // A reason goes only with « Écarter », a quantity only with « Saisir une quantité ».
    await executeTool(prepareTool, { geste: "ecarter", quantite: 12 });
    expect(detail.actions.prepare).toHaveBeenLastCalledWith("set_aside", {});
    await expect(executeTool(prepareTool, { geste: "accepter_mesure" })).resolves.toEqual({
      erreur: "« Accepter le mesuré » ne s’applique pas à ce poste." });
    for (const input of [{ geste: "saisir_quantite", quantite: 2.5 }, { geste: "ecarter", motif: "hors lot" }, { geste: "retenir" }, {}]) {
      await expect(executeTool(prepareTool, input)).resolves.toEqual({
        erreur: "Indiquez un geste de la liste, et seulement le motif ou la quantité qui lui correspond." });
    }
    expect(detail.actions.prepare).toHaveBeenCalledTimes(3);
    expect(fetchItemTable).not.toHaveBeenCalled();
  });

  it("n’ouvre ni ne déplace rien pendant une confirmation ouverte ou en cours d’enregistrement", async () => {
    const { executeTool, rerender } = await mountTools();
    const confirming = "Une confirmation est ouverte sur la fiche : confirmez-la ou fermez-la d’abord.";
    const detail = shownDetail({ canDecide: true, offered: ["set_aside"], confirming: true });
    rerender(page(<Screen detail={detail} />));
    await expect(executeTool(prepareTool, { geste: "ecarter", motif: "doublon" })).resolves.toEqual({ erreur: confirming });
    await expect(executeTool(nextTool, {})).resolves.toEqual({ erreur: confirming });
    // Any other window of the page that holds the keyboard counts too.
    const other = shownDetail({ canDecide: true, offered: ["set_aside"] });
    rerender(page(<><Screen detail={other} /><div role="dialog" aria-modal="true">Retenir cette mesure</div></>));
    await expect(executeTool(prepareTool, { geste: "ecarter" })).resolves.toEqual({ erreur: confirming });
    expect(detail.actions.prepare).not.toHaveBeenCalled();
    expect(detail.actions.move).not.toHaveBeenCalled();
    expect(other.actions.prepare).not.toHaveBeenCalled();
  });

  // TI-782: a DPGF quantity taken by a browser agent keeps its verified source; any other quantity it gives is announced as
  // the agent's. Ways it could mislead: a number copied from the DPGF column confirmed as « Relevé chantier », a proposal
  // opened on an item with a measure or an entry, a confirmation opened over another one or for a member who cannot decide.
  describe("la quantité DPGF et les quantités données par l’agent", () => {
    const unmeasured = (entries: Parameters<typeof fixtureItemTable>[0]["entries"] = []) => fixtureItemTable({
      items: [fixturePoste(3, "Robinet", { origin: "dpgf", referenceQuantity: 4, dpgfReference: "3.1.4" })], entries,
    }).page.lines[0];
    const robinet = unmeasured();
    const proposal = { quantity: 4, unit: "u", reference: "3.1.4" };
    const facts = { source: "DPGF", quantite: 4, unite: "u", reference: "3.1.4" };
    beforeEach(() => window.history.replaceState(null, "", `${base}?posteGap=review&poste=${robinet.itemId}`));

    it("proposer_quantite_dpgf ouvre la saisie avec la source DPGF, sans rien écrire", async () => {
      const { executeTool, rerender } = await mountTools();
      const detail = shownDetail({ line: robinet, canDecide: true, offered: ["set_aside", "enter_quantity"] });
      detail.actions.prepare.mockReturnValue(true);
      rerender(page(<Screen detail={detail} />));
      await expect(executeTool(dpgfTool, {})).resolves.toEqual({ ...facts,
        message: "La confirmation « Saisir une quantité » est ouverte à l’écran avec la source DPGF : le métreur vérifie et confirme lui-même." });
      expect(detail.actions.prepare).toHaveBeenCalledExactlyOnceWith("enter_quantity", { dpgf: proposal, fromAgent: true });
      await expect(executeTool(dpgfTool, { quantite: 4 })).resolves.toEqual({ erreur: "Cet outil ne prend aucun paramètre." });
      expect(detail.actions.prepare).toHaveBeenCalledOnce();
      expect(fetchItemTable).not.toHaveBeenCalled();
    });

    it("proposer_quantite_dpgf refuse un poste mesuré ou déjà saisi, et n’ouvre rien sans droit ni par-dessus une confirmation", async () => {
      const { executeTool, rerender } = await mountTools();
      const none = { erreur: "Aucune quantité DPGF disponible à proposer sur ce poste sans mesure ni saisie." };
      const entered = unmeasured([{ itemId: robinet.itemId, scope: "affaire", planKey: null, quantity: 4, unit: "u", category: "site_survey",
        actorId: "fixture-member", revision: 1, at: "2026-11-22T08:00:00Z", previous: null, note: null, included: true }]);
      for (const line of [lavabo, entered]) {
        const detail = shownDetail({ line, canDecide: true, offered: ["enter_quantity"] });
        rerender(page(<Screen detail={detail} />));
        await expect(executeTool(dpgfTool, {})).resolves.toEqual(none);
        expect(detail.actions.prepare).not.toHaveBeenCalled();
      }
      const reader = shownDetail({ line: robinet, canDecide: false, offered: [] });
      rerender(page(<Screen detail={reader} />));
      await expect(executeTool(dpgfTool, {})).resolves.toEqual({ erreur: "Un opérateur du métré de l’affaire peut préparer cette saisie." });
      const confirming = shownDetail({ line: robinet, canDecide: true, offered: ["enter_quantity"], confirming: true });
      rerender(page(<Screen detail={confirming} />));
      // The page refuses to open its confirmation: the DPGF facts are still given, as the server's tool gives them.
      await expect(executeTool(dpgfTool, {})).resolves.toEqual({ ...facts,
        erreur: "Une confirmation est ouverte sur la fiche : confirmez-la ou fermez-la d’abord." });
      expect(reader.actions.prepare).not.toHaveBeenCalled();
      expect(confirming.actions.prepare).not.toHaveBeenCalled();
    });

    it("proposer_quantite_dpgf donne la proposition sans rien ouvrir quand la fiche ne propose pas la saisie", async () => {
      const { executeTool, rerender } = await mountTools();
      const detail = shownDetail({ line: robinet, canDecide: true, offered: ["set_aside"] });
      rerender(page(<Screen detail={detail} />));
      await expect(executeTool(dpgfTool, {})).resolves.toEqual({ ...facts,
        message: "La saisie de ce poste n’est pas encore proposée par la fiche. La DPGF reste une proposition à vérifier." });
      expect(detail.actions.prepare).not.toHaveBeenCalled();
    });

    it("preparer_decision_poste ouvre la proposition DPGF pour la quantité DPGF, et marque toute autre quantité comme celle de l’agent", async () => {
      const { executeTool, rerender } = await mountTools();
      const detail = shownDetail({ line: robinet, canDecide: true, offered: ["enter_quantity"] });
      detail.actions.prepare.mockReturnValue(true);
      rerender(page(<Screen detail={detail} />));
      await expect(executeTool(prepareTool, { geste: "saisir_quantite", quantite: 4 })).resolves.toEqual({ message:
        "La confirmation « Saisir une quantité » est ouverte à l’écran avec la source DPGF, car cette quantité est celle de la DPGF : le métreur vérifie et confirme lui-même." });
      expect(detail.actions.prepare).toHaveBeenLastCalledWith("enter_quantity", { dpgf: proposal, fromAgent: true });
      await expect(executeTool(prepareTool, { geste: "saisir_quantite", quantite: 5 })).resolves.toEqual({
        message: "La confirmation « Saisir une quantité » est ouverte à l’écran : le métreur vérifie et confirme lui-même." });
      expect(detail.actions.prepare).toHaveBeenLastCalledWith("enter_quantity", { quantity: 5, fromAgent: true });
      // On a measured item, the DPGF quantity is no proposal: it stays the agent's number, which the dialog compares itself.
      window.history.replaceState(null, "", `${base}?posteGap=review&poste=${lavabo.itemId}`);
      const measured = shownDetail({ canDecide: true, offered: ["enter_quantity"] });
      measured.actions.prepare.mockReturnValue(true);
      rerender(page(<Screen detail={measured} />));
      await executeTool(prepareTool, { geste: "saisir_quantite", quantite: 1 });
      expect(measured.actions.prepare).toHaveBeenLastCalledWith("enter_quantity", { quantity: 1, fromAgent: true });
    });

    it("dit dans les deux descriptions qu’une quantité DPGF passe par proposer_quantite_dpgf", async () => {
      const { tools } = await mountTools();
      expect(tools.get(prepareTool)!.description).toContain("Une quantité DPGF passe par proposer_quantite_dpgf, jamais par cet outil");
      expect(tools.get(dpgfTool)!.description).toContain("ne la passe jamais à preparer_decision_poste");
    });
  });

  it("preparer_decision_poste n’ouvre rien pour un membre qui ne peut pas décider", async () => {
    const { executeTool, rerender } = await mountTools();
    const detail = shownDetail({ canDecide: false, offered: [] });
    rerender(page(<Screen detail={detail} />));
    await expect(executeTool(prepareTool, { geste: "ecarter", motif: "doublon" })).resolves.toEqual({
      erreur: "Un opérateur du métré de l’affaire peut décider de ce poste." });
    expect(detail.actions.prepare).not.toHaveBeenCalled();
  });
});
