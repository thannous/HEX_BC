import { cleanup, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PageHead } from "./page-head";
import { PageHeader } from "./page-header";

vi.mock("next/link", async () => ({ default: (await import("@/components/navigation/ClientLink.test-utils")).ClientLink }));
afterEach(cleanup);

const trail = [
  { label: "Affaires", href: "/affaires" },
  { label: "Projet fictif", href: "/projet" },
  { label: "Chiffrage V2" },
];

describe("PageHeader", () => {
  it("ends its trail on the page's title, after the parents that lead back", () => {
    render(<PageHeader title="Chiffrage V2" breadcrumbs={trail} />);
    const nav = screen.getByRole("navigation", { name: "Fil d'Ariane" });
    const items = within(within(nav).getByRole("list")).getAllByRole("listitem");
    expect(within(nav).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/affaires", "/projet"]);
    expect(within(items[2]).getByRole("heading", { level: 1, name: "Chiffrage V2" })).toHaveAttribute("aria-current", "page");
    expect(screen.getAllByText("Chiffrage V2")).toHaveLength(1);
  });

  it("names the page by its title, not by the last step of its trail", () => {
    render(<PageHeader title="Aperçu avant impression" breadcrumbs={trail} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName("Aperçu avant impression");
    expect(screen.queryByText("Chiffrage V2")).toBeNull();
  });

  it("keeps every parent of a trail that ends on a page to go back to", () => {
    render(<PageHeader title="Impression" breadcrumbs={trail.slice(0, 2)} />);
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Affaires", "Projet fictif"]);
  });

  it("announces no trail for a page without parents, and says a second line only when it has one", () => {
    const { container, rerender } = render(<PageHeader title="Fournisseurs" breadcrumbs={trail.slice(-1)} />);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(container.querySelector("header")?.querySelectorAll("p")).toHaveLength(0);
    rerender(<PageHeader title="Fournisseurs" description="Une phrase utile." />);
    expect(screen.getByText("Une phrase utile.")).toBeVisible();
  });
});

describe("PageHead", () => {
  it("holds the tag, the context and the actions beside a title that keeps its exact name", () => {
    render(<PageHead title="Gabarit de postes" tag={<span>Version 3 · publiée</span>} context="8 postes"
      actions={<button type="button">Actualiser</button>} below={<p>Sections fictives</p>} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName("Gabarit de postes");
    expect(screen.getByRole("banner")).toHaveTextContent("Gabarit de postesVersion 3 · publiée8 postesActualiser");
    expect(screen.getByRole("banner")).not.toContainElement(screen.getByText("Sections fictives"));
  });

  it("keeps the name of a parent that cannot be reached, without a link", () => {
    render(<PageHead trail={[{ label: "Produits" }]} title="Import du classeur" />);
    expect(screen.getByText("Produits")).toBeVisible();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("titles every page alike, in the display face at the screen-title size, at every width", () => {
    const sheet = readFileSync(join(process.cwd(), "src/components/layout/page-head.css"), "utf8");
    const rule = /\.page-head-title \{([^}]*)\}/.exec(sheet)?.[1] ?? "";
    expect(rule).toContain("font-family: var(--font-display-family)");
    expect(rule).toContain("font-size: var(--type-screen-title)");
    expect(sheet).not.toContain("@media");
  });
});
