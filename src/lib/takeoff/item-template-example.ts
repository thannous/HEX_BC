/**
 * The file to fill a member downloads from the import dialog: a « Gabarit » sheet holding the import's headings only,
 * where the member pastes a list, then « Exemple », the same headings over fictional lines (full lines next to minimal
 * ones), and « Mode d’emploi », how to fill it and what each column holds. Written by the export itself, so that it
 * always matches what the import reads. Loaded on click only: neither the dialog nor the pages that hold it carry it.
 */
import { downloadBlob } from "@/lib/browser-download";

import type { ItemTemplateDefinition } from "./item-template";
import { ITEM_TEMPLATE_EXPORT_HEADERS, itemTemplateSheetRows, itemTemplateSheetsWorkbook } from "./item-template-file";
import {
  ITEM_TEMPLATE_EXAMPLE_SHEET_NAME, ITEM_TEMPLATE_GUIDE_SHEET_NAME, ITEM_TEMPLATE_SHEET_NAME,
} from "./item-template-file-read";
import { ITEM_TEMPLATE_DEFAULT_FAMILY_TITLE } from "./item-template-import";

export const ITEM_TEMPLATE_SKELETON_FILE_NAME = "Gabarit_a_remplir_MergeOne.xlsx";

// Fictional lines only: no client, project, price or quantity.
export const ITEM_TEMPLATE_EXAMPLE: ItemTemplateDefinition = { contract: 1, title: "Exemple de gabarit (fictif)", families: [
  { id: "eau-froide", title: "Eau froide (EF)", lines: [
    { id: "tube-cuivre-14-16", label: "Tube cuivre écroui 14/16", expectedUnit: "ml",
      measurementBasis: "Longueur suivant l’axe, coudes et tés compris",
      qualifiers: { network: "EF", material: "Cuivre", diameter: "DN12" },
      synonyms: ["Cuivre 14/16", "Tube Cu 14"], reference: "K_ExTubCu_12" },
    { id: "tube-cuivre-20-22", label: "Tube cuivre écroui 20/22", expectedUnit: "ml",
      measurementBasis: "Longueur suivant l’axe, coudes et tés compris",
      qualifiers: { network: "EF", material: "Cuivre", diameter: "DN20" },
      synonyms: ["Cuivre 20/22", "Tube Cu 20"], reference: "K_ExTubCu_20" },
    { id: "vanne-arret-sphere-20", label: "Vanne d’arrêt à sphère", expectedUnit: "u", measurementBasis: null,
      qualifiers: { diameter: "DN20" }, synonyms: [], reference: "Ex.van.20" },
    { id: "calorifuge-13", label: "Calorifuge mousse élastomère 13 mm", expectedUnit: "ml", measurementBasis: null,
      qualifiers: {}, synonyms: [] },
  ] },
  { id: "evacuations", title: "Évacuations (EU/EV)", lines: [
    { id: "tube-pvc-100", label: "Tube PVC Ø100", expectedUnit: "ml", measurementBasis: null,
      qualifiers: { convention: "Chute verticale" }, synonyms: [], reference: "K_ExPVC_100" },
    { id: "tube-pvc-40", label: "Tube PVC Ø40", expectedUnit: "ml", measurementBasis: null,
      qualifiers: { scope: "Logements" }, synonyms: [] },
    { id: "siphon-de-sol", label: "Siphon de sol", expectedUnit: "u", measurementBasis: null, qualifiers: {}, synonyms: [] },
  ] },
  { id: "appareils-sanitaires", title: "Appareils sanitaires", lines: [
    { id: "lavabo", label: "Lavabo", expectedUnit: "u", measurementBasis: null, qualifiers: {}, synonyms: ["Vasque"] },
    { id: "wc-suspendu", label: "WC suspendu", expectedUnit: "ens", measurementBasis: null, qualifiers: {}, synonyms: [] },
  ] },
] };

type Heading = (typeof ITEM_TEMPLATE_EXPORT_HEADERS)[number];

