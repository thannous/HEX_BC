import { parseAmountCents } from "@/lib/numeric-input/parsers";
import { foldText, foldWords } from "@/lib/text/fold";
import { unitFromDesignationEnd } from "@/lib/units/stated-unit";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";

/**
 * Reads a sheet of articles into catalogue drafts (TI-690, lot 1): the office's costing workbook (« bible de
 * chiffrage », sheet « All_data ») the import was written for, or any list of articles with a reference and a
 * designation. Pure: the browser reads the file and hands its rows here, the server reads them again before
 * writing. Nothing is validated here: every article becomes a draft that the office checks and validates one by
 * one in the catalogue.
 *
 * What the sheet does not say is never invented: an empty price is 0 (to be filled), an empty mark has no
 * reliability. The costing workbook's own rules (its row types, its family codes, « divers » for an article it
 * does not classify, an earlier import's reference prefix) apply to a sheet of its layout only
 * (`CostingWorkbookLayout`). The article's laying values (« h MO » per unit, « Type MO », « K FO », « K MO ») are
 * the article's own, as a kit line of the workbook takes them from it: they are read, and an empty one stays
 * unfilled (null).
 */

/** The costing workbook's sheet: read whenever a workbook has it. */
export const COSTING_WORKBOOK_SHEET = "All_data";

/**
 * How a sheet is read. « costing »: the costing workbook's layout, recognised by its « Type_ligne » column, where
 * each row says whether it is an article (« Art ») or a section title (« Rub »). « list »: any other sheet, where
 * every row with a reference or a designation is an article. This one signature decides the row typing, the
 * inference of a supply kind from the workbook's family codes and wording, and whether an earlier import's
 * « DB_<sheet>__ » prefix is set aside when references are compared (`workbookReferenceKey`).
 */
export type CostingWorkbookLayout = "costing" | "list";

/** Codes of the supply types every company has (seeded with their K FO base: 1,13 tube, 1,02 the others). */
export const COSTING_WORKBOOK_SUPPLY_KINDS = [
  "tube",
  "raccord",
  "vanne",
  "robinetterie",
  "support",
  "calorifuge",
  "divers",
] as const;
export type CostingWorkbookSupplyKind = (typeof COSTING_WORKBOOK_SUPPLY_KINDS)[number];

export type CostingWorkbookSupplierReference = {
  supplier_name: string;
  supplier_sku: string;
  product_url: string | null;
};

export type CostingWorkbookPriceSourceKind = "quote" | "document" | "order" | "regression";

export type CostingWorkbookSupplierOccurrence = {
  row: number;
  slot: number;
  /** Zero-based position of the reference column as it appears in Excel. */
  column: number;
  article_column?: number;
  supplier_name_column?: number;
  url_column?: number;
  article_reference: string;
  article_wording: string;
  article_material: string;
  article_dimension: string;
  supplier_name: string;
  supplier_sku: string;
  /** The article's page at the supplier (« F1_URL »), when the cell holds a web address. */
  product_url: string | null;
  article_reference_valid: boolean;
  supplier_name_valid: boolean;
  supplier_sku_valid: boolean;
  price_source_kind: CostingWorkbookPriceSourceKind | null;
};

export type CostingWorkbookArticle = {
  /** Row of the sheet, counted from 1 as the spreadsheet shows it. */
  row: number;
  reference: string;
  designation: string;
  product_type: string | null;
  material: string | null;
  grade: string | null;
  dimensions: string | null;
  standard: string | null;
  unit: string;
  unit_price_cents: number;
  reliability_score: number | null;
  /**
   * Code of the supply type proposed for the draft; the office confirms it when validating. Null on a list: its
   * articles have the family the office matches their family text to, or none.
   */
  supply_type_code: CostingWorkbookSupplyKind | null;
  /** The sheet's own family: the workbook's code (« I4L », « ROB »…) or a list's free text (« Plomberie »). */
  family_code: string | null;
  supplier_references: CostingWorkbookSupplierReference[];
  /** The sheet gives no unit for this article: « u » is a default the office checks. */
  unit_defaulted: boolean;
  /**
   * The sheet gives no unit for this article but its designation ends with one (« Tube cuivre 14/16 (ml) »,
   * unitFromDesignationEnd): that unit is read, for the office to check. Never set with `unit_defaulted`.
   */
  unit_from_designation: boolean;
  /** Neither its family, its wording nor its material classify the article: « divers » is a default. */
  supply_type_defaulted: boolean;
  /** « h MO »: laying hours per unit of the article, four decimals (engine 3's precision). Null: not filled in. */
  labor_hours_per_unit: number | null;
  /** « Type MO »: the workbook's labour type (« MON », « PLB »…); the server matches it to a labour role. */
  labor_type: string | null;
  /** « K FO », six decimals as an ouvrage line's; « K MO », three. Null: not filled in. */
  k_fo: number | null;
  k_mo: number | null;
};

/**
 * Whether the article's unit is not the row's own (a default « u », or read in the designation): such a unit is for
 * the office to check and never stands against the unit of an article the catalogue holds.
 */
export function costingWorkbookUnitDeduced(article: Pick<CostingWorkbookArticle, "unit_defaulted" | "unit_from_designation">): boolean {
  return article.unit_defaulted || article.unit_from_designation;
}

export type CostingWorkbookIssue = { row: number; reference: string | null; message: string };

export type CostingWorkbookReadResult = {
  articles: CostingWorkbookArticle[];
  supplierReferenceOccurrences: CostingWorkbookSupplierOccurrence[];
  issues: CostingWorkbookIssue[];
  repeatedRows: ReadonlySet<number>;
  /** Section title rows (« Rub »), not articles. */
  sections: number;
  layout: CostingWorkbookLayout;
};

export class CostingWorkbookFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CostingWorkbookFormatError";
  }
}

type Cell = unknown;

/** An article is its reference and its designation: nothing else is required of a sheet. */
const REQUIRED = ["ID", "Caractéristique"] as const;
const OPTIONAL = [
  "Matériau", "Type_ligne", "Fiabilité (/10)", "Dimension", "Précision", "norme", "Unité", "PR. FO", "Type FO",
  "F1_nom", "F1_ref", "F1_URL", "F2_nom", "F2_ref", "F2_URL", "F3_nom", "F3_ref", "F3_URL",
  "h MO", "Type MO", "K FO", "K MO",
] as const;
type Column = (typeof REQUIRED)[number] | (typeof OPTIONAL)[number];
export type CostingWorkbookColumn = Column;
export const COSTING_WORKBOOK_REQUIRED_COLUMNS: readonly Column[] = REQUIRED;
export const COSTING_WORKBOOK_OPTIONAL_COLUMNS: readonly Column[] = OPTIONAL;

/** What a column holds, in the office's words: the screen says these, never the costing workbook's header alone. */
export const COSTING_WORKBOOK_COLUMN_LABELS: Record<Column, string> = {
  "ID": "Référence",
  "Caractéristique": "Désignation",
  "Matériau": "Matière",
  "Type_ligne": "Type de ligne",
  "Fiabilité (/10)": "Fiabilité",
  "Dimension": "Dimension",
  "Précision": "Précision",
  "norme": "Norme",
  "Unité": "Unité",
  "PR. FO": "Prix",
  "Type FO": "Famille",
  "F1_nom": "Fournisseur", "F1_ref": "Référence fournisseur", "F1_URL": "Lien fournisseur",
  "F2_nom": "Fournisseur 2", "F2_ref": "Référence fournisseur 2", "F2_URL": "Lien fournisseur 2",
  "F3_nom": "Fournisseur 3", "F3_ref": "Référence fournisseur 3", "F3_URL": "Lien fournisseur 3",
  "h MO": "Temps de pose (h par unité)", "Type MO": "Type de main-d’œuvre", "K FO": "K FO", "K MO": "K MO",
};

/**
 * Other headers the office writes for a column, the one list the screen knows them by. `recognised`: the usual
 * headers of a list of articles, read as the column when the file is loaded, without a click. `proposed`: headers
 * that only the columns panel proposes, for the office to accept. They are compared by `costingWorkbookHeaderName`,
 * and a column's own name in that form is always proposed (« PR FO », « Type ligne »).
 *
 * A header that could be two columns is read as neither, and a column two headers could be gets none: « Type » is
 * the costing workbook's row type as much as a family, so a list's « Type » column is left to the office.
 * A price read from another header becomes the article's reference price, as « PR. FO » does.
 */
