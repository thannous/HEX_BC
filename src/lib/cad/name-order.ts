// The CAD exports use an exact spelling tie-breaker. IFC storeys and
// networks use the accent-sensitive display order and keep their own ties.
const base = new Intl.Collator("fr", { numeric: true, sensitivity: "base" }).compare;
export const byName = (a: string, b: string) => a === b ? 0 : base(a, b) || (a < b ? -1 : 1);
export const byDisplayName = new Intl.Collator("fr", { numeric: true }).compare;
