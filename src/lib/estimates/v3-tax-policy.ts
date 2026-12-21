const TAX_RATE_FORMAT = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });

/** « 20 », « 5,5 », « 2,1 » : taux de TVA en pourcentage fr-FR. */
export function formatEstimateV3TaxRate(rateBp: number): string {
  return TAX_RATE_FORMAT.format(rateBp / 100);
}

/** Same test as freeze_estimate_v3_snapshot, for approval and document freeze.
 * Keep historical line rates. A zero stored in reverse charge is not a new
 * choice in the tenant's ordinary VAT list. */
export function isV3TaxRateAllowed(rateBp: number, allowed: readonly number[], reverseCharge: boolean) {
  return (reverseCharge && rateBp === 0) || allowed.includes(rateBp);
}

export type TaxRateIssue = { id: string; title: string; rateBp: number };

type Line = {
  item_type: string;
  pricing_status?: string | null;
  id: string;
  title: string | null;
  tax_rate_bp: number | null;
};

export function findV3TaxRateIssues(
  version: { contractor_role?: string | null; tax_rate_bp: number },
  items: readonly Line[],
  allowed: readonly number[],
): TaxRateIssue[] {
  const reverseCharge = version.contractor_role === "subcontractor";
  return items.flatMap((item) => {
    if (item.item_type !== "line" || (item.pricing_status ?? "priced") !== "priced") return [];
    const rateBp = item.tax_rate_bp ?? version.tax_rate_bp;
    if (isV3TaxRateAllowed(rateBp, allowed, reverseCharge)) return [];
    return [{ id: item.id, title: item.title?.trim() || "Ligne sans désignation", rateBp }];
  });
}
