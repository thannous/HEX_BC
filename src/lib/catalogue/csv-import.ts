import {
  bulkCreateSupplierPricesSchema,
  type BulkCreateSupplierPricesInput,
} from "@/lib/catalogue/schemas";
import { isPriceCorrectionsHeader } from "@/lib/imports/price-corrections-header";
import { parseEuroToCents } from "@/lib/money";
import { ROW_PAST_HEADINGS, type PastHeadings } from "@/lib/text/delimited";
import { foldWords } from "@/lib/text/fold";
import { measurementUnitToken, normalizeMeasurementUnit } from "@/lib/units/normalize";
import { unitFromDesignationEnd } from "@/lib/units/stated-unit";

export type CsvImportScalar = string | number | boolean | null | undefined;
export type CsvImportRow = Record<string, CsvImportScalar>;

export type PriceBookCsvTargetField =
  | "supplier_name"
  | "product_reference"
  | "product_designation"
  | "unit_price"
  | "currency"
  /** The unit of the price; filled, it always wins over a unit read in the designation. */
  | "unit";

export type PriceBookColumnMapping = Record<string, PriceBookCsvTargetField>;

export type PriceBookProfile = "generic" | "mm_bdc";

export type PriceBookMappedValues = {
  supplier_name: string;
  product_reference: string;
  product_designation: string;
  unit_price: string;
  currency: string;
};

export type PriceBookRowIssueCode =
  | "SUPPLIER_REQUIRED"
  | "SUPPLIER_UNKNOWN"
  | "SUPPLIER_AMBIGUOUS"
  | "PRODUCT_REQUIRED"
  | "PRODUCT_UNKNOWN"
  | "PRODUCT_AMBIGUOUS"
  | "PRICE_REQUIRED"
  | "PRICE_INVALID"
  | "PRICE_NON_POSITIVE"
  | "DUPLICATE_CANDIDATE"
  | "ZOD_VALIDATION_ERROR"
  | "NO_SUPPLIER_PRICE"
  /** Its values may stand under another column, the price among them. */
  | "ROW_PAST_HEADINGS"
  /** The same supplier, article, currency and price at two units: the office keeps one offer. */
  | "UNIT_CONFLICT"
  /** An offer once in conflict over its unit, loaded from a corrections file that does not give that unit. */
  | "UNIT_REQUIRED";

/** Said on each offer of an article priced the same at two units: neither is sent until the office keeps one. */
export const UNIT_CONFLICT_MESSAGE = "Même article à deux unités : choisissez l’offre à garder.";

export type PriceBookRowIssue = {
  code: PriceBookRowIssueCode;
  message: string;
};

export type PriceBookIssueRow = {
  lineNumber: number;
  reason: string;
  errorCode: PriceBookRowIssueCode;
  rawSupplier: string;
  rawProduct: string;
  /** The article as the file names it, even once a resolution wrote a catalogue article over it. */
  rawReference: string;
  rawDesignation: string;
  rawPrice: string;
  /** The unit the offer would be written with, empty when it has none. */
  rawUnit: string;
  rawCurrency: string;
  suggestedFix: string | null;
  issues: PriceBookRowIssue[];
};

export type PriceBookPreviewRow = {
  lineNumber: number;
  status: "valid" | "invalid" | "ignored";
  reason: string | null;
  values: PriceBookMappedValues;
  /** The price as the validation reads it, in cents, the one the offer is sent with; null when unreadable. */
  unitPriceCents?: number | null;
  resolved?: {
    supplier_name?: string;
    product_name?: string;
  };
  metadata?: {
    supplierSource?: "F1" | "F2" | "F3" | null;
    autofilledSupplier?: boolean;
    /** The unit the offer is written with; none means the database's « u ». */
    unit?: string | null;
    /** That unit was read at the end of the designation, the row giving none (unitFromDesignationEnd). */
    unitFromDesignation?: boolean;
  };
};

export type PriceBookRejectedRow = PriceBookIssueRow;
export type PriceBookIgnoredRow = PriceBookIssueRow;

export type PriceBookValidationProgress = {
  processed: number;
  total: number;
  percentage: number;
};

export type PriceBookValidationResult = {
  acceptedItems: BulkCreateSupplierPricesInput;
  previewRows: PriceBookPreviewRow[];
  rejectedRows: PriceBookRejectedRow[];
  ignoredRows: PriceBookIgnoredRow[];
  totalRows: number;
  acceptedRows: number;
  rejectedRowsCount: number;
  ignoredRowsCount: number;
  autofilledSupplierCount: number;
  duplicateCandidatesCount: number;
  profile: PriceBookProfile;
};

export type PriceBookLookups = {
  suppliers: Array<{ id: string; name: string }>;
  products: Array<{ id: string; reference?: string | null; designation: string }>;
};

export type ResolvedIdentifiers = {
  supplier_id: string | null;
  product_id: string | null;
  supplier_match: "exact" | "ambiguous" | "not_found";
  product_match: "exact" | "ambiguous" | "not_found";
  supplier_display?: string;
  product_display?: string;
};

export type ValidatePriceBookRowsOptions = {
  previewLimit?: number;
  chunkSize?: number;
  rowLineNumbers?: number[];
  /** The lines whose values may stand under another heading: none is priced. */
  pastHeadings?: Pick<PastHeadings, "lines" | "firstColumn">;
  lookups?: PriceBookLookups;
  profile?: PriceBookProfile;
  sourceImportId?: string | null;
  autoFillSingleSupplier?: boolean;
  onProgress?: (progress: PriceBookValidationProgress) => void;
};

type NormalizeRowsOptions = Required<Pick<ValidatePriceBookRowsOptions, "rowLineNumbers" | "autoFillSingleSupplier">>;

