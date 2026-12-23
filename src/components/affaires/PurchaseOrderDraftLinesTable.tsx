import type { EstimatePurchaseOrderDraftPreparation } from "@/lib/estimates/purchase-order-draft-contracts";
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
    <div className="mt-4 overflow-x-auto">
      <table className="sheet-table w-full text-left text-sm text-muted-foreground">
        <caption className="sr-only">
          Lignes à relire pour {supplierName}
        </caption>
        <thead>
          <tr className="border-b border-border">
            <th scope="col" className="px-cell-x py-cell-y">
              Ligne
            </th>
            <th scope="col" className="px-cell-x py-cell-y">
              Quantité
            </th>
            <th scope="col" className="px-cell-x py-cell-y">
              Coût unitaire HT
            </th>
            <th scope="col" className="px-cell-x py-cell-y">
              HT
            </th>
            <th scope="col" className="px-cell-x py-cell-y">
              TVA
            </th>
            <th scope="col" className="px-cell-x py-cell-y">
              TTC
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr
              key={line.itemId}
              className="border-b border-border last:border-0"
            >
              <th
                scope="row"
                className="px-cell-x py-cell-y font-medium text-foreground"
              >
                {line.itemTitle}
                {line.supplierReference ? (
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">
                    Réf. {line.supplierReference}
                  </span>
                ) : null}
              </th>
              <td className="whitespace-nowrap px-cell-x py-cell-y">
                <span>
                  {line.orderedQuantity} {line.orderedUnit}
                </span>
                {line.orderedUnit !== line.unit ? (
                  <span className="mt-1 block text-xs">
                    soit {line.quantity} {displayUnit(line.unit)} au devis
                  </span>
                ) : null}
              </td>
              <td className="whitespace-nowrap px-cell-x py-cell-y">
                {formatEUR(line.orderedUnitPriceHtCents)}
              </td>
              <td className="whitespace-nowrap px-cell-x py-cell-y">
                {formatEUR(line.lineTotalHtCents)}
              </td>
              <td className="whitespace-nowrap px-cell-x py-cell-y">
                {formatEUR(line.lineTaxCents)} (
                {line.taxRateBp / 100} %)
              </td>
              <td className="whitespace-nowrap px-cell-x py-cell-y">
                {formatEUR(line.lineTotalTtcCents)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
