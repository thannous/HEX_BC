import { Workbook, type DataValidation, type Worksheet } from "exceljs";

import {
  centsToWorkbookEuros,
  isoToWorkbookDate,
  KIT_LINE_TYPES,
  MERGEONE_COLUMNS,
  MERGEONE_DATA_SHEETS,
  MERGEONE_LIST_KEYS,
  MERGEONE_LISTS,
  MERGEONE_SHEETS,
  MERGEONE_WORKBOOK_TITLE,
  MERGEONE_WORKBOOK_VERSION,
  neutralizeFormulaText,
  NO,
  YES,
  type MergeOneColumn,
  type MergeOneDataSheetKey,
  type MergeOneListKey,
} from "@/lib/catalogue/mergeone-workbook-format";

/**
 * Writes a MergeOne workbook (mergeone-workbook-format.ts): an export of a page, or the empty template (no rows).
 * Every sheet is always present, « Listes » always filled; a money is written in euros from integer cents, a date
 * as a date cell (UTC midnight), a text behind an apostrophe when Excel could read it as a formula.
 */

/** A cell as the writer receives it: `cents` columns hold integer cents, `date` columns `YYYY-MM-DD`. */
export type MergeOneExportValue = string | number | boolean | null;
export type MergeOneExportRow = Record<string, MergeOneExportValue>;

export type MergeOneWorkbookContent = {
  lists: Record<MergeOneListKey, readonly string[]>;
  rows: Partial<Record<MergeOneDataSheetKey, readonly MergeOneExportRow[]>>;
  /** What the export holds, for « Lisez-moi » (« Articles : 12 lignes, filtre en cours »); null for the template. */
  scope: string | null;
  generatedAt: Date;
};

const HEADER_FILL = "FF1F2937";
const HEADER_FONT = "FFFFFFFF";
const READ_ONLY_FILL = "FFE5E7EB";
const READ_ONLY_FONT = "FF6B7280";
const MONEY_FORMAT = "#,##0.00";
const DATE_FORMAT = "dd/mm/yyyy";
/** Validated rows below the header: the import accepts as many. */
const VALIDATED_ROWS = 5000;

export const MERGEONE_WORKBOOK_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export function mergeOneReadmeLines(): Array<[string, string]> {
  return [
    ["Version du modèle", MERGEONE_WORKBOOK_VERSION],
    ["", ""],
    ["À quoi sert ce fichier", "Exporter des articles, des tarifs fournisseurs et des kits, les modifier dans Excel, puis réimporter les modifications dans MergeOne, sans faire correspondre de colonnes."],
    ["Réimporter", "Menu « … » de la page Produits, Prix fournisseurs ou Ouvrages : « Importer produits et tarifs » (ou « Importer depuis Excel »). Un aperçu par feuille liste les lignes créées, modifiées (ancienne → nouvelle valeur), inchangées et en erreur avant tout enregistrement. L’import est enregistré en entier ou pas du tout, et « Annuler cet import » dans l’historique rend les valeurs précédentes."],
    ["Feuilles", "Ne renommez pas les feuilles et ne modifiez pas les en-têtes. Vous pouvez remplir une seule feuille et laisser les autres vides."],
    ["ID MergeOne", "Colonne grisée : identifiant technique de la ligne. Ne pas modifier. Laissez-la vide pour créer une ligne."],
    ["Colonnes grisées", "Lecture seule : « Désignation article », « État du tarif », « Déboursé sec HT ». L’import les ignore."],
    ["Créer une ligne", "ID vide. Pour éviter un doublon, la ligne est d’abord rapprochée d’une ligne existante : article par sa référence ; tarif par fournisseur, référence article et date « Valide du » ; kit par son code ; ligne de kit par code kit et numéro."],
    ["Supprimer", "Une ligne absente du fichier n’est jamais supprimée. « Archiver » = oui archive un article ou un tarif ; « non » le réactive. « Retirer la ligne » = oui retire une ligne de kit."],
    ["Cellule vide", "Une cellule vide efface la valeur facultative correspondante (type, matière, commentaire…). Désignation et unité sont obligatoires."],
    ["Nombres", "Saisie à la française acceptée (1,90). Prix : deux décimales au plus. Lignes de kit : trois décimales au plus pour les quantités et les heures de main-d’œuvre, six pour K FO. Aucun arrondi n’est fait à l’import."],
    ["Pose des articles", "Saisissez des valeurs positives ou nulles, avec au plus 4 décimales pour le temps de pose, 6 pour K FO et 3 pour K MO. Choisissez un rôle actif dans la liste. Conservez la mention « Rôle actuel (hors de votre liste) » pour garder un rôle que vous ne pouvez pas consulter. Une cellule vide efface le champ de pose. Les anciens fichiers 4.0, sans ces quatre colonnes, conservent les valeurs déjà enregistrées."],
    ["Prix de référence", "Le prix de référence d’un article existant n’est jamais remplacé par l’import : il se valide sur la fiche article (offres comparables ou saisie justifiée). Un prix différent est signalé dans l’aperçu, sans être appliqué. Pour un nouvel article, la valeur saisie est reprise à sa création."],
    ["Tarifs", "« Valide jusqu’au » doit être compris entre « Valide du » et six mois après. Vide : six mois après « Valide du ». La référence fournisseur d’un tarif existant se modifie sur la fiche article."],
    ["Kits", "« Lignes de kit » : une ligne par composant ; le numéro (N°) l’identifie dans son kit. Une ligne liée à un article (« Référence article ») suit le prix de référence de l’article : sa désignation et son coût sont ceux de l’article (laissez « Coût unitaire HT » vide). Une ligne libre porte sa désignation et son coût. « Heures MO » : heures de la ligne pour sa quantité, comme dans l’éditeur d’ouvrage. « Rôle MO » : un de vos rôles ; laissé vide, une ligne garde le rôle d’un autre membre, que vous ne voyez pas. Les sous-ouvrages d’un kit sont conservés tels quels et leur numéro ne se réutilise pas. L’archivage des kits n’existe pas encore dans MergeOne : « Archiver » = oui est refusé."],
    ["Listes", "La feuille « Listes » alimente les menus des unités, familles, fournisseurs, de vos rôles de main-d’œuvre, des types de ligne et du choix oui/non. Créez d’abord les fournisseurs, familles et rôles manquants dans MergeOne."],
    ["Formules", "Un texte commençant par =, +, - ou @ est écrit derrière une apostrophe pour qu’Excel ne le calcule pas ; l’import retire cette apostrophe."],
  ];
}

