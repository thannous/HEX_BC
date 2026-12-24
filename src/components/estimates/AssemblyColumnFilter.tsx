"use client";

import { useState, type FormEvent } from "react";
import { ChevronDownIcon, FunnelIcon, XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { reviewLabels } from "@/lib/estimates/assembly-review";
import { localDay } from "@/lib/estimates/kit-price-sources";
import type { AssemblyLibraryBrowse } from "@/lib/estimates/schemas";
import { cn } from "@/lib/utils";

export type ColumnFilters = Omit<AssemblyLibraryBrowse, "mode" | "offset">;
export const columns = {
  name: "Nom", code: "Code", states: "Statut", checks: "Fiabilité", score: "Note",
  unit: "Unité", min: "Coût direct", content: "Contenu", description: "Description", from: "Créé le",
};
type Column = keyof typeof columns;
/** The columns that leave a narrow table: the opened row says them, the cost its unit. */
export const FOLDED_COLUMNS = ["score", "unit", "from"] as const satisfies readonly Column[];
/** What « Filtres » holds above the table: the description, read in the opened row, and the columns that fold. */
const GROUPED_COLUMNS = ["description", ...FOLDED_COLUMNS] as const satisfies readonly Column[];
type Props = { filters: ColumnFilters; onFilter: (next: ColumnFilters) => void };
const keys = (column: Column): (keyof ColumnFilters)[] => {
  if (column === "min") return ["min", "max"];
  if (column === "from") return ["from", "until"];
  return column === "score" ? ["score", "note"] : [column];
};
const labels = {
  name: "Le nom contient", code: "Le code contient", unit: "Unité exacte", description: "La description contient",
  note: "Le commentaire contient", min: "Minimum HT (€)", max: "Maximum HT (€)", from: "Du", until: "Au inclus",
};

function without(filters: ColumnFilters, from: readonly Column[]) {
  const next = { ...filters };
  for (const key of from.flatMap(keys)) delete next[key];
  return next;
}

function day(instant: string, inclusive: boolean) {
  const date = new Date(instant);
  if (inclusive) date.setDate(date.getDate() - 1);
  return localDay(date);
}

function summary(column: Column, filters: ColumnFilters) {
  return keys(column).map(key => {
    const value = filters[key];
    if (!value) return "";
    if (Array.isArray(value)) return value.map(state => reviewLabels[state]).join(", ");
    switch (key) {
      case "checks": return value + "/3";
      case "score": return value === "none" ? "Sans note" : value + "/10";
      case "content": return value === "kits" ? "Avec sous-kits" : value === "empty" ? "Vide" : "Avec articles";
      case "min": return "≥ " + value + " €";
      case "max": return "≤ " + value + " €";
      case "from": case "until": return (key === "from" ? "Du " : "Au ") + day(value, key === "until").split("-").reverse().join("/");
      default: return value;
    }
  }).filter(Boolean).join(" · ");
}

export function ActiveColumnFilters({ filters, onFilter }: Props) {
  return (Object.keys(columns) as Column[]).map(column => {
    const text = summary(column, filters);
    return text && <Button key={column} size="xs" variant="outline" onClick={() => onFilter(without(filters, [column]))}
      aria-label={"Retirer le filtre " + columns[column]}>
      <span className="max-w-60 truncate">{columns[column]} · {text}</span><XIcon aria-hidden="true" />
    </Button>;
  });
}

/** In the head of its column. */
export function AssemblyColumnFilter({ column, ...props }: Props & { column: Column }) {
  return <FilterPopover {...props} fields={[column]} />;
}

/** In the row of filters above the table: one « Filtres » for the grouped columns, each named over its field. */
export function AssemblyFilters(props: Props) {
  return <FilterPopover {...props} fields={GROUPED_COLUMNS} />;
}

function FilterPopover({ fields, filters, onFilter }: Props & { fields: readonly Column[] }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const pill = fields.length > 1;
  const label = pill ? "Filtres" : columns[fields[0]!];
  const active = fields.some(column => summary(column, filters));

  function apply(next: ColumnFilters) {
    onFilter(next);
    setOpen(false);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const next = without(filters, fields);
    for (const key of fields.flatMap(keys)) {
      const value = String(data.get(key) ?? "").trim();
      if (!value) continue;
      if (key === "states") next.states = data.getAll(key) as ColumnFilters["states"];
      else if (key === "from" || key === "until") {
        const date = new Date(value + "T00:00:00");
        if (key === "until") date.setDate(date.getDate() + 1);
        next[key] = date.toISOString();
      } else if (key === "min" || key === "max") {
        next[key] = value.replace(",", ".");
      } else Object.assign(next, { [key]: value });
    }
    if (next.min && next.max && Number(next.min) > Number(next.max)) return setError("Le minimum dépasse le maximum.");
    if (next.from && next.until && next.from >= next.until) return setError("La date de fin précède le début.");
    apply(next);
  }

  return <Popover open={open} onOpenChange={value => { setOpen(value); setError(""); }}>
    <PopoverTrigger aria-label={pill ? undefined : "Filtrer par " + label}
      className={pill ? cn("filter-pill", active && "filter-pill--active") : cn(
        // The head of the column gives its capitals: a button would write its own case.
        "inline-flex cursor-pointer items-center gap-1 rounded-control py-1 whitespace-nowrap [text-transform:inherit] hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11",
        active && "text-info underline underline-offset-4",
      )}>
      {label}
      {pill ? <ChevronDownIcon aria-hidden="true" className="filter-pill__chevron" size={14} />
        : <FunnelIcon aria-hidden="true" className="size-3" fill={active ? "currentColor" : "none"} />}
    </PopoverTrigger>
    <PopoverContent align="start" className="w-64 p-4">
      <PopoverTitle className={cn(pill && "sr-only")}>{pill ? label : "Filtrer par " + label.toLocaleLowerCase("fr")}</PopoverTitle>
      {open && <form onSubmit={submit} className="grid gap-4">
        {fields.flatMap(keys).map(key => {
          if (key === "states") return <div className="grid gap-2" key={key}>
            {Object.entries(reviewLabels).map(([value, text]) =>
              <label key={value} className="flex items-center gap-2">
                <input type="checkbox" name={key} value={value} defaultChecked={filters.states?.some(s => s === value)} />
                {text}
              </label>)}
          </div>;
          if (key === "score" || key === "checks" || key === "content") {
            const name = key === "checks" ? "Contrôles effectués" : columns[key];
            const select = <NativeSelect aria-label={name} key={key} name={key} defaultValue={filters[key] ?? ""}>
              <option value="">Tout afficher</option>
              {key === "content" ? <>
                <option value="articles">Avec articles</option><option value="kits">Avec sous-kits</option>
                <option value="empty">Composition vide</option>
              </> : <>
                {key === "score" && <option value="none">Sans note</option>}
                {Array.from({ length: key === "score" ? 11 : 4 }, (_, n) =>
                  <option key={n} value={n}>{n}/{key === "score" ? 10 : 3}</option>)}
              </>}
            </NativeSelect>;
            return pill ? <label key={key} className="grid gap-1 text-xs">{name}{select}</label> : select;
          }
          const date = key === "from" || key === "until";
          const money = key === "min" || key === "max";
          const value = filters[key];
          return <label key={key} className="grid gap-1 text-xs">{pill && date ? "Créé " + labels[key].toLocaleLowerCase("fr") : labels[key]}
            <Input type={date ? "date" : "text"} name={key} maxLength={160}
              inputMode={money ? "decimal" : undefined} pattern={money ? "[0-9]{1,10}([.,][0-9]{1,2})?" : undefined}
              defaultValue={value && date ? day(value, key === "until") : value} />
          </label>;
        })}
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
        <div className="flex justify-between gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => apply(without(filters, fields))}>Effacer</Button>
          <Button type="submit" size="sm">Appliquer</Button>
        </div>
      </form>}
    </PopoverContent>
  </Popover>;
}
