"use client";

import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

type Common = {
  /** Accessible name of the navigation, e.g. "Pagination des produits". */
  label: string;
  /** While a page is being read, neither step can be asked for again. */
  pending?: boolean;
};

/** A list read by page number. */
type NumberedPages = {
  page: number;
  totalPages: number;
  pageSize: number;
  /** Items on all the pages: the place in the list reads « 1–25 sur 807 ». Without it, « 2 / 33 ». */
  total?: number;
  onPageChange: (page: number) => void;
};

/** A list read from cursor to cursor, whose total nobody knows. */
type CursorPages = {
  hasPrevious: boolean;
  previousLabel?: string;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
};

/** The choice of a page size, for the lists that offer one. */
type SizeChoice<Size extends number> = {
  /** Plural noun of the listed items, e.g. "Produits": names the choice « Produits par page ». */
  itemsLabel: string;
  pageSize: Size;
  /** The sizes offered, the smallest first. */
  pageSizes: readonly Size[];
  onPageSizeChange: (size: Size) => void;
};

type NoSizeChoice = { itemsLabel?: never; pageSizes?: never; onPageSizeChange?: never };

/** The most common list: numbered pages and a choice of their size. */
export type ListPaginationProps<Size extends number> = Common & NumberedPages & SizeChoice<Size>;

type AnyListPagination<Size extends number> =
  | ListPaginationProps<Size>
  | (Common & NumberedPages & NoSizeChoice)
  | (Common & CursorPages & SizeChoice<Size>)
  | (Common & CursorPages & NoSizeChoice);

const formatCount = (value: number) => value.toLocaleString("fr-FR");

/**
 * The foot of any list read by pages: the place in the list, the page size, « Précédent » and « Suivant ». It draws
 * nothing when everything fits on one page, so render it without a condition. Last child of a flush card, under the
 * table, not in the card's `footer`: it brings its own hairline and inset.
 */
export function ListPagination<Size extends number>(props: AnyListPagination<Size>) {
  const { label, pending = false } = props;
  const numbered = "page" in props;
  const hasPrevious = numbered ? props.page > 1 : props.hasPrevious;
  const hasNext = numbered ? props.page < props.totalPages : props.hasNext;
  const paged = hasPrevious || hasNext;
  // On one page, a smaller size still has to be offered when it would cut the list again: it is the way back.
  const smallest = props.pageSizes?.[0];
  const canShorten = props.pageSizes !== undefined && smallest !== undefined && props.pageSize > smallest
    && (!numbered || props.total === undefined || props.total > smallest);
  if (!paged && !canShorten) return null;

  return (
    <nav
      aria-label={label}
      className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border-subtle px-6 py-2 text-sm text-muted-foreground"
    >
      {numbered ? <span className="font-mono text-xs tabular-nums">{place(props)}</span> : null}
      {props.pageSizes ? (
        <div role="group" aria-label={`${props.itemsLabel} par page`} className="flex flex-wrap items-center gap-1">
          {props.pageSizes.map((size) => (
            <Button
              key={size}
              variant="ghost"
              size="xs"
              className="min-w-9 tabular-nums"
              aria-pressed={props.pageSize === size}
              aria-label={`${size} par page`}
              onClick={() => props.onPageSizeChange(size)}
            >
              {size}
            </Button>
          ))}
          <span aria-hidden="true" className="ps-1">par page</span>
        </div>
      ) : null}
      {paged ? (
        <div className="ms-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!hasPrevious || pending}
            leftIcon={<ChevronLeftIcon aria-hidden="true" />}
            onClick={() => (numbered ? props.onPageChange(Math.max(1, props.page - 1)) : props.onPrevious())}
          >
            {numbered ? "Précédent" : props.previousLabel ?? "Précédent"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!hasNext || pending}
            rightIcon={<ChevronRightIcon aria-hidden="true" />}
            onClick={() => (numbered ? props.onPageChange(Math.min(props.totalPages, props.page + 1)) : props.onNext())}
          >
            Suivant
          </Button>
        </div>
      ) : null}
    </nav>
  );
}

/** « 26–50 sur 807 », or « 2 / 33 » when the total is not given. */
function place({ page, totalPages, total, pageSize }: NumberedPages) {
  if (total === undefined) return `${formatCount(page)} / ${formatCount(totalPages)}`;
  const first = Math.min((page - 1) * pageSize + 1, total);
  return `${formatCount(first)}–${formatCount(Math.min(page * pageSize, total))} sur ${formatCount(total)}`;
}
