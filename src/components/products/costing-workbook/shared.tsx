"use client";

import { createContext, useContext, useEffect, useId, useRef, useState } from "react";

import { CheckIcon, CopyIcon, PencilIcon, XIcon } from "lucide-react";
import type { z } from "zod";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  workbookCellAddress,
  workbookCellText,
  type WorkbookEdit,
} from "@/lib/catalogue/costing-workbook-edits";
import { COSTING_WORKBOOK_MAX_BODY_BYTES } from "@/lib/catalogue/costing-workbook-contract";
import type { CostingWorkbookRows } from "@/lib/catalogue/costing-workbook-file";
import { requestJsonUncoordinated } from "@/lib/estimates/client-http";

/** Pieces the two previews of the costing workbook import share (TI-711). */

export const DECISIONS_PER_PAGE = 30;
const REVIEW_PAGE_SIZES = [15, DECISIONS_PER_PAGE, 50, 100];
export type ReviewPageSize = number | "all";

export function reviewPageLength(total: number, pageSize: ReviewPageSize): number {
  return pageSize === "all" ? Math.max(total, 1) : pageSize;
}

export const formatCount = (value: number) => value.toLocaleString("fr-FR");

/** Corrections, excluded rows and families chosen live in the page only: said wherever they are shown. */
export const PAGE_ONLY_WORK = "Corrections, lignes écartées et familles choisies sont perdues en quittant la page. Exportez les corrections.";

export function plural(count: number, one: string, many: string) {
  return count === 1 ? one : many;
}

/** The rows of a companion sheet that hold something, its header row aside. */
export function filledRows(rows: CostingWorkbookRows | undefined) {
  return rows ? Math.max(rows.filter((cells) => cells.some((cell) => cell !== null && String(cell).trim() !== "")).length - 1, 0) : 0;
}

/** Entries set aside, grouped by their reason, the largest group first. */
export function reasonGroups<Entry extends { reason: string }>(entries: readonly Entry[]): Array<[Entry["reason"], Entry[]]> {
  const groups = new Map<Entry["reason"], Entry[]>();
  for (const entry of entries) groups.set(entry.reason, [...(groups.get(entry.reason) ?? []), entry]);
  return [...groups].sort((left, right) => right[1].length - left[1].length);
}

/** Sends companion sheets to their import endpoint and reads its report. */
export async function postWorkbookSheets<Report>(
  endpoint: string,
  payload: unknown,
  schema: z.ZodType<Report>,
  messages: { tooHeavy: string; failed: string },
): Promise<Report> {
  const body = JSON.stringify(payload);
  if (new TextEncoder().encode(body).length > COSTING_WORKBOOK_MAX_BODY_BYTES) throw new Error(messages.tooHeavy);
  const data = await requestJsonUncoordinated<unknown>(endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" }, body, cache: "no-store",
  }, messages.failed);
  const report = schema.safeParse(data);
  if (!report.success) throw new Error("Réponse inattendue du serveur. Réessayez dans un instant.");
  return report.data;
}

export type WorkbookReview = { page: number; view: string; search: string; filter?: string };
/** `count` absent: the view has not been computed yet, and `pending` says why (« non cherchés »). */
export type ReviewChoice = { id: string; label: string; count?: number; pending?: string; tone?: "warning" };

/**
 * What a preview may do to the sheet the screen holds: read a cell, correct cells (the preview is then computed
 * again, while the office goes on), nothing while the screen reads a file or writes. The Excel file is never written.
 */
export type WorkbookEditor = {
  rows: CostingWorkbookRows;
  /** The sheet as the file holds it, header cells included: what a header read as a column says in the file. */
  originalRows?: CostingWorkbookRows;
  /** A file is read, a dialog waits or a write runs: nothing can change. */
  busy: boolean;
  /**
   * The preview on screen is not yet that of the latest change. Corrections go on; what reads the preview's counts
   * or the sheet's columns (an import, a search, a column, the catalogue) waits, and says so with `PREVIEW_UPDATING`.
   */
  waiting: boolean;
  revision: number;
  isCurrentRevision: (revision: number) => boolean;
  setEditorDirty: (id: string, dirty: boolean) => void;
  applyEdits: (edits: WorkbookEdit[]) => void;
};

