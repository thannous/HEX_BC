export const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DATE_ONLY_PARTS = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDateOnly(value: string): boolean {
  if (!DATE_ONLY_PATTERN.test(value)) return false;

  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return false;

  return parsed.toISOString().slice(0, 10) === value;
}

/** « JJ/MM/AAAA » of a written `AAAA-MM-JJ`, copied digit by digit; null for anything else. */
export function frenchDateOnly(value: string | null | undefined): string | null {
  const match = value ? DATE_ONLY_PARTS.exec(value) : null;
  return match ? `${match[3]}/${match[2]}/${match[1]}` : null;
}
