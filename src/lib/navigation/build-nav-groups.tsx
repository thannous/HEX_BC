import type { ReactNode } from "react";
import { CalendarDaysIcon } from "lucide-react";

import type { UiMode } from "@/lib/ui-mode";
import { REFERENTIEL_TABS, TARIFS_TABS } from "@/lib/navigation/section-tabs";
import { UUID_PATTERN } from "@/lib/value-guards";
import { AsteriskIcon, BellIcon, BuildingIcon, ChartLineIcon, DatabaseIcon, FileTextIcon, FolderIcon, HouseIcon, LayersIcon, SettingsIcon, ShoppingCartIcon, SquareCheckBigIcon, WalletIcon, WrenchIcon } from "lucide-react";

export type NavItem = {
  href: string;
  label: string;
  icon: ReactNode;
  title?: string;
  /** One line under the label in the sidebar. */
  description?: string;
  navId?: string;
};

export type NavGroup = {
  key: string;
  label: string;
  /** The group's mark in the rail. */
  icon: ReactNode;
  /** A disabled space has no destination, including in the command palette. */
  comingSoon?: boolean;
  items: NavItem[];
};

export type TenantRole = "admin" | "engineer" | "viewer" | "director";

export type BuildNavGroupsInput = {
  pathname?: string;
  role: TenantRole | null;
  uiMode: UiMode;
  featureFlags: { takeoffEnabled: boolean };
};

const HOME_ITEM: NavItem = {
  href: "/dashboard",
  label: "Accueil",
  description: "Vue d’ensemble et raccourcis",
  icon: (
    <HouseIcon aria-hidden="true" strokeWidth="1.75" size={20} />
  ),
};

const AFFAIRES_ITEM: NavItem = {
  href: "/dashboard/affaires",
  label: "Affaires",
  description: "Projets, plans et pièces",
  icon: (
    <FolderIcon aria-hidden="true" strokeWidth="1.75" size={20} />
  ),
};

const ESTIMATE_LIST_ITEM: NavItem = {
  href: "/dashboard/estimates/list",
  label: "Chiffrages",
  description: "Devis et versions",
  icon: <FileTextIcon aria-hidden="true" strokeWidth="1.75" size={20} />,
};

const TAKEOFF_NAV_ITEM: NavItem = {
  href: "/dashboard/affaires?reprendre=metre",
  label: "Métrés",
  description: "Reprendre le dernier métré",
  navId: "takeoff",
  icon: (
    <BuildingIcon aria-hidden="true" strokeWidth="1.75" size={20} />
  ),
};

const NOTIFICATIONS_ITEM: NavItem = {
  href: "/dashboard/notifications",
  label: "Notifications",
  description: "Analyses et alertes",
  icon: <BellIcon aria-hidden="true" strokeWidth="1.75" size={20} />,
};

const ORDERS_ITEM: NavItem = {
  href: "/dashboard/orders",
  label: "Bons de commande",
  description: "Achats fournisseurs",
  icon: (
    <FileTextIcon aria-hidden="true" strokeWidth="1.75" size={20} />
  ),
};

// The section opens on its first tab (section-tabs.ts); navId keeps it current on every tab.
const REFERENTIEL_ITEM: NavItem = {
  href: REFERENTIEL_TABS[0].href,
  navId: "referentiel",
  label: "Référentiel",
  description: "Données métier partagées",
  icon: (
    <DatabaseIcon aria-hidden="true" strokeWidth="1.75" size={20} />
  ),
};

const TARIFS_ITEM: NavItem = {
  href: TARIFS_TABS[0].href,
  navId: "tarifs",
  label: "Tarifs",
  description: "Grilles fournisseurs et indices",
  icon: (
    <LayersIcon aria-hidden="true" strokeWidth="1.75" size={20} />
  ),
};

const ANALYTICS_ITEM: NavItem = {
  href: "/dashboard/analytics",
  label: "Performances",
  description: "Indicateurs de chiffrage",
  icon: (
    <ChartLineIcon aria-hidden="true" strokeWidth="1.75" size={20} />
  ),
};

