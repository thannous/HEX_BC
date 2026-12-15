import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EstimateEditorAgentBridge } from "./EstimateEditorAgentBridge";

// The trial's boundary: the browser's agent reads the editor and moves through it, and writes nothing. Ways it
// could mislead: a press or a typed quantity that goes through, a view the page reserved for the member opened
// anyway, tools left declared once the editor is gone.
type Tool = { name: string; execute: (input: unknown, context: { signal: AbortSignal }) => Promise<unknown> };
type ActResult = { ok: boolean; error?: { message: string } };

const declared = new Map<string, { tool: Tool; signal: AbortSignal }>();
const addLine = vi.fn();

function Editor() {
  return (
    <>
      <EstimateEditorAgentBridge />
      <Button onClick={addLine}>Ajouter une ligne</Button>
      <label>Quantité <Input defaultValue="3" /></label>
      <Tabs defaultValue="lignes">
        <TabsList aria-label="Vues du devis">
          <TabsTrigger value="lignes">Lignes</TabsTrigger>
          <TabsTrigger value="synthese">Synthèse</TabsTrigger>
        </TabsList>
        <TabsContent value="lignes">Lignes du devis</TabsContent>
        <TabsContent value="synthese">Synthèse du devis</TabsContent>
      </Tabs>
      <div data-agent-confirm="Montre les marges du devis">
        <Tabs defaultValue="prix">
          <TabsList aria-label="Détail des prix">
            <TabsTrigger value="prix">Prix</TabsTrigger>
            <TabsTrigger value="marges">Marges</TabsTrigger>
          </TabsList>
          <TabsContent value="prix">Prix de vente</TabsContent>
          <TabsContent value="marges">Marges du devis</TabsContent>
        </Tabs>
      </div>
    </>
  );
}

const act = (steps: { ref: string; action: string; args?: unknown[] }[]) =>
  declared.get("act")!.tool.execute({ steps }, { signal: new AbortController().signal }) as Promise<ActResult>;

beforeEach(() => {
  Object.defineProperty(document, "modelContext", {
    configurable: true,
    value: { registerTool: async (tool: Tool, { signal }: { signal: AbortSignal }) => { declared.set(tool.name, { tool, signal }); } },
  });
});
afterEach(() => {
  cleanup();
  declared.clear();
  addLine.mockReset();
  Reflect.deleteProperty(document, "modelContext");
});

describe("the quote editor's agent bridge", () => {
  it("lets the agent read the editor and change the view it shows", async () => {
    render(<Editor />);
    await waitFor(() => expect([...declared.keys()].sort()).toEqual(["act", "query", "snapshot"]));
    const components = await declared.get("snapshot")!.tool.execute({}, { signal: new AbortController().signal }) as { component: string; label?: string }[];
    expect(components).toContainEqual(expect.objectContaining({ component: "button", label: "Ajouter une ligne", actions: [] }));

    expect(await act([{ ref: "Vues du devis", action: "setValue", args: ["synthese"] }])).toMatchObject({ ok: true });
    expect(screen.getByRole("tab", { name: "Synthèse" })).toHaveAttribute("aria-selected", "true");
  });

  it("only advertises permitted actions and withdraws a pending query when the caller cancels", async () => {
    render(<Editor />);
    await waitFor(() => expect(declared.has("query")).toBe(true));
    const query = declared.get("query")!.tool;
    const controller = new AbortController();
    const entries = await query.execute({ kind: "tabs" }, controller);
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Vues du devis", actions: ["setValue"] }),
      expect.objectContaining({ label: "Détail des prix", actions: [] }),
    ]));
    const pending = query.execute({ kind: "tabs", closed: true }, controller);
    controller.abort();
    expect(await pending).toHaveProperty("error");
    expect(screen.getByRole("tab", { name: "Lignes" })).toHaveAttribute("aria-selected", "true");
  });

  it("refuses a press and a typed quantity, and leaves both as they were", async () => {
    render(<Editor />);
    await waitFor(() => expect(declared.has("act")).toBe(true));

    expect(await act([{ ref: "Ajouter une ligne", action: "press" }])).toMatchObject({ ok: false });
    expect(addLine).not.toHaveBeenCalled();
    expect(await act([{ ref: "Quantité", action: "setValue", args: ["12"] }])).toMatchObject({ ok: false });
    expect(screen.getByLabelText("Quantité")).toHaveValue("3");
  });

  it("leaves to the member a view the page marked for a person", async () => {
    render(<Editor />);
    await waitFor(() => expect(declared.has("act")).toBe(true));

    expect(await act([{ ref: "Détail des prix", action: "setValue", args: ["marges"] }])).toMatchObject({ ok: false });
    expect(screen.getByRole("tab", { name: "Prix" })).toHaveAttribute("aria-selected", "true");
  });

  it("changes no view while the member types in a field, which keeps the keyboard", async () => {
    render(<Editor />);
    await waitFor(() => expect(declared.has("act")).toBe(true));
    const quantity = screen.getByLabelText("Quantité");
    quantity.focus();

    expect(await act([{ ref: "Vues du devis", action: "setValue", args: ["synthese"] }])).toMatchObject({ ok: false });
    expect(screen.getByRole("tab", { name: "Lignes" })).toHaveAttribute("aria-selected", "true");
    expect(quantity).toHaveFocus();
  });

  it("withdraws its tools when the editor leaves the page", async () => {
    const view = render(<Editor />);
    await waitFor(() => expect(declared.size).toBe(3));
    const signals = [...declared.values()].map((entry) => entry.signal);
    expect(signals.map((signal) => signal.aborted)).toEqual([false, false, false]);
    view.unmount();
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true, true]);
  });
});
