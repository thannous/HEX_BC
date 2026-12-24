"use client";

import { ChevronDownIcon, Columns3Icon, RefreshCwIcon, RotateCcwIcon } from "lucide-react";

import type { TableColumn } from "@/components/data-table/table-columns";
import type { TableDensity } from "@/components/data-table/table-density";
import type { TableColumnsState } from "@/components/data-table/useTableColumns";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const DENSITIES: ReadonlyArray<{ value: TableDensity; label: string }> = [
  { value: "compact", label: "Compacte" },
  { value: "comfortable", label: "Confortable" },
];

/**
 * « Affichage » of a data table: read it again, the height of its rows, the columns to show (the fixed ones always
 * among them). Settings one touches once, so they hold in a single button, at the end of the counters' row.
 */
export function TableViewMenu<Id extends string>({ refresh, density, columns }: {
  /** The label says what is read again: « Actualiser les produits ». Disabled while a read is on its way. */
  refresh?: { label: string; pending: boolean; onRefresh: () => void };
  density: { value: TableDensity; onChange: (density: TableDensity) => void };
  columns: { definitions: readonly TableColumn<Id>[]; state: TableColumnsState<Id> };
}) {
  const { definitions, state } = columns;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={buttonVariants({ variant: "outline", size: "sm", className: "font-medium" })}>
        <Columns3Icon aria-hidden="true" />
        Affichage
        <ChevronDownIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72! max-w-[calc(100vw-2rem)] p-2" sideOffset={4}>
        {refresh ? (
          <>
            <DropdownMenuItem className="min-h-10" disabled={refresh.pending} onSelect={refresh.onRefresh}>
              <RefreshCwIcon aria-hidden="true" />
              {refresh.pending ? "Actualisation en cours" : refresh.label}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuGroup>
          <DropdownMenuLabel>Hauteur des lignes</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={density.value}
            onValueChange={(next) => {
              if (next === "compact" || next === "comfortable") density.onChange(next);
            }}
          >
            {DENSITIES.map((choice) => (
              <DropdownMenuRadioItem key={choice.value} value={choice.value} className="min-h-10">
                {choice.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Colonnes affichées</DropdownMenuLabel>
          {definitions.map((column) => (
            <DropdownMenuCheckboxItem
              key={column.id}
              value={column.id}
              className="min-h-10"
              checked={column.fixed ? true : state.visible.has(column.id)}
              disabled={column.fixed}
              onCheckedChange={() => {
                if (!column.fixed) state.toggle(column.id);
              }}
            >
              {column.menuLabel ?? column.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="min-h-10" disabled={state.isDefault} onSelect={state.reset}>
          <RotateCcwIcon aria-hidden="true" />
          Rétablir les colonnes par défaut
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
