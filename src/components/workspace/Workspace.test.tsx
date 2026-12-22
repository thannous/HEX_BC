import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Maximize, MousePointer2, Ruler } from "lucide-react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  useWorkspacePanels,
  Workspace,
  WorkspacePanel,
  WorkspaceNote,
  WorkspaceStrip,
  WorkspaceTabs,
  WorkspaceTool,
  WorkspaceToolbar,
  WorkspaceToolbarSeparator,
  WorkspaceToolbarStack,
  WorkspaceToolButton,
  WorkspaceToolGroup,
  type WorkspaceDocumentTab,
} from "@/components/workspace";

import { applyWorkspaceRules } from "./workspace-css.test-utils";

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
  it("leaves no bar behind when the bars and the toolbar are both keyed on the item shown", () => {
    const shown = (item: string) => <Workspace canvasLabel="Plan" canvas={<p>Plan fictif</p>}
      aboveSheets={<p key={item}>Barre {item}</p>} bottom={<p key={item}>Outils {item}</p>} />;
    const { rerender } = render(shown("A"));
    rerender(shown("B"));
    expect(screen.getAllByText(/^(Barre|Outils)/).map((bar) => bar.textContent)).toEqual(["Barre B", "Outils B"]);
  });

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

  it.each([
    [874, 402, true, false], [923, 307, true, false], [667, 375, true, false], [1280, 800, true, false],
    [402, 874, true, true], [600, 300, true, true], [820, 1024, true, true], [874, 480, true, true],
    [874, 402, false, true], [667, 375, false, true], [1280, 800, false, false],
  ])("lays a %i × %i workspace (rails: %s) with bottom sheets: %s", (width, height, rails, sheets) => {
    // A phone held sideways (40rem wide or more, under 30rem tall) keeps the rails and windows of the wide layout,
    // when the workspace has rails to keep; without them it keeps its sheets, as any workspace under 64rem.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, width, height));
    render(<Workspace canvasLabel="Plan" canvas={null} start={<WorkspacePanel title="Calques">liste</WorkspacePanel>}
      startRail={rails ? <button type="button">Main</button> : undefined} />);
    const root = document.querySelector("[data-workspace]")!;
    expect(root.hasAttribute("data-workspace-narrow")).toBe(sheets);
    expect(root.hasAttribute("data-workspace-sideways")).toBe(rails && !sheets && width < 1024);
    expect(screen.queryByRole("button", { name: "Main" }) !== null).toBe(rails && !sheets);
  });

  it("follows the screen when it controls the collapse", async () => {
    const user = userEvent.setup();
    function Controlled() {
      const panels = useWorkspacePanels(["details"], { details: false });
      return (
        <>
          <button type="button" onClick={() => panels.set("details", true)}>Sélectionner un tuyau</button>
          <WorkspacePanel title="Propriétés" control={panels.control("details")}>détails</WorkspacePanel>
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

  it("keeps a locked panel as it is, its heading reachable and saying why it does not act", async () => {
    const user = userEvent.setup();
    const set = vi.fn();
    const control = (choice: boolean) => ({ choice, frameFolded: false, usedAt: () => 0, use: () => undefined, set, frame: () => undefined });
    const reason = "Indisponible pendant le suivi d’une conduite.";
    const { rerender } = render(<>
      <WorkspacePanel title="Réglages" control={control(true)} locked={reason}>réglages</WorkspacePanel>
      <WorkspacePanel title="Postes" control={control(false)} locked={reason}>postes</WorkspacePanel>
    </>);
    const settings = screen.getByRole("button", { name: "Réglages" });
    const posts = screen.getByRole("button", { name: "Postes" });
    for (const toggle of [settings, posts]) {
      expect(toggle).toHaveAttribute("aria-disabled", "true");
      expect(toggle).toHaveAccessibleDescription(reason);
      // Read whole beside the heading, folded too: never only in a tooltip a pen cannot hover.
      expect(toggle).not.toHaveAttribute("title");
    }
    for (const line of screen.getAllByText(reason)) expect(line).toBeVisible();
    expect(screen.getAllByText(reason)).toHaveLength(2);
    await user.tab();
    expect(settings).toHaveFocus();
    await user.click(settings);
    await user.keyboard("{Enter}");
    await user.click(posts);
    expect(settings).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("réglages")).toBeVisible();
    expect(posts).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("postes")).not.toBeVisible();
    expect(set).not.toHaveBeenCalled();

    rerender(<WorkspacePanel title="Postes" control={control(false)}>postes</WorkspacePanel>);
    const unlocked = screen.getByRole("button", { name: "Postes" });
    expect(unlocked).not.toHaveAttribute("aria-disabled");
    expect(unlocked).not.toHaveAccessibleDescription();
    await user.click(unlocked);
    expect(set).toHaveBeenCalledWith(true);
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

describe("Workspace slots of the register kit", () => {
  function Metre() {
    return (
      <Workspace
        canvasLabel="Plan"
        canvas={<button type="button">Zone du plan</button>}
        top={<WorkspaceTabs label="Plans ouverts" tabs={DOCUMENTS} value="rdc" onValueChange={() => {}} onClose={() => {}} />}
        topEnd={
          <WorkspaceStrip label="Résidence des Tilleuls · Métré">
            <button type="button">Reporter au devis</button>
          </WorkspaceStrip>
        }
        notice={<WorkspaceNote>Lecture du plan en cours</WorkspaceNote>}
        start={
          <WorkspacePanel
            title="Postes mesurés"
            count="2 / 4"
            footer={<button type="button">Valider 48,60 ml</button>}
          >
            <button type="button">Eau froide · PER 16</button>
          </WorkspacePanel>
        }
      />
    );
  }

  it("renders the strip at the top end, named by its label, and the notice as a status", () => {
    render(<Metre />);
    const strip = screen.getByRole("group", { name: "Résidence des Tilleuls · Métré" });
    expect(within(strip).getByRole("button", { name: "Reporter au devis" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Lecture du plan en cours");
  });

  it("puts the strip in the F6 cycle, after the tabs", async () => {
    const user = userEvent.setup();
    render(<Metre />);
    await user.keyboard("{F6}{F6}");
    expect(screen.getByRole("tab", { name: "Plan RDC" })).toHaveFocus();
    await user.keyboard("{F6}");
    expect(screen.getByRole("button", { name: "Reporter au devis" })).toHaveFocus();
    await user.keyboard("{F6}");
    expect(screen.getByRole("button", { name: "Postes mesurés" })).toHaveFocus();
  });

  it("shows a panel's count beside its title, without renaming the panel", () => {
    render(<Metre />);
    const toggle = screen.getByRole("button", { name: "Postes mesurés" });
    expect(screen.getByText("2 / 4")).toBeVisible();
    expect(toggle).toHaveAccessibleDescription("2 / 4");
  });

  it("hides a panel's footer with its collapsed body", async () => {
    const user = userEvent.setup();
    render(<Metre />);
    expect(screen.getByRole("button", { name: "Valider 48,60 ml" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Postes mesurés" }));
    expect(screen.queryByRole("button", { name: "Valider 48,60 ml" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Eau froide · PER 16" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Postes mesurés" }));
    expect(screen.getByRole("button", { name: "Valider 48,60 ml" })).toBeVisible();
  });

  it("announces a pressed tool button", () => {
    render(
      <WorkspaceToolbar label="Outils du plan">
        <WorkspaceToolButton label="Assistant" icon={<Maximize aria-hidden="true" />} pressed onClick={() => {}} />
      </WorkspaceToolbar>,
    );
    expect(screen.getByRole("button", { name: "Assistant" })).toHaveAttribute("aria-pressed", "true");
  });

  it("announces a tool that opens a panel as the disclosure of that panel, not as pressed", async () => {
    const user = userEvent.setup();
    function Panelled() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <WorkspaceToolbar label="Outils du plan">
            <WorkspaceToolButton label="Repères" icon={<Maximize aria-hidden="true" />} expanded={open} controls="reperes"
              onClick={() => setOpen(!open)} />
          </WorkspaceToolbar>
          <section id="reperes" aria-label="Repères" hidden={!open}>Liste des repères</section>
        </>
      );
    }
    render(<Panelled />);
    const tool = screen.getByRole("button", { name: "Repères" });
    expect(tool).toHaveAttribute("aria-expanded", "false");
    expect(tool).not.toHaveAttribute("aria-pressed");
    expect(document.getElementById(tool.getAttribute("aria-controls")!)).not.toBeVisible();
    await user.click(tool);
    expect(tool).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(tool.getAttribute("aria-controls")!)).toBeVisible();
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

// The second review: the lab's verdict bar stacked its rows in a wrapper that took the pointer, so a drag or a pinch
// started between the status line and the bar never reached the plan.
describe("WorkspaceToolbarStack", () => {
  /** Whether a pointer pressed on the element stops there, as the frame's stylesheet says. */
  const takesPointer = (element: Element) => getComputedStyle(element).pointerEvents !== "none";

  it("lets the pointer through to the plan between and beside its rows, and only its rows take it", () => {
    const removeRules = applyWorkspaceRules(["slot", "stack"]);
    try {
      render(
        <Workspace canvasLabel="Plan" canvas={<p>Plan fictif</p>} planOnly={false} bottom={<>
          <WorkspaceToolbarStack>
            <WorkspaceNote>B : pas bon · G : bon</WorkspaceNote>
            <WorkspaceToolbar label="Verdict"><button type="button">Bon</button></WorkspaceToolbar>
          </WorkspaceToolbarStack>
          <WorkspaceToolbar label="Outils"><button type="button">Ajuster</button></WorkspaceToolbar>
        </>} />,
      );
      const bar = screen.getByRole("toolbar", { name: "Verdict" });
      const line = screen.getByRole("status");
      const stack = bar.parentElement!;
      expect(stack).toContainElement(line);
      expect(takesPointer(stack)).toBe(false);
      expect(takesPointer(bar)).toBe(true);
      expect(takesPointer(line)).toBe(true);
      // Any other part a slot holds still takes it.
      expect(takesPointer(screen.getByRole("toolbar", { name: "Outils" }))).toBe(true);
    } finally {
      removeRules();
    }
  });
});
