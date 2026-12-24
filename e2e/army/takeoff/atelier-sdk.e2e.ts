import type { JsonValue } from "e2e";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";

import { takeoffToolResults } from "@/lib/takeoff/atelier-tool-results";

import { ownEstimate, recordEvidence } from "../critical/fixtures";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { describe, expect, nativeTest, type NativeUi } from "./native-ui";
import { openAffaireReview } from "./plan-sheet-actions";
import { countOwnedReceipts, readOwnedLines, readOwnedVersions, fictionalSendPlanPdf, seedItemSendAffaire, seedRetainDestination } from "./poste-send-support";
import { SDK_BOUNDARY, SDK_LOT, SDK_RESOLVED, SDK_UNRESOLVED, seedAtelierSdk } from "./atelier-sdk-fixture";

const transport = "[data-atelier-pilot-transport]";
type Tool = keyof typeof takeoffToolResults;

// The runner's tools() exposes inputs only. Inspect the outputs Chromium itself advertises, then
// validate real calls against those JSON schemas, including each refusal. Older browsers ignore outputSchema.
async function nativeChecks(browser: NativeUi["browser"]) {
  const names = Object.keys(takeoffToolResults) as Tool[];
  await expect.poll(async () => {
    const tools = await browser.webmcp.tools();
    return names.every(name => tools.some(tool => tool.name === name && tool.description?.includes("Dans la revue de l’affaire")));
  }).toBe(true);
  const advertised = await browser.evaluate(async () => {
    type Listed = { source?: Window; window?: Window; name: string; outputSchema?: Record<string, JsonValue> };
    const api = (document as Document & { modelContext: { getTools(): Promise<Listed[]> } }).modelContext;
    const tools = (await api.getTools()).filter(tool => (tool.source ?? tool.window) === window);
    return {
      major: Number(/(?:Headless)?Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]),
      outputs: Object.fromEntries(tools.filter(tool => ["lire_contexte_metre", "auditer_metre", "filtrer_ecarts_metre", "lister_preuves_poste", "ouvrir_preuve_ecart", "commander_plan_metre", "cadrer_zone_plan", "comparer_cote_plan"].includes(tool.name))
        .map(tool => [tool.name, tool.outputSchema ?? null])),
    };
  });
  expect(Object.keys(advertised.outputs).sort()).toEqual(names.sort());
  for (const name of names) {
    expect(advertised.outputs[name]).toEqual(advertised.major >= 159 ? z.toJSONSchema(takeoffToolResults[name]) : null);
  }
  const call = async (name: Tool, input: Record<string, string | number>) => {
    const answer = await browser.webmcp.callTool(name, input);
    const schema = advertised.outputs[name];
    if (schema) z.fromJSONSchema(schema).parse(answer);
    return takeoffToolResults[name].parse(answer);
  };
  return { call, schemas: names.filter(name => advertised.outputs[name] !== null) };
}
async function checkReviewPages(browser: NativeUi["browser"]) {
  const { call } = await nativeChecks(browser);
  const filter = async (query: Record<string, string>) => {
    const result = await call("filtrer_ecarts_metre", query);
    if (!("lignes" in result)) throw new Error("La suite des écarts est indisponible.");
    return result;
  };
  expect(await filter({ portee: "lot", section: "Plomberie" })).toMatchObject({ total: 57 });
  const before = await browser.url();
  expect(await call("lire_contexte_metre", {})).toMatchObject({ vue: "revue", lots: ["Plomberie"], totalVue: 57, premiereLigne: 1, lignesChargees: 50 });
  expect(await call("auditer_metre", { section: "plomberie" })).toMatchObject({ portee: "lot", total: 57, ecartsEnAttente: 57 });
  const audit = await call("auditer_metre", {});
  expect(audit).toMatchObject({ portee: "affaire", total: 61, ecartsEnAttente: 61,
    preuvesIncompletes: 0, plusGrandEcartEnAttente: { libelle: "Gaine zone 61", lot: "Ventilation", ecartPct: 80, dpgf: 100, mesure: 180, ecart: 80 } });
  expect(audit).not.toHaveProperty("plusGrandEcartEnAttente.poste");
  expect(await browser.url()).toBe(before);
  const first = await filter({ portee: "affaire", tri: "ecart_pct" });
  expect(first).toMatchObject({ total: 61, tri: "ecart_pct", section: null, portee: "affaire" });
  expect(first.lignes[0]).toMatchObject({ libelle: "Gaine zone 61", ecart: 80, mesure: 180 });
  expect(first.autres + first.lignes.length).toBe(50);
  expect(await call("auditer_metre", { section: "Lot inconnu" })).toHaveProperty("erreur");
  expect(await call("lire_contexte_metre", {})).toMatchObject({ totalVue: 61, lots: [], filtreEcarts: true });
  const seen = new Set<string>();
  let page = first;
  for (let n = 0; n < 61; n++) {
    for (const row of page.lignes) seen.add(row.libelle);
    expect(page.restants).toBe(61 - seen.size);
    if (!page.suivant) {
      expect(await call("lire_contexte_metre", {})).toMatchObject({ premiereLigne: 51, lignesChargees: 11, totalVue: 61 });
    }
    if (!page.suivant) break;
    page = await filter({ curseur: page.suivant });
  }
  expect(seen.size).toBe(61);
  expect(page.suivant).toBe(null);
  expect(await call("filtrer_ecarts_metre", { curseur: first.suivant! })).toHaveProperty("erreur");
  const { lignes } = await filter({ portee: "affaire" });
  const poste = lignes[0].poste;
  expect(lignes[0]).toMatchObject({ mesure: 105 });
  const list = await call("lister_preuves_poste", { poste });
  if (!("preuves" in list)) throw new Error("Preuves manquantes.");
  expect(list.total).toBe(2);
  for (const [name, number, value] of [["A-RDC-B.pdf", 2, 60], ["B-Etage-B.pdf", 7, 45]] as const) {
    const target = list.preuves.find(proof => proof.page === number);
    expect(target).toMatchObject({ plan: name, indice: "B", role: "contribution", quantite: value, traceVectoriel: false });
    if (!target?.preuve) throw new Error("Aucune feuille à ouvrir.");
    expect(await call("ouvrir_preuve_ecart", { poste, preuve: target.preuve })).toMatchObject({
      poste, mesure: 105, plan: { nom: name, page: number, affiche: true },
    });
    expect(await call("lire_contexte_metre", {})).toMatchObject({ vue: "atelier", selection: 1,
      libellePoste: lignes[0].libelle, feuille: { nom: name, page: number, affiche: true } });
  }
  return { total: seen.size, maximum: first.lignes[0].ecart, pages: list.preuves.map(p => p.page) };
}

