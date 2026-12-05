import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ pathname: "/dashboard/products" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean }) => <a data-prefetch={String(prefetch)} {...props} />,
}));

import { buildNavGroups } from "@/lib/navigation/build-nav-groups";
import { activeDashboardNavItem, isDashboardNavItemActive } from "@/lib/navigation/dashboard-nav-active";
import { REFERENTIEL_TABS, TARIFS_TABS } from "@/lib/navigation/section-tabs";

import { currentPageTab, PageTabs } from "./page-tabs";
import { ShellSectionsProvider } from "./shell-sections";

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
  function currentItem(pathname: string, role: "admin" | "director") {
    const items = buildNavGroups({ pathname, role, uiMode: "expert", featureFlags: { takeoffEnabled: true } }).flatMap(group => group.items);
    return activeDashboardNavItem(items, pathname)?.label;
  }

  it("keeps Référentiel current on each of its tabs, Ouvrages included", () => {
    for (const tab of REFERENTIEL_TABS) expect(currentItem(tab.href, "admin")).toBe("Référentiel");
    expect(isDashboardNavItemActive("/dashboard/estimates/list", REFERENTIEL_TABS[0].href, "referentiel")).toBe(false);
  });

  it("keeps Ouvrages under Affaires for a role without Référentiel", () => {
    expect(currentItem("/dashboard/estimates/assemblies", "director")).toBe("Affaires");
  });

  it("keeps Tarifs current on its tabs only", () => {
    expect(isDashboardNavItemActive("/dashboard/indices", TARIFS_TABS[0].href, "tarifs")).toBe(true);
    expect(isDashboardNavItemActive("/dashboard/products", TARIFS_TABS[0].href, "tarifs")).toBe(false);
  });

  it("shows a section's tabs only to a user whose navigation holds the section", () => {
    navigation.pathname = "/dashboard/estimates/assemblies";
    const tabs = <PageTabs label="Pages du référentiel" tabs={REFERENTIEL_TABS} section="referentiel" />;
    const { rerender } = render(<ShellSectionsProvider value={new Set(["takeoff"])}>{tabs}</ShellSectionsProvider>);
    expect(screen.queryByRole("navigation", { name: "Pages du référentiel" })).toBeNull();
    rerender(<ShellSectionsProvider value={new Set(["referentiel"])}>{tabs}</ShellSectionsProvider>);
    expect(screen.getByRole("navigation", { name: "Pages du référentiel" })).toBeInTheDocument();
  });
});
