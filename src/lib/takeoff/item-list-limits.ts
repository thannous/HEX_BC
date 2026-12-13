/** Bounds of the stored list, the database's own (its table checks and its write function). */
export const ITEM_LIST_LIMITS = { items: 10_000, label: 4_000, unit: 32, basis: 300, qualifier: 120, originBytes: 65_536 } as const;
