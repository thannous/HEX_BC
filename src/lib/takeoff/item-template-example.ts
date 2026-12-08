/**
 * The file to fill a member downloads from the import dialog: a « Gabarit » sheet holding the 8 headings of a list to
 * fill (`ITEM_TEMPLATE_SKELETON_HEADERS`), where the member pastes it, then « Exemple », the same headings over fictional
 * lines (full lines next to minimal ones), and « Mode d’emploi », how to fill it and what each column is for. Written by
 * the export itself, so that it always matches what the import reads; the export of a template keeps its 13 columns.
 * Loaded on click only: neither the dialog nor the pages that hold it carry it.
 */
import { downloadBlob } from "@/lib/browser-download";

import type { ItemTemplateDefinition } from "./item-template";
import {
  ITEM_TEMPLATE_EXPORT_HEADERS, itemTemplateSheetRows, itemTemplateSheetsWorkbook, type ItemTemplateHeading,
} from "./item-template-file";
import {
  ITEM_TEMPLATE_EXAMPLE_SHEET_NAME, ITEM_TEMPLATE_GUIDE_SHEET_NAME, ITEM_TEMPLATE_SHEET_NAME,
} from "./item-template-file-read";
import { ITEM_TEMPLATE_DEFAULT_FAMILY_TITLE } from "./item-template-import";
import { COUNT_BASIS, PIPE_BASIS, SURFACE_BASIS } from "./measurement-basis";

export const ITEM_TEMPLATE_SKELETON_FILE_NAME = "Gabarit_a_remplir_MergeOne.xlsx";

/**
 * The columns of the file to fill, in order: what the métré needs to find a line on the plans, then the costing code.
 * The identifiers, the base of measurement (deduced from the unit), the convention and the scope are left to the export.
 */
export const ITEM_TEMPLATE_SKELETON_HEADERS = [
  "Famille", "Désignation", "Unité", "Réseau", "Matériau", "DN", "Synonymes", "Référence",
] as const satisfies readonly ItemTemplateHeading[];
type SkeletonHeading = (typeof ITEM_TEMPLATE_SKELETON_HEADERS)[number];

// Fictional lines only: no client, project, price or quantity.
export const ITEM_TEMPLATE_EXAMPLE: ItemTemplateDefinition = { contract: 1, title: "Exemple de gabarit (fictif)", families: [
  { id: "eau-froide", title: "Eau froide (EF)", lines: [
    { id: "tube-cuivre-14-16", label: "Tube cuivre écroui 14/16", expectedUnit: "ml", measurementBasis: null,
      qualifiers: { network: "EF", material: "Cuivre", diameter: "DN12" },
      synonyms: ["Cuivre 14/16", "Tube Cu 14"], reference: "K_ExTubCu_12" },
    { id: "tube-cuivre-20-22", label: "Tube cuivre écroui 20/22", expectedUnit: "ml", measurementBasis: null,
      qualifiers: { network: "EF", material: "Cuivre", diameter: "DN20" },
      synonyms: ["Cuivre 20/22", "Tube Cu 20"], reference: "K_ExTubCu_20" },
    { id: "vanne-arret-sphere-20", label: "Vanne d’arrêt à sphère", expectedUnit: "u", measurementBasis: null,
      qualifiers: { diameter: "DN20" }, synonyms: [], reference: "Ex.van.20" },
    { id: "calorifuge-13", label: "Calorifuge mousse élastomère 13 mm", expectedUnit: "ml", measurementBasis: null,
      qualifiers: {}, synonyms: [] },
  ] },
  { id: "evacuations", title: "Évacuations (EU/EV)", lines: [
    { id: "chute-pvc-100", label: "Chute verticale PVC Ø100", expectedUnit: "ml", measurementBasis: null,
      qualifiers: { network: "EV", material: "PVC", diameter: "Ø100" }, synonyms: ["Descente EV"], reference: "K_ExPVC_100" },
    { id: "tube-pvc-40-logements", label: "Évacuation PVC Ø40 des logements", expectedUnit: "ml", measurementBasis: null,
      qualifiers: {}, synonyms: [] },
    { id: "siphon-de-sol", label: "Siphon de sol", expectedUnit: "u", measurementBasis: null, qualifiers: {}, synonyms: [] },
  ] },
  { id: "appareils-sanitaires", title: "Appareils sanitaires", lines: [
    { id: "lavabo", label: "Lavabo", expectedUnit: "u", measurementBasis: null, qualifiers: {}, synonyms: ["Vasque"] },
    { id: "wc-suspendu", label: "WC suspendu", expectedUnit: "ens", measurementBasis: null, qualifiers: {}, synonyms: [] },
  ] },
] };

/**
 * Each column of the file to fill: whether a row needs it, and what it is for. A template frames what the métré looks
 * for on the plans: the designation is what it looks for, the rest helps it tell a line from its neighbours.
 */
