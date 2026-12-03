/**
 * How a sale packaging reads on screen, without zod: material request lines load this module, and packagings.ts,
 * which builds the packaging schemas, re-exports it.
 */
import { formatDecimalInput } from "@/lib/numeric-input/parsers";

const UNIT_LABELS: Record<string, string> = { m2: "m²", m3: "m³" };

/** The article's unit as the form shows it. */
export function packagingUnitLabel(unit: string | null | undefined): string {
  const trimmed = unit?.trim() ?? "";
  return UNIT_LABELS[trimmed] ?? trimmed;
}

/** « Barre de 6 ml », « Touret de 100 ml », « Boîte de 2,5 kg ». */
export function describePackaging(packaging: { label: string; quantity: number }, unit: string | null | undefined) {
  const unitLabel = packagingUnitLabel(unit);
  const amount = formatDecimalInput(packaging.quantity);
  return `${packaging.label} de ${amount}${unitLabel ? ` ${unitLabel}` : ""}`;
}
