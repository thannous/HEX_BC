import { act, cleanup, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEstimateEditorResponseFixture } from "@/test/fixtures/estimate-editor-response";
import { useEstimateEditorPasteController } from "@/hooks/useEstimateEditorPasteController";
import { registerEstimateEditorMutations, runEstimateEditorMutation } from "@/lib/estimates/editor-mutations";
import type { EstimateVersionRow, EditorEstimateItem } from "@/lib/estimates/editor-items";
import { createRef, useLayoutEffect, type ComponentProps } from "react";
import { useEstimateEditorSettingsDrawer } from "@/hooks/useEstimateEditorSettingsDrawer";
import { EstimateV3SettingsSection } from "@/components/estimates/v3/EstimateV3SettingsSection";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { EstimateLineFocusContext, GridSelectionContext } from "./estimate-line-focus-context";
import { useGridNavigation } from "@/hooks/useGridNavigation";
import { useEstimateAssistantSelection, useEstimateAssistantTools } from "../hooks/useEstimateAssistantTools";
import { isComparableSupplierLine } from "./selected-grid-offer";
import { supplierComparisonDatabase, VERSION, savedLine, revision, KEPT_PRICE } from "@/test/fixtures/supplier-comparison";
import { getEstimateSupplierComparisons } from "@/lib/estimates/supplier-comparison-server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { freezeReference, withBasis } from "@/lib/estimates/offer-basis";
import { EstimatePageTools } from "./EstimatePageTools";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("@/lib/feature-flags", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/feature-flags")>(),
  getFeatureFlagValueForTenant: vi.fn().mockResolvedValue(null),
  getStalePriceDaysForTenant: vi.fn().mockResolvedValue(90),
}));

const router = vi.hoisted(() => ({ push: vi.fn() }));
const mocks = vi.hoisted(() => ({ push: vi.fn(), plan: vi.fn(), events: vi.fn(), gating: vi.fn(), comparison: vi.fn(), jobs: vi.fn() }));
vi.mock("@/app/dashboard/_actions/assistant-workflows", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/app/dashboard/_actions/estimate-takeoff", () => ({ readEstimateLineTakeoffPlan: mocks.plan }));
vi.mock("@/lib/estimates/version-events-client", () => ({ fetchEstimateVersionEvents: mocks.events }));
vi.mock("@/lib/estimates/version-lifecycle-client", () => ({ fetchEstimateSendGating: mocks.gating }));
vi.mock("@/lib/takeoff/client", () => ({ fetchAllTakeoffDpgfQuantities: mocks.comparison, listTakeoffJobs: mocks.jobs }));

const version = "00000000-0000-4000-8000-000000000001";
const ligne = "00000000-0000-4000-8000-000000000002";
const autre = "00000000-0000-4000-8000-000000000003";
const tools = new Map<string, WebMcpTool>();
const run = (name: string, input: object = {}) => tools.get(name)!.execute(input, { signal: new AbortController().signal });
const settings = vi.fn();

type Props = ComponentProps<typeof EstimatePageTools>;
let meta: Props["meta"];
let mount: ReturnType<typeof render>;
let versionId = version;
let token: string;
let role: Props["role"];
const gridSelection: Props["gridSelection"] = { current: null };
const lineFocus = createRef<Props["showLine"]>();
const gridColumns: Props["gridColumns"] = { current: new Set() };
const offerCache: NonNullable<Props["offerCache"]> = { current: {} };

const pasteProposal = { current: vi.fn() };
const proposeExclusions = vi.fn();

function DuringLayout({ read }: { read?: () => void }) {
  useLayoutEffect(() => { read?.(); }, [read]);
  return null;
}

function editor(canReadSendControl = true, duringLayout?: () => void, conversionPending = false) {
  return <><input aria-label="Quantité" /><input type="checkbox" aria-label="Sélectionner la ligne" /><EstimatePageTools comparableLine={{ current: item => isComparableSupplierLine(item, conversionPending) }} gridSelection={gridSelection} canReadSendControl={canReadSendControl} role={role} pasteProposal={pasteProposal} proposeExclusions={proposeExclusions} meta={meta} versionId={versionId} gridColumns={gridColumns} offerCache={offerCache}
    showLine={id => lineFocus.current?.(id) ?? false} /><DuringLayout read={duringLayout} /></>;
}

beforeEach(async () => {
  history.replaceState(null, "", `/dashboard/estimates/${version}/edit`);
  Object.defineProperty(document, "modelContext", { configurable: true, value: {
    registerTool(tool: WebMcpTool, { signal }: { signal: AbortSignal }) {
      tools.set(tool.name, tool);
      signal.addEventListener("abort", () => tools.delete(tool.name));
    },
  } });
  role = "engineer";
  versionId = version;
  token = "2026-10-01T10:00:00Z";
  gridSelection.current = null;
  gridColumns.current = new Set(["supplier", "k_mo", "k_fo", "marque", "ds"]);
  offerCache.current = {};
  meta = {
    getVersionToken: () => token,
    drawerProps: { isAdmin: true },
    editorTableProps: { laborRoles: [], items: [{ id: ligne, item_type: "line", title: "Sol", quantity: 3, source_provider: "dpgf",
      source_metadata: { mapped_row_id: autre }, unit_price_ht_cents: 138, k_fo: 1.2 }, { id: autre, item_type: "section", title: "Toiture" }] },
    toolbarProps: { projectName: "Atelier", versionNumber: 4, status: "draft" },
    summaryBarProps: { taxRateBp: 550, currency: "EUR", onOpenSettings: settings, totals: { saleTotalCents: 100, roundedTtcCents: 120, taxCents: 20, appliedMarginMultiplier: 1.25 } },
  } as unknown as ComponentProps<typeof EstimatePageTools>["meta"];
  mount = render(editor());
  await waitFor(() => expect(tools.size).toBe(13));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "modelContext");
});

const comparisonTool = "comparer_offres_fournisseurs";

// Production offer identifiers are UUIDs (TI-746, review 1, findings 11 and 14): the bound is measured with them.
const offerId = (name: string) => `5f0c7a1e-0d4b-4c3a-9e2f-${Array.from(name).reduce((sum, letter) => sum * 31 + letter.charCodeAt(0), 7).toString(16).slice(-12).padStart(12, "0")}`;
function supplierOffer(name: string, price: number, conditions: object = {}, reference = name + "-1") {
  return { supplier_price_id: offerId(name), supplier_name: name, supplier_reference: reference,
    unit: "m²", currency: "EUR", adjusted_unit_price_cents: price, unit_price_cents: price, ...conditions };
}

function comparisonFixture(offers: ReturnType<typeof supplierOffer>[], retained: string | null = null, savedCost = 320, revision = token, quantity = 80, serverUnit: string | null = "m²") {
  Object.assign(meta.editorTableProps.items[0], { quantity, description: "m²", unit_price_ht_cents: 320,
    selected_supplier_price_id: retained });
  const reply = () => Response.json({ data: { comparisons: [{ item_id: ligne, quantity, unit: serverUnit,
    selected_supplier_price_id: retained, unit_price_ht_cents: savedCost, versionUpdatedAt: revision, alternatives: offers }] } });
  const fetcher = vi.fn(async () => reply());
  vi.stubGlobal("fetch", fetcher);
  return { fetcher, reply };
}

it("compare la ligne implicite en lecture seule et chiffre l’économie sur le coût retenu", async () => {
  meta.editorTableProps.isReadOnly = true;
  gridColumns.current = new Set();
  gridSelection.current = { selected: { id: ligne, label: "Sol" }, checked: [ligne] };
  const { fetcher } = comparisonFixture([
    supplierOffer("Lot", 50, { min_quantity: 150 }), supplierOffer("Nord", 200), supplierOffer("Sud", 350),
    supplierOffer("Barres", 40, { unit: "barre" }),
  ], offerId("Sud"));
  const result = await run(comparisonTool);
  const eur = (value: string) => value + "\u00a0€";
  expect(result).toEqual({ ligne, libelle: "Sol", quantite: 80, unite: "m²",
    offre_retenue: { fournisseur: "Sud", ref: "Sud-1", pu_ht: eur("3,20") },
    moins_chere: { fournisseur: "Nord", ref: "Nord-1" }, economie_ht: eur("96,00"),
    lignes: [
      { offre: offerId("Nord"), fournisseur: "Nord", ref: "Nord-1", pu_ht: eur("2,00"), total_ht: eur("160,00") },
      { offre: offerId("Sud"), fournisseur: "Sud", ref: "Sud-1", pu_ht: eur("3,50"), total_ht: eur("280,00") },
      { offre: offerId("Lot"), fournisseur: "Lot", ref: "Lot-1", pu_ht: eur("0,50"), total_ht: null, applicable: false, motif: "Minimum 150 m²" },
      { offre: offerId("Barres"), fournisseur: "Barres", ref: "Barres-1", pu_ht: eur("0,40"), unite: "barre", total_ht: null, applicable: false, motif: "Unité différente du devis" },
    ], autres: 0, indication: "Aucun choix enregistré. Le chiffreur choisit dans le comparateur." });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(`/api/estimates/${version}/supplier-comparisons`,
    expect.objectContaining({ method: "POST", body: JSON.stringify({ item_ids: [ligne] }), signal: expect.any(AbortSignal) }));
});

it("borne les offres et ne chiffre aucune économie sans offre retenue", async () => {
  comparisonFixture(Array.from({ length: 10 }, (_, index) => supplierOffer(String(index), 200, { updated_at: `2026-01-${String(index + 1).padStart(2, "0")}` })));
  const result = await run(comparisonTool, { ligne }) as { lignes: object[] };
  expect(result).toMatchObject({ offre_retenue: null, economie_ht: null, moins_chere: { fournisseur: "9" }, autres: 2 });
  expect(result.lignes).toHaveLength(8);
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(1500);
});

