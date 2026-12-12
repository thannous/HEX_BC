import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WebMcpTool } from "@/lib/webmcp/model-context";

import { AssistantBusinessActions, type BusinessActionsHandle } from "./AssistantBusinessActions";
import { changedPage, occupied } from "./business-action-page";

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), push: vi.fn(), run: vi.fn(), register: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/app/dashboard/_actions/assistant-workflows", () => ({ resolveBusinessTargetFromPage: mocks.resolve }));
vi.mock("@/lib/webmcp/use-webmcp-tools", () => ({ useWebMcpTools: mocks.register }));
vi.mock("./business-action-page", async importOriginal => ({
  ...await importOriginal<typeof import("./business-action-page")>(), runBusinessAction: mocks.run,
}));

type State = ComponentProps<typeof AssistantBusinessActions>["screen"];
const source = "/dashboard";
const target = { page: "devis", projectId: "a", project: "Orion", reference: "A1", versionId: "v", editor: true, number: 2, revision: "t1" };
const destination = "/dashboard/estimates/v/edit";
const command = { action: "simuler_prix", libelle: "Vanne", affaire: "Orion" };
const receipt = { etat: "confirmation_attendue", message: "Vérifiez la proposition." };

function mount(initial: Partial<State> = {}) {
  const ref = createRef<BusinessActionsHandle>();
  const state: State = {
    enabled: true, blocked: false, pathname: source, scope: {}, show: vi.fn(), review: null, round: null, ...initial,
  };
  const display = () => <AssistantBusinessActions handle={ref} webMcp owner={{ userId: "u", tenantId: "t" }} screen={{ ...state }} />;
  const { rerender } = render(display());
  const change = (patch: Partial<State>) => { Object.assign(state, patch); rerender(display()); };
  const capture = () => ref.current!.capture(state.scope);
  const send = async () => { await act(async () => { await capture()(command, new AbortController().signal); }); };
  const browser = async (input: unknown) => {
    const [tool] = mocks.register.mock.lastCall![1] as WebMcpTool[];
    await act(async () => { await tool.execute(input, { signal: new AbortController().signal }); });
  };
  const follow = () => fireEvent.click(screen.getByRole("button", { name: "Ouvrir et préparer" }));
  return { ref, capture, send, follow, browser, change };
}

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", source);
  mocks.resolve.mockResolvedValue({ ok: true, data: target });
  mocks.run.mockResolvedValue(receipt);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

describe("assistant du tableau de bord", () => {
  it("attend le membre, relit la cible puis vérifie la destination montée avant de préparer", async () => {
    const { send, follow, change } = mount();
    await send();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
    follow();
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(destination));
    expect(mocks.resolve).toHaveBeenCalledTimes(2);
    window.history.replaceState(null, "", destination);
    change({ pathname: destination, round: { versionId: "v" } as State["round"] });
    await screen.findByText(receipt.message);
    expect(mocks.resolve).toHaveBeenCalledTimes(3);
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(mocks.run.mock.lastCall?.at(-1)).toBe(false);
  });

  it("conserve le canal WebMCP et refuse le remplacement d’une confirmation", async () => {
    const { send, follow, browser, change } = mount();
    await browser(command);
    await send();
    expect(mocks.resolve).toHaveBeenCalledTimes(1);
    follow();
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(destination));
    window.history.replaceState(null, "", destination);
    change({ pathname: destination, round: { versionId: "v" } as State["round"] });
    await screen.findByText(receipt.message);
    expect(mocks.run.mock.lastCall?.at(-1)).toBe(true);
  });

  it("abandonne le changement de page après un changement de conversation ou un clic Annuler", async () => {
    const { ref, capture, send } = mount();
    const previous = capture();
    await send();
    act(() => ref.current!.resetConversation());
    await act(async () => { await previous(command, new AbortController().signal); });
    expect(screen.queryByTestId("assistant-action")).toBeNull();
    expect(mocks.resolve).toHaveBeenCalledTimes(1);
    await send();
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(screen.queryByTestId("assistant-action")).toBeNull();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("bloque une autre sélection pendant la lecture du serveur", async () => {
    let finish!: () => void;
    mocks.resolve.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ok: true, data: target }); }));
    const { change, capture } = mount({ scope: { lineId: "1" } });
    let pending!: Promise<unknown>;
    act(() => { pending = capture()(command, new AbortController().signal); });
    change({ scope: { lineId: "2" } });
    await act(async () => { finish(); await pending; });
    expect(screen.getByRole("alert").textContent).toBe(changedPage);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each(["editor", "autosave", "expiry", "version", "line"])("ne quitte pas la page · %s", async reason => {
    const blocksNavigation = vi.fn(() => reason === "editor");
    const { send, follow, change } = mount({ round: { versionId: "v0", blocksNavigation } as unknown as State["round"] });
    await send();
    const block = (event: Event) => event.preventDefault();
    if (reason === "autosave") window.addEventListener("mergeone:check-navigation", block, { once: true });
    if (reason === "expiry") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 181_000);
    if (reason === "version") mocks.resolve.mockResolvedValueOnce({ ok: true, data: { ...target, revision: "t2" } });
    if (reason === "line") change({ scope: { lineId: "other" } });
    try {
      follow();
      await screen.findByRole("alert");
      expect(mocks.push).not.toHaveBeenCalled();
      expect(mocks.run).not.toHaveBeenCalled();
    } finally { window.removeEventListener("mergeone:check-navigation", block); vi.restoreAllMocks(); }
  });

  it("rend un refus immédiat visible et ne déclenche pas de lecture quand un brouillon est ouvert", async () => {
    const { send } = mount({ blocked: true });
    await send();
    expect(screen.getByRole("alert").textContent).toBe(occupied);
    expect(mocks.resolve).not.toHaveBeenCalled();
  });
});