const WorkbookEditorContext = createContext<WorkbookEditor | null>(null);
export const WorkbookEditorProvider = WorkbookEditorContext.Provider;

/** Why a button waits: the preview of the latest change. */
export const PREVIEW_UPDATING = "L’aperçu se met à jour.";

/**
 * Why a button waits for the preview, and the id it is described by. The page says it once, visibly, in its line of
 * status: beside each button it is for assistive technologies only.
 */
export function usePreviewWait(waiting: boolean) {
  const id = useId();
  return { describedBy: waiting ? id : undefined, note: <PreviewWaitNote waiting={waiting} id={id} /> };
}

export function PreviewWaitNote({ waiting, id }: Readonly<{ waiting: boolean; id?: string }>) {
  return waiting ? <span id={id} className="sr-only">{PREVIEW_UPDATING}</span> : null;
}

/**
 * Where Enter sends the keyboard once a cell of a table is corrected: the same column on the next row, as in a sheet.
 * Answers false when there is no next row; the corrected cell then keeps the focus.
 */
export type CellNavigation = {
  focusNext: (row: number, column: number) => boolean;
  /** A cell of `row` is being corrected: the row stays mounted until the returned release. */
  holdRow?: (row: number) => () => void;
};
const CellNavigationContext = createContext<CellNavigation | null>(null);
export const CellNavigationProvider = CellNavigationContext.Provider;

/** The cell of a table that corrects `row` × `column`, as `CellNavigation` finds it. */
export const workbookCellKey = (row: number, column: number) => `${row}:${column}`;

export function useWorkbookEditor(): WorkbookEditor {
  const editor = useContext(WorkbookEditorContext);
  if (!editor) throw new Error("useWorkbookEditor must be used inside the costing workbook import.");
  return editor;
}

export function WorkbookReviewLayout({ groups, active, onSelect, children }: Readonly<{
  groups: ReviewChoice[][];
  active: string;
  onSelect: (id: string) => void;
  children: React.ReactNode;
}>) {
  const menuId = useId();
  const visibleGroups = groups.filter((group) => group.length > 0);
  return (
    <div className={visibleGroups.length ? "grid min-w-0 items-start gap-4 lg:grid-cols-[15rem_minmax(0,1fr)] xl:grid-cols-[17rem_minmax(0,1fr)]" : "min-w-0"}>
      {visibleGroups.length > 0 ? (
        <aside aria-label="Vues de l’aperçu" className="min-w-0 space-y-2 rounded-control border border-border bg-surface-subtle p-2">
          {visibleGroups.map((group, index) => (
            <div key={group[0].id} className={index > 0 ? "grid gap-1 border-t border-border pt-2" : "grid gap-1"}>
              {group.map(({ id, label, count, pending, tone }) => (
                <Button
                  key={id}
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-pressed={id === active}
                  aria-describedby={`${menuId}-${id}`}
                  className="flex h-auto min-w-0 justify-between gap-4 rounded-control border-0 px-2 py-2 text-left font-normal whitespace-normal text-foreground transition-none focus-visible:outline-offset-0 active:not-aria-[haspopup]:scale-100 aria-pressed:font-semibold"
                  onClick={() => onSelect(id)}
                >
                  <span>{label}</span>
                  <span
                    id={`${menuId}-${id}`}
                    aria-hidden="true"
                    className={`shrink-0 text-xs tabular-nums ${tone === "warning" && count ? "font-semibold text-warning" : "text-muted-foreground"}`}
                  >
                    {count === undefined ? pending : formatCount(count)}
                  </span>
                </Button>
              ))}
            </div>
          ))}
        </aside>
      ) : null}
      <div className="min-w-0 space-y-4 rounded-control border border-border bg-surface p-4 sm:p-6">
        {children}
      </div>
    </div>
  );
}

