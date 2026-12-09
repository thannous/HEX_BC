/**
 * The columns of a data table and the choice of those shown, kept in the person's browser only. Some columns are
 * always shown (`fixed`); the others are offered in « Colonnes », a default set shown until the person chooses.
 */

export type TableColumn<Id extends string> = {
  id: Id;
  /** The column header. */
  label: string;
  /** The chooser's wording when the header alone is ambiguous. */
  menuLabel?: string;
  /** Always shown: not offered to hide. */
  fixed?: boolean;
  /** The list's sort (`sort` in the URL) its header applies; a plain header without one. */
  sortKey?: string;
};

export type TableColumnsConfig<Id extends string> = {
  /** Every column, in the order of the table. */
  columns: readonly TableColumn<Id>[];
  /** The optional columns shown until the person chooses. */
  defaults: readonly Id[];
  /** The key of one person's choice in one company; without a session (tests), an unscoped key. */
  storageKey: (profileId?: string, tenantId?: string | null) => string;
  /** A choice saved under an earlier version, read once when no current choice is stored. */
  legacy?: {
    storageKey: (profileId?: string, tenantId?: string | null) => string;
    migrate: (raw: string | null) => Set<Id>;
  };
};

/** `prefix` alone without a session, else `prefix:profile:tenant`. */
export function scopedStorageKey(prefix: string, profileId?: string, tenantId?: string | null) {
  return profileId === undefined ? prefix : `${prefix}:${profileId}:${tenantId ?? "none"}`;
}

function optionalIds<Id extends string>(config: TableColumnsConfig<Id>) {
  return new Set<Id>(config.columns.filter((column) => !column.fixed).map((column) => column.id));
}

/** The given optional ids, known ones only, once each, in the table's order. */
export function columnsInTableOrder<Id extends string>(config: TableColumnsConfig<Id>, ids: Iterable<unknown>): Set<Id> {
  const wanted = new Set(ids);
  const optional = optionalIds(config);
  return new Set(
    config.columns.filter((column) => optional.has(column.id) && wanted.has(column.id)).map((column) => column.id),
  );
}

export function defaultColumns<Id extends string>(config: TableColumnsConfig<Id>): Set<Id> {
  return new Set(config.defaults);
}

export function isDefaultColumns<Id extends string>(config: TableColumnsConfig<Id>, visible: ReadonlySet<Id>) {
  const optional = columnsInTableOrder(config, visible);
  return optional.size === config.defaults.length && config.defaults.every((id) => optional.has(id));
}

/** The `columns` array of a stored value; undefined when the value cannot be read as a choice. */
export function readStoredColumnIds(raw: string): unknown[] | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    const columns = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { columns?: unknown }).columns
      : undefined;
    return Array.isArray(columns) ? columns : undefined;
  } catch {
    return undefined;
  }
}

/** The optional columns a stored value shows; the default set when nothing usable is stored. */
export function parseColumns<Id extends string>(config: TableColumnsConfig<Id>, raw: string | null): Set<Id> {
  if (raw === null) return defaultColumns(config);
  const columns = readStoredColumnIds(raw);
  return columns ? columnsInTableOrder(config, columns) : defaultColumns(config);
}

/** The value to store; null (nothing stored) for the default set. */
export function serializeColumns<Id extends string>(config: TableColumnsConfig<Id>, visible: ReadonlySet<Id>): string | null {
  if (isDefaultColumns(config, visible)) return null;
  return JSON.stringify({ columns: [...columnsInTableOrder(config, visible)] });
}

/** The columns a table shows, fixed ones and the chosen optional ones, in the table's order. */
export function shownColumns<Id extends string>(config: TableColumnsConfig<Id>, visible: ReadonlySet<Id>) {
  return config.columns.filter((column) => column.fixed || visible.has(column.id));
}
