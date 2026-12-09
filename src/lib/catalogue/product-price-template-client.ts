export const TEMPLATE_VERSION = "3.0";
/**
 * Le gabarit v1 portait une colonne "tva" par produit, aujourd'hui sans usage. Les gabarits v1 et v2 portaient
 * une famille en texte libre et une colonne "type_produit" : depuis le v3, "famille" nomme une famille du
 * catalogue de l'entreprise et la colonne s'appelle "type". Ils restent acceptes a l'import pour ne pas
 * invalider les fichiers deja remplis ; leur famille n'est plus reprise.
 */
export const SUPPORTED_TEMPLATE_VERSIONS = ["1.0", "2.0", "3.0"] as const;
export const TEMPLATE_FILE_URL = "/templates/hex-bc-produits-tarifs-v3.xlsx";
/** Les lignes d'exemple du gabarit : leur reference commence ainsi, et l'import les ignore. */
export const TEMPLATE_EXAMPLE_PREFIX = "EXEMPLE-";

export function isTemplateExampleReference(reference: string): boolean {
  return reference.trim().toUpperCase().startsWith(TEMPLATE_EXAMPLE_PREFIX);
}

export type ProductPriceTemplateSheet =
  | "Mode d'emploi"
  | "Produits"
  | "Tarifs fournisseurs";

export type ProductTemplateRow = {
  reference: string;
  designation: string;
  /** Nom d'une famille du catalogue de l'entreprise (un type de fourniture), tel que saisi. */
  family: string | null;
  product_type: string | null;
  material: string | null;
  grade: string | null;
  dimensions: string | null;
  standard: string | null;
  unit: string | null;
  unit_price_cents: number | null;
  is_active: true;
};

export type SupplierPriceTemplateRow = {
  product_reference: string;
  supplier_name: string;
  supplier_sku: string | null;
  unit_price_cents: number;
  unit: string;
  currency: string;
  valid_from: string;
  min_quantity: number;
  source_url: string | null;
  comment: string | null;
};

export type ProductPriceTemplateIssue = {
  sheet: ProductPriceTemplateSheet;
  row: number | null;
  column: string | null;
  code: string;
  message: string;
  blocking: boolean;
};

export type ProductPriceTemplateParseResult = {
  products: ProductTemplateRow[];
  prices: SupplierPriceTemplateRow[];
  issues: ProductPriceTemplateIssue[];
  hasBlockingIssues: boolean;
  version: string | null;
  /** Lignes d'exemple du gabarit laissees dans le fichier, ignorees. */
  ignoredExampleRows: number;
};

export type TemplateProductChange = {
  field: string;
  before: string | number | null;
  after: string | number | null;
};

export type TemplateSupplierPricePreview = {
  /** « excluded »: the line names a supplier, or a product whose family, the catalogue does not have; it is not imported. */
  kind: "create" | "skip" | "blocked" | "excluded";
  current_cents: number | null;
  current_unit: string | null;
  message: string | null;
};

/** A name of the file the active company's catalogue does not have, and how many lines it leaves out. */
export type TemplateUnresolvedName = {
  name: string;
  product_lines: number;
  price_lines: number;
};

export type ProductPriceTemplatePreview = {
  fingerprint: string;
  products: Array<{
    reference: string;
    designation: string;
    /** « excluded »: its family is not in the catalogue; the product and its supplier prices are not imported. */
    kind: "create" | "update" | "unchanged" | "excluded";
    changes: TemplateProductChange[];
    price_proposal: { current_cents: number; proposed_cents: number } | null;
    /** Why the product is not imported, for an excluded one. */
    message?: string;
  }>;
  price_count: number;
  prices: TemplateSupplierPricePreview[];
  /** What the import leaves out. Creating these names, then comparing again, brings their lines back. */
  unresolved: {
    suppliers: TemplateUnresolvedName[];
    families: TemplateUnresolvedName[];
  };
  /** Same rules as POST /api/suppliers (administrators and engineers) and POST /api/catalogue/supply-types (administrators). */
  can_create_suppliers: boolean;
  can_create_families: boolean;
};

export type ProductPriceTemplateImportSummary = {
  created_products: number;
  updated_products: number;
  created_prices: number;
  /** Supplier prices of the file already in the catalogue (same date and threshold), kept as they are. */
  skipped_prices: number;
  /** Lines left out because the catalogue has no such family or supplier, as listed by the preview. */
  excluded_products: number;
  excluded_prices: number;
  /** The import's batch in the history: it can be undone, and the products page filters on it. */
  batch_id: string;
};

/** The key that matches a product reference of the template with a catalogue product: trimmed, lower case (fr-FR). */
export function normalizedReference(value: string): string {
  return value.trim().toLocaleLowerCase("fr-FR");
}