export const COSTING_WORKBOOK_COLUMN_SYNONYMS: Partial<Record<Column, { recognised?: readonly string[]; proposed?: readonly string[] }>> = {
  "ID": { recognised: ["Référence", "Réf", "Code", "Code article", "Référence article"], proposed: ["Identifiant"] },
  "Caractéristique": { recognised: ["Désignation", "Libellé", "Description", "Intitulé"], proposed: ["Caractéristiques"] },
  "Matériau": { proposed: ["Matériaux", "Matière", "Matières"] },
  "Type_ligne": { proposed: ["Type de ligne", "Type"] },
  "Fiabilité (/10)": { proposed: ["Fiabilité", "Fiabilité sur 10", "Note"] },
  "Dimension": { proposed: ["Dimensions", "DN", "Diamètre"] },
  "Précision": { proposed: ["Précisions"] },
  "norme": { proposed: ["Normes"] },
  "Unité": { recognised: ["U", "Unité de vente"], proposed: ["Unités"] },
  "PR. FO": {
    recognised: ["Prix", "Prix HT", "PU", "PU HT", "Prix unitaire", "Prix unitaire HT", "PU achat", "Prix d’achat"],
    proposed: ["Prix FO", "Prix de revient FO", "Prix de revient", "Prix revient"],
  },
  "Type FO": { recognised: ["Famille", "Catégorie", "Type"], proposed: ["Famille FO"] },
  "F1_nom": { recognised: ["Fournisseur"] },
  "F1_ref": { recognised: ["Réf. fournisseur", "Référence fournisseur", "Code fournisseur"] },
};

/** A header as headers are compared to a column's names: accents, case, dots, spaces and any other sign aside. */
export function costingWorkbookHeaderName(value: unknown): string {
  return foldText(text(value)).replace(/[^a-z0-9]+/g, "");
}

const supplierSlotNames = (slot: number, field: "nom" | "ref" | "URL") => ({
  nom: [`Fournisseur ${slot}`, `Nom fournisseur ${slot}`, `Fournisseur ${slot} nom`],
  ref: [`Réf fournisseur ${slot}`, `Référence fournisseur ${slot}`, `Fournisseur ${slot} réf`, `Fournisseur ${slot} référence`],
  URL: [`URL fournisseur ${slot}`, `Lien fournisseur ${slot}`, `Fournisseur ${slot} URL`, `Fournisseur ${slot} lien`],
}[field]);

type ColumnNames = { own: string; recognised: ReadonlySet<string>; proposed: ReadonlySet<string> };
let columnNames: ReadonlyMap<Column, ColumnNames> | null = null;

/** The names of every column in their compared form: its own, those read at load, those only proposed. */
export function costingWorkbookColumnNames(): ReadonlyMap<Column, ColumnNames> {
  columnNames ??= new Map([...REQUIRED, ...OPTIONAL].map((column) => {
    const synonyms = COSTING_WORKBOOK_COLUMN_SYNONYMS[column] ?? {};
    const supplier = /^F([123])_(nom|ref|URL)$/.exec(column);
    const numbered = supplier ? supplierSlotNames(Number(supplier[1]), supplier[2] as "nom" | "ref" | "URL") : [];
    return [column, {
      own: costingWorkbookHeaderName(column),
      recognised: new Set((synonyms.recognised ?? []).map(costingWorkbookHeaderName)),
      proposed: new Set([...(synonyms.proposed ?? []), ...numbered].map(costingWorkbookHeaderName)),
    }];
  }));
  return columnNames;
}

/**
 * What the sheet's header row gives the reader, without refusing anything: the screen shows it so that a renamed
 * column (« PR FO » for « PR. FO », every price then read as 0 €) is seen before the import, and can be pointed
 * to its header. `headerRow` is the row the spreadsheet shows, counted from 1; null on a sheet without a row.
 */
export type CostingWorkbookColumnInspection = {
  headerRow: number | null;
  layout: CostingWorkbookLayout;
  found: Array<{ column: Column; index: number }>;
  missingRequired: Column[];
  missingOptional: Column[];
  /** Header cells of that row that name no column the reader knows, in sheet order. */
  unrecognised: Array<{ index: number; text: string }>;
  /**
   * On a list, the columns the row names by their own header and by a usual header of theirs at once (« ID » and
   * « Réf »): neither is read until the office points one (`costingWorkbookPointingEdits`).
   */
  contested: CostingWorkbookCompetingHeaders[];
};

/** Headers of one row that could each be the same column, in sheet order. */
export type CostingWorkbookCompetingHeaders = { column: Column; headers: Array<{ index: number; text: string }> };

export const HEADER_SEARCH_ROWS = 10;

/** Materials that name a trade, not a material: never repeated in a designation. */
const GENERIC_MATERIALS = new Set(["divers", "robinetterie", "supportage", "consommables", "calorifuge", "collier"]);
/** Workbook families that are materials: the piece itself says whether it is a tube or a fitting. */
const MATERIAL_FAMILIES = new Set(["I4L", "I6L", "T10", "AN", "MC", "PVCP", "SMU", "PVCE", "FPH", "PER"]);
/** First words of a tube: a tube whatever its family, but insulation, support, valves and consumables. */
const TUBE_WORDS = new Set(["tube", "tubes", "tuyau", "tuyaux"]);
/** Materials that name the trade of an article the workbook does not classify. */
const INSULATION_MATERIALS = ["calorifuge", "isolant", "kooltherm", "armaflex", "rockwool"];
const SUPPORT_MATERIALS = ["supportage", "collier"];
/** products.unit_price_cents is a PostgreSQL integer: a larger price would fail its whole chunk of drafts. */
const MAX_PRICE_CENTS = 2_147_483_647;
/** products.reference, compared case-insensitively: a cut reference could collide with another one. */
const MAX_REFERENCE_LENGTH = 255;
/**
 * Error values a spreadsheet shows in place of a result (Excel in English and in French, LibreOffice), compared
 * without accents nor case. The browser sends an error cell as this displayed text.
 */
const ERROR_TOKENS = new Set([
  "#NULL!", "#NUL!", "#DIV/0!", "#VALUE!", "#VALEUR!", "#REF!", "#NAME?", "#NOM?", "#NUM!", "#NOMBRE!", "#N/A", "#N/D",
  "#GETTING_DATA", "#ATTENTE_DONNEES", "#SPILL!", "#PROPAGATION!", "#CALC!", "#FIELD!", "#CHAMP!", "#BLOCKED!",
  "#BLOQUE!", "#CONNECT!", "#CONNEXION!", "#BUSY!", "#OCCUPE!", "#UNKNOWN!", "#INCONNU!", "#EXTERNAL!", "#ERROR!",
  "#ERREUR", "#ERREUR!",
]);
/** Text columns where an error is read as empty, and reported. */
const SECONDARY_TEXT_COLUMNS = ["Matériau", "Dimension", "Précision", "norme", "Unité", "Type FO", "Type MO"] as const;
/**
 * The article's laying numbers, with the decimals the database keeps for them (products, 20261209233000) and what
 * the row says when one is unreadable.
 */
const LAYING_NUMBERS = [
  // numeric(12,4), (15,6), (12,3): a larger value would fail its whole chunk of drafts.
  { column: "h MO", field: "labor_hours_per_unit", decimals: 4, below: 1e8, without: "temps de pose" },
  { column: "K FO", field: "k_fo", decimals: 6, below: 1e9, without: "K FO" },
  { column: "K MO", field: "k_mo", decimals: 3, below: 1e9, without: "K MO" },
] as const;

const headerKey = (value: Cell) => foldText(text(value)).replace(/\s+/g, " ").trim();

function text(value: Cell): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function isErrorToken(value: string): boolean {
  const folded = foldText(value.trim()).toUpperCase();
  return ERROR_TOKENS.has(folded) || /^ERR:\d{3}$/.test(folded);
}

/** A size column: the workbook's placeholders (« - », « / ») say nothing. */
function sizeText(value: Cell): string {
  const raw = text(value);
  return /^[-–—/\\]+$/.test(raw) ? "" : raw;
}

/**
 * How a reference is compared: case and spaces aside and, for the costing workbook, without the « DB_<sheet>__ »
 * prefix of an earlier import. On a list a reference that starts with « DB_ » is that reference, not its twin.
 */
