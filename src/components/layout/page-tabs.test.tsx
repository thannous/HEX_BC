import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ pathname: "/dashboard/products" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean }) => <a data-prefetch={String(prefetch)} {...props} />,
}));

import { isDashboardNavItemActive } from "@/lib/navigation/dashboard-nav-active";
import { REFERENTIEL_TABS, TARIFS_TABS } from "@/lib/navigation/section-tabs";

import { currentPageTab, PageTabs } from "./page-tabs";

function renderTabs(pathname: string) {
  navigation.pathname = pathname;
  render(<PageTabs label="Pages du référentiel" tabs={REFERENTIEL_TABS} />);
  return screen.getByRole("navigation", { name: "Pages du référentiel" });
}

describe("PageTabs", () => {
  it("marks the page's own tab, and only it", () => {
    const tabs = renderTabs("/dashboard/catalogue");
    expect(within(tabs).getByRole("link", { name: "Catalogue" })).toHaveAttribute("aria-current", "page");
    expect(within(tabs).getAllByRole("link").filter(link => link.hasAttribute("aria-current"))).toHaveLength(1);
  });

  it("keeps a sub-page under its parent's tab", () => {
    const tabs = renderTabs("/dashboard/products/import-workbook");
    expect(within(tabs).getByRole("link", { name: "Produits" })).toHaveAttribute("aria-current", "page");
  });

  it("chooses the closest route when two tabs cover a page", () => {
    const tabs = [{ href: "/dashboard/a", label: "A" }, { href: "/dashboard/a/b", label: "B" }];
    expect(currentPageTab("/dashboard/a/b/c", tabs)?.label).toBe("B");
    expect(currentPageTab("/dashboard/a/x", tabs)?.label).toBe("A");
    expect(currentPageTab("/dashboard/ab", tabs)).toBeNull();
  });
});

describe("sections in the sidebar", () => {
  it("keeps Référentiel current on each of its tabs, Ouvrages included, and Affaires not", () => {
    for (const tab of REFERENTIEL_TABS) {
      expect(isDashboardNavItemActive(tab.href, REFERENTIEL_TABS[0].href, "referentiel")).toBe(true);
      expect(isDashboardNavItemActive(tab.href, "/dashboard/affaires")).toBe(false);
    }
    expect(isDashboardNavItemActive("/dashboard/estimates/list", REFERENTIEL_TABS[0].href, "referentiel")).toBe(false);
  });

  it("keeps Tarifs current on its tabs only", () => {
    expect(isDashboardNavItemActive("/dashboard/indices", TARIFS_TABS[0].href, "tarifs")).toBe(true);
    expect(isDashboardNavItemActive("/dashboard/products", TARIFS_TABS[0].href, "tarifs")).toBe(false);
  });
});