/** Each column of the « Gabarit » sheet: whether a row needs it, and what it holds. */
const GUIDE: Record<Heading, readonly [required: string, role: string]> = {
  "Famille": ["Non",
    `Le titre de la famille du poste. Écrite une fois en tête d’un bloc, elle vaut pour les lignes en dessous ; les lignes avant toute famille vont dans « ${ITEM_TEMPLATE_DEFAULT_FAMILY_TITLE} ». Sans colonne Famille, une ligne de rubrique (une désignation sans unité) ouvre une famille, et les lignes avec une unité sous elle sont ses postes.`],
  "ID famille": ["Non", "L’identifiant de la famille, créé s’il est vide."],
  "ID poste": ["Non",
    "L’identifiant du poste, créé s’il est vide. Gardez-le pour mettre à jour un gabarit au lieu d’en dupliquer les postes."],
  "Référence": ["Non",
    "Le code du kit dans la bible de chiffrage, sinon la référence de l’article. 64 caractères au plus."],
  "Désignation": ["Oui", "Le libellé du poste."],
  "Unité": ["Non", "L’unité attendue du poste : ml, u, m², ens…"],
  "Base de mesure": ["Non", "Ce que mesure le poste, par exemple « Longueur suivant l’axe »."],
  "Réseau": ["Non", "Le réseau du poste (EF, EC, EU…), affiché en pastille."],
  "Matériau": ["Non", "Le matériau du poste (Cuivre, PVC…), affiché en pastille."],
  "DN": ["Non", "Le diamètre du poste (DN20, Ø100…), affiché en pastille."],
  "Convention": ["Non", "Une convention de métré (Chute verticale…), affichée en pastille."],
  "Périmètre": ["Non", "La partie de l’ouvrage concernée (Logements, Parties communes…), affichée en pastille."],
  "Synonymes": ["Non",
    "Les autres noms du poste, séparés par « ; ». Écrivez \\; pour un point-virgule à l’intérieur d’un synonyme."],
};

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

/** The table of the « Mode d’emploi » sheet: Colonne / Obligatoire ? / Rôle, in the export's column order. */
export function itemTemplateGuideTable(): string[][] {
  return [
    ["Colonne", "Obligatoire ?", "Rôle"],
    ...ITEM_TEMPLATE_EXPORT_HEADERS.map((heading) => [heading, ...GUIDE[heading]]),
  ];
}

/** The « Mode d’emploi » sheet: « Comment faire », the table of the columns, then the rules. */
export function itemTemplateExampleGuideRows(): string[][] {
  return [
    ...itemTemplateSkeletonSteps(),
    [],
    ...itemTemplateGuideTable(),
    [],
    ["Les colonnes de quantité et de prix sont ignorées : un gabarit ne porte ni quantité ni prix."],
    [`Les postes de l’onglet « ${ITEM_TEMPLATE_EXAMPLE_SHEET_NAME} » sont fictifs.`],
  ];
}

/**
 * The file to fill: « Gabarit » first (what the import selects), its headings alone and its columns as wide as the
 * example's lines; then « Exemple » and « Mode d’emploi », never imported.
 */
export function itemTemplateSkeletonWorkbook() {
  const example = itemTemplateSheetRows(ITEM_TEMPLATE_EXAMPLE);
  return itemTemplateSheetsWorkbook([
    { name: ITEM_TEMPLATE_SHEET_NAME, rows: [[...ITEM_TEMPLATE_EXPORT_HEADERS]], widthRows: example },
    { name: ITEM_TEMPLATE_EXAMPLE_SHEET_NAME, rows: example },
    { name: ITEM_TEMPLATE_GUIDE_SHEET_NAME, rows: itemTemplateExampleGuideRows(), widthRows: itemTemplateGuideTable(), maxWidth: 100 },
  ]);
}

export async function downloadItemTemplateSkeleton() {
  downloadBlob(await itemTemplateSkeletonWorkbook(), ITEM_TEMPLATE_SKELETON_FILE_NAME);
}
