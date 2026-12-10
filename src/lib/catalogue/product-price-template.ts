import {
  isTemplateExampleReference,
  normalizedReference,
  SUPPORTED_TEMPLATE_VERSIONS,
  type ProductPriceTemplateIssue,
  type ProductPriceTemplateParseResult,
  type ProductPriceTemplateSheet,
  type ProductTemplateRow,
  type SupplierPriceTemplateRow,
} from "@/lib/catalogue/product-price-template-client";

export {
  TEMPLATE_FILE_URL,
  TEMPLATE_VERSION,
  type ProductPriceTemplateIssue,
  type ProductPriceTemplateParseResult,
  type ProductPriceTemplateSheet,
  type ProductTemplateRow,
  type SupplierPriceTemplateRow,
} from "@/lib/catalogue/product-price-template-client";

type XlsxModule = typeof import("xlsx");
type XlsxWorkSheet = import("xlsx").WorkSheet;

const INSTRUCTIONS_SHEET = "Mode d'emploi" as const;
const PRODUCTS_SHEET = "Produits" as const;
const PRICES_SHEET = "Tarifs fournisseurs" as const;

const PRODUCT_HEADERS = [
  "reference",
  "designation",
  "famille",
  "type",
  "matiere",
  "nuance",
  "dimensions",
  "norme",
  "unite",
  "prix_reference_ht",
] as const;

/**
 * Gabarit v2 : la colonne "type" s'appelait "type_produit" et "famille" etait un texte libre.
 * Gabarit v1 : meme feuille suivie d'une colonne "tva" desormais ignoree.
 * Acceptes a l'import pour ne pas rejeter les fichiers deja distribues.
 */
const LEGACY_PRODUCT_HEADERS_V2 = PRODUCT_HEADERS.map((header) => (header === "type" ? "type_produit" : header));
const LEGACY_PRODUCT_HEADERS_V1 = [...LEGACY_PRODUCT_HEADERS_V2, "tva"] as const;

const PRICE_HEADERS = [
  "reference_produit",
  "fournisseur",
  "reference_fournisseur",
  "prix_unitaire_ht",
  "unite",
  "devise",
  "date_prix",
  "quantite_minimale",
  "url_source",
  "commentaire",
] as const;

type WorkbookCell = string | number | boolean | Date | null | undefined;

function addBlockingIssue(
  issues: ProductPriceTemplateIssue[],
  issue: Omit<ProductPriceTemplateIssue, "blocking">
) {
  issues.push({ ...issue, blocking: true });
}

function textValue(value: WorkbookCell): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return formatDate(value);
  return String(value).trim();
}

function optionalText(value: WorkbookCell): string | null {
  return textValue(value) || null;
}

function isEmptyRow(row: WorkbookCell[]): boolean {
  return row.every((cell) => textValue(cell) === "");
}

