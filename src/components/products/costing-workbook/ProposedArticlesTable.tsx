"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode, type Ref } from "react";

import { CircleMinusIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useVirtualList } from "@/hooks/useVirtualList";
import type { CostingWorkbookArticle, CostingWorkbookColumn } from "@/lib/catalogue/costing-workbook";
import type { CostingWorkbookRows } from "@/lib/catalogue/costing-workbook-file";
import { ARTICLE_FINDINGS, type ArticleFinding } from "@/lib/catalogue/costing-workbook-review";
import { formatEUR } from "@/lib/money";
import { cn } from "@/lib/utils";

import {
  CellNavigationProvider, EditableValue, workbookCellKey, type CellNavigation,
} from "./shared";
import {
  WorkbookPreviewDropdownHeader, WorkbookPreviewSourceCell, WorkbookPreviewSourceHeader,
  type WorkbookCategory, type WorkbookStandardColumnId, type useWorkbookPreviewColumns,
} from "./WorkbookPreviewColumns";

/**
 * The table of the articles the import proposes (TI-711, lot 5). A page of it is a plain table. Once it shows more
 * rows than the largest page (« Tout afficher » on a sheet of thousands of rows), it mounts only the rows around its
 * scrolled window, in a scroll region of its own under a sticky header: mounting 3 000 rows of correctable cells
 * took half a second, and every correction drew them all again. The rows unmounted are not in the page, so the
 * browser's own search (Ctrl+F) does not find them; the table's search and filters read every row.
 */

/** More rows than the largest page: the table mounts its scrolled window only. */
export const PROPOSED_VIRTUALIZE_FROM_ROWS = 101;
/** A row of one line of text (a sheet row of 2.25 rem and its border); a long designation wraps to more. */
const ROW_ESTIMATE = 37;
const OVERSCAN = 10;
/** Fixed widths (rem) while virtualized: with the automatic layout the columns would follow the rows mounted. */
const COLUMN_REM: Record<WorkbookStandardColumnId | "source", number> = {
  reference: 10, designation: 22, material: 10, unit: 6, price: 7, supplyType: 10, findings: 12, source: 10,
};

export type ProposedArticle = { row: number; article: CostingWorkbookArticle; findings: ArticleFinding[] };

const ONE_LINE = "whitespace-nowrap";

type WorkbookColumns = ReturnType<typeof useWorkbookPreviewColumns>;

