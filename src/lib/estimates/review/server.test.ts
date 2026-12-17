import { beforeEach, expect, it, vi } from "vitest";
import type { AuthenticatedContext } from "@/lib/estimates/server-context";
import { reviewDraft, assistantReview } from "./server";
import { agentQuery, toolResult } from "./contract";
import { dossierReview } from "./before-send-documents";
import { selectedFoPriceOrigin } from "@/lib/estimates/fo-price-origin";

const mocks = vi.hoisted(() => ({
  access: vi.fn(), affaire: vi.fn(), items: vi.fn(), unchanged: vi.fn(), plans: vi.fn(), coverage: vi.fn(), sources: vi.fn(),
}));
vi.mock("@/lib/estimates/server-context", () => ({ getVersionAccessOrThrow:mocks.access }));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: mocks.affaire }));
vi.mock("@/lib/estimates/read-all-items-server", () => ({ readAllEstimateItems:mocks.items, assertEstimateVersionUnchanged:mocks.unchanged }));
vi.mock("@/lib/estimates/version-totals", () => ({ resolveEstimateV3LineContext:async () => ({laborRatesById:new Map([["plombier",4000]]),laborSplitEnabled:false}) }));
vi.mock("@/lib/estimates/source-coverage-server", () => ({readSourceCoverage:mocks.coverage}));
vi.mock("@/lib/estimates/supplier-comparison-server", () => ({getEstimateSupplierComparisons:vi.fn()}));
vi.mock("./plans-server", () => ({planReview:mocks.plans}));
vi.mock("./before-send-sources-server", () => ({beforeSendSources:mocks.sources}));
vi.mock("@/lib/estimates/gating", () => ({studyBlockers:async () => []}));
vi.mock("@/lib/estimates/price-gap-actions", () => ({readPriceGapReasons:vi.fn()}));

const member = {tenantId:"t", userId:"u", supabase:{}} as AuthenticatedContext;
const version = { id:"devis", project_id:"projet", calc_engine_version:3, currency:"EUR", status:"draft", updated_at:"2026-10-22T13:00:00.001113Z",
  sale_coefficient_fo:1, sale_coefficient_mo:1, discount_bp:0, tax_rate_bp:2000, rounding_mode:"none" };
const project = {id:"projet",user_id:"u"};
const line = {id:"00000000-0000-4000-8000-000000000001", item_type:"line", title:"Tube DN 20", line_nature:"supply_and_labor",
  quantity:4, unit_code:"m", unit_price_ht_cents:500, labor_role_id:"plombier", h_mo_per_unit:0.5, pricing_status:"priced"};
const signal = new AbortController().signal;
const scope = {projectId:"projet", versionId:"devis", signal, query:{theme:"risques" as const}};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.access.mockResolvedValue({version,project});
  mocks.affaire.mockResolvedValue({context:member});
  mocks.items.mockResolvedValue([line]);
});
it("demande l'accès propriétaire ou administrateur avant toute lecture et refuse les autres affaires", async () => {
  await expect(reviewDraft(member,{...scope, projectId:"autre"})).rejects.toThrow("affaire");
  expect(mocks.access).toHaveBeenCalledWith(member.supabase, "devis", member, expect.objectContaining({mode:"owner_or_admin"}));
  expect(mocks.items).not.toHaveBeenCalled();
});

