import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/navigation/NavigationFeedback", () => ({
  // As Next's Link: `onNavigate` runs when the link is followed, and its preventDefault keeps the page.
  NavigationLink: ({ prefetch, onNavigate, ...props }: React.ComponentProps<"a"> & {
    prefetch?: boolean; onNavigate?: (event: { preventDefault: () => void }) => void;
  }) => (
    <a data-prefetch={String(prefetch)} {...props} onClick={(event) => {
      event.preventDefault();
      let kept = false;
      onNavigate?.({ preventDefault: () => { kept = true; } });
      if (!kept) props.onClick?.(event);
      (event.currentTarget as HTMLElement).dataset.followed = String(!kept);
    }} />
  ),
}));

import { Breadcrumbs } from "@/components/layout/breadcrumbs";

import { AppTrail } from "./AppTrail";
import { PageTrailProvider, usePageTrail, usePageTrailHost, type PageTrailItem } from "./page-trail";

/** The shell, reduced to what the trail needs: the line at the top of the column that shows it, and the page under
 *  the setter. */
function Shell({ children, onRender }: Readonly<{ children: ReactNode; onRender?: () => void }>) {
  const host = usePageTrailHost();
  onRender?.();
  return (
    <>
      <div data-testid="shell-trail">{host.trail ? <AppTrail items={host.trail} /> : <p>Aucun fil</p>}</div>
      <main><PageTrailProvider value={host.publish}>{children}</PageTrailProvider></main>
    </>
  );
}

function Trail({ items }: Readonly<{ items: PageTrailItem[] | null }>) {
  usePageTrail(items);
  return null;
}

function headerTrail() {
  return within(screen.getByTestId("shell-trail")).getByRole("navigation", { name: "Fil d'Ariane" });
}

const AFFAIRE = [
  { label: "Affaires", href: "/dashboard/affaires" },
  { label: "Résidence fictive", href: "/dashboard/affaires/a1" },
  { label: "Métrés" },
];

