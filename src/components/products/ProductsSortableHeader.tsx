"use client";

import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The sort of the products list: a key of the catalogue page (`sort` in the URL) and its direction (`dir`). */
export type ProductsTableSort = { key: string; direction: "asc" | "desc" };

/**
 * A column header of the products table that sorts the list on its column: the sorted one says its order
 * (aria-sort and an arrow); a click asks for the column's sort, the page reverses it when the column is already sorted.
 * Without `sort` and `onSort`, a plain header.
 */
export function ProductsSortableHeader({
  sortKey,
  label,
  sort,
  onSort,
  className,
}: {
  sortKey: string;
  label: string;
  sort?: ProductsTableSort;
  onSort?: (key: string) => void;
  className?: string;
}) {
  if (!sort || !onSort) {
    return (
      <th className={className} scope="col">
        {label}
      </th>
    );
  }
  const active = sort.key === sortKey;
  const ascending = sort.direction === "asc";
  const Icon = active ? (ascending ? ArrowUpIcon : ArrowDownIcon) : ArrowUpDownIcon;
  return (
    <th className={className} scope="col" aria-sort={active ? (ascending ? "ascending" : "descending") : undefined}>
      <Button
        variant="ghost"
        size="xs"
        className={cn("-mx-2 h-6 gap-1 px-2 font-medium", active ? "text-foreground" : "text-inherit")}
        onClick={() => onSort(sortKey)}
      >
        {label}
        <Icon aria-hidden="true" className={cn("size-3", !active && "opacity-50")} />
      </Button>
    </th>
  );
}