function styleHeader(sheet: Worksheet, columns: readonly MergeOneColumn[]) {
  const header = sheet.getRow(1);
  columns.forEach((definition, index) => {
    const cell = header.getCell(index + 1);
    cell.value = definition.header;
    cell.font = { bold: true, color: { argb: definition.readOnly ? READ_ONLY_FONT : HEADER_FONT } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: definition.readOnly ? READ_ONLY_FILL : HEADER_FILL } };
    if (definition.readOnly) {
      cell.note = definition.kind === "id"
        ? "Identifiant technique MergeOne : ne pas modifier. Vide pour une nouvelle ligne."
        : "Lecture seule : ignoré à l’import.";
    }
  });
}

function listRange(key: MergeOneListKey, length: number) {
  const columnLetter = String.fromCharCode("A".charCodeAt(0) + MERGEONE_LIST_KEYS.indexOf(key));
  return `'${MERGEONE_SHEETS.lists}'!$${columnLetter}$2:$${columnLetter}$${length + 1}`;
}

function columnLetter(index: number): string {
  let letters = "";
  let remaining = index + 1;
  while (remaining > 0) {
    const modulo = (remaining - 1) % 26;
    letters = String.fromCharCode(65 + modulo) + letters;
    remaining = Math.floor((remaining - modulo) / 26);
  }
  return letters;
}

function cellValue(definition: MergeOneColumn, value: MergeOneExportValue): string | number | Date | null {
  if (value === null || value === undefined || value === "") return null;
  switch (definition.kind) {
    case "money":
      return typeof value === "number" ? centsToWorkbookEuros(value) : null;
    case "date":
      return typeof value === "string" ? isoToWorkbookDate(value) : null;
    case "number":
    case "integer":
      return typeof value === "number" ? value : null;
    case "yesno":
      return value === true ? YES : value === false ? NO : neutralizeFormulaText(String(value));
    default:
      return neutralizeFormulaText(String(value));
  }
}