it("garde au moins huit offres réelles, avec leur identifiant, sous la borne", async () => {
  const names = ["Cedeo", "Rexel", "Point P", "Frans Bonhomme", "Sanitaire Pro", "Brossette", "Richardson", "Descours"];
  comparisonFixture(names.map((name, index) => supplierOffer(name, 1_250 + index * 37, { updated_at: "2026-11-20T08:00:00Z" },
    `${name.slice(0, 3).toUpperCase()}-${458_721 + index}-DN${20 + index * 5}`)));
  Object.assign(meta.editorTableProps.items[0], { title: "Tube multicouche fictif Ø20 en couronne de 100 m, posé sous fourreau" });
  const result = await run(comparisonTool, { ligne }) as { lignes: { offre: string }[]; autres: number };
  expect(result.lignes.length).toBeGreaterThanOrEqual(8);
  expect(result.lignes.map(({ offre }) => offre)).toEqual(names.map(offerId));
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(1500);
});

it("refuse une ligne en création avant de demander ses prix", async () => {
  const { fetcher } = comparisonFixture([supplierOffer("Est", 200)]);
  Object.assign(meta.editorTableProps.items[0], { _pendingCreate: true });
  expect(await run(comparisonTool, { ligne })).toMatchObject({ erreur: expect.stringMatching(/enregistrement de la ligne/) });
  expect(fetcher).not.toHaveBeenCalled();
});

it("demande de recharger si le coût enregistré diffère des 3,20 € affichés", async () => {
  comparisonFixture([supplierOffer("Nord", 200), supplierOffer("Sud", 320)], offerId("Sud"), 250);
  expect(await run(comparisonTool, { ligne })).toEqual({ ligne, libelle: "Sol", erreur: expect.stringMatching(/rechargez/i) });
});

it("refuse de chiffrer quand une sauvegarde arrive pendant la lecture des conditions", async () => {
  const updated = "2026-11-10T08:00:00.000001Z";
  const fake = supplierComparisonDatabase(false, (query, tables) => {
    if (query.table === "supplier_pricebook" && query.columns?.includes("min_quantity")) {
      tables.estimate_items[0].unit_price_ht_cents = 250;
      tables.estimate_versions[0].updated_at = updated;
    }
  });
  const line = { ...savedLine, quantity: 80, description: "m²", unit_price_ht_cents: 320 };
  Object.assign(fake.tables.estimate_items[0], line);
  for (const offer of fake.tables.supplier_pricebook) {
    Object.assign(offer, { unit: "m²", unit_price_cents: offer.id === KEPT_PRICE ? 200 : 320 });
  }
  vi.mocked(createSupabaseServerClient).mockResolvedValue(fake.supabase as never);
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const data = await getEstimateSupplierComparisons(VERSION, JSON.parse(String(init.body)).item_ids);
    expect(data.comparisons[0].unit_price_ht_cents).toBe(320);
    return Response.json({ data });
  });
  Object.assign(meta.editorTableProps.items[0], line);
  versionId = VERSION;
  token = revision;
  history.replaceState(null, "", `/dashboard/estimates/${VERSION}/edit`);
  mount.rerender(editor());
  await waitFor(() => expect(tools.has(comparisonTool)).toBe(true));
  expect(await run(comparisonTool, { ligne: line.id })).toEqual({
    ligne: line.id, libelle: line.title, erreur: expect.stringMatching(/rechargez/i),
  });
});

it("compare une ligne v3 sans unit_code dans l’unité vide du panneau", async () => {
  comparisonFixture([supplierOffer("Barres", 40, { unit: "barre" })], null, 320, token, 80, null);
  Object.assign(meta, { v3Grid: { lines: new Map() } });
  meta.editorTableProps.items[0].unit_code = null;
  expect(await run(comparisonTool, { ligne })).toMatchObject({ unite: "u",
    moins_chere: { fournisseur: "Barres" }, lignes: [{ unite: "barre", total_ht: "32,00\u00a0€" }] });
});

it("refuse la comparaison d’une ligne v3 sans unit_code quand le serveur lui lit une unité", async () => {
  comparisonFixture([supplierOffer("Barres", 40, { unit: "barre" })], null, 320, token, 80, "barre");
  Object.assign(meta, { v3Grid: { lines: new Map() } });
  Object.assign(meta.editorTableProps.items[0], { unit_code: null, description: "barre" });
  expect(await run(comparisonTool, { ligne })).toMatchObject({ erreur: expect.stringMatching(/rechargez/i) });
});

it("arrondit montant et économie comme le moteur du devis : au pair avant la v3, au demi supérieur en v3", async () => {
  comparisonFixture([supplierOffer("Nord", 299), supplierOffer("Sud", 320)], offerId("Sud"), 320, token, 1.5);
  expect(await run(comparisonTool, { ligne })).toMatchObject({ economie_ht: "0,32\u00a0€", lignes: [{ total_ht: "4,48\u00a0€" }, {}] });
  Object.assign(meta, { v3Grid: { lines: new Map() } });
  comparisonFixture([supplierOffer("Nord", 299), supplierOffer("Sud", 320)], offerId("Sud"), 320, token, 1.5, null);
  meta.editorTableProps.items[0].unit_code = null;
  expect(await run(comparisonTool, { ligne })).toMatchObject({ economie_ht: "0,31\u00a0€", lignes: [{ total_ht: "4,49\u00a0€" }, {}] });
});

it("raccourcit la liste des huit noms longs et compte les offres au-delà de 1 500 caractères", async () => {
  const names = Array.from({ length: 8 }, (_, i) => String(i) + "a".repeat(59));
  comparisonFixture(names.map(name => supplierOffer(name, 100)));
  const result = await run(comparisonTool, { ligne }) as { lignes: { fournisseur: string }[]; autres: number };
  expect(result.lignes.length).toBeGreaterThan(0);
  expect(result.lignes.length).toBeLessThan(8);
  expect(result.lignes.map(row => row.fournisseur)).toEqual(names.slice(0, result.lignes.length));
  expect(result.autres).toBe(8 - result.lignes.length);
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(1500);
});

it("refuse de charger les prix pendant la conversion de la grille", async () => {
  const { fetcher } = comparisonFixture([supplierOffer("Est", 200)]);
  mount.rerender(editor(true, undefined, true));
  expect(await run(comparisonTool, { ligne })).toMatchObject({ erreur: expect.stringMatching(/conversion en cours/) });
  expect(fetcher).not.toHaveBeenCalled();
});

it("rend un prix nul et son motif quand le fournisseur n’a communiqué aucun prix", async () => {
  comparisonFixture([supplierOffer("Est", 0, { unit_price_cents: null })]);
  expect(await run(comparisonTool, { ligne })).toMatchObject({ moins_chere: null,
    lignes: [{ fournisseur: "Est", pu_ht: null, applicable: false, motif: "Prix de l'offre à vérifier" }] });
});

it("refuse la comparaison implicite après un changement de sélection", async () => {
  const { fetcher, reply } = comparisonFixture([supplierOffer("Est", 200)]);
  gridSelection.current = { selected: { id: ligne, label: "Sol" }, checked: [] };
  const deferred = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(deferred.promise);
  const reading = run(comparisonTool);
  gridSelection.current = null;
  deferred.resolve(reply());
  expect(await reading).toMatchObject({ erreur: expect.stringMatching(/sélection a changé/) });
});

