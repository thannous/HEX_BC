"use client";

import { FolderOpen } from "lucide-react";
import { usePathname } from "next/navigation";
import { useMemo, useSyncExternalStore } from "react";

import { AffaireSectionRow } from "@/components/affaires/AffaireSectionRow";
import { usePageNavigation, type PageNavigation } from "@/components/shell/page-navigation";
import type { AddressNavigationMember } from "@/components/shell/page-navigation-from-address";
import type { AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";
import {
  AFFAIRE_NAVIGATION_LABEL, AFFAIRE_PURCHASING, AFFAIRE_SECTIONS, affaireNavigationRoute, affaireNavigationScope,
  affairePurchasingHref, affaireSectionHref, affaireShowsTakeoff, type AffaireNavigationRoute,
} from "@/lib/affaires/sections";
import { takeoffMayBeEnabled, useTakeoffEnabled } from "@/hooks/useTakeoffEnabled";
import { isPlanViewerRoute } from "@/lib/navigation/dashboard-navigation-mode";
import { useUserContext } from "@/lib/auth/user-context";

/** Runs a switch through the takeoff preparation's exit when one is open: it may save, ask, or keep the page. */
export function throughPreparationExit(exit: ((navigate: () => void) => Promise<void>) | null, navigate: () => void) {
  if (exit) void exit(navigate);
  else navigate();
}

export function criticalCountLabel(count: number) {
  return `${count} ${count === 1 ? "point critique" : "points critiques"}`;
}

// The affaire's open critical points, as its hub last counted them: its other pages do not read the register, and an
// unknown count is not zero, so they show the hub's last count, or no count at all.
const criticalCounts = new Map<string, number>();
const criticalCountListeners = new Set<() => void>();

export function rememberAffaireCriticalCount(projectId: string, count: number) {
  const id = projectId.toLowerCase();
  if (criticalCounts.get(id) === count) return;
  criticalCounts.set(id, count);
  for (const listener of criticalCountListeners) listener();
}

export function rememberedAffaireCriticalCount(projectId: string): number | undefined {
  return criticalCounts.get(projectId.toLowerCase());
}

function subscribeToCriticalCounts(listener: () => void) {
  criticalCountListeners.add(listener);
  return () => { criticalCountListeners.delete(listener); };
}

export function useRememberedAffaireCriticalCount(projectId: string | null) {
  return useSyncExternalStore(
    subscribeToCriticalCounts,
    () => (projectId ? rememberedAffaireCriticalCount(projectId) : undefined),
    () => undefined,
  );
}

/** The way back from any affaire page, as the board's affaire column shows it: the same at every address. */
export const AFFAIRE_BACK = { label: "Toutes les affaires", href: "/dashboard/affaires" } as const;

/**
 * The affaire's navigation for the shell: its sections, then « Achats ». Built by the hub (with its section switch and
 * the critical count), by the affaire's layout (with the names) and by the shell from the address alone before either
 * has run, so the three agree item for item.
 */
export function affairePageNavigation({ route, showTakeoff, title, subtitle, pending, criticalCount, documentCount, versionNumber, onSelect, onPurchasing }: {
  route: AffaireNavigationRoute;
  showTakeoff: boolean;
  title?: string;
  subtitle?: string | null;
  pending?: boolean;
  /** Unknown (undefined) shows and announces no count, as zero does. */
  criticalCount?: number;
  /** The dossier's pieces and the current version, from what the hub already read; unknown shows nothing. */
  documentCount?: number;
  versionNumber?: number | null;
  onSelect?: (section: AffaireWorkbenchSection) => void;
  /** A plain click on « Achats »; returning false lets the link navigate. */
  onPurchasing?: () => boolean | void;
}): PageNavigation {
  const { projectId, current, currentIsPage } = route;
  return {
    label: AFFAIRE_NAVIGATION_LABEL,
    title,
    subtitle,
    back: AFFAIRE_BACK,
    subject: true,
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
        ...(id === "register" && criticalCount !== undefined && criticalCount > 0 ? { count: criticalCount, countLabel: criticalCountLabel(criticalCount) } : {}),
        ...(id === "dossier" && documentCount !== undefined && documentCount > 0
          ? { meta: String(documentCount), metaLabel: `${documentCount} pièce${documentCount > 1 ? "s" : ""}` } : {}),
        ...(id === "estimate" && versionNumber ? { meta: `V${versionNumber}`, metaLabel: `Version ${versionNumber}` } : {}),
        onSelect: onSelect ? () => onSelect(id) : undefined,
      })),
      {
        id: AFFAIRE_PURCHASING.id,
        label: AFFAIRE_PURCHASING.label,
        icon: <AFFAIRE_PURCHASING.icon aria-hidden="true" strokeWidth={1.75} />,
        href: affairePurchasingHref(projectId),
        description: AFFAIRE_PURCHASING.description,
        separated: true,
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
  const fromAddress = affairePageNavigation({
    route, showTakeoff: memberShowsTakeoff(member, route), pending: true, criticalCount: rememberedAffaireCriticalCount(route.projectId),
  });
  return affaire ? { ...fromAddress, title: affaire.title, subtitle: affaire.subtitle, pending: false } : fromAddress;
}

