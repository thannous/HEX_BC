"use client";

import { ProductEditLink } from "@/components/products/ProductEditLink";

import { useState } from "react";
import { CheckSquare, Square } from "lucide-react";
import { Input } from "@/components/ui/input";
import { frenchDateOnly } from "@/lib/date-only";
import { basisOf, type Batch } from "@/lib/estimates/consultation/drafts";
import type { Need } from "@/lib/estimates/consultation/needs";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import { displayUnit } from "@/lib/units/display";

// Keep even lines since removed from the estimate. A revision alone reconciles
// the saved selection with the current quantities and suppliers.
export function selectionRows(batch: Batch, needs: Need[]) {
  const saved = new Set(batch.lines.map(line => line.key));
  const byKey = new Map(needs.map(need => [need.key, need]));
  const rows = batch.lines.map(({ key, title, quantity, unit, basis }) => {
    const need = byKey.get(key);
    const catalogue = need?.catalogue && basisOf(need) === basis ? need.catalogue : undefined;
    return { key, title, quantity, unit, catalogue, included: true };
  });
  const others = needs.filter(need => !saved.has(need.key)).map(need => ({
    key: need.key, title: need.title, catalogue: need.catalogue, quantity: need.proposed, unit: need.unit, included: false,
  }));
  return [...rows, ...others];
}

export function RequestSelection({ batch, rows, prepare }: {
  batch: Batch; rows: ReturnType<typeof selectionRows>; prepare: boolean;
}) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLocaleLowerCase("fr");
  const visible = rows.filter(row => prepare ? row.included : [row.title, row.catalogue?.reference].some(value => value?.toLocaleLowerCase("fr").includes(search)));
  return <section className="space-y-4">
    <div>
      <h2 className="text-lg font-semibold">{prepare ? "Préparation de la demande" : "Besoins de la consultation"}</h2>
      <p className="text-sm text-muted-foreground">Sélection enregistrée - Lecture seule</p>
    </div>
    {prepare ? <ul className="divide-y divide-border rounded-card border border-border bg-surface px-4 text-sm">
      {batch.recipients.map(r => <li key={r.supplier} className="flex flex-wrap justify-between gap-2 py-4">
        <strong>{r.supplier}</strong>
        <span>{r.deadline ? "Réponse souhaitée le " + frenchDateOnly(r.deadline) : "Sans échéance"}</span>
      </li>)}
    </ul> : <Input aria-label="Rechercher un article" type="search" placeholder="Rechercher un article" value={query} onChange={e => setQuery(e.target.value)} />}
    <ul className="divide-y divide-border rounded-card border border-border bg-surface px-4 text-sm">
      {visible.map(row => {
        const { included } = row;
        const Icon = included ? CheckSquare : Square;
        return <li key={row.key} className="flex items-center gap-2 py-4">
          <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="sr-only">{included ? "Inclus" : "Non inclus"}</span>
          <span className="min-w-0 wrap-anywhere">{row.title}
            {row.catalogue && <> - <ProductEditLink productId={row.catalogue.id}>{row.catalogue.reference}</ProductEditLink></>}
          </span>
          <span className="ml-auto shrink-0 tabular-nums">{row.quantity == null ? "À préciser" : formatDecimalInput(row.quantity) + " " + displayUnit(row.unit)}</span>
        </li>;
      })}
      {!visible.length && <li className="py-4">Aucun article trouvé.</li>}
    </ul>
  </section>;
}
