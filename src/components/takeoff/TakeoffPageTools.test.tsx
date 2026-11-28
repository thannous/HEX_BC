import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { itemTableLineDetailHref } from "@/lib/takeoff/item-detail-address";
import { fetchItemLine, fetchItemTable } from "@/lib/takeoff/item-table-client";
import {
  FIXTURE_ITEM_PROJECT, fixtureAnswer, fixtureItemId, fixtureItemTable, fixturePoste, fixtureReading,
} from "@/lib/takeoff/item-table.test-fixtures";
import type { WebMcpTool } from "@/lib/webmcp/model-context";

import { TakeoffPageTools } from "./TakeoffPageTools";
import { type TakeoffToolViews, useTakeoffToolView } from "./takeoff-tool-view";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/lib/takeoff/item-table-client", () => ({ fetchItemLine: vi.fn(), fetchItemTable: vi.fn() }));

const base = `/dashboard/affaires/${FIXTURE_ITEM_PROJECT}/takeoff`;
const filterTool = "filtrer_ecarts_metre";
const detailTool = "ouvrir_preuve_ecart";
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

function Screen({ table, detail, plan }: Partial<TakeoffToolViews>) {
  useTakeoffToolView("table", table ?? null);
  useTakeoffToolView("detail", detail ?? null);
  useTakeoffToolView("plan", plan ?? null);
  return null;
}

const page = (children?: ReactNode, enabled = true) => (
  <TakeoffPageTools enabled={enabled} projectId={FIXTURE_ITEM_PROJECT}>{children}</TakeoffPageTools>
);
const overview = () => ({ ...fixture, hasDpgfReference: true });
const query = () => new URLSearchParams(window.location.search).toString();
const item = { ...fixture, line: lavabo };
const filtered = () => ({ total: 1, lines: [{ line: lavabo }] });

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
  await waitFor(() => expect([...context.tools.keys()]).toEqual([filterTool, detailTool]));
  return { ...context, ...view };
}

describe("Outils WebMCP du métré", () => {
  it("ne déclare rien sans activation ou API, et retire les outils en quittant la page ou au démontage", async () => {
    const withoutApi = render(page());
    withoutApi.unmount();
    const model = fakeModelContext();
    const { rerender, unmount } = render(page(null, false));
    expect(model.registerTool).not.toHaveBeenCalled();
    rerender(page());
    await waitFor(() => expect(model.registerTool).toHaveBeenCalledTimes(2));
    for (const tool of model.tools.values()) {
      expect(tool.annotations).toEqual({ untrustedContentHint: true });
      expect(tool.description.length).toBeLessThanOrEqual(500);
    }
    window.history.pushState(null, "", `${base}/job/review`);
    rerender(page());
    expect(model.tools.size).toBe(0);
    window.history.pushState(null, "", base);
    rerender(page());
    await waitFor(() => expect(model.tools.size).toBe(2));
    unmount();
    expect(model.tools.size).toBe(0);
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
    expect(result).toHaveBeenCalledWith({ section: "Plomberie", total: 1, lignes: [{ ...expected, plan: true }], autres: 0 });
    expect(registerTool).toHaveBeenCalledTimes(2);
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
    await expect(call).resolves.toEqual({ section: "Gros œuvre", total: 0, lignes: [], autres: 0 });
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

  it("borne les lignes renvoyées et compte seulement les autres lignes de la page", async () => {
    const { executeTool, rerender } = await mountTools();
    const call = executeTool(filterTool, {});
    await waitFor(() => expect(query()).toBe("posteGap=review"));
    const rows = Array.from({ length: 12 }, (_, index) => ({ ...lavabo, itemId: fixtureItemId(index + 1), label: "WC" }));
    const renderRows = (lines: typeof rows) => rerender(page(<Screen table={{ query: query(),
      page: { lines: lines.map((line) => ({ line })), total: 20 } }} />));
    renderRows(rows);
    await expect(call).resolves.toMatchObject({ section: null, total: 20, lignes: Array(8).fill(expect.objectContaining({ libelle: "WC" })), autres: 4 });
    renderRows(rows.map((row) => ({ ...row, label: "«".repeat(120) + "…", expectedUnit: "\u0001".repeat(50) })));
    const bounded = await executeTool(filterTool, {});
    expect(JSON.stringify(bounded).length).toBeLessThanOrEqual(1_500);
    expect(bounded).toMatchObject({ lignes: expect.arrayContaining([expect.objectContaining({ libelle: "«".repeat(60) })]) });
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
      gap: { quantity: 1, percent: 100, requiresReview: false },
    };
    const identity = { itemId: lavabo.itemId, planRequest: "plan-rdc", page: 2, documentKey: "pdf-b" };
    const decision = { shown: true } as const;
    const detail = { query: query(), line, planName: "sanitaires.pdf", planIdentity: identity, decision };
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
    expect(registerTool).toHaveBeenCalledTimes(2);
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
    const detail = { query: query(), line, planName: "sanitaires.pdf", planIdentity: identity,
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

  it("renvoie la décision affichée si la vérification aboutit avant le délai", async () => {
    const { executeTool, rerender } = await mountTools();
    const reply = vi.fn();
    const call = executeTool(detailTool, { poste: lavabo.itemId }).then(reply);
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    const identity = { itemId: lavabo.itemId, planRequest: "plan-rdc", page: 2, documentKey: "pdf-b" };
    const baseDetail = { query: query(), line: lavabo, planName: "sanitaires.pdf", planIdentity: identity };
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
    const detail = { query: query(), line: lavabo, planName: "sanitaires.pdf", planIdentity: identity,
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