type NormalizedCandidate = {
  lineNumber: number;
  values: PriceBookMappedValues;
  source: FileArticle;
  /** Why a row of a corrections file is refused again: what the file lost, or may have wrong, was not settled in it. */
  unsettled?: PriceBookRowIssue;
  /** An offer in conflict in the corrections file: a shifted row of the same article may be the other one. */
  onceInConflict?: boolean;
  metadata?: {
    supplierSource?: "F1" | "F2" | "F3" | null;
    autofilledSupplier?: boolean;
    /**
     * The unit of the price, kept on the offer instead of defaulting to « u » (mm_bdc « Unite », D4-16; a generic
     * file's column mapped to « Unité »). A filled unit cell always wins; only an empty or absent one lets the unit
     * the designation ends with stand in (unitFromDesignationEnd), as the costing workbook import reads it.
     */
    unit?: string | null;
    unitFromDesignation?: boolean;
  };
};

/** The article as the file names it: the values read, unless a resolution wrote over them. */
type FileArticle = { reference: string; designation: string };

type PriceUnit = { unit: string | null; unitFromDesignation: boolean };

/** The unit of a row's price: its own unit cell when filled, else the one its designation ends with, said as such. */
function priceUnitOf(cell: string, designation: string): PriceUnit {
  if (cell) return { unit: cell, unitFromDesignation: false };
  const stated = unitFromDesignationEnd(designation);
  return { unit: stated, unitFromDesignation: stated !== null };
}

/**
 * The cell a resolution keeps the file's own text of a column in, when it writes a catalogue article over it
 * (applyAutomaticResolutions): the unit is read in the file's designation, never in the name of the article it was
 * resolved to, and the corrections file never names another article than the file did.
 */
export const priceBookSourceCell = (column: string) => `\u0000source:${column}`;

function fileArticleOf(row: CsvImportRow, values: PriceBookMappedValues, columns: { reference?: string; designation?: string }): FileArticle {
  const read = (column: string | undefined, value: string) => {
    const kept = column && priceBookSourceCell(column);
    return kept && kept in row ? coerceCellToString(row[kept]) : value;
  };
  return {
    reference: read(columns.reference, values.product_reference),
    designation: read(columns.designation, values.product_designation),
  };
}

/** One unit as offers are compared: the referential's code, else its token; none is the database's « u ». */
const offerUnitKey = (unit: string | null | undefined) =>
  unit ? normalizeMeasurementUnit(unit).unitCode ?? measurementUnitToken(unit) : "u";

type NormalizedPriceBookRowsResult = {
  candidates: NormalizedCandidate[];
  ignoredRows: PriceBookIgnoredRow[];
  autofilledSupplierCount: number;
};

const DEFAULT_CURRENCY = "EUR";
const DEFAULT_PREVIEW_LIMIT = 10;
const DEFAULT_CHUNK_SIZE = 250;
const MM_BDC_SIGNATURE_COLUMNS = ["ID", "F1_nom", "F1_prix", "F1_ref", "F1_URL"];
const bulkCreatePriceItemSchema = bulkCreateSupplierPricesSchema.shape.items.element;
const RFC4122_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isFastValidBulkPriceItem(
  item: BulkCreateSupplierPricesInput[number]
): boolean {
  return (
    RFC4122_UUID_REGEX.test(item.supplier_id) &&
    typeof item.product_id === "string" &&
    RFC4122_UUID_REGEX.test(item.product_id) &&
    Number.isSafeInteger(item.unit_price_cents) &&
    item.unit_price_cents >= 0 &&
    typeof item.currency === "string" &&
    item.currency.trim().length === 3 &&
    (item.source_import_id === null ||
      (typeof item.source_import_id === "string" &&
        RFC4122_UUID_REGEX.test(item.source_import_id)))
  );
}

const PRICE_FIELD_LABELS: Record<string, string> = {
  supplier_id: "Fournisseur",
  product_id: "Produit",
  catalogue_item_id: "Article catalogue",
  unit_price_cents: "Prix unitaire",
  unit_price: "Prix unitaire",
  currency: "Devise",
  valid_from: "Date de début",
  valid_to: "Date de fin",
};

const CORRECTIONS_UNIT_COLUMN = "raw_unit";

const TARGET_FIELD_ALIASES: Record<PriceBookCsvTargetField, string[]> = {
  supplier_name: [
    "fournisseur",
    "supplier",
    "supplier_name",
    "nom fournisseur",
    "supplier name",
    "supplier id",
    "supplier_id",
    "supplier uuid",
    "fournisseur id",
    "id fournisseur",
    "id_fournisseur",
    "f1_nom",
    "f2_nom",
    "f3_nom",
  ],
  product_reference: [
    "reference",
    "ref",
    "product_ref",
    "référence produit",
    "ref produit",
    "product_id",
    "product id",
    "produit id",
    "sku",
    "code article",
    "id",
  ],
  product_designation: [
    "designation",
    "produit",
    "product",
    "product name",
    "nom produit",
    "article",
    "libelle",
    "materiau",
  ],
  unit_price: [
    "unit_price",
    "unit price",
    "unit price ht",
    "price",
    "prix",
    "prix unitaire",
    "prix ht",
    "tarif",
    "montant",
    "f1_prix",
    "f2_prix",
    "f3_prix",
    "pr fo",
  ],
  currency: ["currency", "currency code", "devise", "code devise", "devise code"],
  // Whole headers only (UNIT_HEADERS_EXACT): « Nombre d'unités par carton » is a quantity, « Prix par unité » a price.
  unit: ["unite", "unites", "u", "uom", "unite de prix", "unite d achat", CORRECTIONS_UNIT_COLUMN],
};

/** Targets proposed only for a header that is exactly one of their names, never one that holds it among other words. */
const UNIT_HEADERS_EXACT: ReadonlySet<PriceBookCsvTargetField> = new Set(["unit"]);