describe("the page's trail in the shell's trail line", () => {
  it("shows the trail of the page's breadcrumbs: its parents as links, the page as the current one", () => {
    render(<Shell><Breadcrumbs items={AFFAIRE} /></Shell>);

    const trail = headerTrail();
    expect(within(trail).getByRole("link", { name: "Affaires" })).toHaveAttribute("href", "/dashboard/affaires");
    expect(within(trail).getByRole("link", { name: "Résidence fictive" })).toHaveAttribute("href", "/dashboard/affaires/a1");
    expect(within(trail).getByText("Métrés")).toHaveAttribute("aria-current", "page");
    expect(within(trail).queryByRole("link", { name: "Métrés" })).not.toBeInTheDocument();
    // The page keeps its own copy, marked for the shell to hide: its trail line shows the trail.
    expect(within(screen.getByRole("main")).getByRole("navigation", { name: "Fil d'Ariane" })).toHaveAttribute("data-repeated-by-header");
  });

  it("follows the page when its trail changes, and withdraws it when the page leaves", () => {
    const { rerender } = render(<Shell><Trail items={AFFAIRE} /></Shell>);
    expect(within(headerTrail()).getByText("Métrés")).toBeInTheDocument();

    rerender(<Shell><Trail items={[...AFFAIRE.slice(0, 2), { label: "Chiffrage" }]} /></Shell>);
    expect(within(headerTrail()).getByText("Chiffrage")).toHaveAttribute("aria-current", "page");
    expect(within(headerTrail()).queryByText("Métrés")).not.toBeInTheDocument();

    rerender(<Shell><p>Page sans fil</p></Shell>);
    expect(screen.getByText("Aucun fil")).toBeInTheDocument();
  });

  it("keeps the page's trail over its layout's, though the layout hands its own over last", () => {
    // A parent's effects run after its children's: on a first mount the layout's trail is the last to arrive.
    function Layout({ children }: Readonly<{ children?: ReactNode }>) {
      usePageTrail([{ label: "Référentiel" }]);
      return <>{children}</>;
    }
    const { rerender } = render(
      <Shell><Layout><Trail items={[{ label: "Référentiel", href: "/dashboard/products" }, { label: "Produits" }]} /></Layout></Shell>,
    );
    expect(within(headerTrail()).getByText("Produits")).toHaveAttribute("aria-current", "page");
    expect(within(headerTrail()).getByRole("link", { name: "Référentiel" })).toHaveAttribute("href", "/dashboard/products");

    rerender(<Shell><Layout /></Shell>);
    expect(within(headerTrail()).getByText("Référentiel")).toHaveAttribute("aria-current", "page");
  });

  it("does not render the shell again when the page renders with the same trail", () => {
    const onRender = vi.fn();
    const { rerender } = render(<Shell onRender={onRender}><Trail items={AFFAIRE} /></Shell>);
    const renders = onRender.mock.calls.length;

    // A new array of the same items, as every render of a page builds.
    rerender(<Shell onRender={onRender}><Trail items={AFFAIRE.map(item => ({ ...item }))} /></Shell>);

    // The one render is the test's own; a published change would add a second.
    expect(onRender).toHaveBeenCalledTimes(renders + 1);
  });

  it("names a link by its accessible name and runs the page's own guard as it is followed", () => {
    // A page whose way back is guarded (unsaved work) and whose guard reads the page's state of the moment.
    function Guarded() {
      const [unsaved, setUnsaved] = useState(true);
      const [left, setLeft] = useState(0);
      usePageTrail([
        { label: "Affaires", href: "/dashboard/affaires" },
        { label: "Revue", href: "?revue=affaire", name: "Revenir à la revue de l’affaire", onNavigate: (event) => {
          event.preventDefault();
          if (!unsaved) setLeft(count => count + 1);
        } },
        { label: "Atelier de métré" },
      ]);
      return <><button type="button" onClick={() => setUnsaved(false)}>Enregistrer</button><output>{left}</output></>;
    }
    render(<Shell><Guarded /></Shell>);

    const back = within(headerTrail()).getByRole("link", { name: "Revenir à la revue de l’affaire" });
    expect(back).toHaveTextContent("Revue");
    fireEvent.click(back);
    expect(back).toHaveAttribute("data-followed", "false");
    expect(screen.getByRole("status")).toHaveTextContent("0");

    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    fireEvent.click(within(headerTrail()).getByRole("link", { name: "Revenir à la revue de l’affaire" }));
    expect(screen.getByRole("status")).toHaveTextContent("1");
    // An unguarded parent is followed as any link.
    const affaires = within(headerTrail()).getByRole("link", { name: "Affaires" });
    fireEvent.click(affaires);
    expect(affaires).toHaveAttribute("data-followed", "true");
  });

  it("withdraws the trail of a page that hands over no item", () => {
    const { rerender } = render(<Shell><Trail items={AFFAIRE} /></Shell>);
    rerender(<Shell><Trail items={[]} /></Shell>);
    expect(screen.getByText("Aucun fil")).toBeInTheDocument();
  });
});

describe("AppTrail", () => {
  it("links every item when the trail stops above the page on screen", () => {
    render(<AppTrail items={[{ label: "Affaires", href: "/dashboard/affaires" }]} currentIsLast={false} />);

    const trail = screen.getByRole("navigation", { name: "Fil d'Ariane" });
    expect(within(trail).getByRole("link", { name: "Affaires" })).toHaveAttribute("href", "/dashboard/affaires");
    expect(trail.querySelector("[aria-current]")).toBeNull();
  });

  it("shows nothing without an item", () => {
    const { container } = render(<AppTrail items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("Breadcrumbs outside the shell", () => {
  it("shows its trail, with no shell to hand it to", () => {
    render(<Breadcrumbs items={AFFAIRE} />);
    expect(within(screen.getByRole("navigation", { name: "Fil d'Ariane" })).getByText("Métrés")).toHaveAttribute("aria-current", "page");
  });
});