export function ProposedArticlesTable({
  shown, total, start, rows, columns, column, typeOfArticle, proposedAll, categoryOptions, categoryFilters, onCategory, onColumnsChange,
  editorDirty, locked, excluded, onExcludedChange, selectable, onExcludeRow,
}: Readonly<{
  /** The rows of the page shown, or every row matching the view when all are shown. */
  shown: readonly ProposedArticle[];
  /** Every row matching the view: what a screen reader is told the table holds. */
  total: number;
  /** Index of the first row shown among them. */
  start: number;
  rows: CostingWorkbookRows;
  columns: WorkbookColumns;
  column: (name: CostingWorkbookColumn) => number | undefined;
  typeOfArticle: (article: CostingWorkbookArticle) => { name: string } | undefined;
  proposedAll: readonly ProposedArticle[];
  categoryOptions: Record<WorkbookCategory, string[]>;
  categoryFilters: Partial<Record<WorkbookCategory, string>>;
  onCategory: (field: WorkbookCategory, value: string) => void;
  onColumnsChange: () => void;
  editorDirty: boolean;
  /** The validation checkboxes and the row actions wait. */
  locked: boolean;
  excluded: ReadonlySet<number>;
  onExcludedChange: (row: number, selected: boolean) => void;
  selectable: boolean;
  onExcludeRow?: (row: number) => void;
}>) {
  const virtualize = shown.length >= PROPOSED_VIRTUALIZE_FROM_ROWS;
  // Rows kept mounted while scrolled away, by sheet row: the one holding the focus, and every one with a cell being
  // corrected (its draft would be lost with it). Their indexes are read from the rows shown at each range
  // computation: a row the preview removes above them shifts them, it never swaps them for their neighbours.
  const focusedRow = useRef<number | null>(null);
  const editedRows = useRef(new Map<number, number>());
  const indexOfRow = useMemo(() => new Map(shown.map(({ row }, index) => [row, index])), [shown]);
  const getPinnedIndex = useCallback(() => {
    const rows = new Set(editedRows.current.keys());
    if (focusedRow.current !== null) rows.add(focusedRow.current);
    return [...rows].flatMap((row) => {
      const index = indexOfRow.get(row);
      return index === undefined ? [] : [index];
    });
  }, [indexOfRow]);
  const theadRef = useRef<HTMLTableSectionElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  useLayoutEffect(() => {
    const thead = theadRef.current;
    if (!virtualize || !thead) return;
    const read = () => setHeaderHeight(thead.offsetHeight);
    read();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(read);
    observer.observe(thead);
    return () => observer.disconnect();
  }, [virtualize]);

  const { scrollRef, isVirtualized, virtualItems, totalSize, measureElement, scrollToIndex } = useVirtualList<HTMLTableRowElement>({
    count: shown.length, enabled: virtualize, estimateSize: ROW_ESTIMATE, overscan: OVERSCAN, paddingStart: headerHeight,
    initialRect: { width: 0, height: 600 }, measure: "layout", getPinnedIndex,
  });

  // Read when a correction is sent: the list of rows as it is then drawn.
  const shownRef = useRef(shown);
  useLayoutEffect(() => {
    shownRef.current = shown;
  });

  const navigation = useMemo<CellNavigation>(() => ({
    holdRow(row) {
      editedRows.current.set(row, (editedRows.current.get(row) ?? 0) + 1);
      return () => {
        const left = (editedRows.current.get(row) ?? 1) - 1;
        if (left > 0) editedRows.current.set(row, left);
        else editedRows.current.delete(row);
      };
    },
    focusNext(row, column) {
      const list = shownRef.current;
      const next = list[list.findIndex((entry) => entry.row === row) + 1];
      if (!next) return false;
      // The next row may be unmounted, and the correction draws the table again: it is scrolled in, then focused.
      let frames = 0;
      const focus = () => {
        const index = shownRef.current.findIndex((entry) => entry.row === next.row);
        if (index < 0) return;
        const target = tableRef.current?.querySelector<HTMLElement>(`[data-workbook-cell="${workbookCellKey(next.row, column)}"]`);
        if (target && !(target as HTMLButtonElement).disabled) {
          focusedRow.current = next.row;
          target.focus();
          return;
        }
        if (frames === 0) scrollToIndex(index);
        if (++frames < 30) requestAnimationFrame(focus);
      };
      requestAnimationFrame(focus);
      return true;
    },
  }), [scrollToIndex]);

  const handleFocus = useCallback((event: FocusEvent<HTMLTableSectionElement>) => {
    const row = event.target instanceof Element ? event.target.closest("tr[data-row]") : null;
    const sheetRow = row ? Number(row.getAttribute("data-row")) : Number.NaN;
    focusedRow.current = Number.isInteger(sheetRow) ? sheetRow : null;
  }, []);
  const handleBlur = useCallback((event: FocusEvent<HTMLTableSectionElement>) => {
    // A window blur has no related target: the row keeps the focus to come back to. A cell being corrected stays
    // mounted by its own hold, wherever the focus goes.
    const next = event.relatedTarget;
    if (next instanceof Element && !event.currentTarget.contains(next)) focusedRow.current = null;
  }, []);

  const columnCount = (selectable ? 2 : 1) + (onExcludeRow ? 1 : 0) + columns.visibleColumns.length;
  const widths = isVirtualized ? [
    ...(selectable ? [2.5] : []), 3.5,
    ...columns.visibleColumns.map((visible) => (visible.kind === "source" ? COLUMN_REM.source : COLUMN_REM[visible.id])),
    ...(onExcludeRow ? [2.5] : []),
  ] : null;

  const rowView = (index: number, rowRef?: Ref<HTMLTableRowElement>) => {
    const { row, article, findings } = shown[index];
    const type = typeOfArticle(article);
    const cells: Record<WorkbookStandardColumnId, ReactNode> = {
      // The short cells keep one line, as in a sheet: ten rows fit under the pinned block.
      reference: <EditableValue cell row={row} column={column("ID")} mono className={ONE_LINE} display={article.reference} />,
      designation: <EditableValue cell row={row} column={column("Caractéristique")} display={article.designation} />,
      material: <EditableValue cell row={row} column={column("Matériau")} />,
      unit: <EditableValue cell row={row} column={column("Unité")} className={ONE_LINE} display={article.unit} />,
      price: <EditableValue cell row={row} column={column("PR. FO")} className={ONE_LINE}
        display={article.unit_price_cents === 0 ? "—" : formatEUR(article.unit_price_cents)} />,
      supplyType: <span className={`${ONE_LINE} ${type ? "" : "text-warning"}`}>{type ? type.name : "À choisir"}</span>,
      findings: findings.length > 0 ? (
        <span className="flex flex-nowrap gap-1 whitespace-nowrap">
          {findings.map((finding) => (
            <Badge key={finding} variant="warning" size="sm" title={ARTICLE_FINDINGS[finding].label}>
              {ARTICLE_FINDINGS[finding].short}
            </Badge>
          ))}
        </span>
      ) : null,
    };
    return (
      <tr key={row} ref={rowRef} data-index={index} data-row={row} aria-rowindex={start + index + 2} className="align-top wrap-anywhere [&>td]:px-4 [&>td]:py-2">
        {selectable ? (
          <td className="text-center">
            {!findings.length ? (
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={!excluded.has(row)}
                aria-label={`Sélectionner ${article.reference} pour la validation`}
                disabled={locked}
                onChange={(event) => onExcludedChange(row, event.currentTarget.checked)}
              />
            ) : null}
          </td>
        ) : null}
        <td className="text-center whitespace-nowrap tabular-nums">{row}</td>
        {columns.visibleColumns.map((visible) => visible.kind === "source" ? (
          <WorkbookPreviewSourceCell key={visible.id} source={visible} rows={rows} row={row} />
        ) : (
          <td key={visible.id} className={visible.id === "price" ? "text-right tabular-nums" : undefined}>{cells[visible.id]}</td>
        ))}
        {onExcludeRow ? (
          <td className="px-cell-x! py-cell-y! text-center">
            <Button variant="ghost" size="icon-xs" disabled={locked} aria-label="Écarter cette ligne"
              title={`Écarter la ligne ${row} de l’import`} onClick={() => onExcludeRow(row)}>
              <CircleMinusIcon aria-hidden="true" />
            </Button>
          </td>
        ) : null}
      </tr>
    );
  };

  let body: ReactNode[];
  if (!isVirtualized) {
    body = shown.map((_, index) => rowView(index));
  } else {
    body = [];
    let cursor = headerHeight;
    for (const item of virtualItems) {
      const gap = item.start - cursor;
      if (gap > 0) body.push(<SpacerRow key={`before-${item.key}`} height={gap} columns={columnCount} />);
      body.push(rowView(item.index, measureElement));
      cursor = item.end;
    }
    const tail = totalSize - cursor;
    if (tail > 0) body.push(<SpacerRow key="end" height={tail} columns={columnCount} />);
  }

  return (
    <CellNavigationProvider value={navigation}>
      <div
        ref={scrollRef}
        // Scrolled with the keyboard once focused; the header stays on top of it.
        tabIndex={isVirtualized ? 0 : undefined}
        role={isVirtualized ? "region" : undefined}
        aria-label={isVirtualized ? "Articles proposés" : undefined}
        data-workbook-scroll={isVirtualized ? "" : undefined}
        className={cn("overflow-x-auto rounded-control border border-border", isVirtualized && "max-h-[70dvh] overflow-y-auto")}
        style={isVirtualized ? { overflowAnchor: "none" } : undefined}
      >
        <table ref={tableRef} aria-label="Articles proposés en brouillon" aria-rowcount={total + 1}
          className={cn("sheet-table w-full min-w-200 text-left text-sm", isVirtualized
            // The header's bottom line is drawn by its cells: the head's own border scrolls away under them.
            && "table-fixed [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-1 [&_thead_th]:shadow-[inset_0_-1px_0_var(--border)]")}
          style={widths ? { minWidth: `${widths.reduce((sum, width) => sum + width, 0)}rem` } : undefined}>
          <colgroup>
            {widths ? widths.map((width, index) => <col key={index} style={{ width: `${width}rem` }} />) : (
              <>
                {selectable ? <col className="w-10" /> : null}
                <col className="w-14" />
              </>
            )}
          </colgroup>
          <thead ref={theadRef} className="border-b border-border text-xs">
            <tr aria-rowindex={1} className="[&>th]:px-2 [&>th]:py-2">
              {selectable ? <th scope="col" aria-label="Valider" className="text-center">✓</th> : null}
              <th scope="col" aria-label="Ligne Excel" className="text-center">N°</th>
              {columns.visibleColumns.map((visible) => {
                if (visible.kind === "source") return (
                  <WorkbookPreviewSourceHeader key={visible.id} source={visible} view={columns}
                    rows={rows} articles={proposedAll} disabled={editorDirty} onChange={onColumnsChange} />
                );
                const { id, label } = visible;
                if (id === "material" || id === "unit" || id === "supplyType") return (
                  <WorkbookPreviewDropdownHeader key={id} label={label} options={categoryOptions[id]}
                    value={categoryFilters[id] ?? ""} disabled={editorDirty} onChange={(value) => onCategory(id, value)} />
                );
                // The designation keeps room for a line of words; the table scrolls sideways instead.
                return <th key={id} scope="col" className={id === "price" ? "text-right" : id === "designation" ? "min-w-56" : undefined}>{label}</th>;
              })}
              {onExcludeRow ? <th scope="col" className="w-10"><span className="sr-only">Écarter</span></th> : null}
            </tr>
          </thead>
          {/* While virtualized, only the article rows take a line: a spacer row is no row of the sheet. */}
          <tbody className={isVirtualized ? "[&>tr[data-row]]:border-b [&>tr[data-row]]:border-border" : "divide-y divide-border"}
            onFocus={handleFocus} onBlur={handleBlur}>
            {body}
            {shown.length === 0 ? (
              <tr><td colSpan={columnCount} className="px-cell-x py-4 text-muted-foreground">Aucun article ne correspond à la recherche.</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </CellNavigationProvider>
  );
}

function SpacerRow({ height, columns }: Readonly<{ height: number; columns: number }>) {
  return (
    // Inline: no tint under the pointer, no line; the table's cell rules would give it both.
    <tr aria-hidden="true" data-spacer="" style={{ background: "transparent", border: 0 }}>
      {/* Inline padding and border beat the table's cell rules. */}
      <td colSpan={columns} style={{ height, padding: 0, border: 0 }} />
    </tr>
  );
}
