import { useId, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DpgfZoneUncertainty } from "@/lib/imports/pdf-zone-reader";

const PAGE_SIZE = 25;
const reasonLabels: Record<DpgfZoneUncertainty["reason"], string> = {
  boundary: "Sur la limite de la zone",
  "low-confidence": "Lecture incertaine",
  "invalid-value": "Valeur à vérifier",
};

export function TabularPdfRegionCells({ headers, rows, uncertainCells, disabled, onHeaderChange, onCellChange }: {
  headers: string[];
  rows: string[][];
  uncertainCells?: readonly DpgfZoneUncertainty[];
  disabled?: boolean;
  onHeaderChange: (column: number, value: string) => void;
  onCellChange: (row: number, column: number, value: string) => void;
}) {
  const caption = useId();
  const [page, setPage] = useState(1);
  const start = (page - 1) * PAGE_SIZE;
  const count = Math.ceil(rows.length / PAGE_SIZE);
  const fragments = useMemo(() => {
    const byCell = new Map<string, DpgfZoneUncertainty[]>();
    for (const fragment of uncertainCells ?? []) {
      const key = `${fragment.row}-${fragment.column}`;
      const found = byCell.get(key);
      if (found) found.push(fragment);
      else byCell.set(key, [fragment]);
    }
    return byCell;
  }, [uncertainCells]);

  return (
    <div className="min-w-0 space-y-4">
      <div role="region" aria-labelledby={caption} tabIndex={0}
        className="max-h-[55dvh] overflow-auto rounded-control border border-border focus-visible:outline-ring">
        <table className="sheet-table min-w-full text-left text-sm">
          <caption id={caption} className="sr-only">Cellules de la zone</caption>
          <thead className="sticky top-0 bg-surface">
            <tr className="border-b border-border">
              <th scope="col" className="px-cell-x py-cell-y text-muted-foreground">Ligne</th>
              {headers.map((header, column) => (
                <th scope="col" key={column} className="min-w-32 px-cell-x py-cell-y">
                  <Input size="sm" aria-label={`Nom de la colonne ${column + 1}`} value={header} disabled={disabled}
                    onChange={event => onHeaderChange(column, event.target.value)} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(start, start + PAGE_SIZE).map((row, index) => {
              const rowIndex = start + index;
              return (
                <tr key={rowIndex} className="border-b border-border-subtle last:border-b-0">
                  <th scope="row" className="px-cell-x py-cell-y font-normal text-muted-foreground">{rowIndex + 1}</th>
                  {row.map((cell, column) => {
                    const key = `${rowIndex}-${column}`;
                    const warnings = fragments.get(key);
                    const description = warnings ? `${caption}-${key}` : undefined;
                    return (
                      <td key={column} className={warnings ? "bg-warning-subtle px-cell-x py-cell-y align-top" : "px-cell-x py-cell-y align-top"}>
                        <Input size="sm" aria-label={`${headers[column].trim() || `Colonne ${column + 1}`}, ligne ${rowIndex + 1}`}
                          aria-describedby={description} value={cell} disabled={disabled}
                          onChange={event => onCellChange(rowIndex, column, event.target.value)} />
                        {warnings && <ul id={description} className="space-y-1 px-1 pt-1 text-xs text-warning">
                          {warnings.map(({ reason, text }, index) => (
                            <li key={index} className="break-all">{reasonLabels[reason]} · <q>{text}</q></li>
                          ))}
                        </ul>}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {count > 1 && (
        <nav className="flex flex-wrap items-center justify-between gap-2" aria-label="Pagination des cellules">
          <Button type="button" size="icon-sm" variant="outline" aria-label="Lignes précédentes" disabled={page === 1}
            onClick={() => setPage(current => current - 1)}><ChevronLeft aria-hidden="true" /></Button>
          <p role="status" className="text-sm text-muted-foreground">
            Lignes {start + 1} à {Math.min(start + PAGE_SIZE, rows.length)} sur {rows.length}
          </p>
          <Button type="button" size="icon-sm" variant="outline" aria-label="Lignes suivantes" disabled={page === count}
            onClick={() => setPage(current => current + 1)}><ChevronRight aria-hidden="true" /></Button>
        </nav>
      )}
    </div>
  );
}
