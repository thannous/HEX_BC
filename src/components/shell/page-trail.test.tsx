import { render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean }) => (
    <a data-prefetch={String(prefetch)} {...props} />
  ),
}));

import { Breadcrumbs } from "@/components/layout/breadcrumbs";

import { AppTrail } from "./AppTrail";
import { PageTrailProvider, usePageTrail, usePageTrailHost, type PageTrailItem } from "./page-trail";

/** The shell, reduced to what the trail needs: a header that shows it, and the page under the setter. */
function Shell({ children, onRender }: Readonly<{ children: ReactNode; onRender?: () => void }>) {
  const host = usePageTrailHost();
  onRender?.();
  return (
    <>
      <header>{host.trail ? <AppTrail items={host.trail} /> : <p>Aucun fil</p>}</header>
      <main><PageTrailProvider value={host.publish}>{children}</PageTrailProvider></main>
    </>
  );
}

function Trail({ items }: Readonly<{ items: PageTrailItem[] | null }>) {
  usePageTrail(items);
  return null;
}

function headerTrail() {
  return within(screen.getByRole("banner")).getByRole("navigation", { name: "Fil d'Ariane" });
}

const AFFAIRE = [
  { label: "Affaires", href: "/dashboard/affaires" },
  { label: "Résidence fictive", href: "/dashboard/affaires/a1" },
  { label: "Métrés" },
];

describe("the page's trail in the shell's header", () => {
  it("shows the trail of the page's breadcrumbs: its parents as links, the page as the current one", () => {
    render(<Shell><Breadcrumbs items={AFFAIRE} /></Shell>);

    const trail = headerTrail();
    expect(within(trail).getByRole("link", { name: "Affaires" })).toHaveAttribute("href", "/dashboard/affaires");
    expect(within(trail).getByRole("link", { name: "Résidence fictive" })).toHaveAttribute("href", "/dashboard/affaires/a1");
    expect(within(trail).getByText("Métrés")).toHaveAttribute("aria-current", "page");
    expect(within(trail).queryByRole("link", { name: "Métrés" })).not.toBeInTheDocument();
    // The page keeps its own copy, marked for the shell to hide where the header shows the trail.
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