export function workbookReferenceKey(reference: string, layout: CostingWorkbookLayout = "costing"): string {
  const trimmed = reference.trim();
  return (layout === "costing" ? trimmed.replace(/^db_.*?__/i, "") : trimmed).toLocaleLowerCase("fr-FR");
}

export function workbookSupplierNameKey(name: string): string {
  return foldText(name).trim().replace(/\s+/g, " ");
}

/** Whole words that name where a price comes from: followed by a space or by nothing, they are never a product code. */
const PRICE_SOURCE_WORDS: Record<string, CostingWorkbookPriceSourceKind> = {
  devis: "quote", offre: "quote", cotation: "quote", commande: "order",
  document: "document", facture: "document", tarif: "document", catalogue: "document", prix: "document",
};
/** Abbreviations that are also the start of product codes (« DOC 42 »): a source only with a number or date marker. */
const PRICE_SOURCE_ABBREVIATIONS: Record<string, CostingWorkbookPriceSourceKind> = {
  doc: "document", fact: "document", bl: "document", cde: "order", cmd: "order", bc: "order",
};

/**
 * A supplier « reference » that names where a price comes from, not a product: « Devis n° 70102 », « Devis 70102 »,
 * « voir devis », « Tarif 2025 », « Cde n° 4412 », « BL du 12/03/2025 ». The word stands alone: « DOC-0042 » and
 * « DEVIS-DN40 » stay product references.
 */
