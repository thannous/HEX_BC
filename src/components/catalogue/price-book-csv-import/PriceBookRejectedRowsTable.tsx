"use client";

import { RegisterTableScroll } from "@/components/ui/register-card";
import type { PriceBookValidationResult } from "@/lib/catalogue/csv-import";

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
      <h3 className="text-sm font-semibold text-foreground">Synthèse des lignes à corriger</h3>

      <RegisterTableScroll label="Lignes à corriger" className="mt-2">
        <table className="register-table [--register-table-edge:0px]" data-register="atelier">
          <thead>
            <tr>
              <th scope="col" data-figure>Ligne</th>
              <th scope="col">Code</th>
              <th scope="col">Motif</th>
              <th scope="col">Suggestion</th>
            </tr>
          </thead>
          <tbody>
            {validation.rejectedRows.slice(0, 200).map((row) => (
              <tr key={`${row.lineNumber}-${row.errorCode}-${row.reason}`}>
                <td data-figure>{row.lineNumber}</td>
                <td>{row.errorCode}</td>
                <td className="min-w-56 py-1 whitespace-normal">{row.reason}</td>
                <td className="min-w-56 py-1 whitespace-normal">{row.suggestedFix ?? "—"}</td>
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
