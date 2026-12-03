import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLayoutEffect, type ComponentProps } from "react";
import { useEstimateEditorSettingsDrawer } from "@/hooks/useEstimateEditorSettingsDrawer";
import { EstimateV3SettingsSection } from "@/components/estimates/v3/EstimateV3SettingsSection";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { EstimatePageTools } from "./EstimatePageTools";

const router = vi.hoisted(() => ({ push: vi.fn() }));
const mocks = vi.hoisted(() => ({ push: vi.fn(), plan: vi.fn(), events: vi.fn(), gating: vi.fn(), comparison: vi.fn() }));
vi.mock("@/app/dashboard/_actions/assistant-workflows", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/app/dashboard/_actions/estimate-takeoff", () => ({ readEstimateLineTakeoffPlan: mocks.plan }));
vi.mock("@/lib/estimates/version-events-client", () => ({ fetchEstimateVersionEvents: mocks.events }));
vi.mock("@/lib/estimates/version-lifecycle-client", () => ({ fetchEstimateSendGating: mocks.gating }));
vi.mock("@/lib/takeoff/client", () => ({ fetchAllTakeoffDpgfComparison: mocks.comparison }));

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
const gridColumns: Props["gridColumns"] = { current: new Set() };
const offerCache: NonNullable<Props["offerCache"]> = { current: {} };

const pasteProposal = { current: vi.fn() };
const proposeExclusions = vi.fn();

function DuringLayout({ read }: { read?: () => void }) {
  useLayoutEffect(() => { read?.(); }, [read]);
  return null;
}

function editor(canReadSendControl = true, duringLayout?: () => void) {
  return <><button id={ligne}>Sol</button><input aria-label="Quantité" /><input type="checkbox" aria-label="Sélectionner la ligne" /><EstimatePageTools canReadSendControl={canReadSendControl} role={role} pasteProposal={pasteProposal} proposeExclusions={proposeExclusions} meta={meta} versionId={versionId} gridColumns={gridColumns} offerCache={offerCache}
    showLine={id => { document.getElementById(id)?.focus(); return document.activeElement?.id === id; }} /><DuringLayout read={duringLayout} /></>;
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
  await waitFor(() => expect(tools.size).toBe(11));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "modelContext");
});

