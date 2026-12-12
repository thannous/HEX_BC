/** Scalars and references read from a STEP line, with bounded text for the screen. */
const MAX_TEXT = 200;

export const fieldValue = (field: unknown): unknown => (field !== null && typeof field === "object" && "value" in field ? (field as { value: unknown }).value : undefined);

export function numberOf(field: unknown): number | null {
  const value = fieldValue(field);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function textOf(field: unknown, limit = MAX_TEXT): string {
  const value = fieldValue(field);
  return typeof value === "string" ? value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, limit).trimEnd() : "";
}

export function refOf(field: unknown): number | null {
  const value = fieldValue(field);
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

export function refsOf(field: unknown): number[] {
  if (!Array.isArray(field)) return [];
  const refs: number[] = [];
  for (const entry of field) {
    const ref = refOf(entry);
    if (ref !== null) refs.push(ref);
  }
  return refs;
}