function parseLocalizedNumber(value: WorkbookCell): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;

  const compact = value
    .trim()
    .replace(/[€%]/g, "")
    .replace(/[\s\u00A0\u202F]/g, "");
  if (!compact) return null;

  const decimalSeparator = compact.lastIndexOf(",") > compact.lastIndexOf(".") ? "," : ".";
  const normalized = compact
    .replace(decimalSeparator === "," ? /\./g : /,/g, "")
    .replace(decimalSeparator, ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatDate(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isRealIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function parseDate(value: WorkbookCell, xlsx: XlsxModule): string | null {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return null;
    const formatted = formatDate(value);
    return isRealIsoDate(formatted) ? formatted : null;
  }

  if (typeof value === "number") {
    const parsed = xlsx.SSF.parse_date_code(value);
    if (!parsed) return null;
    const formatted = `${String(parsed.y).padStart(4, "0")}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}`;
    return isRealIsoDate(formatted) ? formatted : null;
  }

  const text = textValue(value);
  return isRealIsoDate(text) ? text : null;
}

function sheetRows(sheet: XlsxWorkSheet, xlsx: XlsxModule): WorkbookCell[][] {
  return xlsx.utils.sheet_to_json<WorkbookCell[]>(sheet, {
    header: 1,
    defval: "",
    raw: true,
    blankrows: true,
    // A date cell comes back as midnight UTC of its day, which formatDate reads with UTC getters. Without it, it is
    // local midnight: east of Greenwich (a French browser), the evening before in UTC, so the day before.
    UTC: true,
  });
}

function matchesHeaders(headers: readonly string[], expected: readonly string[]) {
  return (
    headers.length === expected.length &&
    expected.every((value, index) => headers[index] === value)
  );
}

function validateHeaders(
  sheet: XlsxWorkSheet,
  sheetName: ProductPriceTemplateSheet,
  acceptedHeaders: readonly (readonly string[])[],
  issues: ProductPriceTemplateIssue[],
  xlsx: XlsxModule
): WorkbookCell[][] | null {
  const rows = sheetRows(sheet, xlsx);
  const rawHeaders = rows[0] ?? [];
  const headers = rawHeaders.map(textValue);
  while (headers.at(-1) === "") headers.pop();

  const [expectedHeaders] = acceptedHeaders;
  const areExact = acceptedHeaders.some((accepted) => matchesHeaders(headers, accepted));

  if (!areExact) {
    const mismatchIndex = expectedHeaders.findIndex((expected, index) => headers[index] !== expected);
    const column =
      mismatchIndex >= 0
        ? expectedHeaders[mismatchIndex]
        : headers.length > expectedHeaders.length
          ? headers[expectedHeaders.length]
          : null;
    addBlockingIssue(issues, {
      sheet: sheetName,
      row: 1,
      column,
      code: "INVALID_HEADERS",
      message: `Les en-tetes de la feuille \"${sheetName}\" doivent être exactement : ${expectedHeaders.join(", ")}.`,
    });
    return null;
  }

  return rows;
}

function parseProducts(
  rows: WorkbookCell[][],
  issues: ProductPriceTemplateIssue[],
  options: { legacyFamily: boolean; onExampleRow: () => void }
): ProductTemplateRow[] {
  const products: ProductTemplateRow[] = [];
  const referenceRows = new Map<string, number>();
  let legacyFamilies = 0;

  rows.slice(1).forEach((row, index) => {
    const rowNumber = index + 2;
    if (isEmptyRow(row)) return;

    const reference = textValue(row[0]);
    if (isTemplateExampleReference(reference)) {
      options.onExampleRow();
      return;
    }
    if (options.legacyFamily && textValue(row[2]) !== "") legacyFamilies += 1;
    const designation = textValue(row[1]);
    const unit = optionalText(row[8]);
    const priceCell = row[9];
    const hasPrice = textValue(priceCell) !== "";
    const unitPrice = hasPrice ? parseLocalizedNumber(priceCell) : null;
    const rowIssuesBefore = issues.length;

    if (!reference) {
      addBlockingIssue(issues, {
        sheet: PRODUCTS_SHEET,
        row: rowNumber,
        column: "reference",
        code: "PRODUCT_REFERENCE_REQUIRED",
        message: "La référence du produit est obligatoire.",
      });
    }

    if (!designation) {
      addBlockingIssue(issues, {
        sheet: PRODUCTS_SHEET,
        row: rowNumber,
        column: "designation",
        code: "PRODUCT_DESIGNATION_REQUIRED",
        message: "La désignation du produit est obligatoire.",
      });
    }

    if (hasPrice && (unitPrice === null || unitPrice < 0)) {
      addBlockingIssue(issues, {
        sheet: PRODUCTS_SHEET,
        row: rowNumber,
        column: "prix_reference_ht",
        code: "PRODUCT_PRICE_INVALID",
        message: "Le prix de référence HT doit être un nombre supérieur ou egal a 0.",
      });
    }

    if (issues.length !== rowIssuesBefore) return;

    const normalized = normalizedReference(reference);
    const firstRow = referenceRows.get(normalized);
    if (firstRow !== undefined) {
      addBlockingIssue(issues, {
        sheet: PRODUCTS_SHEET,
        row: rowNumber,
        column: "reference",
        code: "PRODUCT_REFERENCE_COLLISION",
        message: `La référence \"${reference}\" entre en collision, sans distinction de casse, avec la ligne ${firstRow}.`,
      });
      return;
    }
    referenceRows.set(normalized, rowNumber);

    products.push({
      reference,
      designation,
      family: options.legacyFamily ? null : optionalText(row[2]),
      product_type: optionalText(row[3]),
      material: optionalText(row[4]),
      grade: optionalText(row[5]),
      dimensions: optionalText(row[6]),
      standard: optionalText(row[7]),
      unit,
      unit_price_cents: unitPrice === null ? null : Math.round(unitPrice * 100),
      is_active: true,
    });
  });

  if (legacyFamilies > 0) {
    issues.push({
      sheet: PRODUCTS_SHEET,
      row: null,
      column: "famille",
      code: "LEGACY_FAMILY_IGNORED",
      message: `Ce fichier suit un ancien gabarit : sa colonne "famille" n'est plus reprise (${legacyFamilies} ligne${legacyFamilies > 1 ? "s" : ""}). La famille des produits déjà au catalogue est conservée. Utilisez le gabarit 3.0 pour la renseigner.`,
      blocking: false,
    });
  }

  return products;
}

function parsePrices(
  rows: WorkbookCell[][],
  issues: ProductPriceTemplateIssue[],
  xlsx: XlsxModule,
  onExampleRow: () => void
): SupplierPriceTemplateRow[] {
  const prices: SupplierPriceTemplateRow[] = [];
  const priceKeys = new Map<string, number>();

  rows.slice(1).forEach((row, index) => {
    const rowNumber = index + 2;
    if (isEmptyRow(row)) return;

    const productReference = textValue(row[0]);
    if (isTemplateExampleReference(productReference)) {
      onExampleRow();
      return;
    }
    const supplierName = textValue(row[1]);
    const unitPrice = parseLocalizedNumber(row[3]);
    const unit = textValue(row[4]) || "u";
    const rawCurrency = textValue(row[5]);
    const currency = (rawCurrency || "EUR").toUpperCase();
    const validFrom = parseDate(row[6], xlsx);
    const rawMinQuantity = textValue(row[7]);
    const minQuantity = rawMinQuantity === "" ? 1 : parseLocalizedNumber(row[7]);
    const rowIssuesBefore = issues.length;

    if (!productReference) {
      addBlockingIssue(issues, {
        sheet: PRICES_SHEET,
        row: rowNumber,
        column: "reference_produit",
        code: "PRICE_PRODUCT_REFERENCE_REQUIRED",
        message: "La référence produit est obligatoire.",
      });
    }

    if (!supplierName) {
      addBlockingIssue(issues, {
        sheet: PRICES_SHEET,
        row: rowNumber,
        column: "fournisseur",
        code: "PRICE_SUPPLIER_REQUIRED",
        message: "Le fournisseur est obligatoire.",
      });
    }

    if (textValue(row[3]) === "" || unitPrice === null || unitPrice <= 0) {
      addBlockingIssue(issues, {
        sheet: PRICES_SHEET,
        row: rowNumber,
        column: "prix_unitaire_ht",
        code: "SUPPLIER_PRICE_INVALID",
        message: "Le prix fournisseur HT doit être un nombre strictement supérieur a 0.",
      });
    }

    if (!/^[A-Z]{3}$/.test(currency)) {
      addBlockingIssue(issues, {
        sheet: PRICES_SHEET,
        row: rowNumber,
        column: "devise",
        code: "PRICE_CURRENCY_INVALID",
        message: "La devise doit contenir exactement 3 lettres (par exemple EUR).",
      });
    }

    if (textValue(row[6]) === "" || validFrom === null) {
      addBlockingIssue(issues, {
        sheet: PRICES_SHEET,
        row: rowNumber,
        column: "date_prix",
        code: "PRICE_DATE_INVALID",
        message: "La date du prix est obligatoire et doit respecter le format YYYY-MM-DD.",
      });
    }

    if (minQuantity === null || minQuantity <= 0) {
      addBlockingIssue(issues, {
        sheet: PRICES_SHEET,
        row: rowNumber,
        column: "quantite_minimale",
        code: "PRICE_MIN_QUANTITY_INVALID",
        message: "La quantité minimale doit être un nombre strictement supérieur a 0.",
      });
    }

    if (
      issues.length === rowIssuesBefore &&
      productReference &&
      supplierName &&
      unitPrice !== null &&
      validFrom !== null &&
      minQuantity !== null
    ) {
      const duplicateKey = [
        normalizedReference(productReference),
        supplierName.toLocaleLowerCase("fr-FR"),
        currency,
        validFrom,
        String(minQuantity),
      ].join("|");
      const firstRow = priceKeys.get(duplicateKey);
      if (firstRow !== undefined) {
        addBlockingIssue(issues, {
          sheet: PRICES_SHEET,
          row: rowNumber,
          column: null,
          code: "SUPPLIER_PRICE_DUPLICATE",
          message: `Ce tarif fournisseur est déjà present à la ligne ${firstRow}.`,
        });
      } else {
        priceKeys.set(duplicateKey, rowNumber);
      }
    }

    if (
      issues.length !== rowIssuesBefore ||
      unitPrice === null ||
      validFrom === null ||
      minQuantity === null
    ) {
      return;
    }

    prices.push({
      product_reference: productReference,
      supplier_name: supplierName,
      supplier_sku: optionalText(row[2]),
      unit_price_cents: Math.round(unitPrice * 100),
      unit,
      currency,
      valid_from: validFrom,
      min_quantity: minQuantity,
      source_url: optionalText(row[8]),
      comment: optionalText(row[9]),
    });
  });

  return prices;
}

export async function parseProductPriceTemplateWorkbook(
  input: ArrayBuffer
): Promise<ProductPriceTemplateParseResult> {
  const xlsx = await import("xlsx");
  const workbook = xlsx.read(new Uint8Array(input), {
    type: "array",
    cellDates: true,
  });
  const issues: ProductPriceTemplateIssue[] = [];
  let version: string | null = null;
  let products: ProductTemplateRow[] = [];
  let prices: SupplierPriceTemplateRow[] = [];
  let ignoredExampleRows = 0;
  const onExampleRow = () => {
    ignoredExampleRows += 1;
  };

  const instructionsSheet = workbook.Sheets[INSTRUCTIONS_SHEET];
  if (!instructionsSheet) {
    addBlockingIssue(issues, {
      sheet: INSTRUCTIONS_SHEET,
      row: null,
      column: null,
      code: "SHEET_MISSING",
      message: `La feuille \"${INSTRUCTIONS_SHEET}\" est absente.`,
    });
  } else {
    version = textValue(instructionsSheet.B2?.v as WorkbookCell) || null;
    const isSupportedVersion =
      version !== null &&
      (SUPPORTED_TEMPLATE_VERSIONS as readonly string[]).includes(version);
    if (!isSupportedVersion) {
      addBlockingIssue(issues, {
        sheet: INSTRUCTIONS_SHEET,
        row: 2,
        column: "B",
        code: "TEMPLATE_VERSION_INVALID",
        message: `Version de template invalide : ${version ?? "absente"}. Versions acceptées : ${SUPPORTED_TEMPLATE_VERSIONS.join(", ")}.`,
      });
    }
  }

  const productsSheet = workbook.Sheets[PRODUCTS_SHEET];
  if (!productsSheet) {
    addBlockingIssue(issues, {
      sheet: PRODUCTS_SHEET,
      row: null,
      column: null,
      code: "SHEET_MISSING",
      message: `La feuille \"${PRODUCTS_SHEET}\" est absente.`,
    });
  } else {
    const rows = validateHeaders(
      productsSheet,
      PRODUCTS_SHEET,
      [PRODUCT_HEADERS, LEGACY_PRODUCT_HEADERS_V2, LEGACY_PRODUCT_HEADERS_V1],
      issues,
      xlsx
    );
    if (rows) {
      // The header row tells the meaning of « famille », whatever the version cell says.
      const legacyFamily = textValue(rows[0]?.[3]) !== "type";
      products = parseProducts(rows, issues, { legacyFamily, onExampleRow });
    }
  }

  const pricesSheet = workbook.Sheets[PRICES_SHEET];
  if (!pricesSheet) {
    addBlockingIssue(issues, {
      sheet: PRICES_SHEET,
      row: null,
      column: null,
      code: "SHEET_MISSING",
      message: `La feuille \"${PRICES_SHEET}\" est absente.`,
    });
  } else {
    const rows = validateHeaders(
      pricesSheet,
      PRICES_SHEET,
      [PRICE_HEADERS],
      issues,
      xlsx
    );
    if (rows) prices = parsePrices(rows, issues, xlsx, onExampleRow);
  }

  return {
    products,
    prices,
    issues,
    hasBlockingIssues: issues.some((issue) => issue.blocking),
    version,
    ignoredExampleRows,
  };
}