// The labels and the annotated drawings are synthetic. A human or an agent reads the PDF;
// WebMCP only compares the supplied dimension with the contribution to this particular sheet.
async function dimensionPlan(level: string, page: number, dimension: number) {
  const pdf = await PDFDocument.load(await fictionalSendPlanPdf(level));
  const drawing = pdf.getPage(page - 1);
  drawing.drawText("Gaine zone 61", { x: 60, y: 680, size: 23 });
  drawing.drawLine({ start: { x: 60, y: 565 }, end: { x: 490, y: 565 }, thickness: 4 });
  for (const x of [60, 490]) drawing.drawLine({ start: { x, y: 548 }, end: { x, y: 582 }, thickness: 2 });
  drawing.drawText(dimension + " m", { x: 225, y: 587, size: 32 });
  drawing.drawText("Extrait fictif sans echelle", { x: 60, y: 515, size: 14 });
  drawing.drawText("WC", { x: 80, y: 395, size: 16 });
  drawing.drawText("WC PMR", { x: 365, y: 305, size: 16 });
  return Buffer.from(await pdf.save());
}

type AnnotationSurface = {
  element: HTMLElement;
  hitTest(pointer: { clientX: number; clientY: number; signal: AbortSignal }): {
    id: string; role: string; metadata: { page: number; repere: string; x: number; y: number };
  } | null;
  renderSelection(selection: { selectedId: string | null; hoveredId: string | null }): void;
};
type AnnotationControls = { targets: HTMLElement; controls: { type: string; callback: string; currentValue: string | number }[] };
type AnnotationHost = { surface?: AnnotationSurface; controls?: AnnotationControls; surfaceId?: string };
type TestWindow = Window & { armyAnnotations?: AnnotationHost };

