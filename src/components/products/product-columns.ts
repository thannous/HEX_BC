/**
 * The columns of the products table and the choice of those shown, kept in the person's browser only (owner's
 * request of 2026-12-09). Référence and Désignation are always shown; by default the table shows the article and its
 * one reference price: Caractéristiques, Prix de référence (amount, source, « Examiner ») and État du prix.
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
  | "price"
  | "supplierPrices"
  | "freshness"
  | "suppliers"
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
  { id: "price", label: "Prix de référence", sortKey: "unit_price_cents" },
  { id: "supplierPrices", label: "Tarifs fournisseurs" },
  { id: "freshness", label: "État du prix" },
  { id: "suppliers", label: "Fournisseurs" },
  { id: "validation", label: "Validation" },
  { id: "status", label: "Statut" },
  { id: "updatedAt", label: "Dernière mise à jour", sortKey: "updated_at" },
];

const OPTIONAL_IDS = new Set<ProductColumnId>(
  PRODUCT_COLUMNS.filter((column) => !column.fixed).map((column) => column.id),
);

/** The optional columns shown until the person chooses. */
export const DEFAULT_PRODUCT_COLUMNS: readonly ProductColumnId[] = ["characteristics", "price", "freshness"];

/**
 * Bumped when a change of columns would make a stored choice mean something else. v2 (2026-12-09): « Prix » became
 * « Prix de référence » and « État » the reference price's « État du prix »; the plain « Prix de référence » column
 * (referencePrice) was folded into it.
 */
const STORAGE_VERSION = 2;
const storagePrefix = (version: number) => `mergeone:products-columns:v${version}`;

function storageKey(version: number, profileId?: string, tenantId?: string | null) {
  const prefix = storagePrefix(version);
  return profileId === undefined ? prefix : `${prefix}:${profileId}:${tenantId ?? "none"}`;
}

/** The key of one person's choice in one company; without a session (tests), the unscoped prefix. */
export function productColumnsStorageKey(profileId?: string, tenantId?: string | null) {
  return storageKey(STORAGE_VERSION, profileId, tenantId);
}

/** The key of the same choice saved before v2, read once when no v2 choice is stored. */
export function legacyProductColumnsStorageKey(profileId?: string, tenantId?: string | null) {
  return storageKey(1, profileId, tenantId);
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

/**
 * The optional columns a v1 choice shows now: its columns that still exist (the plain « Prix de référence » as the
 * one it was folded into), plus the default columns, which changed meaning and must not stay hidden by an old choice.
 */
export function migrateLegacyProductColumns(raw: string | null): Set<ProductColumnId> {
  if (raw === null) return defaultProductColumns();
  let columns: unknown;
  try {
    const parsed: unknown = JSON.parse(raw);
    columns = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { columns?: unknown }).columns
      : undefined;
  } catch {
    return defaultProductColumns();
  }
  if (!Array.isArray(columns)) return defaultProductColumns();
  const kept = columns.map((id) => (id === "referencePrice" ? "price" : id));
  return inTableOrder([...kept, ...DEFAULT_PRODUCT_COLUMNS]);
}

/** The value to store; null (nothing stored) for the default set. */
export function serializeProductColumns(visible: ReadonlySet<ProductColumnId>): string | null {
  if (isDefaultProductColumns(visible)) return null;
  return JSON.stringify({ columns: [...inTableOrder(visible)] });
}