it("retire le comparateur et ses prix quand le membre perd l’accès à la version", async () => {
  const { fetcher, reply } = comparisonFixture([supplierOffer("Est", 200)]);
  const deferred = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(deferred.promise);
  const reading = run(comparisonTool, { ligne });
  mount.rerender(editor(false));
  await waitFor(() => expect(tools.has("ouvrir_reglages_devis")).toBe(true));
  expect(tools.has(comparisonTool)).toBe(false);
  deferred.resolve(reply());
  expect(await reading).toMatchObject({ erreur: expect.any(String) });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("refuse une comparaison si la quantité de la grille change pendant la lecture", async () => {
  const { fetcher, reply } = comparisonFixture([supplierOffer("Est", 200)]);
  const deferred = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(deferred.promise);
  const reading = run(comparisonTool, { ligne });
  meta.editorTableProps.items[0].quantity = 81;
  deferred.resolve(reply());
  expect(await reading).toMatchObject({ erreur: expect.stringMatching(/devis a changé/) });
});

it("lit les totaux affichés et compte uniquement les lignes", async () => {
  expect(await run("lire_devis")).toMatchObject({ affaire: "Atelier", version: 4, marge: "25%", ht: expect.stringContaining("1,00"), lignes: 1 });
});
it("filtre le libellé et exclut une section", async () => {
  expect(await run("filtrer_lignes_devis", { texte: "SOL" })).toEqual({ lignes: [{ ligne, libelle: "Sol", quantite: 3 }], autres: 0 });
  expect(await run("filtrer_lignes_devis", { texte: "Toiture" })).toEqual({ lignes: [], autres: 0 });
});
function SelectionGrid({ checked }: { checked: string[] }) {
  const items = meta.editorTableProps.items.filter(item => item.item_type === "line");
  const byId = new Map(items.map(item => [item.id, item]));
  const rows = items.map(item => ({ rowId: item.id, columnKeys: ["title", "quantity"] }));
  const navigation = useGridNavigation({ rows });
  useEstimateAssistantSelection({ versionId, navigation, selectedLineIdList: checked, itemById: byId,
    itemByClientKey: byId, visibleLineIds: new Set(byId.keys()) });
  useEstimateAssistantTools({ versionId, rows, navigation, itemById: byId, itemByClientKey: byId, isReadOnly: false,
    quickFilteredItems: items, qualityFilter: "all_lines", missingPrices: 0, qualityFlagsByItemId: {}, collapsedSectionIds: new Set(),
    itemsByParent: new Map(), isComparable: () => false, compareSuppliers: vi.fn(), onQualityFilterChange: vi.fn(),
    onSearchChange: vi.fn(), expandSection: vi.fn() });
  return items.map(item => <div key={item.id} role="row">
    <div {...navigation.getCellProps({ rowId: item.id, columnKey: "title" })}>{item.title}</div>
    <div {...navigation.getCellProps({ rowId: item.id, columnKey: "quantity" })}>{item.quantity}</div>
  </div>);
}
const selectionGrid = (checked: string[]) => <GridSelectionContext value={gridSelection}>
  <EstimateLineFocusContext value={lineFocus}><SelectionGrid checked={checked} /></EstimateLineFocusContext>
</GridSelectionContext>;

it("lit la cellule choisie sans assistant et refuse un plan devenu périmé même après retour à la première ligne", async () => {
  meta.editorTableProps.items.push({ ...meta.editorTableProps.items[0], id: version, title: "Mur" });
  const grid = render(selectionGrid([]));
  expect(await run("lire_ligne_devis")).toHaveProperty("erreur");
  const sol = grid.getByRole("gridcell", { name: "Sol" });
  const mur = grid.getByRole("gridcell", { name: "Mur" });
  fireEvent.mouseDown(sol);
  expect(await run("lire_source_quantite")).toMatchObject({ ligne, libelle: "Sol", import_dpgf: { ligne: autre } });
  const plan = Promise.withResolvers<object>();
  mocks.plan.mockReturnValueOnce(plan.promise);
  const request = run("ouvrir_metre_ligne");
  fireEvent.mouseDown(mur);
  fireEvent.mouseDown(sol);
  plan.resolve({ ok: true, href: "/plan" });
  expect(await request).toEqual({ ligne, libelle: "Sol", erreur: expect.stringMatching(/sélection a changé/i) });
  expect(router.push).not.toHaveBeenCalled();
  grid.rerender(selectionGrid([version]));
  expect(await run("lire_ligne_devis")).toMatchObject({ ligne: version, libelle: "Mur" });
  expect(await run("ouvrir_ligne_devis", { ligne })).toEqual({ ligne, libelle: "Sol" });
});

it("retrouve les lignes cochées même quand la lecture implicite est ambiguë", async () => {
  const second = { ...meta.editorTableProps.items[0], id: version, title: "Sol annexe" };
  const pendingLine = { ...second, id: "tmp:" + crypto.randomUUID(), _pendingCreate: true, title: "Sol provisoire" };
  meta.editorTableProps.items.push(second, { ...second, id: crypto.randomUUID(), title: "Sol libre" }, pendingLine);
  render(selectionGrid([ligne, version, pendingLine.id]));
  expect(await run("lire_ligne_devis")).toHaveProperty("erreur");
  expect(await run("filtrer_lignes_devis", { cochees: true })).toEqual({ lignes: [
    { ligne, libelle: "Sol", quantite: 3 }, { ligne: version, libelle: "Sol annexe", quantite: 3 },
  ], autres: 0 });
  expect(await run("filtrer_lignes_devis", { texte: "provisoire" })).toEqual({ lignes: [], autres: 0 });
});

it("retrouve une destination par numéro ou titre et compte les sections restantes hors kits", async () => {
  const root = { ...meta.editorTableProps.items[1], parent_id: null, position: 0 };
  const child = { ...root, id: version, parent_id: root.id, title: "Lot zinc" };
  const kit = { ...child, id: ligne, position: 1, title: "Lot kit", source_metadata: { kit_metier: true } };
  const others = Array.from({ length: 8 }, (_, i) => ({ ...child, id: crypto.randomUUID(), position: 2 + i, title: "Travaux" }));
  meta.editorTableProps.items = [kit, { ...child, id: crypto.randomUUID(), parent_id: kit.id }, child, root, ...others];
  expect(await run("lister_sections_devis", { texte: "LOT" })).toEqual({
    lignes: [{ section: version, numero: "01.1", titre: "Lot zinc", niveau: 2 }], autres: 0,
  });
  expect(await run("lister_sections_devis", { texte: "01.10" })).toEqual({
    lignes: [{ section: others[7].id, numero: "01.10", titre: "Travaux", niveau: 2 }], autres: 0,
  });
  const page = await run("lister_sections_devis") as { lignes: { section: string }[]; autres: number };
  expect(page.lignes.map(row => row.section)).toEqual([root.id, child.id, ...others.slice(0, 6).map(item => item.id)]);
  expect(page.autres).toBe(2);
});

it("compare le seul métré de l’affaire ou rend les choix disponibles", async () => {
  meta.projectId = autre;
  const jobs = ["pending", "processing", "completed", "failed", "canceled", "applied", "applied", "completed"]
    .map((status, i) => ({ id: crypto.randomUUID(), source_file_name: "Plan " + i, status, estimate_version_id: autre }));
  mocks.jobs.mockResolvedValueOnce({ jobs: [], pagination: { total: 0 } })
    .mockResolvedValueOnce({ jobs, pagination: { total: 10 } })
    .mockResolvedValueOnce({ jobs: [jobs[2]], pagination: { total: 1 } });
  expect(await run("comparer_devis_metre")).toHaveProperty("erreur");
  expect(await run("comparer_devis_metre")).toEqual({ erreur: expect.stringContaining("metre"), autres: 2,
    lignes: jobs.map(job => ({ metre: job.id, nom: job.source_file_name, statut: job.status })) });
  expect(mocks.comparison).not.toHaveBeenCalled();
  mocks.comparison.mockResolvedValueOnce({ rows: [] });
  expect(await run("comparer_devis_metre")).toEqual({ lignes: [], autres: 0 });
  expect(mocks.jobs).toHaveBeenCalledWith({ project_id: autre, limit: 8 }, { signal: expect.any(AbortSignal) });
  expect(mocks.comparison).toHaveBeenCalledWith(jobs[2].id, version, { signal: expect.any(AbortSignal) });
});
it("explique le refus du rapprochement quand le seul métré n’est pas rattaché à la version affichée", async () => {
  meta.projectId = autre;
  mocks.jobs.mockResolvedValueOnce({ jobs: [{ id: ligne, estimate_version_id: autre }], pagination: { total: 1 } });
  const client = await vi.importActual<typeof import("@/lib/takeoff/client")>("@/lib/takeoff/client");
  mocks.comparison.mockImplementationOnce(client.fetchAllTakeoffDpgfQuantities);
  const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: false, error: {
    code: "CONFLICT", details: { version_id: version, job_id: ligne },
  } }, { status: 409 }));
  vi.stubGlobal("fetch", fetcher);
  expect(await run("comparer_devis_metre")).toEqual({ erreur: expect.stringMatching(/pas rattaché à la version affichée/) });
  expect(fetcher).toHaveBeenCalledWith(`/api/takeoff/jobs/${ligne}/dpgf-compare?version_id=${version}&mode=lecture`,
    expect.objectContaining({ method: "GET", headers: { Accept: "application/vnd.mergeone.dpgf-quantities+json" } }));
});
it("lit les composantes de prix de la ligne", async () => {
  expect(await run("lire_ligne_devis", { ligne })).toMatchObject({ coefficient_fo: 1.2, fourniture_unitaire: expect.stringContaining("1,38") });
});
it("retrouve la ligne du mapping DPGF", async () => {
  expect(await run("lire_source_quantite", { ligne })).toMatchObject({ origine: "dpgf", import_dpgf: { ligne: autre } });
});
it("compare les quantités de la ligne rapprochée", async () => {
  mocks.comparison.mockResolvedValue({ rows: [{ line_id: ligne, retained_quantity: 5 }] });
  expect(await run("comparer_devis_metre", { metre: autre })).toMatchObject({ lignes: [{ devis: 3, retenue: 5 }] });
  expect(mocks.comparison).toHaveBeenCalledWith(autre, version, { signal: expect.anything() });
});
it("compare à la saisie en cours même si elle change pendant le chargement du métré", async () => {
  const request = Promise.withResolvers<{ rows: { line_id: string; retained_quantity: number | null }[] }>();
  mocks.comparison.mockReturnValueOnce(request.promise);
  const result = run("comparer_devis_metre", { metre: autre });
  expect(mocks.comparison).toHaveBeenCalledTimes(1);
  meta.editorTableProps.items[0].quantity = 4;
  request.resolve({ rows: [{ line_id: ligne, retained_quantity: 3 }] });
  expect(await result).toEqual({ lignes: [{ ligne, libelle: "Sol", devis: 4, retenue: 3 }], autres: 0 });
});

it("rapporte le changement de section entre les versions demandées", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ data: { currentVersionId: version, previousVersionId: autre, previousVersionLabel: "V3", changelog: {
    summary: { deltaHtCents: 250, deltaTtcCents: 300 }, sections: [{ label: "Sol", deltaHtCents: 250, changes: [{ designation: "Dalle", changeType: "added", entityType: "line" }] }],
  } } }));
  vi.stubGlobal("fetch", fetcher);
  expect(await run("expliquer_ecart_versions", { version_precedente: autre })).toMatchObject({ lignes: [{ libelle: "Dalle", changement: "added", ecart_ht_section: expect.stringContaining("2,50") }] });
  expect(fetcher).toHaveBeenCalledWith(`/api/estimates/${version}/changelog?compare=${autre}`, { signal: expect.anything() });
});
it("retire la déclaration et refuse une ancienne référence après perte du droit", async () => {
  const prior = tools.get("lire_blocages_envoi")!;
  let reading: Promise<object> | undefined;
  mount.rerender(editor(false, () => { reading = prior.execute({}, { signal: new AbortController().signal }); }));
  await waitFor(() => expect(tools.size).toBe(11));
  await act(async () => {});
  expect(tools.has(prior.name)).toBe(false);
  expect(await reading).toHaveProperty("erreur");
  expect(mocks.gating).not.toHaveBeenCalled();
});