export function ReviewPager({ page, total, onSelect, suffix = "", disabled = false, pageSize = DECISIONS_PER_PAGE, onPageSizeChange }: Readonly<{
  page: number;
  total: number;
  onSelect: (page: number) => void;
  suffix?: string;
  disabled?: boolean;
  pageSize?: ReviewPageSize;
  onPageSizeChange?: (pageSize: ReviewPageSize) => void;
}>) {
  const pageLength = reviewPageLength(total, pageSize);
  const pageCount = Math.ceil(total / pageLength);
  // One page: the table shows its rows and the menu of the views counts them. The size stays offered while a smaller one would cut the list.
  if (pageCount <= 1 && (!onPageSizeChange || total <= REVIEW_PAGE_SIZES[0])) return null;
  const start = page * pageLength;
  const end = Math.min(start + pageLength, total);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span aria-live="polite" className="text-xs tabular-nums text-muted-foreground empty:hidden">
        {pageCount > 1 ? `${formatCount(start + 1)}–${formatCount(end)} sur ${formatCount(total)}${suffix}` : null}
      </span>
      {onPageSizeChange ? (
        <NativeSelect size="sm" aria-label="Résultats par page" wrapperClassName="w-32"
          disabled={disabled} value={pageSize} onChange={(event) => {
            const value = event.currentTarget.value;
            onPageSizeChange(value === "all" ? "all" : Number(value));
          }}>
          {REVIEW_PAGE_SIZES.map((size) => <option key={size} value={size}>{size} / page</option>)}
          <option value="all">Tout afficher</option>
        </NativeSelect>
      ) : null}
      {pageCount > 1 ? (
        <>
          <Button variant="outline" size="sm" disabled={disabled || page === 0} onClick={() => onSelect(page - 1)}>Précédente</Button>
          {onPageSizeChange ? (
            <NativeSelect size="sm" aria-label="Aller à la page" wrapperClassName="w-28"
              disabled={disabled} value={page} onChange={(event) => onSelect(Number(event.currentTarget.value))}>
              {Array.from({ length: pageCount }, (_, index) => <option key={index} value={index}>Page {formatCount(index + 1)}</option>)}
            </NativeSelect>
          ) : null}
          <Button variant="outline" size="sm" disabled={disabled || end >= total} onClick={() => onSelect(page + 1)}>Suivante</Button>
        </>
      ) : null}
    </div>
  );
}

/** The page within bounds: a search or a correction may leave fewer pages than the one shown. */
export function boundedPage(page: number, total: number, pageSize: ReviewPageSize = DECISIONS_PER_PAGE) {
  return Math.min(page, Math.max(0, Math.ceil(total / reviewPageLength(total, pageSize)) - 1));
}

/** Where a value sits in Excel: its row and column name, and its address to copy into Excel's name box. */
export function WorkbookCell({ row, slot, column, field = `F${slot}_ref` }: Readonly<{
  row: number;
  slot?: number;
  column?: number;
  field?: string;
}>) {
  const [feedback, setFeedback] = useState("");
  const address = column === undefined ? null : workbookCellAddress(row, column);

  async function copyCell() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setFeedback(`${address} copiée.`);
    } catch {
      setFeedback("Sélectionnez l’adresse pour la copier.");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <span>{`Ligne ${row} · ${field}`}</span>
      {address ? (
        <Button type="button" variant="link" size="xs" aria-label={`Copier la cellule Excel ${address}`} title={`Copier ${address}`} onClick={() => void copyCell()}
          className="rounded-tag font-mono font-normal underline-offset-auto transition-none select-text focus-visible:outline-offset-0 active:not-aria-[haspopup]:scale-100">
          {address}<CopyIcon className="size-3" aria-hidden="true" />
        </Button>
      ) : null}
      <span aria-live="polite" className="basis-full empty:hidden">{feedback}</span>
    </div>
  );
}

/**
 * A value of the sheet the office may correct in place. The correction is applied to the rows the screen holds
 * and the preview is computed again; the Excel file is not written. Without a column (a header absent from the
 * workbook), the value is only shown.
 */