it("recalcule le vrai PU HT, classe les alertes, sépare l’agent et invalide la suite si une pièce change", async () => {
  const dossier = dossierReview();
  dossier.revisions.push("B");
  dossier.demands.push({ kind: "CCTP", title: "Calorifuge", source: "CCTP B · p. 7", access: { page: 7 } });
  mocks.sources.mockResolvedValue(dossier);
  const prices = [[40, 2400], [25, 3200], [32, 4100]];
  const input = prices.map(([dn, cents], i) => ({ ...line, id: "00000000-0000-4000-8000-00000000000" + (i + 1),
    version_id: "devis", title: "Conduite acier DN" + dn, unit_price_ht_cents: cents - 2000, pu_ht_cents: cents, line_total_ht_cents: cents * 4 }));
  mocks.items.mockResolvedValue(input);
  const query = agentQuery.parse({ theme: "avant_envoi" });
  const initial = await assistantReview("projet", "devis", query, signal);
  expect(mocks.sources).toHaveBeenCalledWith("projet", "devis", input, signal, false, undefined);
  expect(toolResult.parse(initial)).toMatchObject({ bilan: { montantHtCentimes: 38800, alertes: 1 } });
  expect(initial.observations[0]).toMatchObject({ niveau: "alerte", page: 7 });
  expect(initial.observations[1].constat).toContain("−41,5 %");
  expect(input.map(i => i.pu_ht_cents)).toEqual([2400, 3200, 4100]);
  expect(agentQuery.safeParse({ ...query, memberReview: true }).success).toBe(false);
  mocks.sources.mockResolvedValue({ ...dossierReview(), demands: dossier.demands, revisions: ["C"] });
  await expect(reviewDraft(member, { ...scope, token: version.updated_at, memberReview: true,
    query: { ...query, debut: 24, empreinte: initial.empreinte } })).rejects.toThrow("changé");
  expect(mocks.sources).toHaveBeenLastCalledWith("projet", "devis", input, signal, true, undefined);
});
it.each([
  { cause: "Taux horaire", patch: { labor_role_id: null } },
  { cause: "Temps de pose", patch: { h_mo_per_unit: null } },
  { cause: "Temps de pose", patch: { h_mo_per_unit: 0 } },
  { cause: "Coût de fourniture", patch: { unit_price_ht_cents: 0, h_mo_per_unit: 0.6 } },
])("écarte le prix incomplet des comparaisons par DN et des écarts de métré · $cause", async ({ cause, patch }) => {
  const dossier = dossierReview();
  const incomplete = { ...line, title: "Conduite acier DN40", unit_price_ht_cents: 2400, ...patch };
  dossier.demands.push({ kind: "Métré", title: incomplete.title, source: "Plan", access: { page: 1 }, quantity: 8, unit: "m" });
  mocks.sources.mockResolvedValue(dossier);
  mocks.items.mockResolvedValue([{ ...line, id: "00000000-0000-4000-8000-000000000002",
    title: "Conduite acier DN32", unit_price_ht_cents: 2100, pu_ht_cents: 4100, line_total_ht_cents: 16400 }, incomplete]);
  const { observations, limites } = await assistantReview("projet", "devis", { theme: "avant_envoi" }, signal);
  expect(observations.some(c => c.titre.includes("Baisse") || c.impactHtCentimes != null)).toBe(false);
  expect(observations).toContainEqual(expect.objectContaining({ niveau: "alerte", ligne: line.id, titre: expect.stringContaining(cause) }));
  expect(observations.some(c => c.constat.includes("Quantité") && c.constat.includes("8 m"))).toBe(true);
  expect(limites.join(" ")).toContain("incomplet");
});
it("signale le contrôle incomplet quand le catalogue est indisponible", async () => {
  const product_id = "00000000-0000-4000-8000-000000000008";
  mocks.sources.mockResolvedValue(dossierReview());
  mocks.items.mockResolvedValue([{ ...line, product_id, fo_price_origin: selectedFoPriceOrigin({ price_source: "reference", product_id }) }]);
  const builder = { select: () => builder, eq: () => builder, in: () => Promise.resolve({ data: null, error: { message: "inaccessible" } }) };
  const { report } = await reviewDraft({ ...member, supabase: { from: () => builder } } as unknown as AuthenticatedContext,
    { ...scope, token: version.updated_at, memberReview: true, query: { theme: "avant_envoi" } });
  expect(report.limites.join(" ")).toContain("volumes de référence indisponible");
});
it("s'arrête sur une révision périmée à la microseconde ou une version déjà envoyée", async () => {
  await expect(reviewDraft(member,{...scope,token:"2026-10-22T13:00:00.001114Z"})).rejects.toThrow("changé");
  mocks.access.mockResolvedValue({project,version:{...version,status:"sent"}});
  await expect(reviewDraft(member, scope)).rejects.toThrow("brouillon");
  expect(mocks.items).not.toHaveBeenCalled();
});
it("recalcule le scénario de pose avec le vrai moteur et les mêmes rôles sans muter la ligne", async () => {
  const result = await assistantReview("projet","devis",{theme:"pose",ligne:line.id,heuresParUnite:1},signal);
  expect(mocks.affaire).toHaveBeenCalledWith("projet","read");
  expect(mocks.unchanged).toHaveBeenCalledWith({supabase:member.supabase,version});
  expect(result.observations[0].constat).toMatch(/2.000 → 4.000 h.*100,00.*180,00.*80,00/);
  expect(line.h_mo_per_unit).toBe(0.5);
});
it("refuse une simulation avec une référence extérieure ou un tracé manuel demandé par le modèle", async () => {
  await expect(assistantReview("projet","devis",{theme:"detail"},signal)).rejects.toThrow("écran");
  expect(mocks.plans).not.toHaveBeenCalled();
  mocks.access.mockResolvedValueOnce({project,version}).mockResolvedValueOnce({version:{...version,id:"ancien",project_id:"autre",status:"accepted"}});
  await expect(assistantReview("projet","devis",{theme:"pose",reference:"ancien"},signal)).rejects.toThrow("même affaire");
});
it("rejette toute lecture devenue obsolète en cours de calcul", async () => {
  mocks.unchanged.mockRejectedValue(new Error("Version modifiée"));
  await expect(reviewDraft(member,scope)).rejects.toThrow("Version modifiée");
});
it("ne concatène pas deux analyses produites sur des métrés différents", async () => {
  const cards = Array.from({length:25},(_,i) => ({titre:String(i),niveau:"info",constat:"Tuyauterie"}));
  mocks.plans.mockResolvedValue({cards,notes:[]});
  const first = await assistantReview("projet","devis",{theme:"reseaux"},signal);
  expect(first.suite).toBe(24);
  const query = {theme:"reseaux" as const, debut:first.suite!, empreinte:first.empreinte};
  const second = await assistantReview("projet","devis",query,signal);
  expect(second.observations).toHaveLength(1);
  cards[0].constat = "Nouveau métré";
  await expect(assistantReview("projet","devis",query,signal)).rejects.toThrow("changé");
});
it("interrompt la revue si la référence du CCTP change entre deux pages", async () => {
  mocks.coverage.mockResolvedValueOnce({referenceRevision:1,activeCopyId:"a",requirements:[],nextAfterId:"r"})
    .mockResolvedValueOnce({referenceRevision:2,activeCopyId:"b",requirements:[],nextAfterId:null});
  await expect(reviewDraft(member,{...scope,query:{theme:"contradictions"}})).rejects.toThrow("CCTP");
});