function coerceCellToString(value: CsvImportScalar): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value).trim();
  return "";
}

type HeaderLookup = Map<string, string[]>;

function buildHeaderLookup(rows: CsvImportRow[]): HeaderLookup {
  const byFolded = new Map<string, string[]>();
  const seenKeys = new Set<string>();

  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const folded = foldWords(key);
      if (!folded) continue;
      const bucket = byFolded.get(folded);
      if (bucket) bucket.push(key);
      else byFolded.set(folded, [key]);
    }
  }
  return byFolded;
}

/** Reads one column in each row: under its exact header first, else under the headers that fold to the same words. */
function columnReader(header: string, headerLookup: HeaderLookup) {
  const keys = [header, ...(headerLookup.get(foldWords(header)) ?? [])];
  return (row: CsvImportRow): string => {
    const key = keys.find((candidate) => Object.prototype.hasOwnProperty.call(row, candidate));
    return key === undefined ? "" : coerceCellToString(row[key]);
  };
}

function ensureCurrency(value: string): string {
  const normalized = value.trim().toUpperCase();
  return normalized || DEFAULT_CURRENCY;
}

function buildTargetToSourceMap(
  mapping: PriceBookColumnMapping
): Partial<Record<PriceBookCsvTargetField, string>> {
  const targetToSource: Partial<Record<PriceBookCsvTargetField, string>> = {};

  for (const [sourceColumn, targetField] of Object.entries(mapping)) {
    if (!sourceColumn) continue;
    if (!targetField) continue;
    if (targetToSource[targetField]) continue;
    targetToSource[targetField] = sourceColumn;
  }

  return targetToSource;
}

function readMappedCell(
  row: CsvImportRow,
  targetToSource: Partial<Record<PriceBookCsvTargetField, string>>,
  target: PriceBookCsvTargetField
): string {
  const sourceColumn = targetToSource[target];
  if (!sourceColumn) return "";
  return coerceCellToString(row[sourceColumn]);
}

function scoreAliasMatch(normalizedHeader: string, alias: string): number {
  const normalizedAlias = foldWords(alias);
  if (!normalizedAlias) return 0;

  if (normalizedHeader === normalizedAlias) {
    return 120 + normalizedAlias.length;
  }

  if (normalizedHeader.includes(normalizedAlias)) {
    const totalPenalty = normalizedHeader.includes("total") ? 10 : 0;
    return 85 + normalizedAlias.length - totalPenalty;
  }

  const headerWords = normalizedHeader.split(" ").filter(Boolean);
  const aliasWords = normalizedAlias.split(" ").filter(Boolean);

  if (aliasWords.length > 1 && aliasWords.every((word) => headerWords.includes(word))) {
    return 70 + aliasWords.length;
  }

  return 0;
}

