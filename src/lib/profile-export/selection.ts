import type { TenantRole } from "@/lib/auth/tenant-context";

export const sections = {
  articles: "Articles", assemblies: "Ouvrages et sous-ouvrages", prices: "Tarifs fournisseurs",
  summary: "Récapitulatif des devis", quotes: "Devis détaillés", labor: "Main-d’œuvre",
  supplies: "Fournitures et coefficients", company: "Profil et entreprise", customers: "Clients",
  suppliers: "Fournisseurs", models: "Modèles personnalisés", outlines: "Gabarits de postes",
} as const;
export type Section = keyof typeof sections;

export const groups = [
  { title: "Bibliothèque métier", description: "Articles, ouvrages et tarifs", items: ["articles", "assemblies", "prices"] },
  { title: "Devis et affaires", description: "Récapitulatif et devis détaillés", items: ["summary", "quotes"] },
  { title: "Paramètres et entreprise", description: "Main-d’œuvre, fournitures, profil et logo", items: ["labor", "supplies", "company"] },
  { title: "Clients et fournisseurs", description: "Sociétés, contacts et références", items: ["customers", "suppliers"] },
  { title: "Modèles et gabarits", description: "Modèles personnalisés et postes", items: ["models", "outlines"] },
] as const satisfies readonly { title: string; description: string; items: readonly Section[] }[];

export const options = {
  articles: { pose: "Temps de pose et coefficients", sources: "Sources de prix" },
  assemblies: {},
  prices: { expired: "Tarifs expirés, à venir ou inactifs", conditions: "Conditions d’achat" },
  summary: { tax: "Clients, TVA et TTC", history: "Anciennes versions hors total", archived: "Affaires archivées hors total" },
  quotes: { internal: "Excel avec sous-détails de prix internes", pdf: "Copies PDF et aperçus des brouillons" },
  labor: { times: "Temps de pose par article", inactive: "Qualifications inactives" },
  supplies: { preferred: "Fournisseurs préférés" },
  company: { personal: "Mes informations professionnelles", logo: "Logo de l’entreprise", terms: "CGV en vigueur" },
  customers: { contacts: "Interlocuteurs", projects: "Affaires rattachées" },
  suppliers: { supplierContacts: "Coordonnées", references: "Références d’achat" },
  models: { texts: "Messages et signature", modelsJson: "Structure en JSON" },
  outlines: { published: "Gabarit publié de l’entreprise", outlinesJson: "Structure en JSON" },
} as const satisfies Record<Section, Record<string, string>>;
export type Option = { [K in Section]: keyof (typeof options)[K] }[Section];
export const sectionIds = Object.keys(sections) as Section[];
export const optionIds = Object.values(options).flatMap(Object.keys) as Option[];

export type ExportOwner = { userId: string; tenantId: string; role: TenantRole };
export type Selection = { items: Section[]; extras: Option[]; quoteId: string | null };
export type FileInfo = { name: string; detail: string };
export type Inventory = { files: FileInfo[]; notes: string[]; quotes: { id: string; label: string }[] };
/** How many quotes an archive holds only in part. */
export const INCOMPLETE_QUOTES_HEADER = "X-Export-Incomplete-Quotes";
export type Preview = { sheets: { name: string; rows: string[][] }[] };

export function availableSections(role: TenantRole, takeoffEnabled: boolean) {
  return sectionIds.filter((key) => {
    if (key === "summary" || key === "quotes") return role === "admin" || role === "engineer";
    return key !== "outlines" || takeoffEnabled;
  });
}

export function selectionFor(allowed: Section[], preset: number): Section[] {
  return preset === 2 ? allowed : groups.slice(0, preset + 1).flatMap(g => [...g.items]).filter(k => allowed.includes(k));
}

export function toggle<T>(values: T[], keys: T[], on: boolean): T[] {
  const others = values.filter(key => !keys.includes(key));
  return on ? [...others, ...keys] : others;
}