it("rapporte les contrôles du devis demandé", async () => {
  const block = { itemIds: [ligne], key: "missing_price", category: "estimate_quality", severity: "blocking", label: "Prix absent", count: 1 };
  const warning = { itemIds: [], key: "missing_pdf", severity: "warning", label: "PDF absent", count: 1 };
  const neverForced = { itemIds: [], key: "excluded_without_reason", severity: "blocking", label: "Exclusion sans motif", count: 2 };
  mocks.gating.mockResolvedValue({ draft: true, versionUpdatedAt: token.replace("Z", "+00:00"), blockingFlags: [block, neverForced], warningFlags: [warning] });
  expect(await run("lire_blocages_envoi")).toEqual({ envoi_possible: false, brouillon: true, bloquants: [
    { libelle: "Prix absent", nombre: 1, forcage: "Peut être forcé par un administrateur" },
    { libelle: "Exclusion sans motif", nombre: 2, forcage: "Ne peut pas être forcé" },
  ], avertissements: [{ libelle: "PDF absent", nombre: 1 }], autres: 0 });
  expect(await run("lire_blocages_envoi", { inclure_lignes: true })).toMatchObject({
    bloquants: [{ lignes: [{ ligne, libelle: "Sol" }], autres_lignes: 0 }, { libelle: "Exclusion sans motif" }],
  });
  expect(mocks.gating).toHaveBeenCalledWith(version, expect.any(AbortSignal));
});
it("tient compte des modifications enregistrées dans un autre onglet", async () => {
  const client = await vi.importActual<typeof import("@/lib/estimates/version-lifecycle-client")>("@/lib/estimates/version-lifecycle-client");
  const remote = { canSend: false, draft: true, versionUpdatedAt: token, checkedAt: token, stalePriceDays: 30,
    blockingFlags: [{ item_ids: ["00000000-0000-4000-8000-000000000004"], key: "missing_price", category: "estimate_quality", severity: "blocking",
      label: "Prix absent", description: "Renseigner le prix.", count: 1 }], warningFlags: [] };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect([url, init.method]).toEqual([`/api/estimates/${version}/gating`, "GET"]);
    return Response.json({ data: { gating: remote } });
  });
  mocks.gating.mockImplementation(client.fetchEstimateSendGating);
  expect(await run("lire_blocages_envoi", { inclure_lignes: true })).toEqual({ erreur: expect.stringMatching(/rechargez/i) });
  expect(await run("lire_blocages_envoi")).toEqual({ erreur: expect.stringMatching(/rechargez/i) });
  remote.blockingFlags = [];
  remote.versionUpdatedAt = "2026-10-01T10:01:00Z";
  expect(await run("lire_blocages_envoi")).toEqual({ erreur: expect.stringMatching(/rechargez/i) });
  remote.draft = false;
  expect(await run("lire_blocages_envoi")).toEqual({ brouillon: false, envoi_possible: false });
});

it("lit le contrôle quand la case cochée garde le focus", async () => {
  const checkbox = mount.getByRole("checkbox");
  checkbox.click();
  checkbox.focus();
  mocks.gating.mockResolvedValue({ draft: true, versionUpdatedAt: token, blockingFlags: [], warningFlags: [] });
  expect(await run("lire_blocages_envoi")).toMatchObject({ brouillon: true, envoi_possible: true });
  expect(checkbox).toBeChecked();
  expect(checkbox).toHaveFocus();
});

it("borne les événements du plus récent au plus ancien", async () => {
  mocks.events.mockResolvedValue(Array.from({ length: 10 }, (_, i) => ({ occurredAt: `2026-01-${String(i+1).padStart(2, "0")}`, eventType: "sent" })));
  const result = await run("lire_historique_devis") as { lignes: { date: string }[]; autres: number };
  expect(result.lignes[0].date).toBe("2026-01-10");
  expect(result.autres).toBe(2);
  expect(mocks.events).toHaveBeenCalledWith(version, { signal: expect.anything() });
});
it("protège la saisie et conserve la cellule de quantité choisie après ouverture de sa ligne", async () => {
  const grid = render(selectionGrid([]));
  const field = document.querySelector("input")!;
  field.focus();
  expect(await run("ouvrir_ligne_devis", { ligne })).toHaveProperty("erreur");
  expect(document.activeElement).toBe(field);
  field.blur();
  expect(await run("ouvrir_ligne_devis", { ligne })).toEqual({ ligne, libelle: "Sol" });
  expect(grid.getByRole("gridcell", { name: "Sol" })).toHaveFocus();
  expect(await run("lire_ligne_devis")).toHaveProperty("erreur");
  const quantity = grid.getByRole("gridcell", { name: "3" });
  fireEvent.mouseDown(quantity);
  expect(await run("ouvrir_ligne_devis")).toEqual({ ligne, libelle: "Sol" });
  expect(quantity).toHaveFocus();
  expect(await run("lire_ligne_devis")).toMatchObject({ ligne, libelle: "Sol", quantite: 3 });
});
it("amène le champ TVA v3 dans la zone visible du tiroir", async () => {
  const controller = { errors: {}, texts: {}, draft: null, taxPropagation: null } as unknown as ComponentProps<typeof EstimateV3SettingsSection>["controller"];
  Object.assign(meta.drawerProps, { v3Settings: controller });
  const scroll = vi.fn();
  function Drawer() {
    const drawer = useEstimateEditorSettingsDrawer({ settings: null, autoOpenSettingsSection: null, isLoading: false, engine3: true });
    meta.summaryBarProps.onOpenSettings = drawer.open;
    return drawer.isOpen ? <div ref={el => { if (el) el.scrollTo = scroll; }} style={{ overflowY: "auto" }}>
      <EstimateV3SettingsSection controller={controller} fallbackCurrency="EUR" isSaving={false} isReadOnly onSave={() => {}} />
    </div> : null;
  }
  render(<Drawer />);
  await act(async () => { expect(await run("ouvrir_reglages_devis", { rubrique: "tva" })).toEqual({ rubrique: "tva" }); });
  const field = document.getElementById("estimate-v3-tax-rate")!;
  vi.spyOn(field, "getBoundingClientRect").mockReturnValue({ top: 320 } as DOMRect);
  await waitFor(() => expect(scroll).toHaveBeenCalledWith({ top: 320, behavior: "smooth" }));
});
it("ouvre le plan résolu pour cette ligne", async () => {
  mocks.plan.mockResolvedValue({ ok: true, href: "/plan-exemple" });
  expect(await run("ouvrir_metre_ligne", { ligne })).toEqual({ ligne, libelle: "Sol" });
  expect(mocks.plan).toHaveBeenCalledWith(version, ligne);
  expect(router.push).toHaveBeenCalledWith("/plan-exemple");
});
it("retire les outils et interrompt une lecture en cours", async () => {
  let finish!: (value: object[]) => void;
  mocks.events.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const pending = run("lire_historique_devis");
  expect(await run("lire_devis")).toHaveProperty("erreur");
  cleanup();
  expect(tools.size).toBe(0);
  finish([]);
  expect(await pending).toHaveProperty("erreur");
});

it("retire le journal dès que le membre perd le panneau administrateur", async () => {
  const previous = tools.get("lire_historique_devis")!;
  meta = { ...meta, drawerProps: { ...meta.drawerProps, isAdmin: false } };
  mount.rerender(editor());
  await waitFor(() => expect(tools.size).toBe(12));
  expect(tools.has(previous.name)).toBe(false);
  expect(await previous.execute({}, { signal: new AbortController().signal })).toHaveProperty("erreur");
  expect(mocks.events).not.toHaveBeenCalled();
});

it("lit les nouvelles valeurs sans redéclarer les outils puis retire la version précédente", async () => {
  const previous = tools.get("lire_ligne_devis")!;
  meta = { ...meta, editorTableProps: { ...meta.editorTableProps, items: meta.editorTableProps.items.map(item => ({ ...item, quantity: 9 })) } };
  mount.rerender(editor());
  expect(tools.get(previous.name)).toBe(previous);
  expect(await run(previous.name, { ligne })).toMatchObject({ quantite: 9 });
  versionId = autre;
  history.replaceState(null, "", `/dashboard/estimates/${autre}/edit`);
  mount.rerender(editor());
  await waitFor(() => expect(tools.size).toBe(13));
  expect(await previous.execute({ ligne }, { signal: new AbortController().signal })).toHaveProperty("erreur");
  expect(await run(previous.name, { ligne })).toMatchObject({ quantite: 9 });
});

it("retire les déclarations précédentes et vérifie la capacité d’enregistrement du nouveau document", async () => {
  const previous = tools.get("lire_devis")!;
  const lookup = vi.fn(() => undefined);
  Object.defineProperty(document, "modelContext", { configurable: true, get: lookup });
  versionId = autre;
  history.replaceState(null, "", `/dashboard/estimates/${autre}/edit`);
  mount.rerender(editor());
  expect(lookup).toHaveBeenCalled();
  expect([...tools.keys()]).toEqual([]);
  expect(await previous.execute({}, { signal: new AbortController().signal })).toHaveProperty("erreur");
});

