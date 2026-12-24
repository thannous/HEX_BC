"use client";

import { XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";

/**
 * The one row of filters of a list: its search, its filters and its sort, then the count at the end. Put it above the
 * list, or as a direct child of the card that holds the table (`RegisterCard flush`, `Card`): there it takes the card's
 * inset and a hairline by itself. Every control in it has one height, 44px on a coarse pointer.
 *
 * Children, in reading order and as direct children: `FilterSearch`, `FilterPill`, `SortControl`, `NativeSelect
 * size="sm"`, `Input size="sm"`, `ChoiceChips variant="filter"`, `Chip variant="filter"`, a plain
 * `<label><input type="checkbox" /> Mes devis</label>`. None is required, the search included.
 */
export function FilterRow({ label = "Filtres", count, onClear, children }: Readonly<{
  /** The row's name for assistive technologies, when a screen has several. */
  label?: string;
  /** The one count of the screen: « 12 devis », « 3 sur 12 devis ». Announced when it changes. */
  count?: ReactNode;
  /** Shows « Effacer les filtres »; give it only while a filter is applied. */
  onClear?: () => void;
  children: ReactNode;
}>) {
  return (
    <div role="group" aria-label={label} className="table-filter-bar">
      {children}
      {count !== undefined || onClear ? <FilterRowEnd count={count} onClear={onClear} /> : null}
    </div>
  );
}

/** The end of the row: the count, then the way back to the whole list. */
export function FilterRowEnd({ count, announcedOnly = false, onClear, clearCount = 0 }: Readonly<{
  count: ReactNode;
  /** The count already reads next to the title: it is announced, not shown twice. */
  announcedOnly?: boolean;
  onClear?: () => void;
  /** How many filters « Effacer les filtres » clears. */
  clearCount?: number;
}>) {
  return (
    <div className={announcedOnly ? "contents" : "table-filter-bar__status"}>
      <span className={announcedOnly ? "sr-only" : "table-filter-bar__count"} role="status" aria-live="polite" aria-atomic="true">{count}</span>
      {onClear ? (
        <Button variant="ghost" size="xs" className="font-medium text-primary" leftIcon={<XIcon aria-hidden="true" />}
          aria-label="Effacer tous les filtres" onClick={onClear}>
          Effacer les filtres
          {clearCount > 0 ? <span className="font-normal text-muted-foreground">({clearCount})</span> : null}
        </Button>
      ) : null}
    </div>
  );
}