function writeDataSheet(
  workbook: Workbook,
  key: MergeOneDataSheetKey,
  rows: readonly MergeOneExportRow[],
  lists: MergeOneWorkbookContent["lists"],
) {
  const columns = MERGEONE_COLUMNS[key] as readonly MergeOneColumn[];
  const sheet = workbook.addWorksheet(MERGEONE_SHEETS[key], { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = columns.map((definition) => ({
    key: definition.key,
    width: definition.width,
    style: {
      ...(definition.kind === "money" ? { numFmt: MONEY_FORMAT } : {}),
      ...(definition.kind === "date" ? { numFmt: DATE_FORMAT } : {}),
      ...(definition.readOnly
        ? { fill: { type: "pattern", pattern: "solid", fgColor: { argb: READ_ONLY_FILL } }, font: { color: { argb: READ_ONLY_FONT } } }
        : {}),
    },
  }));
  styleHeader(sheet, columns);

  rows.forEach((row) => {
    sheet.addRow(columns.map((definition) => cellValue(definition, row[definition.key] ?? null)));
  });

  const lastRow = Math.max(VALIDATED_ROWS, rows.length) + 1;
  columns.forEach((definition, index) => {
    if (!definition.list) return;
    const values = lists[definition.list];
    if (values.length === 0) return;
    const letter = columnLetter(index);
    // A range validation (one <dataValidation sqref="D2:D5001">), which ExcelJS writes but does not type.
    (sheet as unknown as { dataValidations: { add(address: string, validation: DataValidation): void } })
      .dataValidations.add(`${letter}2:${letter}${lastRow}`, {
      type: "list",
      allowBlank: true,
      formulae: [listRange(definition.list, values.length)],
      showErrorMessage: true,
      errorStyle: definition.strictList ? "stop" : "warning",
      errorTitle: definition.header,
      error: definition.strictList
        ? `Choisissez une valeur de la feuille « ${MERGEONE_SHEETS.lists} ».`
        : `Cette valeur n’est pas dans la feuille « ${MERGEONE_SHEETS.lists} ».`,
    });
  });
}

function writeLists(workbook: Workbook, lists: MergeOneWorkbookContent["lists"]) {
  const sheet = workbook.addWorksheet(MERGEONE_SHEETS.lists, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = MERGEONE_LIST_KEYS.map((key) => ({ key, width: 26 }));
  const header = sheet.getRow(1);
  MERGEONE_LIST_KEYS.forEach((key, index) => {
    const cell = header.getCell(index + 1);
    cell.value = MERGEONE_LISTS[key];
    cell.font = { bold: true, color: { argb: HEADER_FONT } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEADER_FILL } };
  });
  MERGEONE_LIST_KEYS.forEach((key, columnIndex) => {
    lists[key].forEach((value, rowIndex) => {
      sheet.getRow(rowIndex + 2).getCell(columnIndex + 1).value = neutralizeFormulaText(value);
    });
  });
}

function writeReadme(workbook: Workbook, content: MergeOneWorkbookContent) {
  const sheet = workbook.addWorksheet(MERGEONE_SHEETS.readme);
  sheet.columns = [{ width: 24 }, { width: 110 }];
  sheet.getCell("A1").value = MERGEONE_WORKBOOK_TITLE;
  sheet.getCell("A1").font = { bold: true, size: 14 };
  mergeOneReadmeLines().forEach(([label, text], index) => {
    const row = sheet.getRow(index + 2);
    row.getCell(1).value = label || null;
    row.getCell(1).font = { bold: true };
    row.getCell(2).value = text || null;
    row.getCell(2).alignment = { wrapText: true, vertical: "top" };
  });
  const after = mergeOneReadmeLines().length + 3;
  sheet.getRow(after).getCell(1).value = "Contenu";
  sheet.getRow(after).getCell(1).font = { bold: true };
  sheet.getRow(after).getCell(2).value = content.scope ? neutralizeFormulaText(content.scope) : "Modèle vide";
  sheet.getRow(after + 1).getCell(1).value = "Généré le";
  sheet.getRow(after + 1).getCell(1).font = { bold: true };
  sheet.getRow(after + 1).getCell(2).value = content.generatedAt.toISOString().slice(0, 10);
}

/** The workbook as bytes (.xlsx). */
export async function writeMergeOneWorkbook(content: MergeOneWorkbookContent): Promise<Buffer> {
  const workbook = new Workbook();
  // No author nor last editor (ExcelJS would write « ExcelJS »), as the other exports.
  workbook.creator = "";
  workbook.lastModifiedBy = "";
  writeReadme(workbook, content);
  for (const key of MERGEONE_DATA_SHEETS) writeDataSheet(workbook, key, content.rows[key] ?? [], content.lists);
  writeLists(workbook, content.lists);
  const bytes = await workbook.xlsx.writeBuffer();
  return Buffer.from(bytes as ArrayBuffer);
}

/** The constant lists of « Listes »; the others come from the company. */
export const MERGEONE_FIXED_LISTS = {
  lineTypes: Object.values(KIT_LINE_TYPES),
  yesNo: [YES, NO],
} as const;

/** « articles-2026-12-09.xlsx »: the file name of an export or of the template. */
export function mergeOneWorkbookFileName(scope: "articles" | "tarifs" | "kits" | "modele", generatedAt: Date) {
  const day = generatedAt.toISOString().slice(0, 10);
  return scope === "modele" ? `mergeone-modele-vide-${day}.xlsx` : `mergeone-${scope}-${day}.xlsx`;
}
