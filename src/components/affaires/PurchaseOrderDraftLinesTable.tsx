import { RegisterTableScroll } from "@/components/ui/register-card";
import type { EstimatePurchaseOrderDraftPreparation } from "@/lib/estimates/purchase-order-draft-contracts";
import { formatPercent, QUANTITY_FORMAT } from "@/lib/format/fr";
import { formatEUR } from "@/lib/money";
import { displayUnit } from "@/lib/units/display";

type PurchaseOrderDraftLinesTableProps = Pick<
  EstimatePurchaseOrderDraftPreparation["groups"][number],
  "supplierName" | "lines"
>;

export function PurchaseOrderDraftLinesTable({
  supplierName,
  lines,
}: PurchaseOrderDraftLinesTableProps) {
  return (
    <RegisterTableScroll label={`Lignes à relire pour ${supplierName}`} className="mt-4">
      <table className="register-table" data-register="atelier">
        <caption className="sr-only">Lignes à relire pour {supplierName}</caption>
        <thead>
          <tr>
            <th scope="col">Ligne</th>
            <th scope="col" data-figure>Quantité</th>
            <th scope="col" data-figure>Coût unitaire HT</th>
            <th scope="col" data-figure>HT</th>
            <th scope="col" data-figure>TVA</th>
            <th scope="col" data-figure>TTC</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.itemId}>
              <th scope="row" className="py-1 whitespace-normal">
                {line.itemTitle}
                {line.supplierReference ? (
                  <span className="block text-xs font-normal text-muted-foreground">Réf. {line.supplierReference}</span>
                ) : null}
              </th>
              <td data-figure className="py-1">
                {QUANTITY_FORMAT.format(line.orderedQuantity)} {line.orderedUnit}
                {line.orderedUnit !== line.unit ? (
                  <span className="block text-xs text-muted-foreground">soit {QUANTITY_FORMAT.format(line.quantity)} {displayUnit(line.unit)} au devis</span>
                ) : null}
              </td>
              <td data-figure>{formatEUR(line.orderedUnitPriceHtCents)}</td>
              <td data-figure>{formatEUR(line.lineTotalHtCents)}</td>
              <td data-figure>{formatEUR(line.lineTaxCents)} ({formatPercent(line.taxRateBp / 100, 2)})</td>
              <td data-figure>{formatEUR(line.lineTotalTtcCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </RegisterTableScroll>
  );
}
