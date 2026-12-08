/**
 * The example a member downloads from the import dialog: a fictional template written by the export itself (so that it
 * always matches what the import reads), full lines next to minimal ones, then a « Mode d’emploi » sheet that says what
 * each column holds. Loaded on click only: neither the dialog nor the pages that hold it carry it.
 */
import { downloadBlob } from "@/lib/browser-download";

import type { ItemTemplateDefinition } from "./item-template";
import { ITEM_TEMPLATE_EXPORT_HEADERS, itemTemplateWorkbook } from "./item-template-file";
import { ITEM_TEMPLATE_SHEET_NAME } from "./item-template-file-read";

export const ITEM_TEMPLATE_EXAMPLE_FILE_NAME = "Exemple_import_gabarit_MergeOne.xlsx";
export const ITEM_TEMPLATE_EXAMPLE_GUIDE_SHEET = "Mode d’emploi";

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
  "Famille": ["Oui, sauf sans colonne Famille",
    "Le titre de la famille du poste. Sans colonne Famille, une ligne de rubrique (une désignation sans unité) ouvre une famille, et les lignes avec une unité sous elle sont ses postes."],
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

/** The « Mode d’emploi » sheet: a table Colonne / Obligatoire ? / Rôle in the export's column order, then the rules. */
export function itemTemplateExampleGuideRows(): string[][] {
  return [
    ["Colonne", "Obligatoire ?", "Rôle"],
    ...ITEM_TEMPLATE_EXPORT_HEADERS.map((heading) => [heading, ...GUIDE[heading]]),
    [],
    [`MergeOne lit la feuille « ${ITEM_TEMPLATE_SHEET_NAME} » : remplacez-y les postes de l’exemple par les vôtres. Cette feuille n’est pas importée.`],
    ["Les colonnes de quantité et de prix sont ignorées : un gabarit ne porte ni quantité ni prix."],
    ["Les postes de l’exemple sont fictifs."],
  ];
}

/** The example workbook: « Gabarit » first (what the import selects), then « Mode d’emploi ». */
export function itemTemplateExampleWorkbook() {
  return itemTemplateWorkbook(ITEM_TEMPLATE_EXAMPLE, [{ name: ITEM_TEMPLATE_EXAMPLE_GUIDE_SHEET, rows: itemTemplateExampleGuideRows(), maxWidth: 100 }]);
}

export async function downloadItemTemplateExample() {
  downloadBlob(await itemTemplateExampleWorkbook(), ITEM_TEMPLATE_EXAMPLE_FILE_NAME);
}
