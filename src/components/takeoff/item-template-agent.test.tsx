import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AssistantDockContext, type RegisteredItemTemplatePage } from "@/components/assistant/dock-context";
import type { WebMcpTool } from "@/lib/webmcp/model-context";

import { ApplyItemTemplateDialog, ITEM_TEMPLATE_PREVIEW_OPEN, ItemTemplatesUnavailable } from "./ApplyItemTemplateDialog";
import { createItemTemplatePreviewController, ITEM_TEMPLATE_OUTSIDE } from "./item-template-webmcp";
import { EARLIER_ANALYSIS_PARAM } from "@/lib/takeoff/earlier-analysis";
import { TakeoffToolsProvider as TakeoffPageTools } from "./TakeoffToolsProvider";
import { createTakeoffToolViewStore } from "./takeoff-tool-view";

// The preview of a template's application asked by an agent on the affaire's takeoff page (TI-741). Ways it could
// mislead: a preview opened on another template than the one named, a confirmation sent without the member's click, a
// refusal nobody sees, a request of another affaire run on this page.
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("./TakeoffItemListActions", () => ({ useRefreshItemList: () => vi.fn() }));
vi.mock("@/app/dashboard/takeoff/gabarits/actions", () => ({
  listItemTemplatesForAgentAction: vi.fn(), readItemTemplateForAgentAction: vi.fn(),
}));

import { listItemTemplatesForAgentAction, readItemTemplateForAgentAction } from "@/app/dashboard/takeoff/gabarits/actions";

const PROJECT = "7a2e5c10-0c11-4b37-9d0f-0a6c2a1e0001";
const TENANT = "7a2e5c10-0c11-4b37-9d0f-0a6c2a1e0002";
const ZINC = "7a2e5c10-0c11-4b37-9d0f-0a6c2a1e0003";
const USER = "7a2e5c10-0c11-4b37-9d0f-0a6c2a1e0004";
const base = `/dashboard/affaires/${PROJECT}/takeoff`;
const zinc = { kind: "personal", template_id: ZINC, template_revision: 2 } as const;
const company = { kind: "company", template_key: "plomberie", template_revision: 4 } as const;
const OPTIONS = [{ source: zinc, title: "Zinc" }, { source: company, title: "Plomberie fictive" }];
const preview = { kind: "preview" as const, review_token: "ZmljdGlm." + "a".repeat(64), expected_revision: 3,
  source: { kind: "personal" as const, title: "Zinc", version: 2 }, retained_count: 1,
  sections: [{ title: "Eau froide", lines: [{ label: "Tube EF", unit: "m", change: "added" as const }] }] };

function fakeModelContext() {
  const tools = new Map<string, WebMcpTool>();
  declared = tools;
  Object.defineProperty(document, "modelContext", { configurable: true, value: {
    registerTool: async (tool: WebMcpTool, { signal }: { signal: AbortSignal }) => {
      tools.set(tool.name, tool);
      signal.addEventListener("abort", () => tools.delete(tool.name), { once: true });
    },
  } });
  return (name: string, input: unknown = {}, signal = new AbortController().signal) => tools.get(name)!.execute(input, { signal });
}

let declared = new Map<string, WebMcpTool>();
const page = (children: ReactNode, dock?: { registerItemTemplatePage: (value: RegisteredItemTemplatePage) => () => void }) => {
  const tools = <TakeoffPageTools enabled projectId={PROJECT} tenantId={TENANT} userId={USER}>{children}</TakeoffPageTools>;
  return dock ? <AssistantDockContext.Provider value={dock as never}>{tools}</AssistantDockContext.Provider> : tools;
};
const dialog = <ApplyItemTemplateDialog projectId={PROJECT} options={OPTIONS} />;
const sent = (request: ReturnType<typeof vi.fn>) => request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));

