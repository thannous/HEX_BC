import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AssistantDockContext, type RegisteredItemTemplatePage } from "@/components/assistant/dock-context";
import type { ItemTemplateDefinition } from "@/lib/takeoff/item-template";
import type { WebMcpTool } from "@/lib/webmcp/model-context";

import { PersonalItemTemplateEditor } from "./PersonalItemTemplateEditor";

// Items an agent prepares in the member's own template (TI-741). Ways it could mislead: a template saved before the
// member's click, an item that lands in another editor than the one the question named, a discriminant or a synonym
// the member cannot see or correct before saving.
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/dashboard/takeoff/gabarits" }));
vi.mock("@/app/dashboard/takeoff/gabarits/actions", () => ({
  savePersonalTemplateAction: vi.fn(), deletePersonalTemplateAction: vi.fn(),
  listItemTemplatesForAgentAction: vi.fn(), readItemTemplateForAgentAction: vi.fn(),
}));

import { savePersonalTemplateAction } from "@/app/dashboard/takeoff/gabarits/actions";

const TENANT = "8b3f6d21-0c11-4b37-9d0f-0a6c2a1e0001";
const OWN = "8b3f6d21-0c11-4b37-9d0f-0a6c2a1e0002";
const USER = "8b3f6d21-0c11-4b37-9d0f-0a6c2a1e0003";
const initial: ItemTemplateDefinition = { contract: 1, title: "Mon gabarit", families: [
  { id: "ef", title: "Eau froide", lines: [{ id: "poste-1", label: "Tube cuivre DN 16", expectedUnit: "m", measurementBasis: null, qualifiers: {}, synonyms: [] }] },
  { id: "eu", title: "Évacuations", lines: [] },
] };
const prepared = [{ famille: "Évacuations", designation: "Tube PVC 100", unite: "m", discriminants: { reseau: "EU" }, synonymes: ["EU", "Eaux usées"] }];

function setup() {
  const tools = new Map<string, WebMcpTool>();
  Object.defineProperty(document, "modelContext", { configurable: true, value: {
    registerTool: async (tool: WebMcpTool) => { tools.set(tool.name, tool); },
  } });
  const registerItemTemplatePage = vi.fn((value: RegisteredItemTemplatePage) => { void value; return () => undefined; });
  const view = render(<AssistantDockContext.Provider value={{ registerItemTemplatePage } as never}>
    <PersonalItemTemplateEditor tenantId={TENANT} userId={USER} target={{ id: OWN, revision: 3 }} initialDefinition={initial} webMcp />
  </AssistantDockContext.Provider>);
  const execute = (name: string, input: unknown) => tools.get(name)!.execute(input, { signal: new AbortController().signal });
  return { view, tools, execute, registered: () => registerItemTemplatePage.mock.calls.at(-1)![0] };
}

beforeEach(() => vi.mocked(savePersonalTemplateAction).mockResolvedValue({ ok: true, data: undefined }));
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "modelContext");
  vi.clearAllMocks();
});