function waitForNextTick() {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

function resolveRowLineNumber(index: number, rowLineNumbers?: number[]): number {
  const candidate = rowLineNumbers?.[index];
  if (typeof candidate === "number" && Number.isInteger(candidate) && candidate > 0) {
    return candidate;
  }
  return index + 2;
}

const UUID_FIELDS = new Set(["supplier_id", "product_id", "catalogue_item_id"]);

function normalizeForMatch(value: string): string {
  return value.trim().toLowerCase();
}

function joinNonEmpty(values: string[], separator = " - "): string {
  return values
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .join(separator);
}

function suggestFixForIssue(code: PriceBookRowIssueCode): string | null {
  switch (code) {
    case "SUPPLIER_REQUIRED":
      return "Renseigner le fournisseur ou utiliser le bouton de résolution automatique.";
    case "SUPPLIER_UNKNOWN":
      return "Vérifier le nom fournisseur ou créer le fournisseur manquant.";
    case "SUPPLIER_AMBIGUOUS":
      return "Préciser le nom exact du fournisseur pour lever l'ambiguite.";
    case "PRODUCT_REQUIRED":
      return "Renseigner une référence ou une désignation produit.";
    case "PRODUCT_UNKNOWN":
      return "Vérifier la référence produit ou créer le produit manquant.";
    case "PRODUCT_AMBIGUOUS":
      return "Préciser la référence produit pour lever l'ambiguite.";
    case "PRICE_REQUIRED":
      return "Renseigner un prix fournisseur positif.";
    case "PRICE_INVALID":
      return "Saisir un prix numerique (virgule ou point).";
    case "PRICE_NON_POSITIVE":
      return "Le prix doit être strictement supérieur à zéro.";
    case "DUPLICATE_CANDIDATE":
      return "Doublon détecté dans ce fichier d'import.";
    case "NO_SUPPLIER_PRICE":
      return "Aucun prix fournisseur sur cette ligne.";
    case "ZOD_VALIDATION_ERROR":
      return "Vérifier les champs obligatoires de la ligne.";
    case "ROW_PAST_HEADINGS":
      return "Donner un titre à la colonne en plus ; sinon, doubler les guillemets écrits dans la cellule ou retirer la valeur en trop.";
    case "UNIT_CONFLICT":
      return "Garder une seule des offres dans le fichier, avec l'unité de son prix, puis le recharger.";
    case "UNIT_REQUIRED":
      return "Indiquer l'unité du prix dans la colonne raw_unit, à ajouter si elle manque, puis recharger le fichier.";
    default:
      return null;
  }
}

function buildIssueRow(input: {
  lineNumber: number;
  issues: PriceBookRowIssue[];
  values: PriceBookMappedValues;
  source: FileArticle;
  unit?: string | null;
  /** The reason already says what to do. */
  fixSaid?: boolean;
}): PriceBookIssueRow {
  const uniqueIssues = input.issues.filter(
    (issue, index, list) => list.findIndex((entry) => entry.code === issue.code) === index
  );
  const firstIssue = uniqueIssues[0];
  const rawProduct = input.values.product_reference || input.values.product_designation;

  return {
    lineNumber: input.lineNumber,
    reason: uniqueIssues.map((issue) => issue.message).join(" "),
    errorCode: firstIssue?.code ?? "ZOD_VALIDATION_ERROR",
    rawSupplier: input.values.supplier_name,
    rawProduct,
    rawReference: input.source.reference,
    rawDesignation: input.source.designation,
    rawPrice: input.values.unit_price,
    rawUnit: input.unit ?? "",
    rawCurrency: input.values.currency,
    suggestedFix: firstIssue && !input.fixSaid ? suggestFixForIssue(firstIssue.code) : null,
    issues: uniqueIssues,
  };
}

type SupplierLookupEntry = PriceBookLookups["suppliers"][number];
type ProductLookupEntry = PriceBookLookups["products"][number];

type PriceBookLookupIndex = {
  suppliersByName: Map<string, SupplierLookupEntry[]>;
  productsByRef: Map<string, ProductLookupEntry[]>;
  productsByDesignation: Map<string, ProductLookupEntry[]>;
};

function buildPriceBookLookupIndex(lookups: PriceBookLookups): PriceBookLookupIndex {
  const suppliersByName = new Map<string, SupplierLookupEntry[]>();
  for (const supplier of lookups.suppliers) {
    const key = normalizeForMatch(supplier.name);
    if (!key) continue;
    const bucket = suppliersByName.get(key);
    if (bucket) bucket.push(supplier);
    else suppliersByName.set(key, [supplier]);
  }

  const productsByRef = new Map<string, ProductLookupEntry[]>();
  const productsByDesignation = new Map<string, ProductLookupEntry[]>();
  for (const product of lookups.products) {
    const refKey = normalizeForMatch(product.reference ?? "");
    if (refKey) {
      const bucket = productsByRef.get(refKey);
      if (bucket) bucket.push(product);
      else productsByRef.set(refKey, [product]);
    }
    const designationKey = normalizeForMatch(product.designation);
    if (designationKey) {
      const bucket = productsByDesignation.get(designationKey);
      if (bucket) bucket.push(product);
      else productsByDesignation.set(designationKey, [product]);
    }
  }

  return { suppliersByName, productsByRef, productsByDesignation };
}

/** The only entry of a lookup bucket: several entries under one name are ambiguous, none is not found. */
function matchOne<Entry>(bucket: Entry[] = []): { entry?: Entry; match: "exact" | "ambiguous" | "not_found" } {
  if (bucket.length === 1) return { entry: bucket[0], match: "exact" };
  return { match: bucket.length > 1 ? "ambiguous" : "not_found" };
}

function resolveIdentifiers(
  values: PriceBookMappedValues,
  index: PriceBookLookupIndex
): ResolvedIdentifiers {
  // The index holds no empty key: a blank value is not found.
  const supplier = matchOne(index.suppliersByName.get(normalizeForMatch(values.supplier_name)));
  let product = matchOne(index.productsByRef.get(normalizeForMatch(values.product_reference)));
  if (product.match === "not_found") {
    product = matchOne(index.productsByDesignation.get(normalizeForMatch(values.product_designation)));
  }

  return {
    supplier_id: supplier.entry?.id ?? null,
    product_id: product.entry?.id ?? null,
    supplier_match: supplier.match,
    product_match: product.match,
    supplier_display: supplier.entry?.name,
    product_display: product.entry?.designation,
  };
}

function humanizeZodMessage(rawField: string, message: string): string {
  if (
    UUID_FIELDS.has(rawField) &&
    message.toLowerCase().includes("identifiant invalide")
  ) {
    return "la valeur doit être un UUID existant (voir pages Fournisseurs / Produits)";
  }
  return message;
}

function formatZodIssueMessages(
  issues: ReadonlyArray<{ path: Array<PropertyKey>; message: string }>
): string[] {
  return issues.map((issue) => {
    const path = issue.path.filter(
      (part) => part !== "items" && part !== 0 && part !== "action"
    );
    if (path.length === 0) return issue.message;
    const rawField = path.map(String).join(".");
    const label = PRICE_FIELD_LABELS[rawField] ?? rawField;
    return `${label}: ${humanizeZodMessage(rawField, issue.message)}`;
  });
}

/** The supplier of every priced offer when the file names only one, otherwise null. */
function findSingleSupplier(rows: CsvImportRow[], pricedSuppliers: (row: CsvImportRow) => string[]): string | null {
  let single: string | null = null;
  for (const row of rows) {
    for (const name of pricedSuppliers(row)) {
      if (!name || name === single) continue;
      if (single !== null) return null;
      single = name;
    }
  }
  return single;
}

function normalizeMMBdcRows(
  rows: CsvImportRow[],
  options: NormalizeRowsOptions
): NormalizedPriceBookRowsResult {
  const candidates: NormalizedCandidate[] = [];
  const ignoredRows: PriceBookIgnoredRow[] = [];
  let autofilledSupplierCount = 0;

  const headerLookup = buildHeaderLookup(rows);
  const readId = columnReader("ID", headerLookup);
  const readMateriau = columnReader("Materiau", headerLookup);
  const readDimension = columnReader("Dimension", headerLookup);
  const readCaracteristique = columnReader("Caracteristique", headerLookup);
  const readPrecision = columnReader("Precision", headerLookup);
  const readDevise = columnReader("Devise", headerLookup);
  const readUnite = columnReader("Unite", headerLookup);
  const offerColumns = (["F1", "F2", "F3"] as const).map((prefix) => ({
    prefix,
    readPrice: columnReader(`${prefix}_prix`, headerLookup),
    readSupplier: columnReader(`${prefix}_nom`, headerLookup),
  }));
  const singleSupplierName = options.autoFillSingleSupplier
    ? findSingleSupplier(rows, (row) =>
        offerColumns.filter((offer) => offer.readPrice(row)).map((offer) => offer.readSupplier(row)))
    : null;

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const lineNumber = resolveRowLineNumber(index, options.rowLineNumbers);
    const productReference = readId(row);
    const productDesignation = joinNonEmpty([
      readMateriau(row),
      readDimension(row),
      readCaracteristique(row),
      readPrecision(row),
    ]);

    let hasAtLeastOneSupplierPrice = false;
    let rowCurrencyCache: string | undefined;
    let rowUnitCache: PriceUnit | undefined;

    for (const offer of offerColumns) {
      const unitPrice = offer.readPrice(row);
      if (!unitPrice) continue;
      hasAtLeastOneSupplierPrice = true;

      const sourceSupplier = offer.readSupplier(row);
      const autofilledSupplier = !sourceSupplier && singleSupplierName !== null;

      if (autofilledSupplier) {
        autofilledSupplierCount += 1;
      }

      if (rowCurrencyCache === undefined) {
        rowCurrencyCache = readDevise(row);
      }
      if (rowUnitCache === undefined) {
        // The wording (« Caracteristique ») as the sheet writes it: the joined designation ends with the precision.
        rowUnitCache = priceUnitOf(readUnite(row), readCaracteristique(row));
      }

      const values: PriceBookMappedValues = {
        supplier_name: sourceSupplier || (singleSupplierName ?? ""),
        product_reference: productReference,
        product_designation: productDesignation,
        unit_price: unitPrice,
        currency: rowCurrencyCache,
      };
      candidates.push({
        lineNumber,
        values,
        source: fileArticleOf(row, values, { reference: "ID" }),
        metadata: {
          supplierSource: offer.prefix,
          autofilledSupplier,
          ...rowUnitCache,
        },
      });
    }

    if (!hasAtLeastOneSupplierPrice) {
      const values: PriceBookMappedValues = {
        supplier_name: "",
        product_reference: productReference,
        product_designation: productDesignation,
        unit_price: "",
        currency: "",
      };
      const ignored = buildIssueRow({
        lineNumber,
        issues: [{
          code: "NO_SUPPLIER_PRICE",
          message: "Ligne ignorée : aucun prix fournisseur renseigné.",
        }],
        values,
        source: fileArticleOf(row, values, { reference: "ID" }),
      });

      ignoredRows.push(ignored);
    }
  }

  return {
    candidates,
    ignoredRows,
    autofilledSupplierCount,
  };
}