beforeEach(() => {
  window.history.replaceState(null, "", base);
  router.push.mockImplementation((url: string) => window.history.pushState(null, "", url));
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "modelContext");
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the preview of a template asked by an agent", () => {
  it("opens the dialog on the named template's preview, and only the member's click confirms it", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, data: preview }));
    vi.stubGlobal("fetch", request);
    const execute = fakeModelContext();
    render(page(dialog));
    await waitFor(() => expect(document.querySelector("button")).not.toBeNull());

    await waitFor(async () => expect(await execute("ouvrir_apercu_gabarit", { gabarit: `personnel:${ZINC}` })).toEqual({
      gabarit: { titre: "Zinc", origine: "personnel", version: 2 }, postes_a_ajouter: 1, postes_de_l_affaire_conserves: 1, unites_conservees: 0,
      sections: [{ titre: "Eau froide", a_ajouter: 1 }], sections_non_citees: 0,
      message: "L’aperçu est ouvert à l’écran. Rien n’est appliqué : l’utilisateur vérifie l’aperçu et confirme lui-même." }));
    expect(await screen.findByRole("heading", { name: "Aperçu de l’application" })).toBeVisible();
    expect(screen.getByText("Aperçu ouvert à la demande de l’assistant. Rien n’est appliqué avant votre confirmation.")).toBeVisible();
    expect(sent(request)).toEqual([{ kind: "preview", source: zinc }]);

    // A second request never replaces the preview the member is reading.
    expect(await execute("ouvrir_apercu_gabarit", { gabarit: "entreprise:plomberie" })).toEqual({ erreur: ITEM_TEMPLATE_PREVIEW_OPEN });
    // Among the dialog's status regions (its footer's note says what is kept), the one that says the refusal.
    const refusal = await within(screen.getByRole("dialog")).findByText(`Demande de l’assistant refusée : ${ITEM_TEMPLATE_PREVIEW_OPEN}`);
    expect(refusal).toHaveAttribute("role", "status");
    const confirm = screen.getByRole("button", { name: "Confirmer l’application" });
    expect(confirm).toHaveAttribute("data-agent-confirm");
    expect(request).toHaveBeenCalledTimes(1);

    request.mockResolvedValueOnce(Response.json({ ok: true, data: { kind: "recorded", revisionId: ZINC, revision: 4,
      contentSha256: "e".repeat(64), replayed: false } }));
    fireEvent.click(confirm);
    await waitFor(() => expect(sent(request)[1]).toEqual({ kind: "confirm", review_token: preview.review_token, intent_key: expect.any(String) }));
  });

  it("says on the page why a template is not offered, and asks nothing", async () => {
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    const execute = fakeModelContext();
    render(page(dialog));
    await waitFor(async () => expect(await execute("ouvrir_apercu_gabarit", { gabarit: "personnel:7a2e5c10-0c11-4b37-9d0f-0a6c2a1e0999" }))
      .toEqual({ erreur: "Ce gabarit n’est pas proposé dans cette affaire. Rechargez la page s’il vient d’être créé ou modifié." }));
    expect(screen.getByRole("status")).toHaveTextContent("Ce gabarit n’est pas proposé dans cette affaire.");
    expect(request).not.toHaveBeenCalled();
  });

  it("opens the whole list of an affaire with an estimate, then says why no template applies there", async () => {
    const execute = fakeModelContext();
    const view = render(page(null));
    await waitFor(() => expect(declared.has("ouvrir_apercu_gabarit")).toBe(true));
    const answer = execute("ouvrir_apercu_gabarit", { gabarit: "entreprise:plomberie" });
    await waitFor(() => expect(window.location.search).toBe("?postes=liste"));
    expect(window.location.hash).toBe("#postes-a-mesurer");
    const reason = "Une DPGF exploitable fournit la liste des postes de cette affaire : aucun gabarit ne s’applique.";
    view.rerender(page(<ItemTemplatesUnavailable reason={reason} />));
    await expect(answer).resolves.toEqual({ erreur: reason });
    expect(await screen.findByRole("status")).toHaveTextContent(reason);
  });

  it("says on the page that a request ended before the list showed", async () => {
    const execute = fakeModelContext();
    render(page(null));
    await waitFor(() => expect(declared.has("ouvrir_apercu_gabarit")).toBe(true));
    const cancel = new AbortController();
    const answer = execute("ouvrir_apercu_gabarit", { gabarit: "entreprise:plomberie" }, cancel.signal);
    await waitFor(() => expect(window.location.search).toBe("?postes=liste"));
    cancel.abort();
    await expect(answer).resolves.toEqual({ erreur: "La consultation a été interrompue." });
    const refusal = await screen.findByText("Demande de l’assistant refusée : La consultation a été interrompue.");
    expect(refusal.closest("[role=status]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fermer" }));
    expect(refusal).not.toBeInTheDocument();
  });

  it("does not ask for a preview after the user switches to an earlier analysis while the list loads", async () => {
    const store = createTakeoffToolViewStore();
    const controller = createItemTemplatePreviewController(PROJECT, router, store);
    const open = vi.fn(async () => ({ preview } as const));
    const answer = controller.open({ gabarit: `personnel:${ZINC}` }, new AbortController().signal);
    await waitFor(() => expect(window.location.search).toBe("?postes=liste"));
    window.history.replaceState(null, "", `${base}?${EARLIER_ANALYSIS_PARAM}=${ZINC}&postes=liste`);
    store.publish("templates", { open });
    await expect(answer).resolves.toEqual({ refusal: ITEM_TEMPLATE_OUTSIDE, silent: true });
    expect(open).not.toHaveBeenCalled();
  });

  it("discards a preview whose WebMCP request was cancelled while loading", async () => {
    const response = Promise.withResolvers<Response>();
    const request = vi.fn<typeof fetch>(() => response.promise);
    vi.stubGlobal("fetch", request);
    const execute = fakeModelContext();
    const cancel = new AbortController();
    render(page(dialog));
    await waitFor(() => expect(declared.has("ouvrir_apercu_gabarit")).toBe(true));
    const answer = execute("ouvrir_apercu_gabarit", { gabarit: `personnel:${ZINC}` }, cancel.signal);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    cancel.abort();
    response.resolve(Response.json({ ok: true, data: preview }));
    await expect(answer).resolves.toEqual({ erreur: "La consultation a été interrompue." });
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(screen.queryByRole("button", { name: "Confirmer l’application" })).toBeNull();
  });

  it("refuses outside the affaire's takeoff page", async () => {
    const execute = fakeModelContext();
    render(page(dialog));
    await waitFor(() => expect(execute).toBeDefined());
    window.history.replaceState(null, "", `/dashboard/affaires/${PROJECT}`);
    await waitFor(async () => expect(await execute("ouvrir_apercu_gabarit", { gabarit: "entreprise:plomberie" }))
      .toEqual({ erreur: ITEM_TEMPLATE_OUTSIDE }));
  });

  it("runs the written assistant's request of this affaire only", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, data: preview }));
    vi.stubGlobal("fetch", request);
    const registerItemTemplatePage = vi.fn((value: RegisteredItemTemplatePage) => { void value; return () => undefined; });
    render(page(dialog, { registerItemTemplatePage }));
    await waitFor(() => expect(registerItemTemplatePage).toHaveBeenCalled());
    const registered = registerItemTemplatePage.mock.calls.at(-1)![0];
    expect(registered.pathname).toBe(base);
    expect(registered.run({ kind: "item_template_preview", projectId: ZINC, source: zinc, expectedListRevision: 3 })).toBe(false);
    expect(registered.run({ kind: "item_template_lines", templateId: null, editorId: ZINC, postes: [{ designation: "Tube" }] })).toBe(false);
    expect(registered.run({ kind: "item_template_preview", projectId: PROJECT, source: zinc, expectedListRevision: 3 })).toBe(true);
    expect(await screen.findByRole("heading", { name: "Aperçu de l’application" })).toBeVisible();
    expect(sent(request)).toEqual([{ kind: "preview", source: zinc }]);
  });

  it("discards a page preview for a different list revision than the assistant read", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, data: { ...preview, expected_revision: 4 } }));
    vi.stubGlobal("fetch", request);
    const registerItemTemplatePage = vi.fn((value: RegisteredItemTemplatePage) => { void value; return () => undefined; });
    render(page(dialog, { registerItemTemplatePage }));
    await waitFor(() => expect(registerItemTemplatePage).toHaveBeenCalled());
    const workflow = { kind: "item_template_preview", projectId: PROJECT, source: zinc, expectedListRevision: 3 } as const;
    expect(registerItemTemplatePage.mock.calls.at(-1)![0].run(workflow)).toBe(true);
    expect(await screen.findByRole("status")).toHaveTextContent("La liste des postes a changé");
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Confirmer l’application" })).toBeNull();
  });

  it("does not substitute the displayed template when the assistant read an earlier version", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, data: preview }));
    vi.stubGlobal("fetch", request);
    const registerItemTemplatePage = vi.fn((value: RegisteredItemTemplatePage) => { void value; return () => undefined; });
    render(page(dialog, { registerItemTemplatePage }));
    await waitFor(() => expect(registerItemTemplatePage).toHaveBeenCalled());
    expect(registerItemTemplatePage.mock.calls.at(-1)![0].run({ kind: "item_template_preview", projectId: PROJECT,
      source: { ...zinc, template_revision: 1 }, expectedListRevision: 3 })).toBe(true);
    expect(await screen.findByRole("status")).toHaveTextContent("Le gabarit a changé de version");
    expect(request).not.toHaveBeenCalled();
  });

  it("lists and reads the templates through the server, for the page's member and company", async () => {
    vi.mocked(listItemTemplatesForAgentAction).mockResolvedValue({ ok: true, data: { gabarits: [], autres: 0 } });
    vi.mocked(readItemTemplateForAgentAction).mockResolvedValue({ ok: false, error: { status: 404, code: "NOT_FOUND",
      message: "Gabarit introuvable.", retryable: false } });
    const execute = fakeModelContext();
    render(page(dialog));
    await waitFor(async () => expect(await execute("lister_gabarits")).toEqual({ gabarits: [], autres: 0 }));
    expect(await execute("lire_gabarit", { gabarit: "entreprise:plomberie", offset: 20, version: 4 })).toEqual({ erreur: "Gabarit introuvable." });
    expect(listItemTemplatesForAgentAction).toHaveBeenCalledWith(TENANT, USER);
    expect(readItemTemplateForAgentAction).toHaveBeenCalledWith(TENANT, USER, { gabarit: "entreprise:plomberie", offset: 20, version: 4 });
    expect(await execute("lire_gabarit", { gabarit: "entreprise:plomberie", quantite: 3 })).toEqual({
      erreur: "Indiquez un gabarit rendu par lister_gabarits et, au besoin, un offset entier." });
    expect(readItemTemplateForAgentAction).toHaveBeenCalledTimes(1);
  });
});