it("refuse les identifiants absents et les paramètres supplémentaires avant toute navigation", async () => {
  expect(await run("ouvrir_ligne_devis", { ligne: autre })).toHaveProperty("erreur");
  expect(await run("ouvrir_metre_ligne", { ligne: autre })).toHaveProperty("erreur");
  expect(await run("ouvrir_reglages_devis", { rubrique: "inconnue" })).toHaveProperty("erreur");
  expect(await run("ouvrir_reglages_devis", { rubrique: "tva", valeur: 0 })).toEqual({ erreur: "Paramètres invalides." });
  expect(settings).not.toHaveBeenCalled();
  expect(mocks.plan).not.toHaveBeenCalled();
});

it("reprend les montants v3, les deux taux et les coefficients et heures de la grille ventilée", async () => {
  Object.assign(meta.summaryBarProps, { v3Summary: { totalHtCents: 1999, totalTaxCents: 120, payableTtcCents: 2119,
    costSubtotalCents: 1200, taxByRate: [{ rateBp: 550 }, { rateBp: 2000 }] } });
  Object.assign(meta, { v3Grid: { lines: new Map([[ligne, { cost_ht_cents: 1200, snapshot_mo_chantier_ht_cents: 330 }]]) } });
  Object.assign(meta.editorTableProps, { isLaborSplitEnabled: true });
  Object.assign(meta.editorTableProps.items[0], { fo_provision: 1.1, k_mo: 8, k_mo_atelier: 1.4, k_mo_chantier: 1.6,
    h_mo_atelier_per_unit: 2, h_mo_chantier_per_unit: 3, h_mo_atelier: 9, selected_supplier_price_id: autre,
    selected_supplier_details: { price_id: autre, name: "Ancien", reference: "A" } });
  Object.assign(offerCache.current, { [ligne]: { alternatives: [{ supplier_price_id: autre, supplier_name: "Atelier B", supplier_reference: "B-42" }] } });
  expect(await run("lire_devis")).toMatchObject({ ht: expect.stringContaining("19,99"), montant_tva: expect.stringContaining("1,20"),
    ttc: expect.stringContaining("21,19"), marge: expect.stringContaining("7,99"), taux_tva_pct: [5.5, 20] });
  render(selectionGrid([ligne]));
  const hidden = await run("lire_ligne_devis");
  expect(hidden).toMatchObject({ coefficient_mo_chantier: 1.6, heures_chantier_par_unite: 3 });
  expect(hidden).not.toHaveProperty("heures_atelier_par_unite");
  expect(hidden).not.toHaveProperty("coefficient_mo_atelier");
  gridColumns.current = new Set([...gridColumns.current, "workshop" as const]);
  const offerTool = [...tools.values()].find(tool => /fournisseur.*référence/i.test(tool.description));
  const result = await run(offerTool!.name);
  expect(result).toMatchObject({ ligne, libelle: "Sol", coefficient_fo: 1.32, coefficient_mo_atelier: 1.4, coefficient_mo_chantier: 1.6,
    heures_atelier_par_unite: 2, heures_chantier_par_unite: 3, offre_fournisseur: { id: autre, nom: "Atelier B", reference: "B-42" } });
  expect(result).not.toHaveProperty("coefficient_mo");
});

it("distingue le fichier importé du poste de métré qui contribue à la quantité", async () => {
  Object.assign(meta.editorTableProps.items[0], { source_metadata: { mapped_row_id: autre, takeoff_item_id: ligne },
    source_file_name: "Devis.xlsx", source_page: 4, source_job_id: version });
  expect(await run("lire_source_quantite", { ligne })).toEqual({ ligne, libelle: "Sol", origine: "métré", metre: version, plan: null,
    import_dpgf: { ligne: autre, fichier: "Devis.xlsx", page: 4 }, lignes: [{ poste: ligne }], autres: 0 });
});

it.each([false,true])("lit les liaisons au devis et leur filiation DPGF, avec ou sans apport de plan (%s)",async mixed => {
  const parts = mixed ? [{job_id:version,kind:"measured",quantity:12.2,unit:"m"}] : [];
  Object.assign(meta.editorTableProps.items[0],{source_job_id:null,source_provider:"dpgf",source_file_name:"DPGF fictive.xlsx",
    source_metadata:{mapped_row_id:autre,takeoff_vertical_proof:{project_id:version,item_id:ligne,version_id:version,receipt_id:autre,
      quantity:mixed ? 38 : 26,unit:"m",plans:parts,vertical:{id:autre,revision:1,quantity:25.3,unit:"m",active:true,measure:"length",
        scope_kind:"all",shaft_number:null,shaft_label:null,verticals_count:1,left_out_count:0,lines:[]}}}});
  expect(await run("lire_source_quantite",{ligne})).toMatchObject({origine:mixed ? "plans et liaisons verticales" : "liaisons verticales",
    total_ligne:mixed ? 38 : 26,verticale:{quantite:25.3},import_dpgf:{ligne:autre,fichier:"DPGF fictive.xlsx"},
    plans:mixed ? [{metre:version,quantite:12.2}] : []});
});

it("conserve l’écart TTC d’arrondi sans ligne modifiée", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ data: { currentVersionId: version, previousVersionId: autre, previousVersionLabel: "V3",
    changelog: { sections: [], summary: { deltaHtCents: 0, deltaTtcCents: -12 } } } })));
  expect(await run("expliquer_ecart_versions")).toMatchObject({
    version_precedente: autre, libelle_version: "V3", lignes: [], ecart_ht: expect.stringContaining("0,00"), ecart_ttc: expect.stringContaining("-0,12"),
  });
  expect(fetch).toHaveBeenCalledWith(`/api/estimates/${version}/changelog`, { signal: expect.any(AbortSignal) });
});

it.each(["pending", "saving"] as const)("protège les contrôles et la sortie du devis %s", async status => {
  Object.assign(meta.toolbarProps, { hasPendingChanges: status === "pending", autoSaveStatus: status === "saving" ? "saving" : "idle" });
  expect(await run("lire_blocages_envoi")).toHaveProperty("erreur");
  expect(await run("ouvrir_metre_ligne", { ligne })).toHaveProperty("erreur");
  expect(mocks.gating).not.toHaveBeenCalled();
  expect(mocks.plan).not.toHaveBeenCalled();
});

it("ne quitte pas une révision relue pendant la résolution du métré", async () => {
  let finish!: (value: object) => void;
  mocks.plan.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const pending = run("ouvrir_metre_ligne", { ligne });
  token = "2026-10-01T10:00:02Z";
  finish({ ok: true, href: "/plan" });
  expect(await pending).toHaveProperty("erreur");
  expect(router.push).not.toHaveBeenCalled();
});

it("reste sur le devis modifié pendant la recherche du plan", async () => {
  let finish!: (value: object) => void;
  mocks.plan.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const pending = run("ouvrir_metre_ligne", { ligne });
  meta = { ...meta, toolbarProps: { ...meta.toolbarProps, hasPendingChanges: true } };
  mount.rerender(editor());
  finish({ ok: true, href: "/plan" });
  expect(await pending).toHaveProperty("erreur");
  expect(router.push).not.toHaveBeenCalled();
});

it.each(["ouvrir_metre_ligne", "lire_blocages_envoi"])("libère la consultation annulée de %s", async name => {
  mocks.plan.mockReturnValue(new Promise(() => {}));
  const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Response>>().mockReturnValue(new Promise(() => {}));
  if (name === "lire_blocages_envoi") {
    const client = await vi.importActual<typeof import("@/lib/estimates/version-lifecycle-client")>("@/lib/estimates/version-lifecycle-client");
    mocks.gating.mockImplementationOnce(client.fetchEstimateSendGating);
    vi.stubGlobal("fetch", fetcher);
  }
  const caller = new AbortController();
  const first = tools.get(name)!.execute(name === "ouvrir_metre_ligne" ? { ligne } : {}, { signal: caller.signal });
  caller.abort();
  expect(await first).toHaveProperty("erreur");
  if (name === "lire_blocages_envoi") {
    expect(fetcher).toHaveBeenCalledWith(`/api/estimates/${version}/gating`, expect.objectContaining({ method: "GET" }));
    expect(fetcher.mock.calls[0][1].signal?.aborted).toBe(true);
  }
  expect(await run("lire_devis")).toHaveProperty("affaire", "Atelier");
  expect(router.push).not.toHaveBeenCalled();
});

it("refuse la marge historique sur un devis à coefficients de vente v3", async () => {
  Object.assign(meta.drawerProps, { v3Settings: {} });
  expect(await run("ouvrir_reglages_devis", { rubrique: "marge" })).toHaveProperty("erreur");
  expect(settings).not.toHaveBeenCalled();
});

it("combine les critères de section, prix, quantité et marque", async () => {
  const id = "00000000-0000-4000-8000-000000000004";
  const first = { ...meta.editorTableProps.items[0], quantity: 0, parent_id: autre };
  const second = { ...first, id, quantity: 2, parent_id: null };
  Object.assign(meta.editorTableProps, { items: [first, second], qualityFlagsByItemId: { [ligne]: ["missing_price"] } });
  Object.assign(meta, { v3Grid: { lines: new Map([[ligne, { gross_ht_cents: 100, cost_ht_cents: 99 }],
    [id, { gross_ht_cents: 100, cost_ht_cents: 10 }]]) } });
  for (const criterion of [{ section: autre }, { sans_prix: true }, { quantite_zero: true }, { marge_sous: 5 }]) {
    expect(await run("filtrer_lignes_devis", criterion)).toMatchObject({ lignes: [{ ligne }] });
  }
});

