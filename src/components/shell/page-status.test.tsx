import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { AppStatusBar } from "./AppStatusBar";
import { PageStatusProvider, pagePosition, usePageStatus, usePageStatusHost, type PageStatus } from "./page-status";

/** The shell, reduced to what the facts need: a status bar that says them, and the page under the channel. */
function Shell({ children, onRender }: Readonly<{ children: ReactNode; onRender?: () => void }>) {
  const host = usePageStatusHost();
  onRender?.();
  return (
    <>
      <main><PageStatusProvider value={host.channel}>{children}</PageStatusProvider></main>
      <AppStatusBar appVersion="1.0.0" appBuildId={null} onShowShortcuts={() => {}} status={host.status} />
    </>
  );
}

function Status({ status, children }: Readonly<{ status: PageStatus | null; children?: ReactNode }>) {
  usePageStatus(status);
  return children ?? null;
}

const bar = () => screen.getByRole("contentinfo");
/** What a screen reader reads of the facts: their text, less what is only drawn. */
function sentence() {
  const facts = bar().querySelector("p:nth-of-type(2)")?.cloneNode(true) as HTMLElement | undefined;
  facts?.querySelectorAll("[aria-hidden=true]").forEach((drawn) => drawn.remove());
  return facts?.textContent ?? null;
}

