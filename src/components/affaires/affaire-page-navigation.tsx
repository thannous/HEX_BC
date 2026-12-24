"use client";

import { FolderOpen, MessagesSquare } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { AffaireSectionRow } from "@/components/affaires/AffaireSectionRow";
import { usePageNavigation, type PageNavigation } from "@/components/shell/page-navigation";
import type { AddressNavigationMember } from "@/components/shell/page-navigation-from-address";
import type { AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";
import {
  AFFAIRE_NAVIGATION_LABEL, AFFAIRE_PURCHASING, AFFAIRE_SECTIONS, affaireNavigationRoute, affaireNavigationScope,
  affairePurchasingHref, affairePurchasingLabel, affaireSectionHref, affaireShowsTakeoff, type AffaireNavigationRoute,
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
// The mobile row and desktop sidebar are siblings in the streamed layout.
const estimatingProjects = new Set<string>();
const phaseListeners = new Set<() => void>();
function subscribeToPhase(listener: () => void) {
  phaseListeners.add(listener);
  return () => { phaseListeners.delete(listener); };
}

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
 * the critical count), by the affaire's layout and by the shell from the address alone before either has run, so the
 * three agree item for item. It names no affaire: the page's head does.
 */
export function affairePageNavigation({ route, showTakeoff, criticalCount, documentCount, versionNumber, onSelect, onPurchasing, estimating }: {
  estimating?: boolean;
  route: AffaireNavigationRoute;
  showTakeoff: boolean;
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
    back: AFFAIRE_BACK,
    subject: true,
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
        label: affairePurchasingLabel(estimating),
        icon: estimating ? <MessagesSquare aria-hidden="true" strokeWidth={1.75} /> : <AFFAIRE_PURCHASING.icon aria-hidden="true" strokeWidth={1.75} />,
        href: affairePurchasingHref(projectId, estimating),
        submenu: estimating,
        description: estimating ? "Demandes de prix et comparaison des offres" : AFFAIRE_PURCHASING.description,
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
 * the other pages), else the same items read from the address. An affaire the member cannot open registers no section
 * at all.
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
  return affairePageNavigation({
    route, showTakeoff: memberShowsTakeoff(member, route), criticalCount: rememberedAffaireCriticalCount(route.projectId),
  });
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
 * The row of sections on an affaire page other than the hub, the same items as the hub's, from the address: the page's
 * head (AffairePageHead) stands it directly under itself, for screens under 64rem (from there the affaire's column in
 * the shell holds them). The takeoff page and its review workspaces keep the plan viewer's whole height
 * (`isPlanViewerRoute`): from 64rem the shell's left columns start folded there and one press of « Colonnes de gauche »
 * shows the sections in the affaire's column; under 64rem they are in the bottom bar's « Menu ».
 */
export function AffairePagesSections({ estimating }: { estimating?: boolean } = {}) {
  const pathname = usePathname();
  const { route, onHub } = useAffaireLayoutRoute();
  const active = useSyncExternalStore(subscribeToPhase, () => !!route && estimatingProjects.has(route.projectId), () => false);
  if (!route || onHub || isPlanViewerRoute(pathname)) return null;
  return <AffairePagesSectionsOf route={route} estimating={estimating ?? active} />;
}

function AffairePagesSectionsOf({ route, estimating }: { route: AffaireNavigationRoute; estimating?: boolean }) {
  const showTakeoff = useMemberShowsTakeoff(route);
  const criticalCount = useRememberedAffaireCriticalCount(route.projectId);
  const navigation = useMemo(() => affairePageNavigation({ route, showTakeoff, criticalCount, estimating }), [criticalCount, route, showTakeoff, estimating]);
  return <AffaireSectionsUnderHead navigation={navigation} />;
}

/** A row of the affaire's sections directly under a page's head: the hub's (with its section switch) or another page's. */
export function AffaireSectionsUnderHead({ navigation }: { navigation: PageNavigation }) {
  return <div className="affaire-pages-sections"><AffaireSectionRow navigation={navigation} /></div>;
}

/**
 * The documents' own page stands at the hub's address without the hub, which would register its sections: they are given
 * here to the shell with what the hub's own list says (the pieces, the current version, the estimating phase).
 */
export function AffaireDocumentsNavigation({ projectId, documentCount, versionNumber, estimating }: {
  projectId: string; documentCount: number; versionNumber: number | null; estimating: boolean;
}) {
  const route = useMemo<AffaireNavigationRoute>(() => (
    { projectId: projectId.toLowerCase(), onHub: true, current: "dossier", currentIsPage: false }), [projectId]);
  const showTakeoff = useMemberShowsTakeoff(route);
  const criticalCount = useRememberedAffaireCriticalCount(route.projectId);
  usePageNavigation(useMemo(() => affairePageNavigation({ route, showTakeoff, criticalCount, documentCount, versionNumber, estimating }),
    [route, showTakeoff, criticalCount, documentCount, versionNumber, estimating]));
  return null;
}

/**
 * The affaire's layout gives the sections of its pages other than the hub, which registers its own with the section
 * switch, to the shell's sidebar; the page's head shows them as a row (AffairePagesSections). An affaire the member
 * cannot open (`readable` false) lists no section: its page says why.
 */
export function AffairePageNavigation({ projectId, readable, estimating }: { projectId: string; readable: boolean; estimating?: boolean }) {
  const { route } = useAffaireLayoutRoute(projectId);
  useEffect(() => {
    if (!estimating || !readable) return;
    const id = projectId.toLowerCase();
    estimatingProjects.add(id);
    for (const listener of phaseListeners) listener();
    return () => {
      estimatingProjects.delete(id);
      for (const listener of phaseListeners) listener();
    };
  }, [projectId, estimating, readable]);
  const showTakeoff = useMemberShowsTakeoff(route);
  const criticalCount = useRememberedAffaireCriticalCount(route?.projectId ?? null);
  const navigation = useMemo<PageNavigation | null>(() => {
    if (!route) return null;
    if (!readable) {
      return { label: AFFAIRE_NAVIGATION_LABEL, title: "Affaire indisponible", back: AFFAIRE_BACK, scope: affaireNavigationScope(route.projectId, false), items: [] };
    }
    return affairePageNavigation({ route, showTakeoff, criticalCount, estimating });
  }, [criticalCount, readable, route, showTakeoff, estimating]);
  usePageNavigation(navigation);
  return null;
}