it("écarte les contrôles d’une révision dont la sauvegarde suivante a déjà abouti", async () => {
  let answer!: (result: object) => void;
  mocks.gating.mockReturnValueOnce(new Promise(resolve => { answer = resolve; })).mockImplementation(async () => ({ draft: true, versionUpdatedAt: token, blockingFlags: [], warningFlags: [] }));
  const pending = run("lire_blocages_envoi");
  expect(mocks.gating).toHaveBeenCalledOnce();
  token = "2026-10-01T10:00:02Z";
  answer({ blockingFlags: [{ severity: "blocking", label: "Ancien prix", count: 1 }], warningFlags: [] });
  expect(await pending).toMatchObject({ envoi_possible: true, bloquants: [] });
});

it("refuse après trois lectures périmées", async () => {
  mocks.gating.mockImplementation(async () => {
    token += "x";
    return { blockingFlags: [], warningFlags: [] };
  });
  expect(await run("lire_blocages_envoi")).toHaveProperty("erreur");
  expect(mocks.gating).toHaveBeenCalledTimes(3);
});

it("vérifie le droit de lire le journal au retour du serveur", async () => {
  let answer!: (events: object[]) => void;
  mocks.events.mockReturnValue(new Promise(resolve => { answer = resolve; }));
  const pending = run("lire_historique_devis");
  expect(mocks.events).toHaveBeenCalledOnce();
  // La décision de lecture doit tenir même avant le retrait de l’ancienne déclaration.
  meta.drawerProps.isAdmin = false;
  answer([{ occurredAt: "2026-10-01", eventType: "sent", actorName: "Atelier" }]);
  expect(await pending).toHaveProperty("erreur");
});

it("ne filtre pas sur la marque d’un devis émis dont le déboursé figé est inconnu", async () => {
  const frozenLine = { gross_ht_cents: 10_000, cost_ht_cents: 9_800 as number | null };
  const lines = new Map(meta.editorTableProps.items.map((item: { id: string }) => [item.id, frozenLine]));
  Object.assign(meta, { v3Grid: { lines, allowedTaxRatesBp: [], isFrozen: true } });
  expect(await run("filtrer_lignes_devis", { marge_sous: 5 })).not.toHaveProperty("erreur");
  frozenLine.cost_ht_cents = null;
  expect(await run("filtrer_lignes_devis", { marge_sous: 5 })).toHaveProperty("erreur");
});

it("respecte les colonnes Essentiel puis les valeurs par défaut d’une ligne historique figée", async () => {
  gridColumns.current = new Set();
  Object.assign(meta.editorTableProps, { isReadOnly: true, isViewerMode: true });
  Object.assign(meta.editorTableProps.items[0], { k_fo: null, k_mo: null, h_mo: null, snapshot_mo_chantier_ht_cents: 320 });
  const result = await run("lire_ligne_devis", { ligne });
  expect(result).toEqual({ ligne, libelle: "Sol", quantite: 3, heures_totales: 0, fourniture_unitaire: expect.stringContaining("1,38") });
  expect(await run("filtrer_lignes_devis", { marge_sous: 10 })).toHaveProperty("erreur");
  gridColumns.current = new Set(["k_fo", "k_mo"]);
  expect(await run("lire_ligne_devis", { ligne })).toEqual({ ...result, coefficient_fo: 1, coefficient_mo: 1 });
});

it("consulte le catalogue pour une ligne sans prix sans écrire dans le devis", async () => {
  expect(tools.has("proposer_articles_catalogue")).toBe(false);
  meta.editorTableProps.isReadOnly = false;
  meta.editorTableProps.qualityFlagsByItemId = { [ligne]: ["missing_price"] };
  mount.rerender(editor());
  await waitFor(() => expect(tools.has("proposer_articles_catalogue")).toBe(true));
  Object.assign(meta, { v3Grid: { lines: new Map() } });
  meta.editorTableProps.items[0].unit_code = "m²";
  const before = structuredClone(meta.editorTableProps.items);
  const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true, data: { suggestions: [
    { product_designation: "Sol fictif", unit: "kg", supplier_name: "Atelier fictif", product_catalogue_status: "draft", alternatives: [{ supplier_price_id: autre }] },
  ] } }));
  vi.stubGlobal("fetch", fetcher);
  render(selectionGrid([ligne]));
  expect(await run("proposer_articles_catalogue")).toMatchObject({ ligne, libelle: "Sol",
    lignes: [{ article: "Sol fictif", fournisseur: "Atelier fictif", brouillon: true, refus: expect.stringContaining("offre en kg, ligne en m²") }],
  });
  expect(fetcher.mock.calls).toEqual([[expect.stringContaining("/suggest-prices?q=Sol&include_drafts=1"), expect.objectContaining({ method: "GET" })]]);
  expect(meta.editorTableProps.items).toEqual(before);
});

it("remet les lignes et les exclusions aux aperçus sans modifier le devis", async () => {
  meta.editorTableProps.isReadOnly = false;
  meta.drawerProps.settings = { ...meta.drawerProps.settings, exclusions: "Réserve initiale" };
  mount.rerender(editor());
  await waitFor(() => expect(tools.has("preparer_exclusions")).toBe(true));
  const before = structuredClone(meta.editorTableProps.items);
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const input = { section: autre, lignes: [{ designation: "Dalle fictive", quantite: 2.125, unite: "m²" }] };
  await run("preparer_lignes_brouillon", input);
  expect(pasteProposal.current).toHaveBeenCalledWith(expect.objectContaining({ rows: [["Dalle fictive", "2,125", "m²"]] }), autre, expect.any(Object));
  expect(await run("preparer_exclusions", { texte: "Échafaudage" })).toHaveProperty("erreur");
  pasteProposal.current.mock.lastCall![2].finish();
  await run("preparer_exclusions", { texte: "Échafaudage" });
  expect(proposeExclusions).toHaveBeenCalledWith(expect.objectContaining({ text: "Échafaudage" }));
  expect(settings).toHaveBeenCalledWith("exclusions");
  expect(meta.drawerProps.settings.exclusions).toBe("Réserve initiale");
  expect(meta.editorTableProps.items).toEqual(before);
  expect(fetcher).not.toHaveBeenCalled();
});

it("interrompt la préparation lorsque la saisie, la sauvegarde ou la version changent", async () => {
  meta.editorTableProps.isReadOnly = false;
  mount.rerender(editor());
  const name = "preparer_lignes_brouillon";
  await waitFor(() => expect(tools.has(name)).toBe(true));
  const input = { section: null, lignes: [{ designation: "Dalle", quantite: 1, unite: "u" }] };
  const error = { erreur: expect.any(String) };
  expect(await run(name, { ...input, prix: 2 })).toEqual(error);
  expect(await run(name, { ...input, lignes: [{ ...input.lignes[0], designation: "A\tB" }] })).toEqual(error);
  const field = mount.getByRole("textbox");
  field.focus();
  expect(await run(name, input)).toEqual(error);
  field.blur();
  meta.toolbarProps.hasPendingChanges = true;
  expect(await run(name, input)).toEqual(error);
  meta.toolbarProps.hasPendingChanges = false;
  meta.toolbarProps.autoSaveStatus = "saving";
  expect(await run(name, input)).toEqual(error);
  meta.toolbarProps.autoSaveStatus = "idle";
  const request = run(name, input);
  token = "autre";
  expect(await request).toEqual(error);
  const controller = new AbortController();
  const cancelled = tools.get(name)!.execute(input, { signal: controller.signal });
  controller.abort();
  expect(await cancelled).toEqual(error);
  expect(pasteProposal.current).not.toHaveBeenCalled();
});

it("retire les propositions au directeur et invalide le brouillon ouvert à la perte des droits ou de révision", async () => {
  meta.editorTableProps.isReadOnly = false;
  meta.drawerProps.settings = { ...meta.drawerProps.settings, exclusions: "" };
  mount.rerender(editor());
  const name = "preparer_exclusions";
  await waitFor(() => expect(tools.has(name)).toBe(true));
  await run(name, { texte: "Option" });
  const first = proposeExclusions.mock.lastCall![0].session;
  token += "2";
  mount.rerender(editor());
  expect(first.signal.aborted).toBe(true);
  await run(name, { texte: "Option B" });
  const second = proposeExclusions.mock.lastCall![0].session;
  role = "director";
  mount.rerender(editor());
  expect(second.signal.aborted).toBe(true);
  for (const tool of [name, "preparer_lignes_brouillon", "proposer_articles_catalogue"]) {
    expect(tools.has(tool)).toBe(false);
  }
});

it("refuse les statuts, unités inconnues, quantités trop précises et préfixes de formule avant ouverture", async () => {
  meta.editorTableProps.isReadOnly = false;
  meta.drawerProps.settings = { ...meta.drawerProps.settings, exclusions: "" };
  mount.rerender(editor());
  await waitFor(() => expect(tools.has("preparer_lignes_brouillon")).toBe(true));
  const baseline = { designation: "Tube", quantite: 2, unite: "m" };
  for (const patch of [{ unite: "19,90" }, { unite: "Hors lot" }, { quantite: 2.1234 }, { quantite: 999999.9999999999 }, { quantite: 1e-19 },
    ...[" =1+1", "+1", "-1", "@test", "\ttest", "\rtest"].map(designation => ({ designation }))]) {
    expect(await run("preparer_lignes_brouillon", { section: null, lignes: [{ ...baseline, ...patch }] })).toHaveProperty("erreur");
  }
  expect(await run("preparer_exclusions", { texte: " @option" })).toHaveProperty("erreur");
  expect(pasteProposal.current).not.toHaveBeenCalled();
  expect(proposeExclusions).not.toHaveBeenCalled();
});