export function EditableValue({ row, column, empty = "—", className, mono = false, display, cell = false }: Readonly<{
  row: number;
  column?: number;
  empty?: string;
  className?: string;
  mono?: boolean;
  cell?: boolean;
  /** What to show instead of the cell's own text (a formatted price); the correction still edits the cell. */
  display?: React.ReactNode;
}>) {
  const { rows, busy, applyEdits, setEditorDirty } = useWorkbookEditor();
  const navigation = useContext(CellNavigationContext);
  const inputId = useId();
  const cellButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const [draft, setDraft] = useState<string | null>(null);
  const value = column === undefined ? "" : workbookCellText(rows, row, column);
  const dirty = draft !== null && draft.trim() !== value;
  const editing = draft !== null;
  // A virtual table keeps the row of an open editor mounted while it is scrolled away: the draft lives in it.
  useEffect(() => {
    if (!editing || !cell || !navigation?.holdRow) return;
    return navigation.holdRow(row);
  }, [editing, cell, navigation, row]);
  useEffect(() => {
    if (!dirty) return;
    setEditorDirty(inputId, true);
    return () => setEditorDirty(inputId, false);
  }, [dirty, inputId, setEditorDirty]);
  useEffect(() => {
    if (busy || draft !== null || !restoreFocus.current) return;
    restoreFocus.current = false;
    cellButton.current?.focus();
  }, [busy, draft]);
  if (column === undefined) return <span className={className}>{display ?? empty}</span>;
  const address = workbookCellAddress(row, column);

  function closeEditor() {
    restoreFocus.current = cell;
    setDraft(null);
  }

  /** With Enter in a table, the next row's cell takes the focus at once: the preview is computed meanwhile. */
  function submit(moveOn = false) {
    if (draft === null || busy) return;
    const next = draft.trim();
    closeEditor();
    if (moveOn && cell && navigation?.focusNext(row, column!)) restoreFocus.current = false;
    if (next !== value) applyEdits([{ row, column: column!, value: next || null }]);
  }

  if (draft !== null) {
    return (
      <span className="flex min-w-0 items-center gap-1">
        <label htmlFor={inputId} className="sr-only">{`Nouvelle valeur de la cellule ${address}`}</label>
        <Input
          id={inputId}
          size="sm"
          autoFocus
          autoComplete="off"
          className={`h-8 min-w-24 px-2 ${mono ? "font-mono text-xs" : ""}`}
          value={draft}
          disabled={busy}
          data-workbook-editor=""
          maxLength={4000}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submit(!event.shiftKey);
            } else if (event.key === "Escape") {
              event.preventDefault();
              closeEditor();
            }
          }}
        />
        <Button variant="outline" size="icon-xs" aria-label={`Appliquer la correction de ${address}`} disabled={busy} onClick={() => submit()}>
          <CheckIcon aria-hidden="true" />
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label={`Annuler la correction de ${address}`} onClick={closeEditor}>
          <XIcon aria-hidden="true" />
        </Button>
      </span>
    );
  }

  const text = display ?? (value || empty);
  const textClass = `min-w-0 ${mono ? "font-mono text-xs" : ""} ${value || display ? "" : "text-muted-foreground"} ${className ?? ""}`;
  if (cell) {
    return (
      <Button ref={cellButton} variant="ghost" disabled={busy} aria-label={`Corriger la cellule ${address}`} aria-describedby={inputId}
        data-workbook-cell={workbookCellKey(row, column)}
        title={`Corriger ${address} dans l’aperçu`}
        className={`block h-auto w-full rounded-tag p-0 font-normal whitespace-normal wrap-anywhere [text-align:inherit] hover:bg-primary/5 ${textClass}`}
        onClick={() => setDraft(value)}
        onKeyDown={(event) => {
          if (event.key === "F2") {
            event.preventDefault();
            setDraft(value);
          }
        }}
      >
        <span id={inputId}>{text}</span>
      </Button>
    );
  }

  return (
    <span className="inline-flex min-w-0 max-w-full items-start gap-1">
      <span className={textClass}>{text}</span>
      {/* One per cell of the preview: a plain button with its name, not a tooltip trigger per cell. */}
      <Button
        variant="ghost"
        size="icon-xs"
        disabled={busy}
        aria-label={`Corriger la cellule ${address}`}
        title={`Corriger ${address} dans l’aperçu`}
        className="mt-1 size-5 rounded-tag hover:text-primary"
        onClick={() => setDraft(value)}
      >
        <PencilIcon className="size-3" aria-hidden="true" />
      </Button>
    </span>
  );
}
