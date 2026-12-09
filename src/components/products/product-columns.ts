/**
 * The columns of the products table and the choice of those shown, kept in the person's browser only (owner's
 * request of 2026-12-09). Référence and Désignation are always shown; the default set is the table as it was before
 * the chooser, so nothing changes for someone who never opens it.
 */

export type ProductColumnId =
  | "reference"
  | "designation"
  | "characteristics"
  | "family"
  | "type"
  | "material"
  | "grade"
  | "dimensions"
  | "standard"
  | "unit"
  | "referencePrice"
  | "price"
  | "supplierPrices"
  | "freshness"
  | "validation"
  | "status"
  | "updatedAt";

export type ProductColumn = {
  id: ProductColumnId;
  /** The column header. */
  label: string;
  /** The chooser's wording when the header alone is ambiguous. */
  menuLabel?: string;
  /** Always shown: not offered to hide. */
  fixed?: boolean;
  /** The catalogue page's sort (`sort` in the URL) its header applies; a plain header without one. */
  sortKey?: string;
};

/** Every column, in the order of the table. */
export const PRODUCT_COLUMNS: readonly ProductColumn[] = [
  { id: "reference", label: "Référence", fixed: true, sortKey: "reference" },
  { id: "designation", label: "Désignation", fixed: true, sortKey: "designation" },
  { id: "characteristics", label: "Caractéristiques", menuLabel: "Caractéristiques (résumé)" },
  { id: "family", label: "Famille", sortKey: "supply_type_name" },
  { id: "type", label: "Type" },
  { id: "material", label: "Matière" },
  { id: "grade", label: "Nuance" },
  { id: "dimensions", label: "Dimensions" },
  { id: "standard", label: "Norme" },
  { id: "unit", label: "Unité" },
  { id: "referencePrice", label: "Prix de référence" },
  { id: "price", label: "Prix", menuLabel: "Prix (détail et provenance)", sortKey: "unit_price_cents" },
  { id: "supplierPrices", label: "Tarifs fournisseurs" },
  { id: "freshness", label: "État", menuLabel: "État du prix" },
  { id: "validation", label: "Validation" },
  { id: "status", label: "Statut" },
  { id: "updatedAt", label: "Dernière mise à jour", sortKey: "updated_at" },
];

const OPTIONAL_IDS = new Set<ProductColumnId>(
  PRODUCT_COLUMNS.filter((column) => !column.fixed).map((column) => column.id),
);

/** The optional columns shown until the person chooses: the table before the chooser. */
export const DEFAULT_PRODUCT_COLUMNS: readonly ProductColumnId[] = ["characteristics", "price", "freshness"];

/** Bumped when a change of columns would make a stored choice mean something else. */
const STORAGE_VERSION = 1;
const STORAGE_PREFIX = `mergeone:products-columns:v${STORAGE_VERSION}`;

/** The key of one person's choice in one company; without a session (tests), the unscoped prefix. */
export function productColumnsStorageKey(profileId?: string, tenantId?: string | null) {
  return profileId === undefined ? STORAGE_PREFIX : `${STORAGE_PREFIX}:${profileId}:${tenantId ?? "none"}`;
}

/** The given optional ids, known ones only, once each, in the table's order. */
function inTableOrder(ids: Iterable<unknown>): Set<ProductColumnId> {
  const wanted = new Set(ids);
  return new Set(
    PRODUCT_COLUMNS.filter((column) => OPTIONAL_IDS.has(column.id) && wanted.has(column.id)).map((column) => column.id),
  );
}

export function defaultProductColumns(): Set<ProductColumnId> {
  return new Set(DEFAULT_PRODUCT_COLUMNS);
}

export function isDefaultProductColumns(visible: ReadonlySet<ProductColumnId>) {
  const optional = inTableOrder(visible);
  return optional.size === DEFAULT_PRODUCT_COLUMNS.length && DEFAULT_PRODUCT_COLUMNS.every((id) => optional.has(id));
}

/** The optional columns a stored value shows; the default set when nothing usable is stored. */
export function parseProductColumns(raw: string | null): Set<ProductColumnId> {
  if (raw === null) return defaultProductColumns();
  try {
    const parsed: unknown = JSON.parse(raw);
    const columns = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { columns?: unknown }).columns
      : undefined;
    return Array.isArray(columns) ? inTableOrder(columns) : defaultProductColumns();
  } catch {
    return defaultProductColumns();
  }
}

/** The value to store; null (nothing stored) for the default set. */
export function serializeProductColumns(visible: ReadonlySet<ProductColumnId>): string | null {
  if (isDefaultProductColumns(visible)) return null;
  return JSON.stringify({ columns: [...inTableOrder(visible)] });
}