// Only the annotation host is simulated, on the fixture document. WebMCP stays native throughout.
function installAnnotationHost(path: string) {
  if (top !== window || location.pathname !== path || !/Chrome\//.test(navigator.userAgent) || "oai" in document) return;
  const host: AnnotationHost = {};
  let active = false;
  const annotation = {
    isActive: () => active,
    toggle(next = !active) {
      if (next !== active) {
        active = next;
        if (!active) host.surface?.renderSelection({ selectedId: null, hoveredId: null });
        document.dispatchEvent(new CustomEvent("oaiannotationmodechange", { detail: { active } }));
      }
      return { accepted: true };
    },
    registerSurface(surface: AnnotationSurface) {
      host.surface = surface;
      host.surfaceId = crypto.randomUUID();
      return { invalidate() {}, dispose() { if (host.surface === surface) delete host.surface; } };
    },
    registerControls(controls: AnnotationControls) {
      host.controls = controls;
      return { dispose() { if (host.controls === controls) delete host.controls; } };
    },
  };
  Object.defineProperty(document, "oai", { value: { annotation } });
  Object.defineProperty(window, "armyAnnotations", { value: host });
}

async function selectAnnotation({ browser, screen }: Pick<NativeUi, "browser" | "screen">, repere: string) {
  if (await browser.evaluate(() => "oai" in document && !(window as TestWindow).armyAnnotations)) return null;
  const enter = screen.getByRole("button", "Pointer dans ChatGPT", { exact: true });
  const leave = screen.getByRole("button", "Quitter le pointage", { exact: true });
  await enter.click();
  await expect(leave).toBeVisible();
  const pick = await browser.evaluate(() => {
    const host = (window as TestWindow).armyAnnotations;
    const surface = host?.surface;
    const frame = surface?.element.closest('[data-testid="poste-detail-plan"]')?.getBoundingClientRect();
    if (!surface || !frame || !host?.surfaceId) throw new Error("Surface PDF indisponible.");
    const hit = surface.hitTest({ clientX: frame.left + frame.width / 2, clientY: frame.top + frame.height / 2,
      signal: new AbortController().signal });
    if (!hit) throw new Error("Le centre de la vue ne pointe pas sur la feuille.");
    surface.renderSelection({ selectedId: hit.id, hoveredId: null });
    return { role: hit.role, ...hit.metadata, virtualTarget: { surfaceId: host.surfaceId, targetId: hit.id } };
  });
  expect(pick).toMatchObject({ role: "point-du-plan", page: 2, repere });
  expect([Math.round(pick.x), Math.round(pick.y)]).toEqual([28, 71]);
  const point = browser.locator('[data-chatgpt-point="selection"]');
  const outline = browser.locator('[data-chatgpt-preview="entourer"]');
  await expect(point).toBeVisible();
  const change = (action: "preview" | "reset") => browser.evaluate(({ action, virtualTarget }) => {
    const host = (window as TestWindow).armyAnnotations;
    const controls = host?.controls;
    if (!controls || controls.targets !== host?.surface?.element) throw new Error("Contrôles du plan indisponibles.");
    for (const { type, callback, currentValue } of controls.controls) {
      const value = action === "reset" ? currentValue : type === "select" ? "entourer" : 10;
      controls.targets.dispatchEvent(new CustomEvent("oaiannotationcontrolchange", {
        bubbles: true, detail: { action, virtualTarget, callback, value },
      }));
    }
    return controls.controls.map(control => control.type);
  }, { action, virtualTarget: pick.virtualTarget });
  expect(await change("preview")).toEqual(["select", "range"]);
  await expect(outline).toBeVisible();
  return async () => {
    await change("reset");
    await expect(outline).toHaveCount(0);
    await expect(point).toBeVisible();
    await leave.click();
    await expect(enter).toBeVisible();
    await expect(point).toHaveCount(0);
  };
}

async function checkDimensions({ browser, screen, app }: Pick<NativeUi, "browser" | "screen" | "app">) {
  const { call } = await nativeChecks(browser);
  const ranked = await call("filtrer_ecarts_metre", { portee: "affaire", tri: "ecart_pct" });
  if (!("lignes" in ranked)) throw new Error("Écarts indisponibles.");
  const [top] = ranked.lignes;
  expect(ranked.controlePrioritaire).toEqual({ poste: top.poste, outil: "lister_preuves_poste" });
  expect(top).toMatchObject({ libelle: "Gaine zone 61", cotesAVerifier: 2, mesure: 180 });
  const poste = top.poste;
  const list = await call("lister_preuves_poste", { poste });
  if (!("preuves" in list)) throw new Error("Feuilles indisponibles.");
  const open = async (page: number, quantity: number) => {
    const target = list.preuves.find(p => p.page === page && p.coteAVerifier);
    if (!target?.preuve) throw new Error("Aucune cote à vérifier.");
    const shown = await call("ouvrir_preuve_ecart", { poste, preuve: target.preuve });
    if (!("controleCote" in shown) || !shown.controleCote) throw new Error("Contrôle indisponible.");
    expect(shown.controleCote).toMatchObject({ mesureFeuille: quantity, unite: "m" });
    expect(await call("lire_contexte_metre", {})).toMatchObject({ controleCote: shown.controleCote, feuille: { page, affiche: true } });
    return shown.controleCote.controle;
  };
  const rdc = await open(2, 135);
  expect(await call("comparer_cote_plan", { controle: rdc, cote: 13500, unite: "cm" })).toMatchObject({
    page: 2, mesureFeuille: 135, constat: "concordance", ecartCote: 0,
  });
  const source = await call("lire_contexte_metre", {});
  if (!("cadrage" in source) || !source.cadrage) throw new Error("Feuille non cadrable.");
  if (!("commandePlan" in source) || !source.commandePlan) throw new Error("Pas de référence de commande sur le plan.");
  const repere = source.commandePlan;
  const marker = screen.getByRole("img", /Repère temporaire/);
  const candidates = await call("commander_plan_metre", { repere, geste: "entourer", texte: "toilettes" });
  expect(candidates).toMatchObject({ erreur: expect.any(String), total: 2 });
  await expect(marker).toHaveCount(0);
  const mark = await call("commander_plan_metre", { repere, geste: "entourer", texte: "WC", occurrence: 2 });
  expect(mark).toMatchObject({ page: 2, etat: "apercu", forme: "entourer", compte: false, enregistre: false });
  await expect(marker).toBeVisible();
  const circle = (selector = 'svg[aria-label^="Repère temporaire"] ellipse') => browser.evaluate((selector: string) => {
    const viewer = document.querySelector('[data-testid="poste-detail-plan"]');
    const page = viewer?.querySelector('canvas[role=img]:not([hidden])')?.getBoundingClientRect();
    const ring = viewer?.querySelector(selector)?.getBoundingClientRect();
    if (!page || !ring) return null;
    return { x: (ring.x + ring.width / 2 - page.x) / page.width, y: (ring.y + ring.height / 2 - page.y) / page.height,
      round: Math.abs(ring.width - ring.height) < 1, diameter: ring.width,
      size: Math.round(ring.width * 100 / Math.min(page.width, page.height)) };
  }, selector);
  const marked = await circle();
  expect(marked?.round).toBe(true);
  expect(marked?.x).toBeGreaterThan(0.61);
  expect(marked?.x).toBeLessThan(0.73);
  expect(marked?.y).toBeCloseTo(0.63, 1);
  const previewClear = () => browser.evaluate(() => {
    const preview = document.querySelector("[data-plan-mark-preview]")?.getBoundingClientRect();
    const toggle = document.querySelector('[data-workspace-slot="bottom"] button[aria-keyshortcuts]')?.getBoundingClientRect();
    return !!(preview && toggle && (preview.right <= toggle.left || preview.left >= toggle.right ||
      preview.bottom <= toggle.top || preview.top >= toggle.bottom));
  });
  await expect.poll(previewClear).toBe(true);
  await app.screenshot("atelier-cercle-wc");
  const center = () => browser.evaluate(() => {
    const viewer = document.querySelector('[data-testid="poste-detail-plan"]');
    const frame = viewer?.getBoundingClientRect();
    const sheet = viewer?.querySelector('canvas[role=img]:not([hidden])')?.getBoundingClientRect();
    if (!frame || !sheet) return [];
    return [Math.round((frame.x + frame.width / 2 - sheet.x) * 100 / sheet.width),
      Math.round((frame.y + frame.height / 2 - sheet.y) * 100 / sheet.height)];
  });
  const crop = await call("cadrer_zone_plan", { repere: source.cadrage.repere, x: 28, y: 71, zoom: 3 });
  if (!("cadrage" in crop) || !crop.cadrage) throw new Error("Cadrage du détail refusé.");
  expect(crop).toMatchObject({ plan: { page: 2 }, cadrage: { zoom: 3 }, centre: { x: 28, y: 71 } });
  expect(await center()).toEqual([28, 71]);
  await expect.poll(previewClear).toBe(true);
  expect((await circle())?.x).toBeCloseTo(marked!.x, 3);
  expect((await circle())?.diameter).toBeCloseTo(marked!.diameter * 3, 0);
  const refreshed = await call("lire_contexte_metre", {});
  if (!("commandePlan" in refreshed) || !refreshed.commandePlan) throw new Error("Repère perdu après zoom.");
  expect(await call("commander_plan_metre", { repere: refreshed.commandePlan, geste: "effacer" })).toMatchObject({ etat: "efface" });
  await expect(marker).toHaveCount(0);
  const clearAnnotation = await selectAnnotation({ browser, screen }, refreshed.commandePlan);
  const preview = () => circle('[data-chatgpt-preview="entourer"] ellipse');
  const zoomed = clearAnnotation ? await preview() : null;
  if (clearAnnotation) {
    expect(zoomed).toMatchObject({ round: true, size: 10 });
    expect(zoomed?.x).toBeCloseTo(0.28, 2);
    expect(zoomed?.y).toBeCloseTo(0.71, 2);
    await expect(marker).toHaveCount(0);
  }
  const home = await call("cadrer_zone_plan", { repere: crop.cadrage.repere, x: 28, y: 71, zoom: 1 });
  if (!("cadrage" in home) || !home.cadrage) throw new Error("Retour à la vue d’ensemble refusé.");
  expect(await center()).toEqual([50, 50]);
  if (clearAnnotation) {
    // A zoom repaints the PDF and can renew the dimension handle. Only the annotation is cleared below.
    const fittedContext = await call("lire_contexte_metre", {});
    if (!("controleCote" in fittedContext) || !fittedContext.controleCote) throw new Error("Contrôle indisponible après le retour au plan.");
    expect(fittedContext).toMatchObject({ commandePlan: repere, feuille: { page: 2, affiche: true },
      controleCote: { mesureFeuille: 135, unite: "m" } });
    const fitted = await preview();
    expect(fitted?.x).toBeCloseTo(zoomed!.x, 3);
    expect(fitted?.y).toBeCloseTo(zoomed!.y, 3);
    expect(fitted?.diameter).toBeCloseTo(zoomed!.diameter / 3, 0);
    await clearAnnotation();
    await expect(marker).toHaveCount(0);
    expect(await call("lire_contexte_metre", {})).toMatchObject({ commandePlan: repere,
      feuille: { page: 2, affiche: true }, controleCote: fittedContext.controleCote });
    expect(await call("comparer_cote_plan", { controle: fittedContext.controleCote.controle, cote: 135, unite: "m" }))
      .toMatchObject({ page: 2, mesureFeuille: 135, constat: "concordance", ecartCote: 0 });
  }
  const controle = await open(7, 45);
  expect(await call("commander_plan_metre", { repere, geste: "entourer", x: 15, y: 65 })).toHaveProperty("erreur");
  await expect(marker).toHaveCount(0);
  expect(await call("cadrer_zone_plan", { repere: home.cadrage.repere, x: 50, y: 50, zoom: 3 })).toHaveProperty("erreur");
  const url = await browser.url();
  expect(await call("comparer_cote_plan", { controle: rdc, cote: 47, unite: "m" })).toHaveProperty("erreur");
  const compared = await call("comparer_cote_plan", { controle, cote: 47, unite: "m" });
  expect(compared).toMatchObject({ page: 7, mesureFeuille: 45, constat: "ecart", ecartCote: 2, unite: "m" });
  expect(await browser.url()).toBe(url);
  const panel = screen.getByRole("button", "Poste sélectionné", { exact: true });
  if (await panel.getAttribute("aria-expanded") === "false") await panel.click();
  await screen.getByRole("button", "Comparer la cote du plan", { exact: true }).click();
  const field = screen.getByLabel("Cote lue sur le plan", { exact: true });
  await expect(field).toHaveValue("");
  await field.fill("47,0");
  await expect(screen.getByText("Cote moins mesure · +2 m. Vérifiez ce tronçon.", { exact: true })).toBeVisible();
  return { cote: compared, annotation: clearAnnotation ? "Double Chrome · page 2 · zoom ×3 et ×1 · aperçu retiré" : "API hôte préservée, pointage non simulé" };
}

async function checkQuoteNavigation(browser: NativeUi["browser"], versionId: string, lineId: string, label = SDK_RESOLVED) {
  await expect.poll(async () => (await browser.webmcp.tools()).map(tool => tool.name)).toEqual(
    expect.arrayContaining(["snapshot", "query", "act", "ouvrir_metre_ligne", "filtrer_lignes_devis"]));
  const matches = await browser.webmcp.callTool("filtrer_lignes_devis", { texte: label });
  expect(matches).toMatchObject({ lignes: [{ ligne: lineId }] });
  const menu = z.array(z.object({ ref: z.string(), label: z.string().optional(), actions: z.array(z.string()) }))
    .parse(await browser.webmcp.callTool("query", { kind: "menu" })).find(entry => entry.label?.includes(label));
  expect(menu?.actions).toEqual(["setOpen"]);
  if (!menu) throw new Error("Menu de ligne indisponible.");
  const denied = await browser.webmcp.callTool("act", { steps: [{ ref: menu.ref, action: "press", args: ["Ouvrir le métré de cette ligne"] }] });
  expect(denied).toMatchObject({ ok: false });
  expect(await browser.url()).toContain("/estimates/" + versionId + "/edit");
  const opened = await browser.webmcp.callTool("ouvrir_metre_ligne", { ligne: lineId });
  expect(opened).toMatchObject({ ligne: lineId });
  expect(opened).not.toHaveProperty("erreur");
  return opened;
}

async function checkMultiplePlans({ browser, app, screen }: Pick<NativeUi, "browser" | "app" | "screen">,
  path: string, quote: { version: string; line: string }, label: string) {
  await app.open(path + "?posteSection=Plomberie");
  await expect(screen.getByRole("table", "Postes du métré")).toBeVisible();
  await expect.poll(async () => (await browser.webmcp.tools()).some(tool => tool.name === "lister_preuves_poste")).toBe(true);
  const start = await browser.url();
  const read = async (input: { libelle: string } | { selection: true }) =>
    takeoffToolResults.lister_preuves_poste.parse(await browser.webmcp.callTool("lister_preuves_poste", input));
  const audit = takeoffToolResults.auditer_metre.parse(await browser.webmcp.callTool("auditer_metre", {}));
  const top = "total" in audit && audit.plusGrandEcartEnAttente;
  if (!top || !("poste" in top) || !top.poste) throw new Error("Maximum sans référence.");
  expect(top).toMatchObject({ dpgf: 100, mesure: 180, ecart: 80, ecartPct: 80, unite: "m", partiel: false });
  const explained = await browser.webmcp.callTool("lister_preuves_poste", { poste: top.poste, avecLecture: true });
  expect(takeoffToolResults.lister_preuves_poste.parse(explained)).toMatchObject({ mesure: 180, preuves: [
    { quantite: 135, lecture: expect.any(String) }, { quantite: 45, lecture: expect.any(String) },
  ] });
  const named = await read({ libelle: label });
  expect(named).toMatchObject({ libelle: label, lot: "Ventilation", mesure: 180, partiel: false, suivant: null, preuves: [
    { plan: "A-RDC-B.pdf", page: 2, quantite: 135 }, { plan: "B-Etage-B.pdf", page: 7, quantite: 45 },
  ] });
  expect(await browser.url()).toBe(start);
  await app.open(`/dashboard/estimates/${quote.version}/edit`);
  expect(await checkQuoteNavigation(browser, quote.version, quote.line, label)).toMatchObject({ nombrePlans: 2 });
  await expect(screen.getByRole("heading", label, { exact: true })).toBeVisible();
  await expect(screen.getByRole("img", "A-RDC-B.pdf, page 2", { exact: true })).toBeVisible();
  await expect.poll(() => browser.webmcp.callTool("lire_contexte_metre", {})).toMatchObject({
    vue: "detail", libellePoste: label, feuille: { nom: "A-RDC-B.pdf", page: 2, affiche: true },
  });
  // The decision may still refresh the detail after the first paint. Only the read can be retried.
  let detail: Awaited<ReturnType<typeof read>> | undefined;
  await expect.poll(async () => {
    detail = await read({ selection: true });
    return detail;
  }).toMatchObject({ libelle: label, mesure: 180, total: 2 });
  if (!detail || !("preuves" in detail) || !detail.preuves[1]?.preuve) throw new Error("Seconde feuille absente du poste.");
  const shown = await browser.webmcp.callTool("ouvrir_preuve_ecart", { poste: detail.poste, preuve: detail.preuves[1].preuve });
  expect(shown).toMatchObject({ plan: { nom: "B-Etage-B.pdf", page: 7, affiche: true } });
  await expect(screen.getByRole("img", "B-Etage-B.pdf, page 7", { exact: true })).toBeVisible();
  expect(new URL(await browser.url()).searchParams.get("versionId")).toBe(quote.version);
}

type RecipeResponse = null | { ref?: string; ok?: boolean; proofs?: Array<{ ref: string; label: string; plan: string; page: number }> };

describe("Atelier TI-772", () => {
  nativeTest("ATELIER-SDK01 retrouve uniquement l’écart non résolu et conserve le zoom au retour", {
    session: "army", tags: ["critical", "local"], trace: "off", timeout: 120_000,
  }, async ({ ui: { app, army, browser, screen, locator } }) => {
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "SDK" });
    const fixture = await seedAtelierSdk(owner, "Maison des Ormes · Atelier fictif");
    ownEstimate(army, { projectId: fixture.projectId, versionId: fixture.quote.version });
    (army.ownedPlanSets ??= []).push({ tenantId: owner.tenantId, planSetId: fixture.planSetId, projectId: fixture.projectId });
    const initial = [await readOwnedLines(fixture.projectId), await readOwnedVersions(fixture.projectId), await countOwnedReceipts(fixture.projectId)];
    const sdkEnabled = process.env.MERGEONE_ATELIER_UI_SDK === "1" || process.env.E2E_ARMY_ATELIER_SDK === "1";
    const usePilot = sdkEnabled && process.env.MERGEONE_ATELIER_UI_SDK_TEST_TRANSPORT === "1";
    const useWebMcp = !usePilot && process.env.E2E_ARMY_NATIVE_WEBMCP === "1" &&
      (sdkEnabled || process.env.MERGEONE_ATELIER_WEBMCP === "1");
    if (process.env.E2E_ARMY_ATELIER_SDK === "1") {
      expect(useWebMcp, "le parcours ne doit pas retomber sur le transport de test ou les gestes humains").toBe(true);
    }
    const tableQuery = new URLSearchParams({ posteSection: SDK_LOT, posteGap: "review", posteDecision: "accepted" });
    await app.open(`/dashboard/affaires/${fixture.projectId}/takeoff?${tableQuery}`);
    const table = screen.getByRole("table", "Postes du métré");
    // « Voir page 2 » opens the proof in the Atelier. Whichever of the line's links was followed, the way back gives the
    // keyboard to its designation.
    const accepted = table.getByRole("link", `Détail de « ${SDK_RESOLVED} » sur le plan`, { exact: true });
    const proof = table.getByRole("link", `Voir page 2 : « ${SDK_RESOLVED} »`, { exact: true });
    await proof.press("Enter");
    await expect(screen.getByLabel(`${fixture.plans[0].name} · page 2`, { exact: true })).toBeVisible();
    await expect(locator("[data-workshop-frame] canvas:not([hidden])").first()).toBeVisible();
    await screen.getByRole("link", "Revenir aux postes", { exact: true }).press("Enter");
    await expect(accepted).toBeFocused();
    expect(Object.fromEntries(new URL(await browser.url()).searchParams)).toMatchObject({
      ...Object.fromEntries(tableQuery), posteFocus: fixture.items[SDK_RESOLVED],
    });

    let schemas: Tool[] = [];
    if (useWebMcp) {
      await proof.press("Enter");
      await expect(screen.getByLabel(`${fixture.plans[0].name} · page 2`, { exact: true })).toBeVisible();
      const tools = await nativeChecks(browser);
      // The link opens the Atelier from the table. The image label can precede its first paint.
      await expect.poll(() => tools.call("lire_contexte_metre", {})).toMatchObject({ vue: "atelier", libellePoste: SDK_RESOLVED,
        affaire: "Maison des Ormes · Atelier fictif", feuille: { nom: fixture.plans[0].name, page: 2, affiche: true } });
      expect(await tools.call("auditer_metre", {})).toMatchObject({ total: 3, ecarts: 2, ecartsEnAttente: 1 });
      const filtered = await tools.call("filtrer_ecarts_metre", {});
      expect(filtered).toMatchObject({ total: 1, lignes: [{ libelle: SDK_UNRESOLVED }] });
      if (!("lignes" in filtered)) throw new Error("Le tableau ne présente pas de poste.");
      const item = filtered.lignes[0].poste;
      const readings = await tools.call("lister_preuves_poste", { poste: item });
      const selected = "preuves" in readings && readings.preuves.find(p => p.page === 2);
      if (!selected || !selected.preuve) throw new Error("La preuve du tableau est introuvable.");
      expect(await tools.call("ouvrir_preuve_ecart", { poste: item, preuve: selected.preuve })).toMatchObject({
        poste: item, mesure: 105, plan: { nom: fixture.plans[0].name, page: 2, affiche: true },
      });
    }

    await app.open("/dashboard");
    await locator(`main a[href="/dashboard/affaires/${fixture.projectId}"]`).first().click();
    await screen.getByRole("navigation", "Navigation de l'affaire", { exact: true }).getByRole("link", "Métrés", { exact: true }).click();
    await openAffaireReview(screen);
    await expect(screen.getByRole("row", new RegExp(SDK_UNRESOLVED))).toBeVisible();
    await expect(screen.getByRole("row", new RegExp(SDK_BOUNDARY))).toContainText("101 m");
    const resolved = screen.getByRole("row", new RegExp(SDK_RESOLVED));
    await expect(resolved).toContainText("100 m");
    await expect(resolved).toContainText("105 m");
    await expect(resolved).toContainText("Quantité retenue");
    await screen.getByLabel("Lot", { exact: true }).selectOption({ label: SDK_LOT });
    if (usePilot) await locator(transport).waitFor({ state: "attached" });
    const call = (op: string, input?: JsonValue) => browser.evaluate<RecipeResponse, { op: string; input: JsonValue; selector: string }>(({ op, input, selector }) => new Promise(reply => {
      const element = document.querySelector(selector);
      if (!element) return reply(null);
      element.dispatchEvent(new CustomEvent("mergeone:atelier-pilot", { detail: { op, input: input ?? undefined, reply } }));
    }), { op, input: input ?? null, selector: transport });

    let poste: string | undefined;
    if (usePilot) {
      await expect.poll(async () => (await call("snapshot"))?.ref ?? null).toBeTruthy();
      const first = await call("snapshot");
      expect(await call("act", { ref: first?.ref ?? null, action: "filterGaps", filter: "review" })).toMatchObject({ ok: true });
    } else if (useWebMcp) {
      const checks = await nativeChecks(browser);
      schemas = checks.schemas;
      expect(await checks.call("filtrer_ecarts_metre", { section: "Lot fictif absent" })).toMatchObject({ erreur: expect.any(String) });
      const filtered = await checks.call("filtrer_ecarts_metre", {});
      poste = "lignes" in filtered ? filtered.lignes[0]?.poste : undefined;
      expect(poste).not.toBe(fixture.items[SDK_UNRESOLVED]);
      expect(filtered).toMatchObject({ total: 1, lignes: [{ libelle: SDK_UNRESOLVED }] });
    } else await screen.getByLabel("Quantités", { exact: true }).selectOption({ value: "review" });
    await expect(browser).toHaveURL(/[?&]posteGap=review(?:&|$)/);
    const filterShot = useWebMcp ? await app.screenshot("ti772-webmcp-ecarts") : null;
    const row = screen.getByRole("row", new RegExp(SDK_UNRESOLVED));
    await expect(row).toContainText("105 m");
    await expect(screen.getByRole("row", new RegExp(SDK_BOUNDARY))).toHaveCount(0);
    await expect(resolved).toHaveCount(0);
    const opener = row.getByRole("button", "Vue du plan", { exact: true });
    if (usePilot) {
      await expect.poll(async () => (await call("snapshot"))?.proofs?.length ?? 0).toBe(1);
      const snapshot = await call("snapshot");
      const proof = snapshot?.proofs?.[0];
      expect(snapshot?.proofs).toEqual([{ ref: proof?.ref, label: SDK_UNRESOLVED, plan: fixture.plans[0].name, page: 2 }]);
      expect(await call("act", { ref: proof?.ref ?? null, action: "openEvidence" })).toMatchObject({ ok: true });
    } else if (useWebMcp) {
      if (!poste) throw new Error("Le filtre natif n’a pas émis de référence.");
      const checks = await nativeChecks(browser);
      expect(await checks.call("ouvrir_preuve_ecart", { poste })).toMatchObject({
        poste, plan: { nom: fixture.plans[0].name, page: 2, affiche: true },
      });
    } else await opener.click();

    const geometry = locator('[aria-label="Géométrie mesurée"]');
    const canvas = locator('[data-workshop-frame] canvas').first();
    await expect(geometry).toBeVisible();
    await expect.poll(() => browser.evaluate(() => {
      const plan = document.querySelector<HTMLCanvasElement>("[data-workshop-frame] canvas");
      if (!plan?.width || !plan.height) return false;
      const pixels = plan.getContext("2d")?.getImageData(0, 0, plan.width, plan.height).data;
      if (!pixels) return false;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] && pixels[i + 2] > pixels[i] + 30 && pixels[i + 2] > pixels[i + 1] + 30) return true;
      }
      return false;
    })).toBe(true);
    await expect(canvas).toBeVisible();
    const proofShot = useWebMcp ? await app.screenshot("ti772-webmcp-preuve") : null;
    const width = () => browser.evaluate(() => document.querySelector('[aria-label="Géométrie mesurée"]')?.getBoundingClientRect().width ?? 0);
    const baseline = await width();
    await screen.getByRole("button", "Zoom avant", { exact: true }).click();
    await expect.poll(width).toBeGreaterThan(baseline);
    const zoomed = await width();
    await screen.getByRole("link", "Revenir à la revue de l’affaire", { exact: true }).click();
    await expect(screen.getByLabel("Quantités", { exact: true })).toHaveValue("review");
    await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent?.trim() ?? null)).toBe("Vue du plan");
    await opener.press("Enter");
    await expect.poll(width).toBeGreaterThan(baseline);
    await expect.poll(width).toBeCloseTo(zoomed, 0);
    expect([await readOwnedLines(fixture.projectId), await readOwnedVersions(fixture.projectId), await countOwnedReceipts(fixture.projectId)]).toEqual(initial);
    if (useWebMcp) {
      if (!poste) throw new Error("La première affaire n’a pas émis de référence native.");
      await app.open(`/dashboard/estimates/${fixture.quote.version}/edit`);
      await checkQuoteNavigation(browser, fixture.quote.version, fixture.quote.line);
      await expect(screen.getByRole("heading", SDK_RESOLVED, { exact: true })).toBeVisible();
      await expect(screen.getByRole("img", `${fixture.plans[0].name}, page 2`, { exact: true })).toBeVisible();
      expect([await readOwnedLines(fixture.projectId), await readOwnedVersions(fixture.projectId), await countOwnedReceipts(fixture.projectId)]).toEqual(initial);

      const labels = Array.from({ length: 61 }, (_, i) => (i < 57 ? "Conduite zone " : "Gaine zone ") + (i + 1));
      const multi = await seedItemSendAffaire(owner, {
        name: army.runPrefix + "-deux-lots", unit: "m", labels, dpgfLabels: labels,
        referenceQuantities: Object.fromEntries(labels.map(label => [label, 100])),
        sectionPaths: Object.fromEntries(labels.map((label, i) => [label, [i < 57 ? "Plomberie" : "Ventilation"]])),
        plans: [
          { name: "A-RDC-B.pdf", revision: "B", pdf: await dimensionPlan("RDC", 2, 135),
            measures: Object.fromEntries(labels.map((label, i) => [label, { page: 2, quantity: i === 60 ? 135 : 60 }])) },
          { name: "B-Etage-B.pdf", revision: "B", pdf: await dimensionPlan("Étage", 7, 47),
            measures: Object.fromEntries(labels.map(label => [label, { page: 7, quantity: 45 }])) },
        ],
      });
      (army.ownedPlanSets ??= []).push({ tenantId: owner.tenantId, planSetId: multi.planSetId, projectId: multi.projectId });
      const multiPath = `/dashboard/affaires/${multi.projectId}/takeoff`;
      const quote = await seedRetainDestination(multi.projectId, multi.items[labels[60]], owner.tenantId, owner.userId,
        100, { label: labels[60], unit: "ml" });
      ownEstimate(army, { projectId: multi.projectId, versionId: quote.version });
      const before = [await readOwnedLines(multi.projectId), await readOwnedVersions(multi.projectId), await countOwnedReceipts(multi.projectId)];
      await checkMultiplePlans({ app, browser, screen }, multiPath, quote, labels[60]);
      await browser.addInitScript(installAnnotationHost, multiPath);
      await app.open(multiPath + "?revue=affaire");
      const checked = await checkReviewPages(browser);
      await expect(screen.getByRole("img", "B-Etage-B.pdf, page 7", { exact: true })).toBeVisible();
      await recordEvidence(army, "ATELIER-PAGES", { ...checked, screenshot: await app.screenshot("atelier-preuves-etage") });

      const { cote, annotation } = await checkDimensions({ browser, screen, app });
      expect([await readOwnedLines(multi.projectId), await readOwnedVersions(multi.projectId), await countOwnedReceipts(multi.projectId)]).toEqual(before);
      await recordEvidence(army, "ATELIER-COTES", { cote, annotation, devisInchange: true, screenshot: await app.screenshot("atelier-cote-etage") });

      // The table already advertises the same tool names during the transition. Verify the destination
      // before filtering or checking stale references. An interrupted call is not a successful refusal.
      const enterReview = async (projectId: string, affaire: string) => {
        await app.open(`/dashboard/affaires/${projectId}/takeoff`);
        await openAffaireReview(screen);
        await expect(screen.getByRole("heading", "Revue de l’affaire", { exact: true })).toBeVisible();
        await expect(screen.getByRole("row", new RegExp(SDK_UNRESOLVED))).toBeVisible();
        const checks = await nativeChecks(browser);
        await expect.poll(() => checks.call("lire_contexte_metre", {})).toMatchObject({ vue: "revue", affaire });
        return checks;
      };
      const staleReference = { erreur: expect.stringContaining("Cette référence n’est plus valable") };
      const reopened = await enterReview(fixture.projectId, "Maison des Ormes · Atelier fictif");
      expect(await reopened.call("ouvrir_preuve_ecart", { poste })).toMatchObject(staleReference);
      // The old proof reference is scoped to the former affair. A second owner may
      // use the tools in their own affair but must never read the first owner's data.
      const other = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "SDK2" });
      const second = await seedAtelierSdk(other, "Maison des Tilleuls · Atelier fictif", { unreadablePlan: true });
      ownEstimate(army, { projectId: second.projectId, versionId: second.quote.version });
      (army.ownedPlanSets ??= []).push({ tenantId: other.tenantId, planSetId: second.planSetId, projectId: second.projectId });
      const checks = await enterReview(second.projectId, "Maison des Tilleuls · Atelier fictif");
      const secondFiltered = await checks.call("filtrer_ecarts_metre", {});
      expect(secondFiltered).toMatchObject({ total: 1, lignes: [{ libelle: SDK_UNRESOLVED }] });
      const next = "lignes" in secondFiltered ? secondFiltered.lignes[0]?.poste : undefined;
      if (!next) throw new Error("La seconde affaire n’a pas émis de référence native.");
      expect(next).not.toBe(poste);
      expect(await checks.call("ouvrir_preuve_ecart", { poste })).toMatchObject(staleReference);
      expect(await checks.call("ouvrir_preuve_ecart", { poste: next })).toMatchObject({
        poste: next, plan: null, planIndisponible: expect.any(String),
      });
      await app.open(`/dashboard/affaires/${fixture.projectId}/takeoff`);
      // A refused server route may keep a hidden Next streaming segment. Read
      // the actual refusal before checking that Chromium exposes no tools.
      await expect(screen.getByText("Métrés introuvables ou accès refusé", { exact: true })).toBeVisible();
      await expect.poll(async () => (await browser.webmcp.tools()).some(tool =>
        tool.name === "filtrer_ecarts_metre" || tool.name === "ouvrir_preuve_ecart")).toBe(false);
    }
    await recordEvidence(army, "ATELIER-SDK01", { transport: usePilot ? "SDK route-local" : useWebMcp ? "WebMCP Chromium natif" : "humain",
      sheet: 2, baseline, zoomed, quoteUnchanged: true, crossAffaireDenied: useWebMcp, filterShot, proofShot,
      schemas, unavailableChecked: useWebMcp, browser: await browser.evaluate(() => navigator.userAgent) });
  });
});
