"use client";

import { Columns3Icon, RotateCcwIcon } from "lucide-react";

import type { TableColumn } from "@/components/data-table/table-columns";
import type { TableColumnsState } from "@/components/data-table/useTableColumns";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** « Colonnes » of a data table: the columns to show, the fixed ones always among them. */
export function TableColumnsMenu<Id extends string>({
  definitions,
  columns,
}: {
  definitions: readonly TableColumn<Id>[];
  columns: TableColumnsState<Id>;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={buttonVariants({ variant: "ghost", size: "sm", className: "min-h-10" })}>
        <Columns3Icon aria-hidden="true" />
        Colonnes
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72! max-w-[calc(100vw-2rem)] p-2" sideOffset={4}>
        <DropdownMenuGroup>
          <DropdownMenuLabel className="px-2 py-2">Colonnes affichées</DropdownMenuLabel>
          {definitions.map((column) => (
            <DropdownMenuCheckboxItem
              key={column.id}
              value={column.id}
              className="min-h-10"
              checked={column.fixed ? true : columns.visible.has(column.id)}
              disabled={column.fixed}
              onCheckedChange={() => {
                if (!column.fixed) columns.toggle(column.id);
              }}
            >
              {column.menuLabel ?? column.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="min-h-10" disabled={columns.isDefault} onSelect={columns.reset}>
          <RotateCcwIcon aria-hidden="true" />
          Rétablir les colonnes par défaut
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
