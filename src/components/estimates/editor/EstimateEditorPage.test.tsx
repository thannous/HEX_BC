import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { useAssistantWorkflowWebMcpTools } from "@/components/assistant/assistant-workflow-webmcp";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { EstimateEditorPage } from "@/components/estimates/editor/EstimateEditorPage";
import { EstimateLineFocusContext } from "@/components/estimates/editor/estimate-line-focus-context";

const assistantDock = vi.hoisted(() => vi.fn());
const { useEditorState, showLineCalled } = vi.hoisted(() => ({ useEditorState: vi.fn(), showLineCalled: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => ({ profile: null }) }));
vi.mock("@/components/assistant/dock-context", () => ({ useDashboardAssistant: assistantDock, useAssistantScreen: () => {} }));
vi.mock("@/hooks/useEstimateEditorActivityController", () => ({ useEstimateEditorActivityController: () => ({}) }));
vi.mock("@/hooks/useEstimateEditorHistoryController", () => ({
  useEstimateEditorHistoryController: () => ({ actions: {}, state: { isExecuting: false } }),
}));
vi.mock("@/hooks/useEstimateEditorState", () => ({ useEstimateEditorState: useEditorState }));
vi.mock("@/components/estimates/EstimateEditorTable", () => ({
  EstimateEditorTable({ scrollToItemId, onScrollToItemHandled }: { scrollToItemId?: string; onScrollToItemHandled?: () => void }) {
    const focus = useContext(EstimateLineFocusContext);
    const lineButton = useRef<HTMLButtonElement>(null);
    useLayoutEffect(() => {
      if (!focus) return;
      focus.current = (id, options) => {
        showLineCalled(id);
        if (id !== "line") return false;
        if (options?.focus !== false) lineButton.current?.focus();
        return true;
      };
      return () => { focus.current = null; };
    }, [focus]);

    return (
      <>
        <button type="button" ref={lineButton}>Quantité de Calorifuge</button>
        <output aria-label="Cible du défilement">{scrollToItemId}</output>
        {scrollToItemId && <button type="button" onClick={onScrollToItemHandled}>Défilement terminé</button>}
      </>
    );
  },
}));

