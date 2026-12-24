"use client";

import { useState } from "react";
import { ChevronDown, Folders } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { offerCents, type Batch } from "@/lib/estimates/consultation/drafts";
import { plural } from "@/lib/text/plural";

export const batchTitle = (b: Batch) => b.title || b.recipients[0]?.articles[0]?.family || b.lines[0]?.title || "Consultation";
export const sameGroup = (a: Batch, b: Batch) => a.group === b.group;
function progress(b: Batch) {
  const priced = b.recipients.filter(r => r.articles.some(a => !a.excluded && offerCents(a.price)));
  if (priced.length) return priced.length !== b.recipients.length || priced.some(r => r.articles.some(a => !a.excluded && !offerCents(a.price))) ? "Offre partielle" : "Offre reçue";
  return b.recipients.some(r => r.requested) ? "En attente" : "Brouillon";
}

type ListProps = { batches: Batch[]; index: number; select: (n: number) => void };

export function BatchPicker({ batches, index, select, pending }: ListProps & { pending: boolean }) {
  const [open, setOpen] = useState(false);
  const current = batches[index];
  const title = current ? batchTitle(current) : "Nouvelle préparation";
  const count = new Set(batches.map(batch => batch.group)).size;
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger disabled={pending} render={<Button type="button" variant="primary" />}
      aria-label={`Choisir une consultation, ${title}, ${plural(count, "consultation disponible", "consultations disponibles")}`}
      className="h-auto w-full max-w-full py-2 text-left sm:w-80">
      <Folders aria-hidden="true" className="size-5" />
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-medium whitespace-normal">Choisir une consultation</span>
        <span className="block truncate">{title}</span>
      </span>
      <span className="grid h-5 min-w-5 place-items-center rounded-full bg-brand-canvas/20 px-1 text-xs tabular-nums">{count}</span>
      <ChevronDown aria-hidden="true" className={open ? "rotate-180" : undefined} />
    </PopoverTrigger>
    <PopoverContent align="start" className="max-h-[80dvh] w-96 max-w-[calc(100vw-2rem)] overflow-y-auto">
      <PopoverTitle>Mes consultations</PopoverTitle>
      <BatchList batches={batches} index={index} select={n => { setOpen(false); select(n); }} />
      <NativeSelect aria-label="Historique des consultations" value={index} onChange={e => { setOpen(false); select(Number(e.target.value)); }}>
        {!current && <option value={-1} disabled>Historique des consultations</option>}
        {batches.map((b, n) => <option key={n} value={n}>{batchTitle(b)} · {new Date(b.created).toLocaleString("fr-FR")}</option>)}
      </NativeSelect>
    </PopoverContent>
  </Popover>;
}

export function BatchList({ batches, index, select }: ListProps) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const seen = new Set<string | undefined>();
  const entries = batches.map((b, n) => ({ b, n })).reverse().filter(({ b }) => {
    if (seen.has(b.group)) return false;
    seen.add(b.group);
    const text = [batchTitle(b), ...b.recipients.map(r => r.supplier), ...b.lines.map(l => l.title)].join(" ");
    return (!filter || filter === progress(b)) && text.toLocaleLowerCase("fr").includes(search.trim().toLocaleLowerCase("fr"));
  });
  return <div className="max-h-64 overflow-y-auto border-b border-border bg-surface-subtle lg:max-h-[70vh] lg:border-r lg:border-b-0">
    <div className="sticky top-0 z-10 space-y-2 bg-surface-subtle p-4">
      <Input type="search" aria-label="Rechercher une consultation" placeholder="Famille, article, fournisseur…" value={search} onChange={e => setSearch(e.target.value)} />
      <NativeSelect value={filter} aria-label="État de la consultation" onChange={e => setFilter(e.target.value)}>
        <option value="">Tous les statuts</option>
        {["Brouillon", "En attente", "Offre partielle", "Offre reçue"].map(label => <option key={label}>{label}</option>)}
      </NativeSelect>
    </div>
    {!entries.length && <p className="p-4 text-sm">Aucun résultat.</p>}
    {entries.map(({b, n}) => <Button variant="ghost" type="button" key={n} aria-pressed={!!batches[index] && sameGroup(batches[index], b)}
      className="block h-auto w-full rounded-none border-t border-border p-4 text-left text-sm hover:bg-surface aria-pressed:bg-accent aria-pressed:text-brand-blue"
      onClick={() => select(n)}>
      <strong className="block truncate">{batchTitle(b)}</strong>
      <span className="mt-1 flex justify-between gap-2 text-xs">
        <span className="truncate">{b.recipients.map(r => r.supplier).join(", ")}</span><span className="shrink-0">{progress(b)}</span>
      </span>
    </Button>)}
  </div>;
}
