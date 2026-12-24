import { Calculator, Files, LayoutDashboard, Package, Ruler, Send, TriangleAlert, type LucideIcon } from "lucide-react";

import { parseAffaireRoute } from "@/lib/affaires/affaire-route";
import { affaireSectionFromLocation, type AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";

// The affaire's sections, as its navigation names them: the in-page rail, the shell's sidebar (from the hub's
// registration, or from the address alone before it) and the compact menu all read this one list. Their icons are
// never the rail's (build-nav-groups.tsx): the affaire's column stands beside the rail, and a shared icon would read
// as the same place.

export type AffaireSection = { id: AffaireWorkbenchSection; label: string; icon: LucideIcon };

export const AFFAIRE_SECTIONS: readonly AffaireSection[] = [
  { id: "overview", label: "Vue d’ensemble", icon: LayoutDashboard },
  { id: "dossier", label: "Dossier", icon: Files },
  { id: "takeoff", label: "Métrés", icon: Ruler },
  { id: "estimate", label: "Chiffrage", icon: Calculator },
  { id: "register", label: "Points à traiter", icon: TriangleAlert },
  { id: "submission", label: "Remise", icon: Send },
];

export const AFFAIRE_SECTION_LABELS = Object.fromEntries(
  AFFAIRE_SECTIONS.map(({ id, label }) => [id, label]),
) as Record<AffaireWorkbenchSection, string>;

/** The affaire's purchasing page (TI-691): it leaves the hub, so it closes the sections as a plain link. */
export const AFFAIRE_PURCHASING = {
  id: "purchasing",
  label: "Achats",
  description: "Demandes de matériel, coût des fournitures",
  icon: Package,
} as const;

/** The purchasing page's one name, for its menu entry, its title and the trails that lead to it: while the affaire is
 *  being estimated it holds the suppliers' consultations. */
export function affairePurchasingLabel(estimating: boolean | null | undefined) {
  return estimating ? "Consultations" : AFFAIRE_PURCHASING.label;
}

export const AFFAIRE_NAVIGATION_LABEL = "Navigation de l'affaire";

export function affaireSectionHref(projectId: string, section: AffaireWorkbenchSection) {
  return `/dashboard/affaires/${projectId}?view=${section}`;
}

export function affairePurchasingHref(projectId: string, consultations = false) {
  return `/dashboard/affaires/${projectId}/demandes-materiel${consultations ? "?consultations=1" : ""}`;
}

/** A director reviews the affaire: Métrés stays out of their sections unless they are on it. */
export function affaireShowsTakeoff(input: { takeoffEnabled: boolean; readOnlyReview: boolean; active: AffaireNavigationCurrent | null }) {
  return input.takeoffEnabled && (!input.readOnlyReview || input.active === "takeoff");
}

export type AffaireNavigationCurrent = AffaireWorkbenchSection | typeof AFFAIRE_PURCHASING.id;

export type AffaireNavigationRoute = {
  projectId: string;
  /** The hub itself, where the sections switch in place. */
  onHub: boolean;
  /** The item the address stands for: highlighted. */
  current: AffaireNavigationCurrent | null;
  /** Whether the address is that item's own page: only then is it announced as the current page. */
  currentIsPage: boolean;
};

/**
 * The affaire an address belongs to and the item it stands for: the hub's section from its query (the hash is not
 * known before hydration, as on the hub's first render), the plans and takeoff pages under Métrés, the prices under
 * Chiffrage, the material requests under Achats. Only the hub's sections and the list of material requests are the
 * very pages their items lead to.
 */
export function affaireNavigationRoute(pathname: string, search: URLSearchParams): AffaireNavigationRoute | null {
  const route = parseAffaireRoute(pathname);
  if (!route) return null;
  const { projectId, segment, depth } = route;
  // The documents' own page (`?view=documents`) belongs under the dossier without being the page « Dossier » leads to.
  if (!segment && search.get("view") === "documents") return { projectId, onHub: true, current: "dossier", currentIsPage: false };
  if (!segment) return { projectId, onHub: true, current: affaireSectionFromLocation(search, ""), currentIsPage: true };
  const page = (current: AffaireNavigationCurrent | null, currentIsPage = false) => ({ projectId, onHub: false, current, currentIsPage });
  switch (segment) {
    case "devis-accepte":
      return page("dossier");
    case "plans":
      return page(pathname.endsWith("/comparer") ? "dossier" : "takeoff");
    case "takeoff":
      return page("takeoff");
    case "prices":
      return page("estimate");
    case "demandes-materiel":
      return page(AFFAIRE_PURCHASING.id, depth === 1);
    default:
      return page(null);
  }
}

/** The scopes an affaire's registrations carry: the hub's (with its section switch) and its other pages'. */
export function affaireNavigationScope(projectId: string, onHub: boolean) {
  return onHub ? `affaire:${projectId}:hub` : `affaire:${projectId}`;
}