/**
 * The affaire an address belongs to, as its pages' navigation (without the hub's section switch), and whether the
 * address is the hub, which carries its own row of sections.
 */
function useAffaireLayoutRoute(projectId?: string) {
  const pathname = usePathname();
  return useMemo(() => {
    const route = affaireNavigationRoute(pathname, new URLSearchParams());
    if (!route || (projectId && route.projectId !== projectId.toLowerCase())) return { route: null, onHub: false };
    return { route: { ...route, onHub: false }, onHub: route.onHub };
  }, [pathname, projectId]);
}

function useMemberShowsTakeoff(route: AffaireNavigationRoute | null) {
  const takeoffEnabled = takeoffMayBeEnabled(useTakeoffEnabled());
  const { profile } = useUserContext();
  return route ? memberShowsTakeoff({ takeoffEnabled, role: profile?.tenant_role ?? null }, route) : false;
}

/**
 * The row of sections on an affaire page other than the hub, the same as the hub's, for screens under 64rem (from
 * there the affaire's column in the shell holds them). The takeoff page and its review workspaces keep the plan viewer's whole height
 * (`isPlanViewerRoute`): from 64rem the shell's left columns start folded there and one press of « Colonnes de gauche »
 * shows the sections in the affaire's column; under 64rem they are in the bottom bar's « Menu ».
 */
function AffairePagesSectionRow({ navigation, onHub }: { navigation: PageNavigation | null; onHub: boolean }) {
  const pathname = usePathname();
  if (onHub || !navigation || navigation.items.length === 0) return null;
  if (isPlanViewerRoute(pathname)) return null;
  return <div className="affaire-pages-sections"><AffaireSectionRow navigation={navigation} /></div>;
}

/** The affaire pages' row while the layout reads the affaire: the same items from the address, without its names. */
export function AffairePagesSectionsFromAddress() {
  const { route, onHub } = useAffaireLayoutRoute();
  const showTakeoff = useMemberShowsTakeoff(route);
  const criticalCount = useRememberedAffaireCriticalCount(route?.projectId ?? null);
  const navigation = useMemo(
    () => (route ? affairePageNavigation({ route, showTakeoff, pending: true, criticalCount }) : null),
    [criticalCount, route, showTakeoff],
  );
  return <AffairePagesSectionRow navigation={navigation} onHub={onHub} />;
}

/**
 * The affaire's layout names it in the shell's sidebar on every one of its pages, and gives the sections of the pages
 * other than the hub, which registers its own with the section switch, in the sidebar and as a row in the page. An
 * affaire the member cannot open (null) names no section: its page says why.
 */
export function AffairePageNavigation({ projectId, project }: { projectId: string; project: { name: string; clientName: string | null } | null }) {
  const { route, onHub } = useAffaireLayoutRoute(projectId);
  const showTakeoff = useMemberShowsTakeoff(route);
  const criticalCount = useRememberedAffaireCriticalCount(route?.projectId ?? null);
  const navigation = useMemo<PageNavigation | null>(() => {
    if (!route) return null;
    if (!project) {
      return { label: AFFAIRE_NAVIGATION_LABEL, title: "Affaire indisponible", back: AFFAIRE_BACK, scope: affaireNavigationScope(route.projectId, false), items: [] };
    }
    return affairePageNavigation({ route, showTakeoff, title: project.name, subtitle: project.clientName, criticalCount });
  }, [criticalCount, project, route, showTakeoff]);
  usePageNavigation(navigation);
  return <AffairePagesSectionRow navigation={navigation} onHub={onHub} />;
}
