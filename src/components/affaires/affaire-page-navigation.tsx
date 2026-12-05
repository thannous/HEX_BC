"use client";

import { FolderOpen } from "lucide-react";
import { usePathname } from "next/navigation";
import { useMemo } from "react";

import { usePageNavigation, type PageNavigation } from "@/components/shell/page-navigation";
import type { AddressNavigationMember } from "@/components/shell/page-navigation-from-address";
import type { AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";
import {
  AFFAIRE_NAVIGATION_LABEL, AFFAIRE_PURCHASING, AFFAIRE_SECTIONS, affaireNavigationRoute, affaireNavigationScope,
  affairePurchasingHref, affaireSectionHref, affaireShowsTakeoff, type AffaireNavigationRoute,
} from "@/lib/affaires/sections";
import { takeoffMayBeEnabled, useTakeoffEnabled } from "@/hooks/useTakeoffEnabled";
import { useUserContext } from "@/lib/auth/user-context";

/** Runs a switch through the takeoff preparation's exit when one is open: it may save, ask, or keep the page. */
export function throughPreparationExit(exit: ((navigate: () => void) => Promise<void>) | null, navigate: () => void) {
  if (exit) void exit(navigate);
  else navigate();
}

export function criticalCountLabel(count: number) {
  return `${count} ${count === 1 ? "point critique" : "points critiques"}`;
}

/**
 * The affaire's navigation for the shell: its sections, then « Achats ». Built by the hub (with its section switch and
 * the critical count), by the affaire's layout (with the names) and by the shell from the address alone before either
 * has run, so the three agree item for item.
 */
export function affairePageNavigation({ route, showTakeoff, title, subtitle, pending, criticalCount = 0, onSelect, onPurchasing }: {
  route: AffaireNavigationRoute;
  showTakeoff: boolean;
  title?: string;
  subtitle?: string | null;
  pending?: boolean;
  criticalCount?: number;
  onSelect?: (section: AffaireWorkbenchSection) => void;
  /** A plain click on « Achats »; returning false lets the link navigate. */
  onPurchasing?: () => boolean | void;
}): PageNavigation {
  const { projectId, current, currentIsPage } = route;
  return {
    label: AFFAIRE_NAVIGATION_LABEL,
    title,
    subtitle,
    pending,
    scope: affaireNavigationScope(projectId, route.onHub),
    icon: <FolderOpen aria-hidden="true" strokeWidth={1.75} />,
    items: [
      ...AFFAIRE_SECTIONS.filter(({ id }) => id !== "takeoff" || showTakeoff).map(({ id, label, icon: Icon }) => ({
        id,
        label,
        icon: <Icon aria-hidden="true" strokeWidth={1.75} />,
        href: affaireSectionHref(projectId, id),
        current: currentIsPage && current === id,
        active: current === id,
        ...(id === "register" && criticalCount > 0 ? { count: criticalCount, countLabel: criticalCountLabel(criticalCount) } : {}),
        onSelect: onSelect ? () => onSelect(id) : undefined,
      })),
      {
        id: AFFAIRE_PURCHASING.id,
        label: AFFAIRE_PURCHASING.label,
        icon: <AFFAIRE_PURCHASING.icon aria-hidden="true" strokeWidth={1.75} />,
        href: affairePurchasingHref(projectId),
        description: AFFAIRE_PURCHASING.description,
        current: currentIsPage && current === AFFAIRE_PURCHASING.id,
        active: current === AFFAIRE_PURCHASING.id,
        onSelect: onPurchasing,
      },
    ],
  };
}

function memberShowsTakeoff(member: AddressNavigationMember, route: AffaireNavigationRoute) {
  return affaireShowsTakeoff({ takeoffEnabled: member.takeoffEnabled, readOnlyReview: member.role === "director", active: route.current });
}

/**
 * The shell's reading of an affaire address: the navigation registered for it (the hub's on the hub, the layout's on
 * the other pages), else the same items read from the address, with the affaire's names as soon as any of its
 * registrations has them. An affaire the member cannot open registers no section at all.
 */
export function affaireAddressNavigation(address: { pathname: string; search: URLSearchParams }, registrations: readonly PageNavigation[], member: AddressNavigationMember): PageNavigation | null {
  const route = affaireNavigationRoute(address.pathname, address.search);
  if (!route) return null;
  const scope = affaireNavigationScope(route.projectId, route.onHub);
  const pagesScope = affaireNavigationScope(route.projectId, false);
  const own = registrations.findLast(navigation => navigation.scope === scope);
  if (own) return own;
  const affaire = registrations.findLast(navigation => navigation.scope === pagesScope || navigation.scope === affaireNavigationScope(route.projectId, true));
  if (affaire && affaire.items.length === 0) return affaire;
  const fromAddress = affairePageNavigation({ route, showTakeoff: memberShowsTakeoff(member, route), pending: true });
  return affaire ? { ...fromAddress, title: affaire.title, subtitle: affaire.subtitle, pending: false } : fromAddress;
}

/**
 * The affaire's layout names it in the shell's sidebar on every one of its pages, and gives the sections of the pages
 * other than the hub, which registers its own with the section switch. An affaire the member cannot open (null) names
 * no section: its page says why.
 */
export function AffairePageNavigation({ projectId, project }: { projectId: string; project: { name: string; clientName: string | null } | null }) {
  const pathname = usePathname();
  const route = useMemo(() => {
    const route = affaireNavigationRoute(pathname, new URLSearchParams());
    return route?.projectId === projectId.toLowerCase() ? { ...route, onHub: false } : null;
  }, [pathname, projectId]);
  const takeoffEnabled = takeoffMayBeEnabled(useTakeoffEnabled());
  const { profile } = useUserContext();
  const role = profile?.tenant_role ?? null;
  const navigation = useMemo<PageNavigation | null>(() => {
    if (!route) return null;
    if (!project) {
      return { label: AFFAIRE_NAVIGATION_LABEL, title: "Affaire indisponible", scope: affaireNavigationScope(route.projectId, false), items: [] };
    }
    return affairePageNavigation({
      route, showTakeoff: memberShowsTakeoff({ takeoffEnabled, role }, route), title: project.name, subtitle: project.clientName,
    });
  }, [project, role, route, takeoffEnabled]);
  usePageNavigation(navigation);
  return null;
}