it("compte la séparation dans les 5 000 caractères des exclusions", async () => {
  meta.editorTableProps.isReadOnly = false;
  meta.drawerProps.settings = { ...meta.drawerProps.settings, exclusions: "a".repeat(4998) };
  mount.rerender(editor());
  await waitFor(() => expect(tools.has("preparer_exclusions")).toBe(true));
  expect(await run("preparer_exclusions", { texte: "bc" })).toHaveProperty("erreur");
  await run("preparer_exclusions", { texte: "b" });
  expect(proposeExclusions).toHaveBeenCalledOnce();
});

it("ne compte pas les pièces de référence figées dans les 5 000 caractères", async () => {
  meta.editorTableProps.isReadOnly = false;
  const pieces = [1, 2].map(n => freezeReference({ name: "p".repeat(200) + n + ".pdf", revision: "A", date: "2026-12-01", marker: "0123456789ab" }));
  meta.drawerProps.settings = { ...meta.drawerProps.settings, exclusions: withBasis(pieces, "a".repeat(4800)) };
  mount.rerender(editor());
  await waitFor(() => expect(tools.has("preparer_exclusions")).toBe(true));
  expect(await run("preparer_exclusions", { texte: "b".repeat(200) })).toHaveProperty("erreur");
  expect(proposeExclusions).not.toHaveBeenCalled();
  await run("preparer_exclusions", { texte: "b".repeat(199) });
  expect(proposeExclusions).toHaveBeenCalledOnce();
});

it("retire les trois propositions quand l’affaire est archivée", async () => {
  meta.editorTableProps.isReadOnly = false;
  mount.rerender(editor());
  await waitFor(() => expect(tools.has("preparer_lignes_brouillon")).toBe(true));
  meta.editorTableProps.projectIsArchived = true;
  expect(await run("preparer_lignes_brouillon", { section: null, lignes: [{ designation: "Tube", quantite: 2, unite: "m" }] })).toHaveProperty("erreur");
  mount.rerender(editor());
  for (const name of ["preparer_lignes_brouillon", "preparer_exclusions", "proposer_articles_catalogue"]) {
    expect(tools.has(name)).toBe(false);
  }
});

it.each(["dialogue", "saisie", "sauvegarde"])("interrompt la recherche dès une brève interruption de type %s", async kind => {
  meta.editorTableProps.isReadOnly = false;
  meta.editorTableProps.qualityFlagsByItemId = { [ligne]: ["missing_price"] };
  mount.rerender(editor());
  await waitFor(() => expect(tools.has("proposer_articles_catalogue")).toBe(true));
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Response>>().mockReturnValue(pending.promise);
  vi.stubGlobal("fetch", fetcher);
  const request = run("proposer_articles_catalogue", { ligne });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  if (kind === "dialogue") {
    const dialog = document.createElement("dialog");
    dialog.open = true;
    document.body.append(dialog);
    dialog.remove();
  } else if (kind === "saisie") {
    const field = mount.getByRole("textbox");
    field.focus();
    field.blur();
  } else {
    meta.toolbarProps.autoSaveStatus = "saving";
    mount.rerender(editor());
    meta.toolbarProps.autoSaveStatus = "idle";
    mount.rerender(editor());
  }
  await Promise.resolve();
  expect(fetcher.mock.calls[0][1].signal?.aborted).toBe(true);
  pending.resolve(Response.json({ ok: true, data: { suggestions: [] } }));
  expect(await request).toHaveProperty("erreur");
});

it("conserve la réservation d’un collage envoyé jusqu’au résultat", async () => {
  meta.editorTableProps.isReadOnly = false;
  meta.drawerProps.settings = { ...meta.drawerProps.settings, exclusions: "" };
  mount.rerender(editor());
  await waitFor(() => expect(tools.has("preparer_lignes_brouillon")).toBe(true));
  await run("preparer_lignes_brouillon", { section: null, lignes: [{ designation: "Tube", quantite: 2, unite: "m" }] });
  const session = pasteProposal.current.mock.lastCall![2];
  expect(() => session.beforeSend("autre révision")).toThrow();
  session.beforeSend(token);
  session.finish();
  expect(await run("preparer_exclusions", { texte: "Option" })).toHaveProperty("erreur");
  session.settled();
  await run("preparer_exclusions", { texte: "Option" });
  expect(proposeExclusions).toHaveBeenCalledOnce();
});

const structureTool = "preparer_structure_devis";
const structureInput = { section: null, titres: ["Atelier", "Sol"] };
async function enableStructure(append: NonNullable<Props["meta"]["editorTableProps"]["appendSections"]>) {
  meta.editorTableProps.isReadOnly = false;
  meta.editorTableProps.appendSections = append;
  mount.rerender(editor());
  await waitFor(() => expect(tools.has(structureTool)).toBe(true));
}


async function structureEditor() {
  const tenantId = crypto.randomUUID();
  const actorId = crypto.randomUUID();
  let items: EditorEstimateItem[] = [];
  const setItems = (update: React.SetStateAction<EditorEstimateItem[]>) => {
    items = typeof update === "function" ? update(items) : update;
    meta.editorTableProps.items = items;
  };
  setItems([]);
  const reportError = vi.fn();
  const { result } = renderHook(() => useEstimateEditorPasteController({
    getItemsSnapshot: () => items, getVersionSnapshot: () => ({ id: version, updated_at: token, max_section_depth: meta.editorTableProps.maxSectionDepth ?? 3 } as EstimateVersionRow),
    setItems, settings: { margin_multiplier: 1, tax_rate_bp: 0 }, isLaborSplitEnabled: false, isMutationBlocked: false,
    mutationBlockedMessage: "", reportError, resolveErrorMessage: message => message, applyVersionToken: value => { token = value; },
    setTotalsOutOfSync: vi.fn(), pushHistoryCommand: vi.fn(), reloadItems: vi.fn(), recreateItemsFromSnapshots: vi.fn(),
    supplyTypeIdByLowerName: new Map(), ensureGroupedActionCanProceed: async () => true, handleVersionConflict: () => false, triggerVersionReload: vi.fn(),
  }));
  await enableStructure(result.current.actions.appendSections);
  const unregister = registerEstimateEditorMutations(version, { getToken: () => token, getIdentity: () => ({ versionId: version, tenantId, actorId }),
    onPendingChange: vi.fn(), onCommit: receipt => { token = receipt.version.updated_at; } });
  const writes: EditorEstimateItem[] = [];
  const server = { refusal: "" };
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url !== `/api/estimates/${version}/batch` || init.method !== "POST") throw Error("Requête inattendue");
    const body = JSON.parse(String(init.body));
    const operations = body.operations as { op: string; data: EditorEstimateItem }[];
    if (body.concurrency_token !== token || operations.some(({op, data}) => op !== "create" || data.item_type !== "section" ||
      (data.parent_id && !items.some(row => row.id === data.parent_id && row.item_type === "section")))) throw Error("Lot inattendu");
    writes.push(...operations.map(op => op.data));
    if (server.refusal === "verrou") return Response.json({ error: { code: "LOCK_REQUIRED", message: "Reprenez le verrou." } }, { status: 409 });
    if (server.refusal === "métier") return Response.json({ ok: true, data: { committed: false, version: { id: version, updated_at: token },
      results: [{ index: 0, op: "create", status: "error", code: "SECTION_REFUSED", message: "Lot refusé" }] } });
    if (server.refusal === "HTTP") return Response.json({ error: { code: "SECTION_REFUSED", message: "Lot refusé" } }, { status: 422 });
    const results = operations.map(({ data }, index) => ({ index, op: "create", status: "ok", data: { item: {
      ...createEstimateEditorResponseFixture().items[0], ...data, id: crypto.randomUUID(), tenant_id: tenantId, version_id: version,
    } } }));
    const saved = { id: version, updated_at: new Date(Date.parse(token) + 1000).toISOString(), content_revision: 2 };
    return Response.json({ ok: true, data: { committed: true, results, version: saved, current_version: { ...saved, status: "draft" },
      totals: { total_ht_cents: 0, total_tax_cents: 0, total_ttc_cents: 0 }, replayed: false,
      receipt: { operation_key: body.operation_key, actor_id: actorId, version_id: version, expected_updated_at: body.concurrency_token,
        committed_at: saved.updated_at, operations } } });
  });
  vi.stubGlobal("fetch", fetcher);
  return { fetcher, writes, unregister, setItems, server, reportError };
}
const proposeStructure = async (section: string | null = null) => { await act(async () => { await run(structureTool, { ...structureInput, section }); }); };
const clickStructure = async (name: string) => { await act(async () => mount.getByRole("button", { name }).click()); };
const sectionRow = (id: string, parent_id: string | null = null): EditorEstimateItem => ({
  ...createEstimateEditorResponseFixture().items[0], id, parent_id, title: "Destination", item_type: "section", position: 1,
});