const GUIDE: Record<SkeletonHeading, readonly [required: string, role: string]> = {
  "Famille": ["Non",
    `Regroupe les postes. Écrite une fois en tête d’un bloc, elle vaut pour les lignes en dessous ; les lignes avant toute famille vont dans « ${ITEM_TEMPLATE_DEFAULT_FAMILY_TITLE} ».`],
  "Désignation": ["Oui", "Ce que le métré cherche sur le plan : le libellé du poste. La seule colonne obligatoire."],
  "Unité": ["Non",
    `Comment mesurer le poste : ml, u, ens, m²… La base de mesure en est déduite : « ${PIPE_BASIS} » pour ml, « ${COUNT_BASIS} » pour u et ens, « ${SURFACE_BASIS} » pour m².`],
  "Réseau": ["Non", "Distingue le poste de ses voisins : son réseau (EF, ECS, EU…)."],
  "Matériau": ["Non", "Distingue le poste de ses voisins : son matériau (Cuivre, PVC…)."],
  "DN": ["Non", "Distingue le poste de ses voisins : son diamètre (DN20, Ø100…)."],
  "Synonymes": ["Non",
    "Les autres noms que le plan emploie pour le poste, séparés par « ; ». Écrivez \\; pour un point-virgule à l’intérieur d’un synonyme."],
  "Référence": ["Non",
    "Le code du kit dans la bible de chiffrage, sinon la référence de l’article (64 caractères au plus). Le métré ne la reçoit pas : elle sert après le métré, au chiffrage."],
};

/** The headings of the export that the file to fill leaves out, still read on import. */
const EXPORT_ONLY = ITEM_TEMPLATE_EXPORT_HEADERS.filter((heading) => !(ITEM_TEMPLATE_SKELETON_HEADERS as readonly string[]).includes(heading));

/** The « Comment faire » block that opens the « Mode d’emploi » sheet: three steps, then which sheets are read. */
export function itemTemplateSkeletonSteps(): string[][] {
  return [
    ["Comment faire"],
    [`1. Collez votre liste dans l’onglet « ${ITEM_TEMPLATE_SHEET_NAME} » : la désignation suffit.`],
    ["2. Complétez ce qui aide le métré à reconnaître chaque poste sur le plan : famille, unité, réseau, matériau, DN, synonymes."],
    ["3. Importez le fichier dans MergeOne, relisez, enregistrez."],
    [`Seul l’onglet « ${ITEM_TEMPLATE_SHEET_NAME} » est importé : les onglets « ${ITEM_TEMPLATE_EXAMPLE_SHEET_NAME} » et « ${ITEM_TEMPLATE_GUIDE_SHEET_NAME} » ne le sont jamais.`],
  ];
}

/** The table of the « Mode d’emploi » sheet: Colonne / Obligatoire ? / Rôle, in the file's column order. */
export function itemTemplateGuideTable(): string[][] {
  return [
    ["Colonne", "Obligatoire ?", "Rôle"],
    ...ITEM_TEMPLATE_SKELETON_HEADERS.map((heading) => [heading, ...GUIDE[heading]]),
  ];
}

/** The « Mode d’emploi » sheet: « Comment faire », the table of the columns, then the rules. */
export function itemTemplateExampleGuideRows(): string[][] {
  return [
    ...itemTemplateSkeletonSteps(),
    [],
    ...itemTemplateGuideTable(),
    [],
    [`Un gabarit exporté de MergeOne porte ${EXPORT_ONLY.length} autres colonnes : ${EXPORT_ONLY.join(", ")}. L’import les accepte toujours.`],
    ["Les colonnes de quantité et de prix sont ignorées : un gabarit ne porte ni quantité ni prix."],
    [`Les postes de l’onglet « ${ITEM_TEMPLATE_EXAMPLE_SHEET_NAME} » sont fictifs.`],
  ];
}

/**
 * The file to fill: « Gabarit » first (what the import selects), its headings alone and its columns as wide as the
 * example's lines; then « Exemple » and « Mode d’emploi », never imported.
 */
export function itemTemplateSkeletonWorkbook() {
  const example = itemTemplateSheetRows(ITEM_TEMPLATE_EXAMPLE, ITEM_TEMPLATE_SKELETON_HEADERS);
  return itemTemplateSheetsWorkbook([
    { name: ITEM_TEMPLATE_SHEET_NAME, rows: [[...ITEM_TEMPLATE_SKELETON_HEADERS]], widthRows: example },
    { name: ITEM_TEMPLATE_EXAMPLE_SHEET_NAME, rows: example },
    { name: ITEM_TEMPLATE_GUIDE_SHEET_NAME, rows: itemTemplateExampleGuideRows(), widthRows: itemTemplateGuideTable(), maxWidth: 100 },
  ]);
}

export async function downloadItemTemplateSkeleton() {
  downloadBlob(await itemTemplateSkeletonWorkbook(), ITEM_TEMPLATE_SKELETON_FILE_NAME);
}