const APPROVALS_ITEM: NavItem = {
  href: "/dashboard/approvals",
  label: "Approbations",
  description: "Devis à valider",
  navId: "approvals",
  icon: (
    <SquareCheckBigIcon aria-hidden="true" strokeWidth="1.75" size={20} />
  ),
};

const DIRECTION_ITEM: NavItem = {
  href: "/dashboard/direction",
  label: "Cockpit direction",
  description: "Marge et activité",
  navId: "direction",
  icon: (
    <AsteriskIcon aria-hidden="true" strokeWidth="1.75" size={20} />
  ),
};

const ADMIN_ITEM: NavItem = {
  href: "/dashboard/admin",
  label: "Administration",
  description: "Organisation et paramétrage",
  icon: (
    <SettingsIcon aria-hidden="true" strokeWidth="1.75" size={20} />
  ),
};

const groupIcon = (Icon: typeof HouseIcon) => <Icon aria-hidden="true" strokeWidth="1.75" size={20} />;

export function buildNavGroups(input: BuildNavGroupsInput): NavGroup[] {
  const { pathname = "", role, uiMode, featureFlags } = input;

  if (!role) return [];

  const groups: NavGroup[] = [];

  groups.push({ key: "accueil", label: "Accueil", icon: groupIcon(HouseIcon), items: [HOME_ITEM] });

  // --- Affaires (all roles) ---
  const affairesItems: NavItem[] = [AFFAIRES_ITEM, ESTIMATE_LIST_ITEM];
  if (featureFlags.takeoffEnabled) {
    // The current affaire is available before its remember cookie is written.
    // The takeoff route still checks access to the project on the server.
    const projectId = /^\/dashboard\/affaires\/([^/]+)/.exec(pathname)?.[1];
    affairesItems.push(projectId && UUID_PATTERN.test(projectId)
      ? { ...TAKEOFF_NAV_ITEM, href: `/dashboard/affaires/${projectId}/takeoff` }
      : TAKEOFF_NAV_ITEM);
  }
  affairesItems.push(NOTIFICATIONS_ITEM);
  groups.push({ key: "affaires", label: "Affaires", icon: groupIcon(FolderIcon), items: affairesItems });

  // --- Commandes (all roles) ---
  groups.push({ key: "commandes", label: "Commandes", icon: groupIcon(ShoppingCartIcon), items: [ORDERS_ITEM] });

  const planning = {
    label: "Planning et heures",
    icon: groupIcon(CalendarDaysIcon),
  };
  groups.push({
    key: "planning",
    ...planning,
    comingSoon: role !== "admin",
    items: role === "admin" ? [{ ...planning, href: "/dashboard/planning" }] : [],
  });

  // --- Validation (admin + director only) ---
  if (role === "admin" || role === "director") {
    groups.push({
      key: "validation",
      label: "Validation",
      icon: groupIcon(SquareCheckBigIcon),
      items: [APPROVALS_ITEM, DIRECTION_ITEM],
    });
  }

  const finance: NavItem = {
    href: "/dashboard/finance",
    label: "Finance",
    description: "Trésorerie et rentabilité des affaires",
    icon: groupIcon(WalletIcon),
  };
  groups.push({
    key: "finance", label: finance.label, icon: finance.icon,
    comingSoon: role !== "admin", items: role === "admin" ? [finance] : [],
  });

  // --- Outils (admin always, engineer only in expert mode) ---
  if (role === "admin" || (role === "engineer" && uiMode === "expert")) {
    groups.push({
      key: "outils",
      label: "Outils",
      icon: groupIcon(WrenchIcon),
      items: [REFERENTIEL_ITEM, TARIFS_ITEM, ANALYTICS_ITEM],
    });
  }

  // --- Administration (admin only) ---
  if (role === "admin") {
    groups.push({
      key: "administration",
      label: "Administration",
      icon: groupIcon(SettingsIcon),
      items: [ADMIN_ITEM],
    });
  }

  return groups;
}
