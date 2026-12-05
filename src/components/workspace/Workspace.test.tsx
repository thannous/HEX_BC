import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Maximize, MousePointer2, Ruler } from "lucide-react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Workspace,
  WorkspacePanel,
  WorkspaceTabs,
  WorkspaceTool,
  WorkspaceToolbar,
  WorkspaceToolbarSeparator,
  WorkspaceToolButton,
  WorkspaceToolGroup,
  type WorkspaceDocumentTab,
} from "@/components/workspace";

// Fictional documents of a fictional affaire.
const DOCUMENTS: WorkspaceDocumentTab[] = [
  { value: "rdc", label: "Plan RDC" },
  { value: "r1", label: "Plan R+1" },
  { value: "coupe", label: "Coupe AA" },
];

function Screen({ onFit = () => {}, keep = [] }: { onFit?: () => void; keep?: string[] }) {
  const [tabs, setTabs] = React.useState(DOCUMENTS);
  const [document, setDocument] = React.useState<string | null>("rdc");
  const [tool, setTool] = React.useState("select");
  return (
    <Workspace
      canvasLabel="Plan"
      canvas={<button type="button">Zone du plan {document}</button>}
      top={
        <WorkspaceTabs
          label="Documents ouverts"
          tabs={tabs}
          value={document}
          onValueChange={setDocument}
          onClose={(value) => {
            if (!keep.includes(value)) setTabs((current) => current.filter((tab) => tab.value !== value));
          }}
        />
      }
      start={
        <WorkspacePanel title="Calques" persistKey="test.layers">
          <button type="button">Calque eau froide</button>
        </WorkspacePanel>
      }
      end={
        <WorkspacePanel title="Propriétés">
          <p>Longueur 12,40 m</p>
        </WorkspacePanel>
      }
      bottom={
        <WorkspaceToolbar label="Outils du plan">
          <WorkspaceToolGroup label="Outil actif" value={tool} onValueChange={setTool}>
            <WorkspaceTool value="select" label="Sélectionner" icon={<MousePointer2 aria-hidden="true" />} shortcut="v" />
            <WorkspaceTool value="measure" label="Mesurer" icon={<Ruler aria-hidden="true" />} shortcut="m" />
          </WorkspaceToolGroup>
          <WorkspaceToolbarSeparator />
          <WorkspaceToolButton label="Ajuster à la vue" icon={<Maximize aria-hidden="true" />} onClick={onFit} />
        </WorkspaceToolbar>
      }
    />
  );
}

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("Workspace", () => {
  it("names the canvas, each panel, the document tabs and the toolbar", () => {
    render(<Screen />);
    expect(screen.getByRole("region", { name: "Plan" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Calques" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Propriétés" })).toBeInTheDocument();
    expect(screen.getByRole("tablist", { name: "Documents ouverts" })).toBeInTheDocument();
    expect(screen.getByRole("toolbar", { name: "Outils du plan" })).toBeInTheDocument();
  });

  it("cycles the focus through canvas, tabs, panels and toolbar with F6, backwards with Shift+F6", async () => {
    const user = userEvent.setup();
    render(<Screen />);

    await user.keyboard("{F6}");
    expect(screen.getByRole("button", { name: /Zone du plan/ })).toHaveFocus();
    await user.keyboard("{F6}");
    expect(screen.getByRole("tab", { name: "Plan RDC" })).toHaveFocus();
    await user.keyboard("{F6}");
    expect(screen.getByRole("button", { name: "Calques" })).toHaveFocus();
    await user.keyboard("{F6}");
    expect(screen.getByRole("button", { name: "Propriétés" })).toHaveFocus();
    await user.keyboard("{F6}");
    expect(screen.getByRole("button", { name: "Sélectionner" })).toHaveFocus();
    await user.keyboard("{F6}");
    expect(screen.getByRole("button", { name: /Zone du plan/ })).toHaveFocus();
    await user.keyboard("{Shift>}{F6}{/Shift}");
    expect(screen.getByRole("button", { name: "Sélectionner" })).toHaveFocus();
  });

  it("brings the focus back to what a pane last focused", async () => {
    const user = userEvent.setup();
    render(<Screen />);
    await user.click(screen.getByRole("button", { name: "Calque eau froide" }));

    await user.keyboard("{F6}");
    expect(screen.getByRole("button", { name: "Propriétés" })).toHaveFocus();
    await user.keyboard("{Shift>}{F6}{/Shift}");
    expect(screen.getByRole("button", { name: "Calque eau froide" })).toHaveFocus();
  });

  it("lands on the pane's next control when the one it last focused has been disabled since", async () => {
    function Layers() {
      const [locked, setLocked] = React.useState(false);
      return (
        <Workspace
          canvasLabel="Plan"
          canvas={<button type="button" onClick={() => setLocked(true)}>Verrouiller</button>}
          start={
            <WorkspacePanel title="Calques">
              <button type="button" disabled={locked}>Calque eau froide</button>
              <button type="button">Calque eau chaude</button>
            </WorkspacePanel>
          }
        />
      );
    }
    const user = userEvent.setup();
    render(<Layers />);
    await user.click(screen.getByRole("button", { name: "Calque eau froide" }));
    await user.click(screen.getByRole("button", { name: "Verrouiller" }));

    await user.keyboard("{F6}");
    expect(screen.getByRole("region", { name: "Calques" })).toContainElement(document.activeElement as HTMLElement);
    expect(screen.getByRole("button", { name: "Calque eau froide" })).not.toHaveFocus();
  });
});