describe("the facts of the document on screen in the status bar", () => {
  it("says them after the product's name, in reading order, as one sentence naming the document", () => {
    render(<Shell><Status status={{ sheet: "P-201", scale: "1/50", format: "A3", page: pagePosition(2, 2) }} /></Shell>);

    expect(within(bar()).getByText("MergeOne")).toBeInTheDocument();
    expect(sentence()).toBe("Document affiché : P-201, 1/50, A3, p. 2/2");
    // The middle dots are drawn, not read.
    for (const dot of within(bar()).getAllByText("·")) expect(dot).toHaveAttribute("aria-hidden", "true");
    // Not a live region: the screens announce their own changes.
    expect(bar().querySelector("[aria-live], [role=status], [role=log]")).toBeNull();
    // The shortcuts and the version stay.
    expect(within(bar()).getByRole("button", { name: "Afficher les raccourcis clavier" })).toBeInTheDocument();
    expect(within(bar()).getByRole("note", { name: "Version de l'application 1.0.0" })).toBeInTheDocument();
  });

  // The second review: the whole name of a cut sheet was readable only in a tooltip, out of reach of a pen.
  it("shows the whole name of a long sheet on a press, never only in a tooltip, its end in one piece", async () => {
    const name = "PROJET-FICTIF_EXE_PLB_NIVEAU-R+1_ZONE-2_indice-C.pdf";
    render(<Shell><Status status={{ sheet: name, page: "p. 1/3" }} /></Shell>);

    const sheet = within(bar()).getByRole("button", { name });
    expect(within(bar()).queryByTitle(name)).toBeNull();
    // Cut in its middle when the bar lacks room: the end, where the sheets of one set differ, is its own piece.
    expect(within(sheet).getByText(/^[^_]*_?indice-C\.pdf$/)).toBeInTheDocument();
    expect(sentence()).toBe(`Document affiché : ${name}, p. 1/3`);

    await userEvent.setup().click(sheet);
    const whole = await screen.findByRole("dialog", { name: "Document affiché" });
    expect(within(whole).getByText(name)).toBeVisible();
  });

  it("says a tool screen's trail after the product's name and before the document, its parents leading back", () => {
    render(<Shell><Status status={{ sheet: "P-201", trail: [
      { label: "Affaires", href: "/dashboard/affaires" }, { label: "  " }, { label: "Métrés", href: "/dashboard/affaires/p/takeoff" },
      { label: "Détail du poste" },
    ] }} /></Shell>);

    const trail = within(bar()).getByRole("navigation", { name: "Fil d'Ariane" });
    expect(within(trail).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Affaires", "/Métrés", "/Détail du poste"]);
    expect(within(trail).getByRole("link", { name: "Métrés" })).toHaveAttribute("href", "/dashboard/affaires/p/takeoff");
    // The page on screen is named, not offered.
    expect(within(trail).queryByRole("link", { name: "Détail du poste" })).toBeNull();
    expect(within(trail).getByText("Détail du poste")).toHaveAttribute("aria-current", "page");
    // The separators are drawn, not read; the document follows the trail.
    for (const slash of within(trail).getAllByText("/")) expect(slash).toHaveAttribute("aria-hidden", "true");
    expect(trail.compareDocumentPosition(within(bar()).getByRole("button", { name: "P-201" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says no trail when the page hands none over", () => {
    render(<Shell><Status status={{ sheet: "P-201" }} /></Shell>);
    expect(within(bar()).queryByRole("navigation")).toBeNull();
  });

  it("says an analysis in progress after the document, and alone when the page names no document", () => {
    const { rerender } = render(<Shell><Status status={{ sheet: "P-201", activity: "Analyse P-202 · 3/5 · Gaines" }} /></Shell>);
    expect(sentence()).toBe("Document affiché : P-201. Analyse P-202 · 3/5 · Gaines");

    rerender(<Shell><Status status={{ activity: "Analyse P-202 · 3/5 · Gaines" }} /></Shell>);
    expect(sentence()).toBe("Analyse P-202 · 3/5 · Gaines");
  });

  it("follows the page when its facts change, and withdraws them when the page leaves", () => {
    const { rerender } = render(<Shell><Status status={{ sheet: "P-201", page: pagePosition(1, 2) }} /></Shell>);
    expect(sentence()).toContain("p. 1/2");

    rerender(<Shell><Status status={{ sheet: "P-201", page: pagePosition(2, 2) }} /></Shell>);
    expect(sentence()).toContain("p. 2/2");

    // Empty facts are none.
    rerender(<Shell><Status status={{ sheet: " ", page: null }} /></Shell>);
    expect(within(bar()).queryByText(/Document affiché/)).not.toBeInTheDocument();

    rerender(<Shell><Status status={{ sheet: "P-202" }} /></Shell>);
    expect(sentence()).toBe("Document affiché : P-202");
    rerender(<Shell>{null}</Shell>);
    expect(within(bar()).queryByText(/Document affiché/)).not.toBeInTheDocument();
    expect(within(bar()).getByText("MergeOne")).toBeInTheDocument();
  });

  it("shows the deepest page's facts, then its parent's once it leaves", () => {
    const { rerender } = render(<Shell>
      <Status status={{ sheet: "Jeu de plans" }}><Status status={{ sheet: "P-201", page: "p. 2/2" }} /></Status>
    </Shell>);
    expect(sentence()).toBe("Document affiché : P-201, p. 2/2");

    rerender(<Shell><Status status={{ sheet: "Jeu de plans" }} /></Shell>);
    expect(sentence()).toBe("Document affiché : Jeu de plans");
  });

  it("does not render the shell again when a page re-renders with the same facts", () => {
    const shellRenders = vi.fn();
    function Page() {
      const [count, setCount] = useState(0);
      usePageStatus({ sheet: "P-201", page: "p. 1/2", scale: count < 0 ? "1/50" : null });
      return <button type="button" onClick={() => setCount((current) => current + 1)}>Relire {count}</button>;
    }
    render(<Shell onRender={shellRenders}><Page /></Shell>);
    const before = shellRenders.mock.calls.length;

    act(() => screen.getByRole("button", { name: "Relire 0" }).click());
    act(() => screen.getByRole("button", { name: "Relire 1" }).click());
    expect(shellRenders).toHaveBeenCalledTimes(before);
  });

  it("does not render the page's own tree again when its facts reach the status bar", () => {
    const pageRenders = vi.fn();
    // The page as the shell holds it: its tree above the screen that publishes, which changes the facts on its own.
    function Page() {
      pageRenders();
      return <Sheet />;
    }
    function Sheet() {
      const [page, setPage] = useState(1);
      usePageStatus({ sheet: "P-201", page: pagePosition(page, 2) });
      return <button type="button" onClick={() => setPage(2)}>Page suivante</button>;
    }
    render(<Shell><Page /></Shell>);
    const before = pageRenders.mock.calls.length;
    expect(sentence()).toContain("p. 1/2");

    act(() => screen.getByRole("button", { name: "Page suivante" }).click());
    expect(sentence()).toContain("p. 2/2");
    expect(pageRenders).toHaveBeenCalledTimes(before);
  });

  it("does nothing outside a shell", () => {
    render(<Status status={{ sheet: "P-201" }} />);
    expect(screen.queryByRole("contentinfo")).not.toBeInTheDocument();
  });
});