function workbookPriceSource(value: string): CostingWorkbookPriceSourceKind | null {
  const normalized = foldText(value).replace(/\s+/g, " ").trim();
  if (/^(?:estimation par )?regression(?: |$)/.test(normalized)) return "regression";
  const match = /^(?:voir |cf\.? |selon |suivant |sur )?(?:bon de )?([a-z]+)(?: (.*))?$/.exec(normalized);
  if (!match) return null;
  const [, word, rest = ""] = match;
  if (PRICE_SOURCE_WORDS[word]) return PRICE_SOURCE_WORDS[word];
  const marked = /^(?:n ?[°ºo.]|num|numero|du |#)/.test(rest);
  return (marked && PRICE_SOURCE_ABBREVIATIONS[word]) || null;
}

/** Words the office writes where it has no reference: never a supplier's product code. */
const NO_REFERENCE_WORDS = new Set([
  "idem", "nc", "n c", "na", "n a", "neant", "aucun", "aucune", "inconnu", "inconnue", "rien", "a definir", "a voir",
  "a completer", "a preciser", "en attente", "tbd", "x", "xx", "xxx", "sans ref", "sans reference",
]);

/** « ? », « - », « / » and the like say nothing; « idem » or « N/C » say there is no code. */
function supplierCodeShape(value: string): "code" | "placeholder" | "word" {
  if (!/[\p{L}\p{N}]/u.test(value)) return "placeholder";
  return NO_REFERENCE_WORDS.has(foldWords(value)) ? "word" : "code";
}

type WorkbookSupplierValue = Pick<CostingWorkbookSupplierOccurrence, "supplier_sku" | "price_source_kind"> & {
  locations: Array<Pick<CostingWorkbookSupplierOccurrence, "row" | "slot" | "column" | "url_column">>;
};

/**
 * Keeps the workbook comparison available even when the article or supplier is absent from the catalogue.
 * `layout` is the sheet's: it says how two article references are the same one.
 */
export function compareCostingWorkbookSupplierValues(
  occurrences: readonly CostingWorkbookSupplierOccurrence[],
  layout: CostingWorkbookLayout,
  pairOf = (entry: CostingWorkbookSupplierOccurrence) =>
    JSON.stringify([workbookReferenceKey(entry.article_reference, layout), workbookSupplierNameKey(entry.supplier_name)]),
) {
  const pairs = new Map<string, {
    articleReference: string;
    supplierName: string;
    values: Map<string, WorkbookSupplierValue>;
  }>();
  for (const entry of occurrences) {
    if (!entry.article_reference_valid || !entry.supplier_name_valid || !entry.supplier_sku_valid) continue;
    const key = pairOf(entry);
    let pair = pairs.get(key);
    if (!pair) {
      pair = { articleReference: entry.article_reference, supplierName: entry.supplier_name, values: new Map() };
      pairs.set(key, pair);
    }
    let value = pair.values.get(entry.supplier_sku);
    if (!value) {
      value = { supplier_sku: entry.supplier_sku, price_source_kind: entry.price_source_kind, locations: [] };
      pair.values.set(entry.supplier_sku, value);
    }
    const { row, slot, column, url_column } = entry;
    value.locations.push({ row, slot, column, ...(url_column === undefined ? {} : { url_column }) });
  }
  return [...pairs.entries()]
    .filter(([, pair]) => pair.values.size > 1)
    .map(([key, pair]) => ({ ...pair, key, values: [...pair.values.values()] }));
}

type HeaderScan = {
  index: number; columns: Map<Column, number>; missing: Column[]; labels: number; contested: CostingWorkbookCompetingHeaders[];
  /** The row names the costing workbook's own headers (`namesCostingWorkbookHeaders`). */
  shaped: boolean;
};

/**
 * Headers of the costing workbook that the screen never writes at load, nor a list as it is: on the rows as they are
 * sent, three of them or more say the costing workbook, whatever the screen renamed (« PR. FO », « Type FO »,
 * « F1_nom » and « F1_ref » may be a list's usual headers read as their columns).
 */
const COSTING_SENT_HEADERS: readonly Column[] = ["Fiabilité (/10)", "F1_URL", "F2_nom", "F2_ref", "F2_URL", "F3_nom", "F3_ref", "F3_URL"];

function namesCostingWorkbookHeaders(cells: readonly Cell[]): boolean {
  const own = new Set(COSTING_SENT_HEADERS.map(headerKey));
  return new Set(cells.map(headerKey).filter((key) => own.has(key))).size >= 3;
}

/** The columns a row names, by their exact name: accents, case and repeated spaces aside. */
function namedColumns(cells: readonly Cell[]): { columns: Map<Column, number>; labels: number } {
  const keys = cells.map(headerKey);
  const columns = new Map<Column, number>();
  for (const column of [...REQUIRED, ...OPTIONAL]) {
    const position = keys.indexOf(headerKey(column));
    if (position >= 0) columns.set(column, position);
  }
  return { columns, labels: keys.filter(Boolean).length };
}

/**
 * The columns a row of headers gives the reader. On a list (no « Type_ligne », and not `costing`), a column the row
 * names by its own header while another header of the row is a usual name of it (`recognised`) is contested: both
 * headers could be it, so neither is read and the column is missing until the office points one. The costing
 * workbook names its own columns: a usual header beside them is one more column it does not read.
 */
function headerColumns(cells: readonly Cell[], costing: boolean) {
  const { columns, labels } = namedColumns(cells);
  const contested: CostingWorkbookCompetingHeaders[] = [];
  const shaped = namesCostingWorkbookHeaders(cells);
  if (!costing && !shaped && !columns.has("Type_ligne")) {
    const names = costingWorkbookColumnNames();
    const named = new Set(columns.values());
    for (const [column, position] of [...columns]) {
      const usual = names.get(column)?.recognised;
      const rivals = cells.flatMap((value, index) => {
        const label = text(value);
        return index !== position && !named.has(index) && usual?.has(costingWorkbookHeaderName(label)) ? [{ index, text: label }] : [];
      });
      if (rivals.length === 0) continue;
      contested.push({ column, headers: [{ index: position, text: text(cells[position]) }, ...rivals].sort((left, right) => left.index - right.index) });
      columns.delete(column);
    }
  }
  return { columns, labels, contested, shaped };
}

/** Whether a row of headers reads better than the best one so far: fewer required columns missing, then more
 * columns named, then more labels (a title row above the headers holds one cell). */
function betterHeader(row: { missing: number; named: number; labels: number }, best: { missing: number; named: number; labels: number } | null) {
  if (!best || row.missing !== best.missing) return !best || row.missing < best.missing;
  return row.named !== best.named ? row.named > best.named : row.labels > best.labels;
}

/** The first row that names every required column, else the row that reads best (`betterHeader`). */
function scanHeader(rows: readonly Cell[][], costing = false): HeaderScan | null {
  let best: HeaderScan | null = null;
  for (let index = 0; index < Math.min(rows.length, HEADER_SEARCH_ROWS); index += 1) {
    const { columns, labels, contested, shaped } = headerColumns(rows[index] ?? [], costing);
    const missing = REQUIRED.filter((column) => !columns.has(column));
    if (missing.length === 0) return { index, columns, missing, labels, contested, shaped };
    if (betterHeader(
      { missing: missing.length, named: columns.size + contested.length, labels },
      best && { missing: best.missing.length, named: best.columns.size + best.contested.length, labels: best.labels },
    )) {
      best = { index, columns, missing, labels, contested, shaped };
    }
  }
  return best;
}

/**
 * The costing workbook's own headers that an ordinary list never writes as they are. « Caractéristique »,
 * « Matériau », « Précision » and « norme » are words a list may use for its own columns: they do not count.
 */
const COSTING_ONLY_HEADERS: readonly Column[] = [
  "PR. FO", "Type FO", "Fiabilité (/10)", "Type_ligne",
  "F1_nom", "F1_ref", "F1_URL", "F2_nom", "F2_ref", "F2_URL", "F3_nom", "F3_ref", "F3_URL",
];

/**
 * Whether a sheet, as the file holds it, has the shape of the costing workbook: it is its sheet (« All_data »), or
 * one of its first rows names two of the headers only the workbook writes or more (`COSTING_ONLY_HEADERS`). Such a sheet
 * is read in the workbook's layout only: while it does not name « Type_ligne », the screen asks the office to point
 * that column (`inspectCostingWorkbookColumns` with `costingShape`) instead of reading it as a list. The screen
 * alone knows the sheet's name and its headers before any correction; the server reads the layout from the rows.
 */
export function hasCostingWorkbookShape(rows: readonly Cell[][], sheet?: string): boolean {
  if (sheet !== undefined && sheet.trim().toLocaleLowerCase("fr-FR") === COSTING_WORKBOOK_SHEET.toLocaleLowerCase("fr-FR")) return true;
  const own = new Set(COSTING_ONLY_HEADERS.map(headerKey));
  return rows.slice(0, HEADER_SEARCH_ROWS).some((cells) => new Set(cells.map(headerKey).filter((key) => own.has(key))).size >= 2);
}

/** The sheet's layout, by its one signature: the costing workbook names a « Type_ligne » column. */
const layoutOf = (columns: ReadonlyMap<Column, number>): CostingWorkbookLayout => (columns.has("Type_ligne") ? "costing" : "list");

/**
 * The refusal of a sheet without its reference or its designation, in the office's words. With the sheet's name,
 * the screen's sentence, which sends the office to its columns panel; without, the server's, which names the
 * headers a caller of the API must send.
 */
export function costingWorkbookMissingColumnsMessage(missing: readonly CostingWorkbookColumn[], sheet?: string): string {
  const reference = missing.includes("ID");
  const designation = missing.includes("Caractéristique");
  if (sheet === undefined) {
    const named = [reference ? "de référence (« ID »)" : "", designation ? "de désignation (« Caractéristique »)" : ""].filter(Boolean);
    return `Aucune colonne ${named.join(" ni ")} n’a été reconnue dans les lignes envoyées.`;
  }
  const named = [reference ? "de référence" : "", designation ? "de désignation" : ""].filter(Boolean);
  return `Aucune colonne ${named.join(" ni ")} n’a été reconnue dans l’onglet « ${sheet} ». `
    + `${named.length > 1 ? "Indiquez-les" : "Indiquez-la"} dans « Colonnes du classeur ».`;
}

/**
 * Headers that could each be a column, in the office's words. With the sheet's name, the screen's sentence; without,
 * the server's, which asks a caller of the API to keep one.
 */
export function costingWorkbookCompetingHeadersMessage(column: CostingWorkbookColumn, headers: readonly string[], sheet?: string): string {
  const label = `la colonne « ${COSTING_WORKBOOK_COLUMN_LABELS[column]} »`;
  const listed = headers.map((header) => `« ${header} »`).join(", ");
  return sheet === undefined
    ? `Plusieurs en-têtes peuvent être ${label} (${listed}) : ne gardez qu’un en-tête pour cette colonne.`
    : `Plusieurs en-têtes peuvent être ${label} dans l’onglet « ${sheet} » : ${listed}. Indiquez le bon dans « Colonnes du classeur ».`;
}

/** The refusal of a header row without its required columns: those contested, then those not found. */
function missingColumnsRefusal(header: Pick<HeaderScan, "missing" | "contested"> | null, sheet?: string): string {
  const missing = header?.missing ?? [...REQUIRED];
  const contested = (header?.contested ?? []).filter(({ column }) => missing.includes(column));
  const absent = missing.filter((column) => !contested.some((entry) => entry.column === column));
  return [
    ...contested.map(({ column, headers }) => costingWorkbookCompetingHeadersMessage(column, headers.map(({ text: label }) => label), sheet)),
    ...(absent.length > 0 ? [costingWorkbookMissingColumnsMessage(absent, sheet)] : []),
  ].join(" ");
}

/**
 * What the screen says of an inspection whose required columns are missing: contested ones, those not found, and the
 * costing workbook's « Type_ligne » when the sheet has its shape. Null when nothing required is missing.
 */
export function costingWorkbookColumnsRefusal(inspection: CostingWorkbookColumnInspection, sheet: string): string | null {
  if (inspection.missingRequired.length === 0) return null;
  const shape = inspection.missingRequired.includes("Type_ligne") ? costingWorkbookShapeMessage(sheet) : "";
  const others = inspection.missingRequired.filter((column) => column !== "Type_ligne");
  return [others.length > 0 ? missingColumnsRefusal({ missing: others, contested: inspection.contested }, sheet) : "", shape].filter(Boolean).join(" ");
}

/**
 * A sheet of the costing workbook's shape without its « Type_ligne »: the screen's sentence names the sheet and the
 * panel, the server's the header to send.
 */
export function costingWorkbookShapeMessage(sheet?: string): string {
  return sheet === undefined
    ? "Ces lignes ont la forme du classeur de chiffrage, mais leur colonne « Type_ligne » n’a pas été reconnue : nommez-la « Type_ligne »."
    : `L’onglet « ${sheet} » a la forme du classeur de chiffrage, mais sa colonne « Type_ligne » n’a pas été reconnue. Indiquez-la dans « Colonnes du classeur ».`;
}

function findHeader(rows: readonly Cell[][], costingShape: boolean): { index: number; columns: Map<Column, number> } {
  const header = scanHeader(rows);
  // Read as a list, the costing workbook would import its notes and its earlier import's twins. The rows carry
  // that shape (`shaped`), or the caller says the sheet has it (`costingShape`, from `hasCostingWorkbookShape`).
  if ((header?.shaped || costingShape) && !header?.columns.has("Type_ligne")) {
    throw new CostingWorkbookFormatError([costingWorkbookShapeMessage(), header && header.missing.length > 0 ? missingColumnsRefusal(header) : ""].filter(Boolean).join(" "));
  }
  if (header && header.missing.length === 0) return header;
  throw new CostingWorkbookFormatError(missingColumnsRefusal(header));
}

/**
 * The corrections that make the office's choice the column: the header it points is renamed the column, and the
 * other headers of the row that name it or are a usual name of it are marked « (non lue) », so that none of them is
 * read as that column again, nor contests it.
 */
export function costingWorkbookPointingEdits(
  rows: readonly Cell[][],
  inspection: Pick<CostingWorkbookColumnInspection, "headerRow">,
  column: CostingWorkbookColumn,
  index: number,
): Array<{ row: number; column: number; value: string }> {
  const { headerRow } = inspection;
  if (headerRow === null) return [];
  const known = costingWorkbookColumnNames().get(column);
  const rivals = (rows[headerRow - 1] ?? []).flatMap((value, position) => {
    const label = text(value);
    const name = costingWorkbookHeaderName(label);
    return position !== index && name && (name === known?.own || known?.recognised.has(name)) ? [{ index: position, text: label }] : [];
  });
  return [
    { row: headerRow, column: index, value: column },
    ...rivals.map((header) => ({ row: headerRow, column: header.index, value: `${header.text} (non lue)` })),
  ];
}

/** First words of a price header: « Prix … », « Tarif … », « PU », « PA », « PV », « Px » (« P.A. » is « pa »). */
const PRICE_LEADS = new Set(["prix", "tarif", "pu", "pa", "pv", "px"]);
/** Words that name a price wherever they are. */
const PRICE_WORDS = ["cout", "achat", "revient", "remise", "montant", "ttc", "public"];
/** Words that name a price only beside one of PRICE_LEADS, « montant », « ht » or « ttc » (« Poids net » is no price). */
const PRICE_QUALIFIERS = ["net", "total", "totale", "vente"];

/**
 * Headers that read like another price than the one recognised, word by word: a purchase, sale or net price, a cost,
 * a discount, an amount, a total. Beside them a usual price header is not taken: the wrong one would become the
 * reference price. « Pupitre », « Puissance », « Tarification », « Point de vente » are no price; « Vente » alone is one.
 */
function priceLike(label: string): boolean {
  const words = foldWords(label).split(" ").filter(Boolean);
  // « P.A. », « P.U. » are written letter by letter.
  const lead = words[0] === "p" && words[1]?.length === 1 ? `p${words[1]}` : words[0] ?? "";
  const priced = PRICE_LEADS.has(lead) || words.some((word) => ["montant", "ht", "ttc"].includes(word));
  // « Vente » or « Achat » alone heads the price of a sale or of a purchase.
  const alone = words.length === 1 && (words[0] === "vente" || words[0] === "achat");
  return alone || PRICE_LEADS.has(lead) || words.some((word) => PRICE_WORDS.includes(word))
    || (priced && words.some((word) => PRICE_QUALIFIERS.includes(word)));
}

export type CostingWorkbookRecognisedColumn = { column: Column; index: number; text: string };

/**
 * The usual headers of a list of articles, read as their column when a file is loaded: for each column the sheet
 * does not name, the one header that is a `recognised` synonym of it. Nothing is taken in doubt: a column two
 * headers could be gets none, a header that could be two columns (any of their names, proposed ones included) goes
 * to neither. `headerRow` is the row these headers are on, counted from 1: the first row that gives a reference
 * and a designation this way, else the row that reads best. The caller renames these header cells in the rows it
 * holds: the reader then finds the same header row and reads the columns by their own names.
 *
 * A row that gives neither a reference nor a designation, and one column at most, is not taken for a header row:
 * a unit « U » in a row of data is not the header of the units.
 */
export function recogniseCostingWorkbookColumns(rows: readonly Cell[][]): {
  headerRow: number | null;
  columns: CostingWorkbookRecognisedColumn[];
  /** Columns left to the office because several headers could be them: two usual names, or a price beside another. */
  undecided: CostingWorkbookCompetingHeaders[];
} {
  const names = costingWorkbookColumnNames();
  type Candidate = {
    index: number; columns: CostingWorkbookRecognisedColumn[]; undecided: CostingWorkbookCompetingHeaders[];
    missing: number; named: number; labels: number;
  };
  let best: Candidate | null = null;
  for (let index = 0; index < Math.min(rows.length, HEADER_SEARCH_ROWS); index += 1) {
    const cells = rows[index] ?? [];
    const { columns: named, labels } = namedColumns(cells);
    const taken = new Set(named.values());
    const absent = [...REQUIRED, ...OPTIONAL].filter((column) => !named.has(column));
    // What each free header could be, among the columns the row does not name.
    const claims = cells.flatMap((value, position) => {
      const label = text(value);
      const name = costingWorkbookHeaderName(label);
      if (!name || taken.has(position) || isErrorToken(label)) return [];
      const could = absent.filter((column) => {
        const known = names.get(column);
        return known !== undefined && (known.own === name || known.recognised.has(name) || known.proposed.has(name));
      });
      return could.length > 0 ? [{ position, label, name, could }] : [];
    });
    const undecided: CostingWorkbookCompetingHeaders[] = [];
    const byIndex = (left: { index: number }, right: { index: number }) => left.index - right.index;
    const columns = absent.flatMap((column) => {
      const usual = names.get(column)?.recognised;
      const candidates = claims.filter(({ could }) => could.includes(column));
      const [only] = candidates;
      const sure = candidates.length === 1 && only.could.length === 1 && usual?.has(only.name);
      if (!sure) {
        if (candidates.length > 1 && candidates.some(({ name }) => usual?.has(name))) {
          undecided.push({ column, headers: candidates.map(({ position, label }) => ({ index: position, text: label })) });
        }
        return [];
      }
      if (column === "PR. FO") {
        const rivals = cells.flatMap((value, position) => {
          const label = text(value);
          const claimed = taken.has(position) || claims.some((claim) => claim.position === position);
          return !claimed && label && !isErrorToken(label) && priceLike(label) ? [{ index: position, text: label }] : [];
        });
        if (rivals.length > 0) {
          undecided.push({ column, headers: [{ index: only.position, text: only.label }, ...rivals].sort(byIndex) });
          return [];
        }
      }
      return [{ column, index: only.position, text: only.label }];
    });
    const resolved = new Set<Column>([...named.keys(), ...columns.map(({ column }) => column)]);
    const candidate = {
      index, columns: columns.sort(byIndex), undecided,
      missing: REQUIRED.filter((column) => !resolved.has(column)).length, named: resolved.size, labels,
    };
    if (candidate.missing === 0) {
      best = candidate;
      break;
    }
    if (betterHeader(candidate, best)) best = candidate;
  }
  if (!best) return { headerRow: null, columns: [], undecided: [] };
  const header = best.missing < REQUIRED.length || best.columns.length !== 1;
  return { headerRow: best.index + 1, columns: header ? best.columns : [], undecided: header ? best.undecided : [] };
}

/**
 * `costingShape`: the sheet has the costing workbook's shape (`hasCostingWorkbookShape`). It is then read in that
 * layout only, and « Type_ligne » is required: a missing one is not read as a list.
 */
export function inspectCostingWorkbookColumns(rows: readonly Cell[][], { costingShape = false } = {}): CostingWorkbookColumnInspection {
  const header = scanHeader(rows, costingShape);
  if (!header) {
    return {
      headerRow: null, layout: costingShape ? "costing" : "list", found: [],
      missingRequired: costingShape ? [...REQUIRED, "Type_ligne"] : [...REQUIRED],
      missingOptional: OPTIONAL.filter((column) => !costingShape || column !== "Type_ligne"), unrecognised: [], contested: [],
    };
  }
  const known = new Set(header.columns.values());
  // The sheet's shape as the screen knows it, or the workbook's own headers on the rows themselves (as the server).
  const shaped = costingShape || header.shaped;
  const typeMissing = shaped && !header.columns.has("Type_ligne");
  return {
    headerRow: header.index + 1,
    layout: shaped ? "costing" : layoutOf(header.columns),
    found: [...header.columns.entries()].map(([column, index]) => ({ column, index })).sort((left, right) => left.index - right.index),
    missingRequired: typeMissing ? [...header.missing, "Type_ligne"] : header.missing,
    missingOptional: OPTIONAL.filter((column) => !header.columns.has(column) && !(typeMissing && column === "Type_ligne")),
    contested: header.contested,
    unrecognised: (rows[header.index] ?? []).flatMap((value, index) => {
      const label = text(value);
      return label && !known.has(index) && !isErrorToken(label) ? [{ index, text: label }] : [];
    }),
  };
}

/**
 * The type of article: the wording before its details (« Bouchon mâle – fonte malléable » → « Bouchon mâle »,
 * « Mise en place - élément » → « Mise en place »). Only a spaced dash cuts: « T-Rex » stays whole.
 */
function productTypeOf(wording: string): string {
  const [head] = wording.split(/\s+[-–—]\s+/);
  return head.trim().slice(0, 200);
}

/**
 * A word without the brackets, punctuation and quotation marks around it: « (DN50), » and « «DN25» » are « dn50 »
 * and « dn25 ». A straight quote is taken off a word of the wording only (`quoted`): on a size it may be a mark.
 */
function bareWord(word: string, quoted: boolean): string {
  const bare = word.replace(/^[([{«»“”‘’]+|[)\]},;:.«»“”‘’]+$/g, "");
  const quote = bare[0];
  // A straight quote closes a word as the inch mark (« 1" »), or is one alone after a space (« 2 " »): it is a
  // quotation mark only when it opens a word.
  if (!quoted || (quote !== "\"" && quote !== "'") || bare.length === 1) return bare;
  return bare.endsWith(quote) ? bare.slice(1, -1) : bare.slice(1);
}

/**
 * A word cut where a joint joins two parts (« DN50/PN16 », « PVC-U », « L=6m »). A joint between two digits holds
 * one size together and is kept (« 1/2 », « 2.5 », « 21,3-26,9 »): cut there, « 3/4 pouce » would say « 4 pouce ».
 * A hyphen that opens a number is its sign and is kept too (« -0.5 », « (-20°C) »): a signed size is said only by
 * the same signed size.
 */
function cutAtJoints(word: string, joints: RegExp): string[] {
  return word.replace(joints, (joint, at: number) => {
    const before = word[at - 1] ?? "";
    const digitNext = /\d/.test(word[at + 1] ?? "");
    const sign = joint === "-" && digitNext && (at === 0 || /[([{]/.test(before));
    return sign || (digitNext && /\d/.test(before)) ? joint : " ";
  }).split(" ");
}

/** The words of a text, case and accents aside: « 90° » and « 1/2" » stay whole. */
function wordsOf(value: string, quoted: boolean): string[] {
  return foldText(value).split(/\s+/).map((word) => bareWord(word, quoted)).filter(Boolean);
}

/** The parts of words joined by a slash, a hyphen, an equals sign or a dot: « DN50/PN16 », « PVC-U », « L=6m ». */
function partsOf(words: readonly string[], quoted: boolean): string[] {
  return words.flatMap((word) => cutAtJoints(word, /[/=.-]/g)).map((word) => bareWord(word, quoted)).filter(Boolean);
}

/** What a size is glued to in a wording: « DN50 », « Ø16 », « ép.30 », « 2,5mm », « 1" ». */
const SIZE_PREFIX = "(?:dn|diam|ø|⌀|d|ep)[.=:]?";
const SIZE_UNIT = "(?:mm|\")";

/**
 * Whether the words give this bare number as a size: alone (« DN 50 », « 2.5 mm »), or glued to a size prefix or
 * unit (« DN50 », « Ø16 », « ép.30 », « 2,5mm »), a part joined to it aside (« DN50/PN16 »). Next to anything else
 * the number may be another one (« 90° », « 304L », « T10 », « PN16 », « 28x22x28 », « 1/2" »): not said.
 */
function saysNumber(words: readonly string[], number: string): boolean {
  const wanted = number.replace(",", ".");
  const escaped = wanted.replace(".", "\\.");
  const glued = new RegExp(`^(?:${SIZE_PREFIX}${escaped}${SIZE_UNIT}?|${escaped}${SIZE_UNIT})$`);
  return words.some((word) => {
    const decimal = word.replace(/(\d),(?=\d)/g, "$1.");
    if (decimal === wanted) return true;
    // Both ends of a range stand alone (« 21,3-26,9 »).
    if (/^\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)+$/.test(decimal) && decimal.split("-").includes(wanted)) return true;
    return cutAtJoints(decimal, /[/=-]/g).some((part) => glued.test(part));
  });
}

/**
 * Whether the text already says the part, as whole words: spaces aside (« DN 50 » says « DN50 », « 28x22x28 » says
 * « 28 x 22 x 28 »), never inside another word (« 90° » does not say « 90 », « 304L » « 4 », nor « Mamelon » « M »).
 * A part that holds a letter is also said when joined to another (« DN50/PN16 » says « DN50 », « PVC-U » « PVC »);
 * a bare number only as a size (`saysNumber`), so that « 1/2 » never says « 1 ».
 */
function saysInWords(text: string, part: string) {
  const partWords = wordsOf(part, false);
  if (partWords.length === 1 && /^\d+(?:[.,]\d+)?$/.test(partWords[0])) return saysNumber(wordsOf(text, true), partWords[0]);
  const split = /[a-z]/.test(partWords.join("")) ? partsOf : (words: readonly string[]) => words;
  const wanted = split(partWords, false).join("");
  if (!wanted) return false;
  const words = split(wordsOf(text, true), true);
  for (let start = 0; start < words.length; start += 1) {
    let run = "";
    for (let end = start; end < words.length && run.length < wanted.length; end += 1) {
      run += words[end];
      if (run === wanted) return true;
    }
  }
  return false;
}

/**
 * The numbers of a text as they are written: an optional sign (« - », « + », « ± ») when it is not glued to a letter or
 * a digit before it (« 21,3-26,9 » is two plain numbers, « DN50-PN16 » has no sign), the digits with their decimal
 * marks and fraction bars (« 2,5 » is « 2.5 », « 1/2 », « 11/2 »), a leading decimal mark (« .5 », « -.5 », « ,5 »)
 * unless it is glued to a letter (« ép.30 » is « 30 »). Comma and dot are one mark; nothing else is brought together:
 * « .5 » is neither « 5 » nor « 0.5 », « -10 » is not « 10 », « 2.0 » is neither « 2 » nor « 20 ».
 */
function numbersOf(value: string): string[] {
  return [...value.matchAll(/([-+±−]?)([.,]?)(\d+(?:[.,/]\d+)*)/g)].map((match) => {
    const [, sign, mark, digits] = match;
    const free = !/[\p{L}\p{N}]/u.test(value[match.index - 1] ?? "");
    return (sign && free ? sign : "") + (mark && (sign || free) ? "." : "") + digits.replace(/,/g, ".");
  });
}

/**
 * Whether the text already says the part: as words (`saysInWords`), and never unless every number of the part is in
 * the text as it is written. The second condition can only refuse: whatever the words and their joints do, a size
 * is repeated rather than taken for another number (« .5 mm » after « 5 mm », « -0.5 » after « 0.5 »).
 */
function says(text: string, part: string) {
  if (!saysInWords(text, part)) return false;
  const written = numbersOf(text);
  return numbersOf(part).every((number) => written.includes(number));
}

/**
 * The wording, then « — material » unless it is a trade or already said, then the size unless already said,
 * then « (precision) » unless already said: two reduced tees of the same size differ by their precision alone.
 * « Already said » is read on whole words, so that a short size (« 90 », « 4 ») or precision (« M ») is kept:
 * in doubt a part is repeated, never lost.
 */
function designationOf(wording: string, material: string, dimension: string, precision: string): string {
  let designation = wording;
  if (material && !GENERIC_MATERIALS.has(foldText(material)) && !says(wording, material)) {
    designation += ` — ${material}`;
  }
  if (dimension && !says(designation, dimension)) designation += ` ${dimension}`;
  if (precision && !says(designation, precision)) designation += ` (${precision})`;
  return designation.slice(0, 500);
}

/**
 * The supply type sets the estimate line's automatic K FO once the draft is validated (base 1,13 for tubes, 1,02
 * otherwise, insulation included): the families of insulation, support and valves decide; a tube is a tube in any other family
 * but consumables; a material family tells a fitting from a valve or a collar; an article of no family the reader
 * knows is classified by its material, else « divers ».
 */
function supplyKindOf(family: string, productType: string, material: string): { kind: CostingWorkbookSupplyKind; defaulted: boolean } {
  const decided = (kind: CostingWorkbookSupplyKind) => ({ kind, defaulted: false });
  const head = foldText(productType).split(/[^a-z0-9]+/).find(Boolean) ?? "";
  if (family === "CAL") return decided("calorifuge");
  if (family === "SUP") return decided("support");
  if (family === "ROB") return decided(head === "vanne" ? "vanne" : "robinetterie");
  if (family === "CONS") return decided("divers");
  if (TUBE_WORDS.has(head)) return decided("tube");
  if (MATERIAL_FAMILIES.has(family)) {
    if (head === "collier") return decided("support");
    if (head === "vanne") return decided("vanne");
    return decided("raccord");
  }
  const trade = foldText(material);
  if (INSULATION_MATERIALS.some((word) => trade.includes(word))) return decided("calorifuge");
  if (SUPPORT_MATERIALS.some((word) => trade.includes(word))) return decided("support");
  if (trade.includes("robinetterie")) return decided(head === "vanne" ? "vanne" : "robinetterie");
  return { kind: "divers", defaulted: true };
}

function gradeOf(material: string): string | null {
  if (!foldText(material).includes("inox")) return null;
  const match = /\b(\d{3})\s*(l|ti)?\b/i.exec(material);
  if (!match) return null;
  return `${match[1]}${match[2] ? (match[2].toLowerCase() === "ti" ? "Ti" : "L") : ""}`;
}

/**
 * A number is read natively, rounded half away from zero to the cent from its shortest decimal digits (Excel's
 * ROUND, PostgreSQL's round(numeric)): a formula's 12.345 is 12,35 €, its 3491.8000000000002 is 3 491,80 €. It
 * is how the application reads every spreadsheet amount (parseAmountCents, the DPGF import's unit prices too).
 * Text keeps the entry grammar: « 12,345 » is refused, not guessed.
 */
function priceOf(value: Cell): { cents: number; unreadable: boolean } {
  if (value === null || value === undefined || text(value) === "") return { cents: 0, unreadable: false };
  const cents = parseAmountCents(typeof value === "number" ? value : text(value));
  return cents === null || cents < 0 || cents > MAX_PRICE_CENTS ? { cents: 0, unreadable: true } : { cents, unreadable: false };
}

/**
 * A laying number (`LAYING_NUMBERS`): empty is null (not filled in, never 0 nor 1), a native number or a decimal
 * text (« 1,2 ») is rounded half up to the column's decimals; anything else, negative or too large is unreadable.
 */
function layingNumberOf(value: Cell, decimals: number, below: number): { value: number | null; unreadable: boolean } {
  if (value === null || value === undefined || text(value) === "") return { value: null, unreadable: false };
  const written = text(value).replace(/\s/g, "").replace(",", ".");
  const number = typeof value === "number" ? value : /^\d+(?:\.\d+)?$/.test(written) ? Number(written) : Number.NaN;
  if (!Number.isFinite(number) || number < 0 || number >= below) return { value: null, unreadable: true };
  const scale = 10 ** decimals;
  return { value: Math.round(number * scale) / scale, unreadable: false };
}

function reliabilityOf(value: Cell): { score: number | null; invalid: boolean } {
  if (value === null || value === undefined || text(value) === "") return { score: null, invalid: false };
  const score = typeof value === "number" ? value : Number(text(value).replace(",", "."));
  return Number.isInteger(score) && score >= 0 && score <= 10 ? { score, invalid: false } : { score: null, invalid: true };
}

/** A web address as the catalogue stores a supplier's link: http or https, no space, 2 000 characters at most. */
function webAddress(value: string): string | null {
  return /^https?:\/\/\S+$/i.test(value) && value.length <= 2000 ? value : null;
}

function supplierReferencesOf(cell: (column: Column) => Cell): CostingWorkbookSupplierReference[] {
  const references: CostingWorkbookSupplierReference[] = [];
  const seen = new Set<string>();
  for (const slot of [1, 2, 3] as const) {
    const name = text(cell(`F${slot}_nom`));
    const sku = text(cell(`F${slot}_ref`));
    // A number alone is a placeholder of the workbook (« 1 », « 2 »), not a supplier.
    if (!name || !sku || /^\d+$/.test(name) || supplierCodeShape(sku) !== "code" || workbookPriceSource(sku)) continue;
    const key = `${foldText(name)}|${sku.toLocaleLowerCase("fr-FR")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    references.push({ supplier_name: name.slice(0, 255), supplier_sku: sku.slice(0, 255), product_url: webAddress(text(cell(`F${slot}_URL`))) });
  }
  return references;
}

/** Whether a cell names the column again: its own header, or one of the names the office gives it. */
function namesColumn(value: string, column: Column): boolean {
  const name = costingWorkbookHeaderName(value);
  const known = costingWorkbookColumnNames().get(column);
  return Boolean(name && known && (known.own === name || known.recognised.has(name) || known.proposed.has(name)));
}

/**
 * What the header row gives every row below it: the columns' positions and the sheet's layout. `signature` says them
 * in one string: a row read under one header reads the same under any header of the same signature.
 */
type ReadContext = {
  columns: ReadonlyMap<Column, number>;
  layout: CostingWorkbookLayout;
  signature: string;
};

/**
 * What one row says on its own, before the rows above it are known: whether it is a section title, its supplier
 * references, the issues that set it aside or, for an article, its draft and the issues it brings once it is the first
 * row of its reference (`key`). The rows above decide only whether its reference was already read.
 */
type RowReading = {
  section?: true;
  occurrences: readonly CostingWorkbookSupplierOccurrence[];
  issues: readonly CostingWorkbookIssue[];
  article?: { key: string; reference: string; draft: CostingWorkbookArticle };
};

const NOTHING: RowReading = { occurrences: [], issues: [] };
const SECTION: RowReading = { section: true, occurrences: [], issues: [] };

/** `costingShape`: as `readCostingWorkbookRows` takes it; the screen's readings never pass it. */
function readContext(rows: readonly Cell[][], costingShape = false): { headerIndex: number; context: ReadContext } {
  const { index, columns } = findHeader(rows, costingShape);
  const layout = layoutOf(columns);
  return { headerIndex: index, context: { columns, layout, signature: `${layout}|${[...columns].map(([column, position]) => `${column}:${position}`).join("|")}` } };
}

/** One row of the sheet, `sheetRow` as the spreadsheet counts it, under the header row's `context`. Pure. */
function readRow(values: readonly Cell[], sheetRow: number, { columns, layout }: ReadContext): RowReading {
  const costing = layout === "costing";
  // A list is read by people who never saw the costing workbook: its remarks name the columns in plain words.
  const named = (column: Column) => (costing ? column : COSTING_WORKBOOK_COLUMN_LABELS[column]);
  const cell = (column: Column): Cell => {
    const position = columns.get(column);
    return position === undefined ? null : values[position];
  };
  if (values.every((value) => text(value) === "")) return NOTHING;

  const reference = text(cell("ID"));
  const wording = text(cell("Caractéristique"));
  const ignored = (occurrences: readonly CostingWorkbookSupplierOccurrence[], issue: CostingWorkbookIssue): RowReading => ({ occurrences, issues: [issue] });
  if (costing) {
    const kind = foldText(text(cell("Type_ligne")));
    if (kind === "rub") return SECTION;
    if (kind !== "art") {
      return ignored([], { row: sheetRow, reference: reference || null, message: `Ligne de type « ${text(cell("Type_ligne")) || "vide"} » : ignorée.` });
    }
  } else {
    // No row type on a list: a row with a reference or a designation is an article, any other says nothing of
    // one (a sum under a column, a note). A header row repeated lower down (a page break) is not an article.
    if (!reference && !wording) return NOTHING;
    if (namesColumn(reference, "ID") && namesColumn(wording, "Caractéristique")) {
      return ignored([], { row: sheetRow, reference: null, message: "Ligne d’en-têtes répétée : ignorée." });
    }
  }
  const materialWording = text(cell("Matériau"));
  const dimensionWording = sizeText(cell("Dimension"));
  // Supplier identity depends on the article ID, even when the draft reader skips a repeated ID
  // or cannot use its designation. Keep every source cell for the decision report.
  const occurrences: CostingWorkbookSupplierOccurrence[] = [];
  for (const slot of [1, 2, 3] as const) {
    const name = text(cell(`F${slot}_nom`));
    const column = columns.get(`F${slot}_ref`);
    if (column === undefined) continue;
    const sku = text(values[column]);
    const shape = sku ? supplierCodeShape(sku) : "placeholder";
    if (shape === "placeholder") continue;
    occurrences.push({
      row: sheetRow,
      slot,
      column,
      article_column: columns.get("ID"),
      supplier_name_column: columns.get(`F${slot}_nom`),
      url_column: columns.get(`F${slot}_URL`),
      article_reference: reference,
      article_wording: isErrorToken(wording) ? "" : wording,
      article_material: isErrorToken(materialWording) ? "" : materialWording,
      article_dimension: isErrorToken(dimensionWording) ? "" : dimensionWording,
      supplier_name: name,
      supplier_sku: sku,
      product_url: webAddress(text(cell(`F${slot}_URL`))),
      article_reference_valid: reference.length > 0 && reference.length <= MAX_REFERENCE_LENGTH && !isErrorToken(reference),
      supplier_name_valid: Boolean(name) && !/^\d+$/.test(name) && !isErrorToken(name),
      supplier_sku_valid: sku.length <= 255 && !isErrorToken(sku) && shape === "code",
      price_source_kind: workbookPriceSource(sku),
    });
  }
  if (!reference) {
    return ignored(occurrences, { row: sheetRow, reference: null, message: costing ? "Ligne sans référence (colonne ID) : ignorée." : "Ligne sans référence : ignorée." });
  }
  if (isErrorToken(reference)) {
    return ignored(occurrences, { row: sheetRow, reference: null, message: `Référence en erreur dans le classeur (${reference}) : ignorée.` });
  }
  if (reference.length > MAX_REFERENCE_LENGTH) {
    return ignored(occurrences, { row: sheetRow, reference, message: `Référence de plus de ${MAX_REFERENCE_LENGTH} caractères : ignorée.` });
  }
  if (!wording) {
    return ignored(occurrences, { row: sheetRow, reference, message: costing ? "Ligne sans caractéristique : ignorée." : "Ligne sans désignation : ignorée." });
  }
  if (isErrorToken(wording)) {
    return ignored(occurrences, { row: sheetRow, reference, message: `${named("Caractéristique")} en erreur dans le classeur (${wording}) : ignorée.` });
  }

  const issues: CostingWorkbookIssue[] = [];
  // An error in a secondary column is read as empty; the row says so once, naming every such cell.
  const secondary = new Map<(typeof SECONDARY_TEXT_COLUMNS)[number], string>();
  const errorCells: string[] = [];
  for (const column of SECONDARY_TEXT_COLUMNS) {
    const raw = text(cell(column));
    if (isErrorToken(raw)) errorCells.push(`${named(column)} : ${raw}`);
    secondary.set(column, isErrorToken(raw) ? "" : raw);
  }
  if (errorCells.length > 0) {
    issues.push({ row: sheetRow, reference, message: `Cellule en erreur dans le classeur (${errorCells.join(", ")}) : ignorée.` });
  }
  const material = secondary.get("Matériau") ?? "";
  const dimension = sizeText(secondary.get("Dimension"));
  const precision = sizeText(secondary.get("Précision"));
  const family = secondary.get("Type FO") ?? "";
  const productType = productTypeOf(wording);
  // The costing workbook's family codes and wording say a supply kind; a list's family is the office's to match.
  const { kind: supplyKind, defaulted: supplyTypeDefaulted } = costing
    ? supplyKindOf(family, productType, material) : { kind: null, defaulted: false };

  const price = priceOf(cell("PR. FO"));
  if (price.unreadable) {
    issues.push({ row: sheetRow, reference, message: `Prix « ${text(cell("PR. FO"))} » illisible : article importé sans prix.` });
  }
  const reliability = reliabilityOf(cell("Fiabilité (/10)"));
  if (reliability.invalid) {
    issues.push({ row: sheetRow, reference, message: `Fiabilité « ${text(cell("Fiabilité (/10)"))} » hors de 0 à 10 : ignorée.` });
  }
  const laying = { labor_hours_per_unit: null, k_fo: null, k_mo: null } as Record<(typeof LAYING_NUMBERS)[number]["field"], number | null>;
  for (const { column, field, decimals, below, without } of LAYING_NUMBERS) {
    const read = layingNumberOf(cell(column), decimals, below);
    laying[field] = read.value;
    if (read.unreadable) {
      issues.push({ row: sheetRow, reference, message: `${named(column)} « ${text(cell(column))} » illisible : article importé sans ${without}.` });
    }
  }
  const rawUnit = secondary.get("Unité") ?? "";
  // Without a unit cell, the wording as the sheet writes it may end with its unit; the designation stays the source's.
  const statedUnit = rawUnit ? null : unitFromDesignationEnd(wording);
  if (!rawUnit) {
    issues.push({ row: sheetRow, reference, message: statedUnit
      ? `Unité absente : « ${statedUnit} » lue dans la désignation.` : "Unité absente : « u » retenue." });
  }
  const unit = rawUnit ? (normalizeMeasurementUnit(rawUnit).unitCode ?? rawUnit).slice(0, 50) : statedUnit ?? "u";
  const dimensions = [dimension, precision].filter(Boolean).join(" — ").slice(0, 255) || null;

  return {
    occurrences,
    issues,
    article: {
      key: workbookReferenceKey(reference, layout),
      reference,
      draft: {
        row: sheetRow,
        reference,
        designation: designationOf(wording, material, dimension, precision),
        product_type: productType || null,
        material: material.slice(0, 255) || null,
        grade: gradeOf(material),
        dimensions,
        standard: (secondary.get("norme") ?? "").slice(0, 255) || null,
        unit,
        unit_price_cents: price.cents,
        reliability_score: reliability.score,
        supply_type_code: supplyKind,
        family_code: family || null,
        supplier_references: supplierReferencesOf(cell),
        unit_defaulted: !rawUnit && !statedUnit,
        unit_from_designation: Boolean(statedUnit),
        supply_type_defaulted: supplyTypeDefaulted,
        ...laying,
        labor_type: (secondary.get("Type MO") ?? "").slice(0, 255) || null,
      },
    },
  };
}

/**
 * The sheet from what each row says on its own (`readRow`): what crosses rows is decided here, in one cheap pass. A
 * reference already read on a row above sets the row aside and marks that first row; section titles are counted.
 */
function readSheet(
  rows: readonly Cell[][],
  headerIndex: number,
  context: ReadContext,
  rowReading: (values: readonly Cell[], sheetRow: number) => RowReading,
): CostingWorkbookReadResult {
  const articles: CostingWorkbookArticle[] = [];
  const issues: CostingWorkbookIssue[] = [];
  const supplierReferenceOccurrences: CostingWorkbookSupplierOccurrence[] = [];
  const firstRowOf = new Map<string, number>();
  const repeatedRows = new Set<number>();
  let sections = 0;

  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const sheetRow = index + 1;
    const reading = rowReading(rows[index] ?? [], sheetRow);
    if (reading.section) {
      sections += 1;
      continue;
    }
    for (const occurrence of reading.occurrences) supplierReferenceOccurrences.push(occurrence);
    const { article } = reading;
    if (!article) {
      for (const issue of reading.issues) issues.push(issue);
      continue;
    }
    const first = firstRowOf.get(article.key);
    if (first !== undefined) {
      repeatedRows.add(first);
      issues.push({ row: sheetRow, reference: article.reference, message: `Référence déjà lue ligne ${first} : ignorée.` });
      continue;
    }
    firstRowOf.set(article.key, sheetRow);
    for (const issue of reading.issues) issues.push(issue);
    articles.push(article.draft);
  }

  return { articles, issues, sections, supplierReferenceOccurrences, repeatedRows, layout: context.layout };
}

/**
 * `costingShape`: the sheet has the costing workbook's shape, as the screen reads it from the file
 * (`hasCostingWorkbookShape`). Without « Type_ligne », it is then refused instead of read as a list. Absent, the rows
 * alone decide; it never makes a sheet read as the costing workbook.
 */
export function readCostingWorkbookRows(rows: readonly Cell[][], { costingShape = false } = {}): CostingWorkbookReadResult {
  const { headerIndex, context } = readContext(rows, costingShape);
  return readSheet(rows, headerIndex, context, (values, sheetRow) => readRow(values, sheetRow, context));
}

/**
 * What each row read as, by the row's own array: the rows the screen holds are never changed in place (a corrected
 * row is a copy, `applyWorkbookEdits`), so an array read before under the same header context, at the same place,
 * reads the same.
 */
const rowReadings = new WeakMap<readonly Cell[], { signature: string; sheetRow: number; reading: RowReading }>();
const sheetReadings = new WeakMap<readonly Cell[][], CostingWorkbookReadResult>();

/**
 * `readCostingWorkbookRows`, for the screen that reads the sheet again after each correction: only the rows whose
 * array changed since the last reading are read again, every row when the header row's context changed (a column
 * pointed elsewhere, the layout). What crosses rows is then decided again over the rows' readings, so the result is
 * the full reading's, value for value. The same rows give the same result object. The server reads each request in
 * full with `readCostingWorkbookRows`.
 */
export function readCostingWorkbookRowsIncrementally(rows: readonly Cell[][]): CostingWorkbookReadResult {
  const known = sheetReadings.get(rows);
  if (known) return known;
  const { headerIndex, context } = readContext(rows);
  const result = readSheet(rows, headerIndex, context, (values, sheetRow) => {
    const cached = rowReadings.get(values);
    if (cached && cached.sheetRow === sheetRow && cached.signature === context.signature) return cached.reading;
    const reading = readRow(values, sheetRow, context);
    rowReadings.set(values, { signature: context.signature, sheetRow, reading });
    return reading;
  });
  sheetReadings.set(rows, result);
  return result;
}
