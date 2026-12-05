"use client";

import { useState, type ReactNode } from "react";

import { Undo2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { CostingWorkbookColumnInspection } from "@/lib/catalogue/costing-workbook";
import { workbookCellText } from "@/lib/catalogue/costing-workbook-edits";
import type { CostingWorkbookRows } from "@/lib/catalogue/costing-workbook-file";

import { boundedPage, DECISIONS_PER_PAGE, formatCount, PAGE_ONLY_WORK, plural, ReviewPager } from "./shared";

export type ExcludedRow = { row: number; reference: string; designation: string; hidden: boolean };

/** The rows left out, in sheet order, as the office reads them: the reference and designation the import would read. */
export function excludedRowEntries(
  rows: ReadonlySet<number>, mapped: CostingWorkbookRows | null, inspection: CostingWorkbookColumnInspection | null,
  own: ReadonlySet<number>, fileHidden: ReadonlySet<number>,
): ExcludedRow[] {
  if (!mapped) return [];
  const columnOf = (name: string) => inspection?.found.find(({ column }) => column === name)?.index;
  const cell = (row: number, column: number | undefined) => (column === undefined ? "" : workbookCellText(mapped, row, column));
  const [reference, designation] = [columnOf("ID"), columnOf("Caractéristique")];
  return [...rows].sort((left, right) => left - right).map((row) => ({
    row, reference: cell(row, reference), designation: cell(row, designation), hidden: fileHidden.has(row) && !own.has(row),
  }));
}

/**
 * The rows the import leaves out (lot 4b): those the office set aside, and those the file hid or filtered out in
 * Excel. Each can be taken back on its own, or all of them at once. The list opens on request, as the journal of
 * corrections does: the line above it says how many and stays in view.
 */
export function ExcludedRows({ entries, hidden, journal, busy, onReinstate, children }: Readonly<{
  /** In sheet order. */
  entries: readonly ExcludedRow[];
  /** How many of them the file hid or filtered out in Excel. */
  hidden: number;
  /** The journal of corrections is shown: it already says that this work lives in the page only. */
  journal: boolean;
  busy: boolean;
  /** Some rows back into the import, or all of them (null). */
  onReinstate: (rows: readonly number[] | null) => void;
  /** Another way to set rows aside, said on the same line. */
  children?: ReactNode;
}>) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const count = entries.length;
  if (count === 0 && !children) return null;
  const current = boundedPage(page, count);
  const start = current * DECISIONS_PER_PAGE;

  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {count > 0 ? (
          <>
            <p role="status" className="text-muted-foreground">
              <span>{`${formatCount(count)} ${plural(count, "ligne écartée de l’import", "lignes écartées de l’import")}`}</span>
              {journal ? "." : <>{". "}<span>{PAGE_ONLY_WORK}</span></>}
            </p>
            <Button size="xs" variant="ghost" aria-expanded={open} onClick={() => setOpen((shown) => !shown)}>
              {open ? "Masquer les lignes écartées" : "Voir les lignes écartées"}
            </Button>
            <Button size="xs" variant="outline" disabled={busy} onClick={() => onReinstate(null)}>
              Réintégrer les lignes écartées
            </Button>
          </>
        ) : null}
        {children}
        {hidden > 0 ? (
          <p role="status" className="basis-full text-muted-foreground">
            {hidden === 1
              ? "1 ligne est masquée ou filtrée dans Excel : elle reste écartée de l’import tant que vous ne la réintégrez pas."
              : `${formatCount(hidden)} lignes sont masquées ou filtrées dans Excel : elles restent écartées de l’import tant que vous ne les réintégrez pas.`}
          </p>
        ) : null}
      </div>
      {open && count > 0 ? (
        <>
          <ReviewPager page={current} total={count} onSelect={setPage} />
          <div className="max-h-72 overflow-auto rounded-control border border-border bg-surface">
            <table aria-label="Lignes écartées de l’import" className="sheet-table w-full min-w-120 text-left text-sm">
              <thead className="text-xs">
                <tr className="[&>th]:px-4 [&>th]:py-2">
                  <th scope="col" className="w-20">Ligne Excel</th>
                  <th scope="col">Référence</th>
                  <th scope="col">Désignation</th>
                  <th scope="col">Origine</th>
                  <th scope="col"><span className="sr-only">Réintégrer</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {entries.slice(start, start + DECISIONS_PER_PAGE).map(({ row, reference, designation, hidden: fromFile }) => (
                  <tr key={row} className="align-top wrap-anywhere [&>td]:px-4 [&>td]:py-1">
                    <td className="tabular-nums">{row}</td>
                    <td className="font-mono text-xs">{reference}</td>
                    <td>{designation}</td>
                    <td className="text-muted-foreground">{fromFile ? "masquée dans Excel" : ""}</td>
                    <td className="w-px text-right">
                      <Button variant="ghost" size="xs" disabled={busy} leftIcon={<Undo2Icon aria-hidden="true" />}
                        aria-label={`Réintégrer la ligne ${row}`} onClick={() => onReinstate([row])}>
                        Réintégrer
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
