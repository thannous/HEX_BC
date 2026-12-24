"use client";

import { RegisterTableScroll } from "@/components/ui/register-card";
import type { PriceBookIssueRow, PriceBookValidationResult } from "@/lib/catalogue/csv-import";

/** Issues whose reason already says what to do: their suggestion would only say it again. */
const FIX_SAID_BY_REASON: ReadonlySet<PriceBookIssueRow["errorCode"]> = new Set([
  "SUPPLIER_UNKNOWN", "PRODUCT_UNKNOWN", "PRODUCT_REQUIRED", "PRICE_REQUIRED", "PRICE_NON_POSITIVE",
] as const);

export function PriceBookRejectedRowsTable({
  validation,
}: Readonly<{
  validation: PriceBookValidationResult;
}>) {
  if (validation.rejectedRowsCount === 0) {
    return null;
  }

  return (
    <section className="min-w-0 border-t border-border-subtle pt-4">
      <h3 className="text-sm font-semibold text-foreground">Lignes à corriger</h3>

      <RegisterTableScroll label="Lignes à corriger" className="mt-2">
        <table className="register-table [--register-table-edge:0px]" data-register="atelier">
          <thead>
            <tr>
              <th scope="col" data-figure>Ligne</th>
              <th scope="col">Motif</th>
            </tr>
          </thead>
          <tbody>
            {validation.rejectedRows.slice(0, 200).map((row) => (
              <tr key={`${row.lineNumber}-${row.errorCode}-${row.reason}`}>
                <td data-figure>{row.lineNumber}</td>
                <td className="min-w-56 py-1 whitespace-normal">
                  {row.reason}
                  {row.suggestedFix && !FIX_SAID_BY_REASON.has(row.errorCode) ? (
                    <span className="block text-xs text-muted-foreground">{row.suggestedFix}</span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </RegisterTableScroll>

      {validation.rejectedRowsCount > 200 ? (
        <div className="border-t border-border-subtle pt-2 text-xs text-muted-foreground">
          Liste tronquée aux 200 premières lignes à corriger.
        </div>
      ) : null}
    </section>
  );
}