function normalizeGenericRows(
  rows: CsvImportRow[],
  mapping: PriceBookColumnMapping,
  options: NormalizeRowsOptions
): NormalizedPriceBookRowsResult {
  const candidates: NormalizedCandidate[] = [];
  let autofilledSupplierCount = 0;

  const targetToSource = buildTargetToSourceMap(mapping);
  const isCorrectionsFile = isPriceCorrectionsHeader(Object.keys(rows[0] ?? {}));
  // Not the files of the former format (raw_product), which lost it, even once that column was added to them.
  const givesEveryUnit = isCorrectionsFile && targetToSource.unit === CORRECTIONS_UNIT_COLUMN && !("raw_product" in rows[0]!);
  // The rejected rows naming one supplier say nothing of a row whose supplier the whole file left unknown.
  const singleSupplierName = options.autoFillSingleSupplier && !isCorrectionsFile
    ? findSingleSupplier(rows, (row) =>
        readMappedCell(row, targetToSource, "unit_price") ? [readMappedCell(row, targetToSource, "supplier_name")] : [])
    : null;

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const lineNumber = resolveRowLineNumber(index, options.rowLineNumbers);
    const values: PriceBookMappedValues = {
      supplier_name: readMappedCell(row, targetToSource, "supplier_name"),
      product_reference: readMappedCell(row, targetToSource, "product_reference"),
      product_designation: readMappedCell(row, targetToSource, "product_designation"),
      unit_price: readMappedCell(row, targetToSource, "unit_price"),
      currency: readMappedCell(row, targetToSource, "currency"),
    };
    const shouldAutofill = !values.supplier_name && !!values.unit_price && singleSupplierName !== null;

    if (shouldAutofill) {
      values.supplier_name = singleSupplierName;
      autofilledSupplierCount += 1;
    }

    // The file's own designation, even once a resolution wrote an article's name over it.
    const source = fileArticleOf(row, values, { reference: targetToSource.product_reference, designation: targetToSource.product_designation });
    const unitCell = readMappedCell(row, targetToSource, "unit");
    const errorCode = isCorrectionsFile ? coerceCellToString(row.error_code) : "";
    const unitRequired = !unitCell && (errorCode === "UNIT_REQUIRED" || (errorCode === "UNIT_CONFLICT" && !givesEveryUnit));
    let unsettled: PriceBookRowIssue | undefined;
    if (errorCode === "ROW_PAST_HEADINGS") {
      unsettled = { code: errorCode, message: "Ligne décalée dans le fichier d’origine : corrigez-la dans ce fichier d’origine, ou vérifiez ses valeurs dans le fichier des corrections puis videz sa case error_code." };
    } else if (unitRequired) {
      unsettled = { code: "UNIT_REQUIRED", message: "Unité du prix manquante : cette offre était en conflit d’unités." };
    }

    candidates.push({
      lineNumber,
      values,
      source,
      unsettled,
      onceInConflict: errorCode === "UNIT_CONFLICT",
      metadata: {
        supplierSource: null,
        autofilledSupplier: shouldAutofill,
        // No unit was there, or it was lost: the designation, corrected or not, gives none in silence.
        ...priceUnitOf(unitCell, givesEveryUnit || unitRequired ? "" : source.designation),
      },
    });
  }

  return {
    candidates,
    ignoredRows: [],
    autofilledSupplierCount,
  };
}