describe("WorkspacePanel", () => {
  it("collapses to its heading and keeps the choice of a persisted panel after a reload", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Screen />);
    const toggle = screen.getByRole("button", { name: "Calques" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Calque eau froide" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Calques" })).toBeInTheDocument();

    unmount();
    render(<Screen />);
    expect(screen.getByRole("button", { name: "Calques" })).toHaveAttribute("aria-expanded", "false");
    // A panel without a key starts again from its default.
    expect(screen.getByRole("button", { name: "Propriétés" })).toHaveAttribute("aria-expanded", "true");
  });

  it("still opens and closes when the browser refuses to save the choice", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("Quota", "QuotaExceededError"); });
    const user = userEvent.setup();
    render(<Screen />);
    const toggle = screen.getByRole("button", { name: "Calques" });

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  it("keeps the body's state while collapsed, and leaves the actions visible", async () => {
    const user = userEvent.setup();
    render(
      <WorkspacePanel title="Filtres" actions={<button type="button">Réinitialiser</button>}>
        <label>Étage <input defaultValue="" /></label>
      </WorkspacePanel>,
    );
    await user.type(screen.getByRole("textbox", { name: "Étage" }), "R+2");
    await user.click(screen.getByRole("button", { name: "Filtres" }));
    expect(screen.getByRole("button", { name: "Réinitialiser" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Filtres" }));
    expect(screen.getByRole("textbox", { name: "Étage" })).toHaveValue("R+2");
  });

  it("starts collapsed in a narrow workspace unless the member opened it", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 800));
    window.localStorage.setItem("workspace-panel-collapsed:test.open", "false");
    render(
      <Workspace
        canvasLabel="Plan"
        canvas={null}
        start={<WorkspacePanel title="Calques">liste</WorkspacePanel>}
        end={<WorkspacePanel title="Propriétés" persistKey="test.open">détails</WorkspacePanel>}
      />,
    );
    expect(screen.getByRole("button", { name: "Calques" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Propriétés" })).toHaveAttribute("aria-expanded", "true");
  });

  it("follows the screen when it controls the collapse", async () => {
    const user = userEvent.setup();
    function Controlled() {
      const [collapsed, setCollapsed] = React.useState(true);
      return (
        <>
          <button type="button" onClick={() => setCollapsed(false)}>Sélectionner un tuyau</button>
          <WorkspacePanel title="Propriétés" collapsed={collapsed} onCollapsedChange={setCollapsed}>détails</WorkspacePanel>
        </>
      );
    }
    render(<Controlled />);
    const toggle = screen.getByRole("button", { name: "Propriétés" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(screen.getByRole("button", { name: "Sélectionner un tuyau" }));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });
});

describe("WorkspaceTabs", () => {
  it("moves along the tabs with the arrows and opens the focused one with Enter", async () => {
    const user = userEvent.setup();
    render(<Screen />);
    await user.click(screen.getByRole("tab", { name: "Plan RDC" }));

    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Plan R+1" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Plan RDC" })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");
    expect(screen.getByRole("tab", { name: "Plan R+1" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Zone du plan r1" })).toBeInTheDocument();
  });

  it("closes the focused tab with Delete and moves the focus and the document to its neighbour", async () => {
    const user = userEvent.setup();
    render(<Screen />);
    await user.click(screen.getByRole("tab", { name: "Plan RDC" }));

    await user.keyboard("{Delete}");
    const tablist = screen.getByRole("tablist", { name: "Documents ouverts" });
    expect(within(tablist).queryByRole("tab", { name: "Plan RDC" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Plan R+1" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Plan R+1" })).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{End}{Delete}");
    expect(screen.getByRole("tab", { name: "Plan R+1" })).toHaveFocus();
    expect(screen.getAllByRole("tab")).toHaveLength(1);
  });

  it("closes a tab from its close button and leaves the focus where it was", async () => {
    const user = userEvent.setup();
    render(<Screen />);
    const canvasButton = screen.getByRole("button", { name: /Zone du plan/ });
    await user.click(canvasButton);

    await user.click(screen.getByTitle("Fermer « Coupe AA »"));
    expect(screen.queryByRole("tab", { name: "Coupe AA" })).not.toBeInTheDocument();
    expect(canvasButton).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Plan RDC" })).toHaveAttribute("aria-keyshortcuts", "Delete");
  });
});

describe("WorkspaceTabs closing", () => {
  it("keeps a tab the screen refuses to close, with the focus and the document where they were", async () => {
    const user = userEvent.setup();
    render(<Screen keep={["rdc"]} />);
    await user.click(screen.getByRole("tab", { name: "Plan RDC" }));

    await user.keyboard("{Delete}");
    expect(screen.getByRole("tab", { name: "Plan RDC" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Plan RDC" })).toHaveAttribute("aria-selected", "true");

    // Closing another tab later does not pull the focus back to the refused one's neighbour.
    const canvasButton = screen.getByRole("button", { name: /Zone du plan/ });
    await user.click(canvasButton);
    await user.click(screen.getByTitle("Fermer « Plan R+1 »"));
    expect(screen.queryByRole("tab", { name: "Plan R+1" })).not.toBeInTheDocument();
    expect(canvasButton).toHaveFocus();
  });

  it("gives the focus to the canvas after the last tab, and F6 then skips the empty strip", async () => {
    const user = userEvent.setup();
    render(<Screen />);
    await user.click(screen.getByRole("tab", { name: "Plan RDC" }));

    await user.keyboard("{Delete}{Delete}{Delete}");
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByRole("region", { name: "Plan" })).toContainElement(document.activeElement as HTMLElement);

    await user.keyboard("{F6}");
    expect(screen.getByRole("button", { name: "Calques" })).toHaveFocus();
  });
});

describe("WorkspaceToolbar", () => {
  it("is one tab stop whose arrows move between tools, and keeps the active tool pressed", async () => {
    const user = userEvent.setup();
    const onFit = vi.fn();
    render(<Screen onFit={onFit} />);
    const select = screen.getByRole("button", { name: "Sélectionner" });
    const measure = screen.getByRole("button", { name: "Mesurer" });
    expect(select).toHaveAttribute("aria-pressed", "true");
    expect(select).toHaveAttribute("aria-keyshortcuts", "V");

    await user.click(select);
    await user.keyboard("{ArrowRight}");
    expect(measure).toHaveFocus();
    expect(select).toHaveAttribute("aria-pressed", "true");
    await user.keyboard(" ");
    expect(measure).toHaveAttribute("aria-pressed", "true");
    expect(select).toHaveAttribute("aria-pressed", "false");

    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("button", { name: "Ajuster à la vue" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onFit).toHaveBeenCalledOnce();

    await user.keyboard("{ArrowRight}");
    expect(select).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("toolbar", { name: "Outils du plan" })).not.toContainElement(document.activeElement as HTMLElement);
  });
});
