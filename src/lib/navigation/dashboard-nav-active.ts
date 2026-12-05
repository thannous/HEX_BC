import type { PageTab } from "@/components/layout/page-tabs";
import { REFERENTIEL_TABS, TARIFS_TABS } from "@/lib/navigation/section-tabs";

function inSection(pathname: string, tabs: readonly PageTab[]) {
  return tabs.some(tab => pathname === tab.href || pathname.startsWith(`${tab.href}/`));
}

export function isDashboardNavPage(pathname: string, href: string, navId?: string) {
  // Métrés resumes the last takeoff route through a redirect.
  return navId === "takeoff" ? isDashboardNavItemActive(pathname, href, navId) : pathname === href;
}

export function isDashboardNavItemActive(pathname: string, href: string, navId?: string) {
  const isTakeoff = /^\/dashboard\/affaires\/[^/]+\/(?:takeoff|plans)(?:\/|$)/.test(pathname);
  if (navId === "takeoff") return isTakeoff;
  if (href === "/dashboard") {
    return pathname === "/dashboard";
  }

  if (href === "/dashboard/affaires") {
    if (isTakeoff || pathname === "/dashboard/estimates/list" || inSection(pathname, REFERENTIEL_TABS)) return false;
    return (
      pathname.startsWith("/dashboard/affaires") ||
      pathname.startsWith("/dashboard/estimates")
    );
  }

  if (href === "/dashboard/orders") {
    return pathname.startsWith("/dashboard/orders");
  }

  if (href === "/dashboard/admin") {
    return (
      pathname.startsWith("/dashboard/admin") ||
      pathname.startsWith("/dashboard/tenants")
    );
  }

  // A section stands for every page of its tabs (section-tabs.ts), their sub-pages included.
  if (navId === "referentiel") return inSection(pathname, REFERENTIEL_TABS);
  if (navId === "tarifs") return inSection(pathname, TARIFS_TABS);

  return pathname.startsWith(href);
}