it("affiche les titres puis envoie un seul lot ordonné sous la destination validée", async () => {
  const h = await structureEditor();
  try {
    h.setItems([sectionRow(autre), sectionRow(ligne, autre)]);
    await proposeStructure(autre);
    // Drain queued writes so a request started on opening cannot escape the assertion.
    await act(async () => { await runEstimateEditorMutation(version, token, async () => ({ value: null, version: { id: version, updated_at: token }, structural: false })); });
    expect(h.fetcher).not.toHaveBeenCalled();
    expect(mount.getByText("01.2 Atelier")).toBeTruthy();
    expect(mount.getByText("01.3 Sol")).toBeTruthy();
    const confirm = mount.getByRole("button", { name: "Créer les sections" });
    for (const [target, key, allowed] of [[confirm, "Enter", false], [confirm, "s", false],
      [mount.getByRole("button", { name: "Annuler" }), "Enter", true]] as const) {
      expect(target.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: key === "s", cancelable: true, bubbles: true }))).toBe(allowed);
    }
    expect(h.fetcher).not.toHaveBeenCalled();
    expect(await run(structureTool, structureInput)).toEqual({ erreur: "Une consultation est en cours." });
    await clickStructure("Créer les sections");
    await waitFor(() => expect(mount.queryByRole("dialog")).toBeNull());
    expect(h.fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(h.fetcher.mock.calls[0][1].body)).operations).toEqual(["Atelier", "Sol"].map((title, index) => ({
      op: "create", data: { item_type: "section", parent_id: autre, position: 2 + index, title,
        aid: null, source_provider: null, source_job_id: null, source_file_name: null, source_page: null },
    })));
  } finally { h.unregister(); }
});

it.each(["HTTP", "métier"])("affiche le motif du refus %s puis accepte une nouvelle validation", async refusal => {
  const h = await structureEditor();
  try {
    h.server.refusal = refusal;
    const titres = Array.from({ length: 8 }, (_, i) => String(i).repeat(200));
    await act(async () => { await run(structureTool, { section: null, titres }); });
    await clickStructure("Créer les sections");
    await waitFor(() => expect(mount.getByRole("alert").textContent).toContain("Aucune section créée. Lot refusé"));
    expect(mount.getByRole("list").parentElement?.contains(mount.getByRole("alert"))).toBe(false);
    expect(meta.editorTableProps.items).toEqual([]);
    h.server.refusal = "";
    await clickStructure("Créer les sections");
    await waitFor(() => expect(mount.queryByRole("dialog")).toBeNull());
    expect(meta.editorTableProps.items.map(row => row.title)).toEqual(titres);
  } finally { h.unregister(); }
});

it("refuse neuf titres, les objets imbriqués et les titres non admissibles", async () => {
  const h = await structureEditor();
  try {
    for (const titres of [[], Array(9).fill("Sol"), [{ titre: "Lot", sous_sections: [] }],
      ...["  =prix", "+x", "@x", "-x", "a\tb", "a\rb", "x".repeat(201)].map(title => [title])]) {
      expect(await run(structureTool, { section: null, titres })).toHaveProperty("erreur");
    }
    expect(h.fetcher).not.toHaveBeenCalled();
  } finally { h.unregister(); }
});

it("refuse une destination trop profonde, absente, kit ou descendante de kit", async () => {
  const h = await structureEditor();
  try {
    const parent = sectionRow(autre);
    h.setItems([parent]);
    meta.editorTableProps.maxSectionDepth = 1;
    const refusal = (section: string) => run(structureTool, { section, titres: ["Sol"] });
    expect(await refusal(autre)).toEqual({ erreur: expect.stringContaining("Profondeur") });
    expect(await refusal(ligne)).toEqual({ erreur: expect.stringContaining("inconnue") });
    meta.editorTableProps.maxSectionDepth = 4;
    h.setItems([{ ...parent, source_metadata: { kit_metier: true } }, sectionRow(ligne, autre)]);
    for (const id of [autre, ligne]) expect(await refusal(id)).toEqual({ erreur: expect.stringContaining("inconnue") });
    expect(h.fetcher).not.toHaveBeenCalled();
  } finally { h.unregister(); }
});
it.each(["révision", "verrou", "archivage", "directeur"])("abandonne la structure au changement de %s", async change => {
  const h = await structureEditor();
  try {
    await act(async () => { await run(structureTool, structureInput); });
    expect(mount.getByRole("dialog")).toBeTruthy();
    if (change === "révision") token += "2";
    if (change === "verrou") meta.editorTableProps.isReadOnly = true;
    if (change === "archivage") meta.editorTableProps.projectIsArchived = true;
    if (change === "directeur") role = "director";
    mount.rerender(editor());
    expect(mount.queryByRole("button", { name: "Créer les sections" })).toBeNull();
    if (change !== "révision") expect(tools.has(structureTool)).toBe(false);
    expect(h.fetcher).not.toHaveBeenCalled();
  } finally { h.unregister(); }
});

it("ferme la proposition annulée avant le montage", async () => {
  const h = await structureEditor();
  try {
    const abort = new AbortController();
    await act(async () => {
      await tools.get(structureTool)!.execute(structureInput, { signal: abort.signal });
      abort.abort();
    });
    expect(mount.queryByRole("dialog")).toBeNull();
    expect(h.fetcher).not.toHaveBeenCalled();
  } finally { h.unregister(); }
});

it("revalide le placement après une modification locale à révision identique", async () => {
  const h = await structureEditor();
  try {
    await proposeStructure();
    h.setItems([sectionRow(autre)]);
    await clickStructure("Créer les sections");
    expect(h.fetcher).not.toHaveBeenCalled();
    expect(mount.getByText("02 Atelier")).toBeTruthy();
    await clickStructure("Créer les sections");
    expect(h.writes.map(row => row.title)).toEqual(["Atelier", "Sol"]);
  } finally { h.unregister(); }
});

it.each(["fermeture", "révision"])("bloque le départ du batch en file après %s", async change => {
  const h = await structureEditor();
  const gate = Promise.withResolvers<void>();
  try {
    await proposeStructure();
    const queued = runEstimateEditorMutation(version, token, async () => {
      await gate.promise;
      return { value: null, version: { id: version, updated_at: token }, structural: false };
    });
    await clickStructure("Créer les sections");
    expect(await run(structureTool, structureInput)).toEqual({ erreur: "Une consultation est en cours." });
    if (change === "fermeture") await clickStructure("Annuler");
    else token = "2026-10-02T00:00:00.000Z";
    await act(async () => {
      gate.resolve();
      await queued;
      await runEstimateEditorMutation(version, token, async () => ({ value: null, version: { id: version, updated_at: token }, structural: false }));
    });
    expect(h.fetcher).not.toHaveBeenCalled();
  } finally { h.unregister(); }
});

it("vérifie de nouveau le kit au départ de la requête mise en file", async () => {
  const h = await structureEditor();
  try {
    const parent = { ...createEstimateEditorResponseFixture().items[0], id: autre, parent_id: ligne, item_type: "section" } as EditorEstimateItem;
    const ancestor = { ...parent, id: ligne, parent_id: null };
    h.setItems([parent, ancestor]);
    await act(async () => { await run(structureTool, { section: autre, titres: ["Sol"] }); });
    const gate = Promise.withResolvers<void>();
    const queued = runEstimateEditorMutation(version, token, async () => {
      await gate.promise;
      return { value: null, version: { id: version, updated_at: token }, structural: false };
    });
    await clickStructure("Créer les sections");
    h.setItems([parent, { ...ancestor, source_metadata: { kit_metier: true } }]);
    meta.editorTableProps.items = [parent, ancestor]; // La grille affiche encore le dernier rendu.
    await act(async () => { gate.resolve(); await queued; });
    await waitFor(() => expect(mount.getByRole("alert").textContent).toContain("Section de destination inconnue"));
    expect(h.fetcher).not.toHaveBeenCalled();
  } finally { h.unregister(); }
});

it("conserve le dialogue si Annuler arrive pendant le départ du POST", async () => {
  const h = await structureEditor();
  try {
    await proposeStructure();
    const cancel = mount.getByRole("button", { name: "Annuler" });
    let cancelled = false;
    // La réponse reste en attente pendant que React traite la demande de fermeture.
    const response = Promise.withResolvers<Response>();
    h.fetcher.mockImplementationOnce(async () => { cancel.click(); cancelled = !cancel.hasAttribute("disabled"); return response.promise; });
    await clickStructure("Créer les sections");
    expect(cancelled).toBe(true);
    expect(mount.getByRole("dialog")).toBeTruthy();
    response.resolve(Response.json({ error: { code: "SECTION_REFUSED", message: "Lot refusé" } }, { status: 422 }));
    await waitFor(() => expect(mount.getByRole("alert")).toBeTruthy());
  } finally { h.unregister(); }
});

it("abandonne la proposition quand le serveur réclame le verrou", async () => {
  const h = await structureEditor();
  try {
    h.server.refusal = "verrou";
    await proposeStructure();
    await clickStructure("Créer les sections");
    await waitFor(() => expect(mount.queryByRole("dialog")).toBeNull());
    expect(h.reportError).toHaveBeenCalledWith(expect.stringContaining("Aucune section créée. Reprenez le verrou."));
    expect(meta.editorTableProps.items).toEqual([]);
  } finally { h.unregister(); }
});

it("redemande la validation si une section sœur arrive pendant l’attente en file", async () => {
  const h = await structureEditor();
  const gate = Promise.withResolvers<void>();
  try {
    const parent = sectionRow(autre);
    h.setItems([parent]);
    await proposeStructure(autre);
    expect(mount.getByText("01.1 Atelier")).toBeTruthy();
    const queued = runEstimateEditorMutation(version, token, async () => {
      await gate.promise;
      return { value: null, version: { id: version, updated_at: token }, structural: false };
    });
    await clickStructure("Créer les sections");
    h.setItems([parent, sectionRow(ligne, autre)]);
    await act(async () => { gate.resolve(); await queued; });
    expect(h.fetcher).not.toHaveBeenCalled();
    expect(mount.getByText("01.2 Atelier")).toBeTruthy();
    await clickStructure("Créer les sections");
    expect(h.writes.map(row => [row.parent_id, row.position])).toEqual([[autre, 2], [autre, 3]]);
  } finally { h.unregister(); }
});