it("chiffre une décision à prix constant sans appliquer la quantité", async () => {
  mocks.coverage.mockResolvedValue({requirements:[],nextAfterId:null});
  const result = await assistantReview("projet","devis",{theme:"decision",decision:"Tube supplémentaire",ligne:line.id,quantite:6},signal);
  expect(result.observations[0].constat).toMatch(/4 → 6 m.*2.000 → 3.000 h.*100,00.*150,00.*50,00/);
  expect(line.quantity).toBe(4);
});

it.each([
  {enabled:false,units:0.9,expected:"0,5"},
  {enabled:true,units:0,expected:"0,5"},
  {enabled:true,units:0.9,expected:"0,9"},
])("respecte la ventilation figée du devis de référence ($enabled, $units)", async ({enabled,units,expected}) => {
  const previous = {...version,id:"ancien",status:"accepted",calc_snapshot_context:{labor_split_enabled:enabled}};
  mocks.access.mockResolvedValueOnce({project,version}).mockResolvedValueOnce({project,version:previous});
  mocks.items.mockResolvedValueOnce([line]).mockResolvedValueOnce([{
    ...line, h_mo_atelier:units*4, h_mo_chantier:0, h_mo_atelier_per_unit:units, h_mo_chantier_per_unit:0,
  }]);
  const result = await assistantReview("projet","devis",{theme:"pose", reference:"ancien"},signal);
  expect(result.observations[0].constat).toContain("Plage observée de " + expected + " à " + expected);
});
it.each(["Tube","Tube POSE SEULE"])("rapproche le libellé de pose de l'export DPGF sans doubler la mention (%s)", async title => {
  mocks.items.mockResolvedValue([{...line,title,line_nature:"pose_only",unit_price_ht_cents:0}]);
  const {facts} = await reviewDraft(member,{...scope,query:{theme:"offre"}});
  expect(facts?.labels).toEqual(["Tube POSE SEULE"]);
  expect(facts?.rows?.[0].label).toBe("Tube POSE SEULE");
});

