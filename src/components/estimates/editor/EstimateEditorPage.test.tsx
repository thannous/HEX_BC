import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { EstimateEditorPage } from "@/components/estimates/editor/EstimateEditorPage";
import { EstimateLineFocusContext } from "@/components/estimates/editor/estimate-line-focus-context";

const { useEditorState, showLineCalled } = vi.hoisted(() => ({ useEditorState: vi.fn(), showLineCalled: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => ({ profile: null }) }));
vi.mock("@/components/assistant/dock-context", () => ({ useDashboardAssistant: () => null, useAssistantScreen: () => {} }));
vi.mock("@/hooks/useEstimateEditorActivityController", () => ({ useEstimateEditorActivityController: () => ({}) }));
vi.mock("@/hooks/useEstimateEditorHistoryController", () => ({
  useEstimateEditorHistoryController: () => ({ actions: {}, state: { isExecuting: false } }),
}));
vi.mock("@/hooks/useEstimateEditorState", () => ({ useEstimateEditorState: useEditorState }));
vi.mock("@/components/estimates/EstimateEditorTable", () => ({
  EstimateEditorTable({ scrollToItemId }: { scrollToItemId?: string }) {
    const focus = useContext(EstimateLineFocusContext);
    const lineButton = useRef<HTMLButtonElement>(null);
    useLayoutEffect(() => {
      if (!focus) return;
      focus.current = (id) => {
        showLineCalled(id);
        if (id !== "line") return false;
        lineButton.current?.focus();
        return true;
      };
      return () => { focus.current = null; };
    }, [focus]);

    return (
      <>
        <button type="button" ref={lineButton}>Quantité de Calorifuge</button>
        <output aria-label="Cible du défilement">{scrollToItemId}</output>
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
