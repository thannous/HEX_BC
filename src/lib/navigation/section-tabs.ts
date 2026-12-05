import type { PageTab } from "@/components/layout/page-tabs";

/**
 * The tabs of each section of the dashboard: the sibling pages one sidebar item stands for. The sidebar names the
 * section and opens its first tab; the tabs move between its pages. A page belongs to one section only.
 */
export const REFERENTIEL_TABS: readonly PageTab[] = [
  { href: "/dashboard/products", label: "Produits" },
  { href: "/dashboard/catalogue", label: "Catalogue" },
  { href: "/dashboard/estimates/assemblies", label: "Ouvrages" },
  { href: "/dashboard/suppliers", label: "Fournisseurs" },
  { href: "/dashboard/sites", label: "Chantiers" },
];

export const TARIFS_TABS: readonly PageTab[] = [
  { href: "/dashboard/prices", label: "Prix fournisseurs" },
  { href: "/dashboard/indices", label: "Indices matière" },
];

export const REFERENTIEL_TABS_LABEL = "Pages du référentiel";
export const TARIFS_TABS_LABEL = "Pages des tarifs";