it("regroupe les composants imbriqués du kit brut avant remise et compte ses postes à préciser", async () => {
  const kit = {item_type:"section", id:"00000000-0000-4000-8000-000000000002", title:"Collecteur", parent_id:null, source_metadata:{kit_metier:true}};
  const nested = {item_type:"section", id:"00000000-0000-4000-8000-000000000003", title:"Branche", parent_id:kit.id};
  mocks.access.mockResolvedValue({project,version:{...version,discount_bp:1000}});
  mocks.items.mockResolvedValue([kit,nested,{...line,parent_id:kit.id},
    {...line,id:"00000000-0000-4000-8000-000000000004",parent_id:nested.id,quantity:2},
    {...line,id:"00000000-0000-4000-8000-000000000005",parent_id:nested.id,pricing_status:"not_priced",unit_price_ht_cents:null}]);
  const {facts} = await reviewDraft(member,{...scope,query:{theme:"offre"}});
  expect(facts?.labels).toEqual(["Collecteur"]);
  expect(facts?.rows).toEqual([{number:"01",id:kit.id,label:"Collecteur (avant remise) — Total partiel : 1 poste à préciser",quantity:null,pu:null,gross:15000}]);
  expect(facts?.totalCents).toBe(13500);
  const review = await reviewDraft(member,{...scope,query:{theme:"ensembles"}});
  const summary = review.report.observations.find(row=>row.titre==="Collecteur");
  expect(summary?.constat).toMatch(/3 composant.*150,00/);
  expect(summary?.constat).toContain("Prix manquant");

});

it("classe avant la pagination et distingue les prix absents, les quantités nulles et les impacts qui se recouvrent", async () => {
  const unpriced = (count: number, quantity: number) => Array.from({ length: count }, (_, position) => ({
    ...line, id: crypto.randomUUID(), title: "Accessoire fictif " + quantity + "-" + position, quantity,
    line_nature: "supply_only", h_mo_per_unit: 0, unit_price_ht_cents: 0, pu_ht_cents: 0, line_total_ht_cents: 0,
  }));
  const withQuantity = unpriced(29, 3.5), withoutQuantity = unpriced(37, 0);
  const target = { ...line, title: "Tube cuivre DN 20", pu_ht_cents: 2500, line_total_ht_cents: 10000 };
  mocks.items.mockResolvedValue([...withoutQuantity, target, ...withQuantity]);
  mocks.sources.mockImplementation(() => {
    const dossier = dossierReview();
    dossier.demands = [
      { kind: "DPGF", title: target.title, source: "Fichier", quantity: 6, unit: "m", access: {} },
      { kind: "Métré", title: target.title, source: "Liste", quantity: 7, unit: "m", access: {} },
    ];
    return dossier;
  });
  const input = { ...scope, token: version.updated_at, memberReview: true, query: { theme: "avant_envoi" as const } };
  const { report, details } = await reviewDraft(member, input);
  expect(report.observations.map(c => c.ligne)).toEqual(withQuantity.slice(0, 24).map(i => i.id));
  expect(report.bilan?.alertes).toBe(66);
  expect(details).toMatchObject({ largest: 7500,
    groups: { quantified: { start: 0, count: 29 }, estimated: { start: 29, count: 2 }, zero: { count: 37 } } });
  const page = async (debut: number) => (await reviewDraft(member, { ...input, query: {
    ...input.query, debut, empreinte: report.empreinte,
  } })).report;
  expect((await page(29)).observations.slice(0, 2).map(c => c.impactHtCentimes)).toEqual([7500, 5000]);
  const zero = await page(details!.groups.zero.start);
  expect(zero.observations[0].proposition).toContain("Justificatif à retrouver");
  expect(details!.groups.unknown.count).toBe(0);
  expect(zero.observations.map(c => c.ligne)).toEqual(withoutQuantity.slice(0, 24).map(i => i.id));
  expect((await page(zero.suite!)).observations.map(c => c.ligne)).toEqual(withoutQuantity.slice(24).map(i => i.id));
  expect((await reviewDraft(member, { ...input, memberReview: false })).details).toBeUndefined();
});

it("classe la pose sans taux et sans PU avec les lignes quantifiées sans prix en conservant la cause", async () => {
  mocks.items.mockResolvedValue([{ ...line, line_nature: "pose_only", unit_price_ht_cents: 0, labor_role_id: null }]);
  mocks.sources.mockResolvedValue(dossierReview());
  const { report, details } = await reviewDraft(member, { ...scope, token: version.updated_at,
    memberReview: true, query: { theme: "avant_envoi" } });
  expect(details?.groups.quantified.count).toBe(1);
  expect(report.observations).toHaveLength(1);
  expect(report.observations[0].titre).toContain("Taux horaire manquant");
});
