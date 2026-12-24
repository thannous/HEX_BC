import { Card } from "@/components/ui/card";
import type { EstimateItem } from "@/lib/estimates/editor-items";
import {
  ESTIMATE_V3_PRICING_STATUS_OPTIONS,
  formatEstimateV3TaxRate,
  formatEstimateV3UnitLabel,
  type EstimateV3SummaryView,
} from "@/lib/estimates/v3-editor";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import { displayUnit } from "@/lib/units/display";
import { EstimateV3LineRows, type DraftLineText } from "./EstimateV3LineRows";
import reading from "@/components/estimates/estimate-reading.module.css";

/**
 * Lot 2, sous-lot 2.6 - lecture d'une v3 sur sa fiche (conception §14 « 2.6 », D7, D8). Montants
 * stockés seulement (aucun recalcul : ils sont vérifiés à chaque sauvegarde par
 * `estimate_v3_assert_draft`, D12, puis figés à l'émission) ; TVA par taux. Depuis 2.7, le document
 * client v3 (lignes brutes, contrat client 2) s'imprime par `EstimateV3PrintPage` et s'émet comme
 * une v1 : cette carte ne le remplace pas.
 */

const STATUS_LABELS = new Map(ESTIMATE_V3_PRICING_STATUS_OPTIONS.map((option) => [option.value, option.label]));

type Line = Pick<
  EstimateItem,
  "id" | "item_type" | "title" | "unit_code" | "pricing_status" | "quantity" | "tax_rate_bp" | "pu_ht_cents" | "line_total_ht_cents"
>;

/** The totals of the version, on their own above its columns: they are read first on every screen. */
export function EstimateV3DraftTotals({
  summary,
  currency,
}: Readonly<{ summary: EstimateV3SummaryView; currency: SupportedEstimateCurrency }>) {
  const money = (cents: number) => formatCurrency(cents, currency);
  const discounted = summary.discountAppliedCents !== 0;
  const rounded = summary.commercialRoundingCents > 0;
  // One line per fact: no gross total without a deduction, no total of VAT beside its only rate.
  const rows: Array<{ label: string; value: string; primary?: boolean }> = [
    ...(discounted || rounded ? [{ label: "HT brut", value: money(summary.grossHtCents) }] : []),
    ...(discounted ? [{ label: "Remise commerciale", value: money(-summary.discountAppliedCents) }] : []),
    ...(rounded ? [{ label: "Arrondi commercial", value: money(-summary.commercialRoundingCents) }] : []),
    { label: "HT net", value: money(summary.totalHtCents), primary: true },
    // Under reverse charge the lines keep their rates and the client owes the tax: the rates would read as a wrong sum.
    ...(summary.reverseCharge
      ? [{ label: "TVA en autoliquidation", value: money(summary.totalTaxCents) }]
      : [
        ...summary.taxByRate.map((row) => ({
          label: `TVA ${formatEstimateV3TaxRate(row.rateBp)} % sur ${money(row.baseCents)}`,
          value: money(row.taxCents),
        })),
        ...(summary.taxByRate.length === 1 ? [] : [{ label: "TVA", value: money(summary.totalTaxCents) }]),
      ]),
    { label: "TTC à payer", value: money(summary.payableTtcCents) },
  ];
  return (
    <Card>
      <dl className={reading.totals} aria-label="Totaux du devis" data-testid="estimate-v3-draft-totals">
        {rows.map((row) => (
          <div key={row.label} className={row.primary ? reading.primaryTotal : undefined}>
            <dt className={reading.caption}>{row.label}</dt>
            <dd className={reading.amount}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

export function EstimateV3DraftSummary({
  items,
  currency,
  issued = false,
}: Readonly<{ items: readonly Line[]; currency: SupportedEstimateCurrency; issued?: boolean }>) {
  const money = (cents: number | null) => (cents === null ? "—" : formatCurrency(cents, currency));
  const lines = items.filter((item) => item.item_type === "line").map((line): DraftLineText => ({
    title: line.title,
    quantity: line.quantity === null ? "—" : QUANTITY_FORMAT.format(line.quantity),
    unit: line.unit_code ? { code: displayUnit(line.unit_code), label: formatEstimateV3UnitLabel(line.unit_code) } : null,
    status: STATUS_LABELS.get(line.pricing_status ?? "priced") ?? line.pricing_status,
    tax: line.tax_rate_bp === null ? "—" : `${formatEstimateV3TaxRate(line.tax_rate_bp)} %`,
    price: money(line.pu_ht_cents),
    // Not priced yet: no amount, where an included line does say 0,00 €.
    total: line.pricing_status === "not_priced" ? "—" : money(line.line_total_ht_cents),
  }));
  // Widths have to agree even between rows whose layout runs independently.
  const large = lines.length >= 256;
  const priceLength = large ? lines.reduce((max, row) => Math.max(max, row.price.length), 0) : 0;
  const totalLength = large ? lines.reduce((max, row) => Math.max(max, row.total.length), 0) : 0;
  const moneyColumns = { "--price-length": priceLength, "--total-length": totalLength } as React.CSSProperties;
  const table = lines.length > 0 ? (
    <table
      className={reading.estimateLines}
      style={large ? moneyColumns : undefined}
      role="table"
    >
      <caption className="sr-only">Lignes du devis</caption>
      <thead role="rowgroup">
        <tr role="row">
          <th scope="col" role="columnheader">Désignation</th>
          <th scope="col" role="columnheader">Quantité</th>
          <th scope="col" role="columnheader">Statut</th>
          <th scope="col" role="columnheader">TVA</th>
          <th scope="col" role="columnheader">PU HT</th>
          <th scope="col" role="columnheader">Net HT</th>
        </tr>
      </thead>
      <EstimateV3LineRows rows={lines} grouped={large} />
    </table>
  ) : (
    <p className={reading.panelHeading}>Aucune ligne dans cette version.</p>
  );

  return (
    <Card className={reading.linePanel} data-testid="estimate-v3-draft-summary">
      <div className={reading.panelHeading}>
        <h2 className={reading.panelTitle}>Lignes du devis</h2>
        {issued ? <p className={reading.caption}>Montants figés à l’émission.</p> : null}
      </div>
      {large ? (
        <div
          className={priceLength + totalLength <= 15 ? `${reading.lineScroll} ${reading.shortAmounts}` : reading.lineScroll}
          role="region"
          aria-label="Lignes du devis"
          tabIndex={0}
        >
          {table}
        </div>
      ) : table}
    </Card>
  );
}