function useReadyEditor(ready = true) {
  const [scrollToItemId, scrollToItem] = useState<string>();
  return {
    actions: { flushDraftSave: vi.fn(), scrollToItem },
    meta: !ready ? { kind: "loading" } : {
      kind: "ready",
      editorTableProps: {
        items: [{ id: "section", item_type: "section" }, { id: "line", item_type: "line" }],
        scrollToItemId,
      },
      drawerProps: { isAdmin: false },
      bulkSuggestDialogProps: {},
      supplierPreselectionDialogProps: {},
      sendGatingDialogProps: {},
    },
  };
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("focuses a linked line when the grid becomes ready", () => {
  let ready = false;
  useEditorState.mockImplementation(function useTestEditorState() { return useReadyEditor(ready); });
  const page = render(<EstimateEditorPage versionId="version" focusItemId="line" />);
  expect(showLineCalled).not.toHaveBeenCalled();

  ready = true;
  page.rerender(<EstimateEditorPage versionId="version" focusItemId="line" />);

  expect(screen.getByRole("button", { name: "Quantité de Calorifuge" })).toHaveFocus();
  expect(screen.getByRole("status", { name: "Cible du défilement" })).toBeEmptyDOMElement();
});

function mockAssistant(initiallyOpen = false) {
  let open = initiallyOpen;
  let onChange: (() => void) | undefined;
  assistantDock.mockReturnValue({
    isOpen: () => open,
    subscribeOpen(listener: () => void) {
      onChange = listener;
      return () => { onChange = undefined; };
    },
  });
  return (next: boolean) => { open = next; onChange?.(); };
}

it.each([false, true])("reveals a delayed line without leaving the latest message (initially open: %s)", (initiallyOpen) => {
  let ready = false;
  const setOpen = mockAssistant(initiallyOpen);
  useEditorState.mockImplementation(function useTestEditorState() { return useReadyEditor(ready); });
  const view = (focusItemId: string | null) => <>
    <textarea aria-label="Message" />
    <EstimateEditorPage versionId="version" focusItemId={focusItemId} />
  </>;
  const page = render(view("line"));
  const message = screen.getByRole("textbox", { name: "Message" });
  if (initiallyOpen) setOpen(false);
  setOpen(true);
  message.focus();
  ready = true;
  page.rerender(view("line"));
  expect(showLineCalled).toHaveBeenCalledExactlyOnceWith("line");
  expect(message).toHaveFocus();

  // A new citation clicked with the assistant already open still goes to its line.
  page.rerender(view(null));
  page.rerender(view("line"));
  expect(showLineCalled).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Quantité de Calorifuge" })).toHaveFocus();
});

it("keeps the assistant focused if it opened while the compact list was scrolling to the link", () => {
  const setOpen = mockAssistant();
  useEditorState.mockImplementation(function useTestEditorState() { return useReadyEditor(); });
  render(<>
    <textarea aria-label="Message" />
    <div data-testid="estimate-mobile-list" data-mobile-view="compact">
      <button type="button" data-estimate-mobile-item-id="line">Ligne du devis</button>
    </div>
    <EstimateEditorPage versionId="version" focusItemId="line" />
  </>);
  expect(screen.getByRole("status", { name: "Cible du défilement" })).toHaveTextContent("line");
  const message = screen.getByRole("textbox", { name: "Message" });
  setOpen(true);
  message.focus();
  act(() => screen.getByRole("button", { name: "Défilement terminé" }).click());
  expect(message).toHaveFocus();
  expect(screen.getByRole("status", { name: "Cible du défilement" })).toBeEmptyDOMElement();
});

it("passes a linked section to the scrolling path without focusing the grid", () => {
  useEditorState.mockImplementation(function useTestEditorState() { return useReadyEditor(); });
  render(<EstimateEditorPage versionId="version" focusItemId="section" />);

  expect(screen.getByRole("status", { name: "Cible du défilement" })).toHaveTextContent("section");
  expect(screen.getByRole("button", { name: "Quantité de Calorifuge" })).not.toHaveFocus();
  expect(showLineCalled).not.toHaveBeenCalled();
});

it("déclare les outils quand l’éditeur devient prêt et que le paramètre serveur est actif", async () => {
  let ready = false;
  const registerTool = vi.fn();
  Object.defineProperty(document, "modelContext", { configurable: true, value: { registerTool } });
  try {
    useEditorState.mockImplementation(function useTestEditorState() { return useReadyEditor(ready); });
    const page = render(<EstimateEditorPage versionId="version" webMcpEnabled />);
    expect(registerTool).not.toHaveBeenCalled();
    ready = true;
    page.rerender(<EstimateEditorPage versionId="version" webMcpEnabled />);
    await waitFor(() => expect(registerTool).toHaveBeenCalledWith(expect.objectContaining({ name: "ouvrir_reglages_devis" }), expect.anything()));
    const signals = registerTool.mock.calls.map(([, options]) => options.signal as AbortSignal);
    registerTool.mockClear();
    page.rerender(<EstimateEditorPage versionId="version" webMcpEnabled={false} />);
    expect(signals.every(signal => signal.aborted)).toBe(true);
    expect(registerTool).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(document, "modelContext");
  }
});

function AssistantDeclarations({ enabled }: { enabled: boolean }) {
  useAssistantWorkflowWebMcpTools({ enabled, pathname: location.pathname, userId: "owner", tenantId: "tenant", versionId: "version",
    hasSelectedLine: false, getSelectedLine: () => null, showWorkflow: () => false });
  return null;
}

it.each([[true, false], [false, true], [true, true]])("déclare un seul contrôle (éditeur %s, assistant %s)", async (page, assistant) => {
  history.replaceState(null, "", "/dashboard/estimates/version/edit");
  assistantDock.mockReturnValue(assistant ? {} : null);
  useEditorState.mockImplementation(function useTestEditorState() { return useReadyEditor(); });
  const names: string[] = [];
  Object.defineProperty(document, "modelContext", { configurable: true, value: {
    registerTool(tool: WebMcpTool) { names.push(tool.name); },
  } });
  try {
    render(<><EstimateEditorPage versionId="version" webMcpEnabled={page} canReadSendControl /><AssistantDeclarations enabled={assistant} /></>);
    await waitFor(() => expect(names).toContain("lire_blocages_envoi"));
    await act(async () => {});
    expect(names.filter(name => /envoi/.test(name))).toEqual(["lire_blocages_envoi"]);
  } finally {
    Reflect.deleteProperty(document, "modelContext");
  }
});