it("lit les totaux affichés et compte uniquement les lignes", async () => {
  expect(await run("lire_devis")).toMatchObject({ affaire: "Atelier", version: 4, marge: "25%", ht: expect.stringContaining("1,00"), lignes: 1 });
});
it("filtre le libellé et exclut une section", async () => {
  expect(await run("filtrer_lignes_devis", { texte: "SOL" })).toEqual({ lignes: [{ ligne, libelle: "Sol", quantite: 3 }], autres: 0 });
  expect(await run("filtrer_lignes_devis", { texte: "Toiture" })).toEqual({ lignes: [], autres: 0 });
});
it("lit les composantes de prix de la ligne", async () => {
  expect(await run("lire_ligne_devis", { ligne })).toMatchObject({ coefficient_fo: 1.2, fourniture_unitaire: expect.stringContaining("1,38") });
});
it("retrouve la ligne du mapping DPGF", async () => {
  expect(await run("lire_source_quantite", { ligne })).toMatchObject({ origine: "dpgf", import_dpgf: { ligne: autre } });
});
it("compare les quantités de la ligne rapprochée", async () => {
  mocks.comparison.mockResolvedValue({ rows: [{ line_id: ligne, linked_takeoff_items: [{ quantity: 5 }], takeoff_quantity: null,
    dpgf_quantity: 5, dpgf: { unit: "u" }, composition: { earlier_quantity: 5, earlier_protective: 0, earlier_printed_gap: 0 } }] });
  expect(await run("comparer_devis_metre", { metre: autre })).toMatchObject({ lignes: [{ devis: 3, retenue: 5 }] });
  expect(mocks.comparison).toHaveBeenCalledWith(autre, { version_id: version, mode: "lecture" }, { signal: expect.anything() });
});
it("rapporte le changement de section entre les versions demandées", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ data: { currentVersionId: version, previousVersionId: autre, changelog: {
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
  await waitFor(() => expect(tools.size).toBe(10));
  await act(async () => {});
  expect(tools.has(prior.name)).toBe(false);
  expect(await reading).toHaveProperty("erreur");
  expect(mocks.gating).not.toHaveBeenCalled();
});

it("rapporte les contrôles du devis demandé", async () => {
  const block = { itemIds: [ligne], key: "missing_price", category: "estimate_quality", severity: "blocking", label: "Prix absent", count: 1 };
  const warning = { itemIds: [], key: "missing_pdf", severity: "warning", label: "PDF absent", count: 1 };
  mocks.gating.mockResolvedValue({ draft: true, versionUpdatedAt: token.replace("Z", "+00:00"), blockingFlags: [block], warningFlags: [warning] });
  expect(await run("lire_blocages_envoi")).toEqual({ envoi_possible: false, brouillon: true, bloquants: [{ libelle: "Prix absent", nombre: 1 }],
    avertissements: [{ libelle: "PDF absent", nombre: 1 }], autres: 0 });
  expect(await run("lire_blocages_envoi", { inclure_lignes: true })).toMatchObject({
    bloquants: [{ lignes: [{ ligne, libelle: "Sol" }], autres_lignes: 0 }],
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
it("protège le brouillon puis focalise la ligne demandée", async () => {
  const field = document.querySelector("input")!;
  field.focus();
  expect(await run("ouvrir_ligne_devis", { ligne })).toHaveProperty("erreur");
  expect(document.activeElement).toBe(field);
  field.blur();
  expect(await run("ouvrir_ligne_devis", { ligne })).toEqual({ ligne });
  expect(document.activeElement?.id).toBe(ligne);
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
  expect(await run("ouvrir_metre_ligne", { ligne })).toEqual({ ligne });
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
  await waitFor(() => expect(tools.size).toBe(10));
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
  await waitFor(() => expect(tools.size).toBe(11));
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
  const result = await run("lire_ligne_devis", { ligne });
  expect(result).toMatchObject({ coefficient_fo: 1.32, coefficient_mo_atelier: 1.4, coefficient_mo_chantier: 1.6,
    heures_atelier_par_unite: 2, heures_chantier_par_unite: 3, offre_fournisseur: { id: autre, nom: "Atelier B", reference: "B-42" } });
  expect(result).not.toHaveProperty("coefficient_mo");
});

it("distingue le fichier importé du poste de métré qui contribue à la quantité", async () => {
  Object.assign(meta.editorTableProps.items[0], { source_metadata: { mapped_row_id: autre, takeoff_item_id: ligne },
    source_file_name: "Devis.xlsx", source_page: 4, source_job_id: version });
  expect(await run("lire_source_quantite", { ligne })).toEqual({ origine: "métré", metre: version, plan: null,
    import_dpgf: { ligne: autre, fichier: "Devis.xlsx", page: 4 }, lignes: [{ poste: ligne }], autres: 0 });
});

it("conserve l’écart TTC d’arrondi sans ligne modifiée", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ data: { currentVersionId: version, previousVersionId: autre,
    changelog: { sections: [], summary: { deltaHtCents: 0, deltaTtcCents: -12 } } } })));
  expect(await run("expliquer_ecart_versions", { version_precedente: autre })).toMatchObject({
    lignes: [], ecart_ht: expect.stringContaining("0,00"), ecart_ttc: expect.stringContaining("-0,12"),
  });
});

it.each(["pending", "saving"] as const)("protège les contrôles et la sortie du devis %s", async status => {
  Object.assign(meta.toolbarProps, { hasPendingChanges: status === "pending", autoSaveStatus: status === "saving" ? "saving" : "idle" });
  expect(await run("lire_blocages_envoi")).toHaveProperty("erreur");
  expect(await run("ouvrir_metre_ligne", { ligne })).toHaveProperty("erreur");
  expect(mocks.gating).not.toHaveBeenCalled();
  expect(mocks.plan).not.toHaveBeenCalled();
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
  expect(await run("proposer_articles_catalogue", { ligne })).toMatchObject({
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