describe("items an agent prepares in the member's own template", () => {
  it("shows them to check, saves nothing, and saves them as shown on the member's click", async () => {
    const { tools, execute } = setup();
    await waitFor(() => expect([...tools.keys()]).toEqual(["lister_gabarits", "lire_gabarit", "preparer_postes_gabarit"]));
    expect(await act(() => execute("preparer_postes_gabarit", { postes: prepared }))).toEqual({
      message: "Les postes sont ajoutés dans l’éditeur. Rien n’est enregistré : l’utilisateur les vérifie puis enregistre lui-même son gabarit." });

    expect(screen.getByText("Préparé par l’assistant · à vérifier")).toBeVisible();
    const added = screen.getByDisplayValue("Tube PVC 100");
    const id = added.id.replace(/^designation-/, "");
    expect(screen.getByLabelText(`Réseau du poste ${id}`)).toHaveValue("EU");
    expect(screen.getByLabelText(`Synonymes du poste ${id}`)).toHaveValue("EU, Eaux usées");
    expect(screen.getByRole("status")).toHaveTextContent("1 poste préparé par l’assistant : vérifiez-le");
    expect(savePersonalTemplateAction).not.toHaveBeenCalled();

    // The member corrects what the agent proposed, then saves.
    fireEvent.change(screen.getByLabelText(`Synonymes du poste ${id}`), { target: { value: "EU,  EV , " } });
    fireEvent.change(screen.getByLabelText(`Réseau du poste ${id}`), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText(`Diamètre du poste ${id}`), { target: { value: "100" } });
    const save = screen.getByRole("button", { name: "Enregistrer mon gabarit" });
    expect(save).toHaveAttribute("data-agent-confirm");
    fireEvent.click(save);
    await waitFor(() => expect(savePersonalTemplateAction).toHaveBeenCalledTimes(1));
    const [, target, definition] = vi.mocked(savePersonalTemplateAction).mock.calls[0]!;
    expect(target).toEqual({ id: OWN, revision: 3 });
    expect((definition as ItemTemplateDefinition).families[1]!.lines).toEqual([{ id, label: "Tube PVC 100", expectedUnit: "m",
      measurementBasis: null, qualifiers: { diameter: "100" }, synonyms: ["EU", "EV"] }]);
  });

  it("adds nothing when an item names an unknown family, and says so on the page", async () => {
    const { tools, execute } = setup();
    await waitFor(() => expect(tools.has("preparer_postes_gabarit")).toBe(true));
    expect(await act(() => execute("preparer_postes_gabarit", { postes: [...prepared, { famille: "Gaz", designation: "Tube" }] }))).toEqual({
      erreur: "Famille inconnue : « Gaz ». Familles du gabarit : Eau froide, Évacuations." });
    expect(screen.queryByDisplayValue("Tube PVC 100")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Famille inconnue");
  });

  it("does not add a late proposal after the same saved template was closed and reopened", async () => {
    const first = setup();
    await waitFor(() => expect(first.registered()).toBeDefined());
    const editorId = first.registered().editor?.()?.editorId;
    first.view.unmount();
    const second = setup();
    await waitFor(() => expect(second.registered()).toBeDefined());
    let accepted: boolean | undefined;
    act(() => { accepted = second.registered().run({ kind: "item_template_lines", templateId: OWN, editorId: editorId!, postes: prepared }); });
    expect(accepted).toBe(false);
    expect(screen.queryByDisplayValue("Tube PVC 100")).toBeNull();
  });

  it("runs the written assistant's request in the editor it named only, and refuses while a deletion waits", async () => {
    const { registered } = setup();
    await waitFor(() => expect(registered()).toBeDefined());
    const editor = registered().editor?.();
    expect(editor).toEqual({ templateId: OWN, editorId: expect.any(String), familles: ["Eau froide", "Évacuations"] });
    const request = { kind: "item_template_lines", templateId: OWN, editorId: editor!.editorId, postes: prepared } as const;
    expect(registered().run({ ...request, templateId: null })).toBe(false);
    expect(registered().run({ kind: "item_template_preview", projectId: OWN,
      source: { kind: "company", template_key: "plomberie", template_revision: 1 }, expectedListRevision: 0 })).toBe(false);
    expect(screen.queryByDisplayValue("Tube PVC 100")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Autres actions du gabarit" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Supprimer mon gabarit" }));
    act(() => { registered().run(request); });
    expect(screen.queryByDisplayValue("Tube PVC 100")).toBeNull();
    expect(screen.getByRole("status", { hidden: true })).toHaveTextContent("La suppression du gabarit attend votre décision : rien n’a été ajouté.");

    fireEvent.click(screen.getByRole("button", { name: "Conserver le gabarit" }));
    act(() => { registered().run(request); });
    expect(screen.getByDisplayValue("Tube PVC 100")).toBeVisible();
    expect(savePersonalTemplateAction).not.toHaveBeenCalled();
  });
});