function pushPreviewRow(
  previewRows: PriceBookPreviewRow[],
  previewLimit: number,
  row: PriceBookPreviewRow
): PriceBookPreviewRow | null {
  if (previewRows.length >= previewLimit) return null;
  previewRows.push(row);
  return row;
}

export function extractPriceBookSourceColumns(rows: CsvImportRow[]): string[] {
  const columns: string[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (seen.has(key)) continue;
      seen.add(key);
      columns.push(key);
    }
  }

  return columns;
}

export function detectPriceBookProfile(sourceColumns: string[]): PriceBookProfile {
  const normalized = new Set(sourceColumns.map((column) => foldWords(column)));

  const hits = MM_BDC_SIGNATURE_COLUMNS.reduce((count, signatureColumn) => {
    const signatureToken = foldWords(signatureColumn);
    return count + (normalized.has(signatureToken) ? 1 : 0);
  }, 0);

  return hits >= 3 ? "mm_bdc" : "generic";
}

export function suggestPriceBookColumnMapping(
  sourceColumns: string[]
): PriceBookColumnMapping {
  type Candidate = {
    sourceColumn: string;
    sourceIndex: number;
    target: PriceBookCsvTargetField;
    score: number;
  };

  const candidates: Candidate[] = [];

  sourceColumns.forEach((sourceColumn, sourceIndex) => {
    const normalizedHeader = foldWords(sourceColumn);
    if (!normalizedHeader) return;

    (Object.keys(TARGET_FIELD_ALIASES) as PriceBookCsvTargetField[]).forEach((target) => {
      const aliases = TARGET_FIELD_ALIASES[target];
      let bestScore = 0;

      aliases.forEach((alias) => {
        const score = scoreAliasMatch(normalizedHeader, alias);
        bestScore = Math.max(bestScore, UNIT_HEADERS_EXACT.has(target) && normalizedHeader !== foldWords(alias) ? 0 : score);
      });

      if (bestScore > 0) {
        candidates.push({ sourceColumn, sourceIndex, target, score: bestScore });
      }
    });
  });

  candidates.sort((left, right) => {
    if (left.score !== right.score) return right.score - left.score;
    return left.sourceIndex - right.sourceIndex;
  });

  const mapping: PriceBookColumnMapping = {};
  const usedSources = new Set<string>();
  const usedTargets = new Set<PriceBookCsvTargetField>();

  for (const candidate of candidates) {
    if (usedSources.has(candidate.sourceColumn)) continue;
    if (usedTargets.has(candidate.target)) continue;

    mapping[candidate.sourceColumn] = candidate.target;
    usedSources.add(candidate.sourceColumn);
    usedTargets.add(candidate.target);
  }

  return mapping;
}

export function suggestPriceBookColumnMappingForProfile(
  sourceColumns: string[],
  profile: PriceBookProfile
): PriceBookColumnMapping {
  const baseMapping = suggestPriceBookColumnMapping(sourceColumns);
  if (profile !== "mm_bdc") {
    return baseMapping;
  }

  const sourceSet = new Set(sourceColumns);

  const defaults: Array<[string, PriceBookCsvTargetField]> = [
    ["F1_nom", "supplier_name"],
    ["ID", "product_reference"],
    ["F1_prix", "unit_price"],
  ];

  const mapping = { ...baseMapping };
  const usedTargets = new Set(Object.values(mapping));

  for (const [sourceColumn, target] of defaults) {
    if (!sourceSet.has(sourceColumn)) continue;
    if (usedTargets.has(target)) continue;
    mapping[sourceColumn] = target;
    usedTargets.add(target);
  }

  if (sourceSet.has("Devise") && !usedTargets.has("currency")) {
    mapping.Devise = "currency";
  }

  return mapping;
}

export function hasMinimumPriceBookMapping(mapping: PriceBookColumnMapping): boolean {
  const targets = new Set(Object.values(mapping));
  const hasSupplier = targets.has("supplier_name");
  const hasPrice = targets.has("unit_price");
  const hasProduct = targets.has("product_reference") || targets.has("product_designation");
  return hasSupplier && hasPrice && hasProduct;
}

