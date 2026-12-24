import { restoreNeutralizedText } from "@/lib/catalogue/mergeone-workbook-format";
import { matchSupplyTypeByName } from "@/lib/catalogue/supply-types";
import { countSeparators, ROW_PAST_HEADINGS, rowsPastHeadings, splitDelimited } from "@/lib/text/delimited";
import { stripAccents } from "@/lib/text/fold";

export type ProductCsvRow = {
  reference: string | null;
  designation: string;
  /** The company's family (supply type) the row names, or null when it names none. */
  supply_type_id: string | null;
  /** That family's name in the catalogue, for the preview; not a column of the article. */
  family: string | null;
  product_type: string | null;
  material: string | null;
  grade: string | null;
  dimensions: string | null;
  standard: string | null;
  unit: string;
  unit_price_cents: number;
  is_active: true;
};

export type RejectedProductCsvRow = {
  line: number;
  designation: string;
  reasons: string[];
};

export type ProductCsvParseResult = {
  delimiter: "," | ";";
  acceptedRows: ProductCsvRow[];
  rejectedRows: RejectedProductCsvRow[];
  ignoredColumns: string[];
};

type ProductField =
  | "reference"
  | "designation"
  | "family"
  | "product_type"
  | "material"
  | "grade"
  | "dimensions"
  | "standard"
  | "unit"
  | "unit_price";

const HEADER_ALIASES: Record<string, ProductField> = {
  reference: "reference",
  ref: "reference",
  sku: "reference",
  designation: "designation",
  description: "designation",
  nom: "designation",
  name: "designation",
  // The family is one of the company's supply types. The former free-text « catégorie » is no longer read.
  famille: "family",
  family: "family",
  product_type: "product_type",
  type_produit: "product_type",
  type_de_produit: "product_type",
  type_article: "product_type",
  type_d_article: "product_type",
  type: "product_type",
  material: "material",
  matiere: "material",
  grade: "grade",
  nuance: "grade",
  dimension: "dimensions",
  dimensions: "dimensions",
  standard: "standard",
  norme: "standard",
  unit: "unit",
  unite: "unit",
  unit_price: "unit_price",
  unit_price_ht: "unit_price",
  prix_unitaire: "unit_price",
  prix_unitaire_ht: "unit_price",
  prix_ht: "unit_price",
};

function normalizeHeader(value: string): string {
  return stripAccents(value.replace(/^\uFEFF/, ""))
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function detectDelimiter(text: string): "," | ";" {
  const [semicolons = 0, commas = 0] = countSeparators(text, [";", ","], 1)[0] ?? [];
  return semicolons > commas ? ";" : ",";
}

function parseLocalizedNumber(value: string): number | null {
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

function optionalValue(value: string | undefined): string | null {
  return value?.trim() || null;
}

/**
 * `supplyTypes` are the families of the active company: a row naming a family that is not one of them is
 * rejected, so that no article is filed under a family the catalogue does not have.
 */
export function parseProductCsv(
  text: string,
  supplyTypes: ReadonlyArray<{ id: string; name: string }> = [],
): ProductCsvParseResult {
  if (!text.trim()) {
    throw new Error("Le fichier CSV est vide.");
  }

  const delimiter = detectDelimiter(text);
  const headers = splitDelimited(text, delimiter, 1).rows[0] ?? [];
  const mappedHeaders = new Map<ProductField, number>();
  const ignoredColumns: string[] = [];

  headers.forEach((header, index) => {
    const field = HEADER_ALIASES[normalizeHeader(header)];
    if (!field) {
      if (header.trim()) ignoredColumns.push(header.trim());
      return;
    }
    if (!mappedHeaders.has(field)) mappedHeaders.set(field, index);
  });

  if (!mappedHeaders.has("designation")) {
    throw new Error("La colonne obligatoire désignation (ou designation/description/nom) est absente.");
  }
  // Split once the headings are known: a file separated otherwise is told of its columns, not of its quotes.
  const records = splitDelimited(text, delimiter).rows;

  const acceptedRows: ProductCsvRow[] = [];
  const rejectedRows: RejectedProductCsvRow[] = [];
  const seenReferences = new Set<string>();
  const pastHeadings = rowsPastHeadings(records, 0);

  records.slice(1).forEach((record, rowIndex) => {
    if (record.every((cell) => !cell.trim())) return;

    const getValue = (field: ProductField) => {
      const index = mappedHeaders.get(field);
      return index === undefined ? "" : restoreNeutralizedText(record[index] ?? "");
    };
    const line = rowIndex + 2;
    const designation = getValue("designation").trim();
    const reference = optionalValue(getValue("reference"));
    const unitPriceRaw = getValue("unit_price").trim();
    if (pastHeadings.has(rowIndex + 1)) {
      rejectedRows.push({ line, designation, reasons: [ROW_PAST_HEADINGS] });
      return;
    }
    const reasons: string[] = [];

    if (!designation) reasons.push("Désignation obligatoire");

    const normalizedReference = reference?.toLocaleLowerCase("fr-FR") ?? null;
    if (normalizedReference && seenReferences.has(normalizedReference)) {
      reasons.push("Référence en double dans le fichier");
    }

    const parsedPrice = unitPriceRaw ? parseLocalizedNumber(unitPriceRaw) : 0;
    if (parsedPrice === null || parsedPrice < 0) {
      reasons.push("Prix unitaire HT invalide");
    }

    const familyName = optionalValue(getValue("family"));
    const family = familyName ? matchSupplyTypeByName(supplyTypes, familyName) : null;
    if (family?.status === "unknown") reasons.push(`Famille inconnue du catalogue : « ${familyName} »`);
    if (family?.status === "ambiguous") reasons.push(`Famille ambiguë dans le catalogue : « ${familyName} »`);

    if (reasons.length > 0 || parsedPrice === null) {
      rejectedRows.push({ line, designation, reasons });
      return;
    }

    if (normalizedReference) seenReferences.add(normalizedReference);
    acceptedRows.push({
      reference,
      designation,
      supply_type_id: family?.status === "found" ? family.id : null,
      family: family?.status === "found" ? family.name : null,
      product_type: optionalValue(getValue("product_type")),
      material: optionalValue(getValue("material")),
      grade: optionalValue(getValue("grade")),
      dimensions: optionalValue(getValue("dimensions")),
      standard: optionalValue(getValue("standard")),
      unit: optionalValue(getValue("unit")) ?? "u",
      unit_price_cents: Math.round(parsedPrice * 100),
      is_active: true,
    });
  });

  return { delimiter, acceptedRows, rejectedRows, ignoredColumns };
}