export async function validatePriceBookRows(
  rows: CsvImportRow[],
  mapping: PriceBookColumnMapping,
  options: ValidatePriceBookRowsOptions = {}
): Promise<PriceBookValidationResult> {
  const previewLimit = Math.max(0, options.previewLimit ?? DEFAULT_PREVIEW_LIMIT);
  const chunkSize = Math.max(1, options.chunkSize ?? DEFAULT_CHUNK_SIZE);
  const profile = options.profile ?? "generic";
  const normalizeOptions = {
    rowLineNumbers: options.rowLineNumbers ?? [],
    autoFillSingleSupplier: options.autoFillSingleSupplier ?? true,
  };
  const normalizedRows = profile === "mm_bdc"
    ? normalizeMMBdcRows(rows, normalizeOptions)
    : normalizeGenericRows(rows, mapping, normalizeOptions);

  let acceptedItems: BulkCreateSupplierPricesInput = [];
  const previewRows: PriceBookPreviewRow[] = [];
  const rejectedRows: PriceBookRejectedRow[] = [];
  const ignoredRows: PriceBookIgnoredRow[] = [...normalizedRows.ignoredRows];
  const baseIgnoredRowsCount = ignoredRows.length;
  const dedupeKeys = new Set<string>();
  // The accepted offers by supplier, article, currency and price, with the units they are written in: the same offer
  // at two units is a conflict the office settles, never a duplicate dropped in silence.
  const offersByPrice = new Map<string, {
    units: Set<string>;
    entries: Array<{ item: BulkCreateSupplierPricesInput[number]; candidate: NormalizedCandidate; values: PriceBookMappedValues; preview: PriceBookPreviewRow | null }>;
  }>();
  /** The supplier and article of the rows refused as shifted. */
  const shiftedArticles = new Set<string>();
  const lookupIndex = options.lookups
    ? buildPriceBookLookupIndex(options.lookups)
    : null;
  let duplicateCandidatesCount = 0;
  // A member who maps a column after the last titled one reads there on purpose; one without a heading before it changes nothing.
  const { lines: linesPast = [], firstColumn = Infinity } = options.pastHeadings ?? {};
  const pastHeadings = new Set(Object.entries(mapping).some(([column, target]) =>
    target && Number(/^col_(\d+)$/.exec(column)?.[1]) >= firstColumn) ? [] : linesPast);

  const totalRows = normalizedRows.candidates.length + baseIgnoredRowsCount;

  options.onProgress?.({
    processed: 0,
    total: totalRows,
    percentage: totalRows === 0 ? 100 : 0,
  });

  ignoredRows.slice(0, previewLimit).forEach((ignoredRow) => {
    pushPreviewRow(previewRows, previewLimit, {
      lineNumber: ignoredRow.lineNumber,
      status: "ignored",
      reason: ignoredRow.reason,
      values: {
        supplier_name: ignoredRow.rawSupplier,
        product_reference: ignoredRow.rawProduct,
        product_designation: "",
        unit_price: ignoredRow.rawPrice,
        currency: DEFAULT_CURRENCY,
      },
      metadata: {
        supplierSource: null,
        autofilledSupplier: false,
      },
    });
  });

  for (let start = 0; start < normalizedRows.candidates.length; start += chunkSize) {
    const end = Math.min(start + chunkSize, normalizedRows.candidates.length);

    for (let index = start; index < end; index += 1) {
      const candidate = normalizedRows.candidates[index];
      const mappedValues = candidate.values;
      const issues: PriceBookRowIssue[] = [];
      let resolvedSupplierId: string | undefined;
      let resolvedProductId: string | undefined;
      let resolvedInfo: ResolvedIdentifiers | undefined;

      // First, so that it stays the code of the row in the next corrections file whatever else is wrong with it.
      if (candidate.unsettled) issues.push(candidate.unsettled);

      if (lookupIndex) {
        const hasSupplierInput = !!mappedValues.supplier_name;
        const hasProductInput = !!mappedValues.product_reference || !!mappedValues.product_designation;

        if (!hasSupplierInput) {
          issues.push({ code: "SUPPLIER_REQUIRED", message: "Fournisseur requis." });
        }
        if (!hasProductInput) {
          issues.push({
            code: "PRODUCT_REQUIRED",
            message: "Produit requis (référence ou désignation).",
          });
        }

        if (hasSupplierInput || hasProductInput) {
          resolvedInfo = resolveIdentifiers(mappedValues, lookupIndex);

          if (hasSupplierInput) {
            if (resolvedInfo.supplier_match === "not_found") {
              issues.push({
                code: "SUPPLIER_UNKNOWN",
                message: `Fournisseur inconnu : "${mappedValues.supplier_name}". Vérifiez le nom dans la page Fournisseurs.`,
              });
            } else if (resolvedInfo.supplier_match === "ambiguous") {
              issues.push({
                code: "SUPPLIER_AMBIGUOUS",
                message: `Fournisseur ambigu : "${mappedValues.supplier_name}". Plusieurs fournisseurs correspondent.`,
              });
            } else {
              resolvedSupplierId = resolvedInfo.supplier_id ?? undefined;
            }
          }

          if (hasProductInput) {
            if (resolvedInfo.product_match === "not_found") {
              const searchValue = mappedValues.product_reference || mappedValues.product_designation;
              issues.push({
                code: "PRODUCT_UNKNOWN",
                message: `Produit inconnu : "${searchValue}". Vérifiez la référence ou la désignation dans la page Produits.`,
              });
            } else if (resolvedInfo.product_match === "ambiguous") {
              const searchValue = mappedValues.product_reference || mappedValues.product_designation;
              issues.push({
                code: "PRODUCT_AMBIGUOUS",
                message: `Produit ambigu : "${searchValue}". Plusieurs produits correspondent.`,
              });
            } else {
              resolvedProductId = resolvedInfo.product_id ?? undefined;
            }
          }
        }
      }

      if (!mappedValues.unit_price) {
        issues.push({ code: "PRICE_REQUIRED", message: "Prix unitaire manquant." });
      }

      const parsedPriceCents = mappedValues.unit_price
        ? parseEuroToCents(mappedValues.unit_price)
        : null;

      if (mappedValues.unit_price && parsedPriceCents === null) {
        issues.push({ code: "PRICE_INVALID", message: "Prix non numerique." });
      }

      if (typeof parsedPriceCents === "number" && parsedPriceCents <= 0) {
        issues.push({ code: "PRICE_NON_POSITIVE", message: "Prix doit être strictement positif." });
      }

      const isPastHeadings = pastHeadings.has(candidate.lineNumber);
      const shifted = isPastHeadings ? { code: "ROW_PAST_HEADINGS" as const, message: `${ROW_PAST_HEADINGS}.` }
        : candidate.unsettled?.code === "ROW_PAST_HEADINGS" ? candidate.unsettled : null;
      if (shifted) {
        issues.splice(0, issues.length, shifted);
        shiftedArticles.add(`${resolvedSupplierId}|${resolvedProductId}`);
      }

      const rowCurrency = ensureCurrency(mappedValues.currency);

      if (
        issues.length === 0 &&
        resolvedSupplierId &&
        resolvedProductId &&
        typeof parsedPriceCents === "number"
      ) {
        const dedupeKey = [resolvedSupplierId, resolvedProductId, rowCurrency, parsedPriceCents, offerUnitKey(candidate.metadata?.unit)].join("|");
        if (dedupeKeys.has(dedupeKey)) {
          issues.push({
            code: "DUPLICATE_CANDIDATE",
            message: "Doublon détecté dans le fichier d'import.",
          });
        } else {
          dedupeKeys.add(dedupeKey);
        }
      }

      const item: BulkCreateSupplierPricesInput[number] = {
        supplier_id: resolvedSupplierId ?? "",
        product_id: resolvedProductId ?? undefined,
        catalogue_item_id: undefined,
        supplier_sku: null,
        unit: candidate.metadata?.unit ?? null,
        min_quantity: null,
        unit_price_cents: typeof parsedPriceCents === "number" ? parsedPriceCents : 0,
        currency: rowCurrency,
        valid_from: null,
        valid_to: null,
        source_import_id: options.sourceImportId ?? null,
        source_mapped_row_id: null,
        source: null,
        notes: null,
        external_ref: null,
      };

      if (issues.length === 0 && !isFastValidBulkPriceItem(item)) {
        const parseResult = bulkCreatePriceItemSchema.safeParse(item);

        if (!parseResult.success) {
          const zodMessage = formatZodIssueMessages(parseResult.error.issues).join(" ");
          issues.push({
            code: "ZOD_VALIDATION_ERROR",
            message: zodMessage || "Validation impossible.",
          });
        }
      }

      const hasIssues = issues.length > 0;
      const issueRow = hasIssues
        ? buildIssueRow({
            lineNumber: candidate.lineNumber,
            issues,
            values: {
              ...mappedValues,
              currency: rowCurrency,
              // It may be the value of another column: whoever corrects the row writes the price.
              ...(isPastHeadings && { unit_price: "" }),
            },
            source: candidate.source,
            unit: item.unit,
            fixSaid: shifted !== null && !isPastHeadings,
          })
        : null;

      if (!hasIssues) {
        acceptedItems.push(item);
      } else if (issueRow?.errorCode === "DUPLICATE_CANDIDATE") {
        duplicateCandidatesCount += 1;
        ignoredRows.push(issueRow);
      } else if (issueRow) {
        rejectedRows.push(issueRow);
      }

      const status: PriceBookPreviewRow["status"] = !hasIssues
        ? "valid"
        : issueRow?.errorCode === "DUPLICATE_CANDIDATE"
          ? "ignored"
          : "invalid";

      const preview = pushPreviewRow(previewRows, previewLimit, {
        lineNumber: candidate.lineNumber,
        status,
        reason: issueRow?.reason ?? null,
        values: {
          ...mappedValues,
          currency: rowCurrency,
        },
        unitPriceCents: typeof parsedPriceCents === "number" ? parsedPriceCents : null,
        resolved: resolvedInfo
          ? {
              supplier_name: resolvedInfo.supplier_display,
              product_name: resolvedInfo.product_display,
            }
          : undefined,
        metadata: candidate.metadata,
      });

      // A shifted row cannot be imported, but its unit can still contradict another offer.
      if (!hasIssues || (isPastHeadings && resolvedSupplierId && resolvedProductId && parsedPriceCents !== null)) {
        const offerKey = [item.supplier_id, item.product_id, item.currency, item.unit_price_cents].join("|");
        const offers = offersByPrice.get(offerKey) ?? { units: new Set<string>(), entries: [] };
        offers.units.add(offerUnitKey(item.unit));
        if (!hasIssues) offers.entries.push({ item, candidate, values: { ...mappedValues, currency: rowCurrency }, preview });
        offersByPrice.set(offerKey, offers);
      }
    }

    const processed = end + baseIgnoredRowsCount;
    options.onProgress?.({
      processed,
      total: totalRows,
      percentage: totalRows === 0 ? 100 : Math.min(100, Math.round((processed / totalRows) * 100)),
    });

    if (end < normalizedRows.candidates.length) {
      await waitForNextTick();
    }
  }

  // The same offer at two units: none is sent until the office keeps one.
  const conflicting = new Set<BulkCreateSupplierPricesInput[number]>();
  for (const { units, entries } of offersByPrice.values()) {
    const maybeInConflict = entries.some(({ item, candidate }) =>
      candidate.onceInConflict && shiftedArticles.has(`${item.supplier_id}|${item.product_id}`));
    if (units.size < 2 && !maybeInConflict) continue;
    for (const { item, candidate, values, preview } of entries) {
      conflicting.add(item);
      const issueRow = buildIssueRow({
        lineNumber: candidate.lineNumber,
        values,
        source: candidate.source,
        unit: item.unit,
        issues: [{ code: "UNIT_CONFLICT", message: UNIT_CONFLICT_MESSAGE }],
      });
      rejectedRows.push(issueRow);
      if (preview) {
        preview.status = "invalid";
        preview.reason = issueRow.reason;
      }
    }
  }
  if (conflicting.size > 0) {
    acceptedItems = acceptedItems.filter((item) => !conflicting.has(item));
    rejectedRows.sort((left, right) => left.lineNumber - right.lineNumber);
  }

  options.onProgress?.({
    processed: totalRows,
    total: totalRows,
    percentage: 100,
  });

  return {
    acceptedItems,
    previewRows,
    rejectedRows,
    ignoredRows,
    totalRows,
    acceptedRows: acceptedItems.length,
    rejectedRowsCount: rejectedRows.length,
    ignoredRowsCount: ignoredRows.length,
    autofilledSupplierCount: normalizedRows.autofilledSupplierCount,
    duplicateCandidatesCount,
    profile,
  };
}
