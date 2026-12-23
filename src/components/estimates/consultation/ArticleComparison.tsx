"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { frenchDateOnly, isValidDateOnly } from "@/lib/date-only";
import { costProof } from "@/lib/estimates/consultation/costs";
import { offerCents, type Batch, type Recipient } from "@/lib/estimates/consultation/drafts";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import { displayUnit } from "@/lib/units/display";
import type { ProposedCost } from "./SupplierDrafts";
import { QuoteLinks } from "./QuoteFiles";

type ComparisonProps = {
  scope?: string;
  batch: Batch;
  currency: SupportedEstimateCurrency;
  editable: boolean;
  today: string;
  article: (supplier: number, line: number, patch: Partial<Recipient["articles"][number]>) => void;
  ready: () => Promise<boolean>;
  canApply: (id: string) => boolean;
  onOffer: (offer: ProposedCost) => void;
};

export function ArticleComparison(props: ComparisonProps) {
  const { batch, currency, today } = props;
  return <section className="space-y-2 pt-2">
    <h3 className="font-semibold">Comparaison par article</h3>
    <p className="text-xs text-muted-foreground">
      Prix unitaires HT en {currency}. Ouvrez un article pour voir les délais et les sources. La reprise dans le devis nécessite votre confirmation.
    </p>
    <div role="region" aria-label="Prix par fournisseur" tabIndex={0}
      className="@container/comparison max-h-[65vh] overflow-auto rounded-card border border-border-strong focus-visible:outline-2 focus-visible:outline-ring">
      <table aria-label="Comparaison par article" className="w-full table-fixed border-separate border-spacing-0 text-sm"
        style={{ minWidth: (21 + 14 * batch.recipients.length) + "rem" }}>
        <colgroup>
          <col style={{ width: "clamp(14rem, 32cqw, 34rem)" }} />
          <col className="w-28" />
          {batch.recipients.map(r => <col key={r.supplier} />)}
        </colgroup>
        <thead className="sticky top-0 z-20 bg-surface-subtle text-left">
          <tr>
            <th scope="col" className="border-b border-border-strong bg-surface-subtle px-4 py-2 font-semibold @min-[34rem]/comparison:sticky @min-[34rem]/comparison:left-0">Article</th>
            <th scope="col" className="border-b border-border-strong px-4 py-2 text-right font-semibold">Quantité</th>
            {batch.recipients.map(r => <th key={r.supplier} scope="col"
              className="break-words border-b border-l border-border-strong px-4 py-2 text-right font-semibold text-brand-blue">
              <div className="flex flex-wrap items-center justify-end gap-1">
                {r.supplier}
                {props.scope && <QuoteLinks compact scope={props.scope} recipient={r} />}
              </div>
              {r.validUntil && r.validUntil < today && <span className="ml-2 text-xs text-danger">Offre expirée</span>}
            </th>)}
          </tr>
        </thead>
        <tbody>{batch.lines.map((line, n) => <ComparisonRow key={line.key} {...props} n={n} />)}</tbody>
      </table>
    </div>
  </section>;
}

function ComparisonRow({ batch, n, currency, editable, today, article, ready, canApply, onOffer }: ComparisonProps & { n: number }) {
  const [expanded, setExpanded] = useState(false);
  const l = batch.lines[n];
  const applicable = l.lines.length === 1 && canApply(l.lines[0]);
  const marker = l.marker ?? "A" + (n + 1);
  return <tr className="group bg-surface align-top hover:bg-surface-subtle focus-within:bg-surface-subtle">
    <th scope="row" className="border-b border-border bg-inherit px-4 py-2 text-left font-normal group-last:border-b-0 @min-[34rem]/comparison:sticky @min-[34rem]/comparison:left-0 @min-[34rem]/comparison:z-10">
      <Button type="button" variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
        className="h-auto min-h-9 w-full items-baseline justify-start px-0 text-left whitespace-normal text-foreground">
        <ChevronRight aria-hidden="true" className={"size-4 shrink-0 self-center text-muted-foreground" + (expanded ? " rotate-90" : "")} />
        <span className="text-xs tabular-nums text-muted-foreground">{marker}</span>
        <span className="min-w-0 break-words font-medium">{l.title}</span>
      </Button>
      {expanded && <div className="space-y-1 pl-6 text-xs text-muted-foreground">
        {l.details && <p className="break-words">{l.details}</p>}
        <p>{applicable ? "Quantité du devis " + formatDecimalInput(l.estimate) + " " + l.unit + " · vérifiez les conditions de volume."
          : "Rapprochement manuel requis pour ce besoin."}</p>
      </div>}
    </th>
    <td className="break-words border-b border-border px-4 py-4 text-right tabular-nums group-last:border-b-0">
      {formatDecimalInput(l.quantity)} {displayUnit(l.unit)}
      {l.provisional && <span className="block text-xs text-muted-foreground">Provisoire</span>}
    </td>
    {batch.recipients.map((r, i) => {
      const a = r.articles[n], cents = offerCents(a.price);
      const changed = (r.kind ?? "supply") !== "supply" || a.unitOnly || l.provisional || !!a.ref || a.title !== l.title || a.details !== l.details;
      const evidence = [a.articleName, a.quoteRef, a.proof].filter(Boolean).join(" · ");
      return <td key={r.supplier} className="space-y-1 break-words border-b border-l border-border px-4 py-2 text-right text-xs group-last:border-b-0">
        {a.excluded ? <span className="block py-2 text-muted-foreground">Non demandé</span> : <>
          <div className="relative ml-auto max-w-48">
            <Input inputMode="decimal" size="sm" aria-label={"Prix HT de " + l.title + " chez " + r.supplier}
              className={"peer px-2 text-right font-semibold tabular-nums placeholder:font-normal" + (cents ? " text-transparent focus:text-foreground" : "")}
              placeholder={evidence ? "PU non renseigné" : "Prix non reçu"} aria-invalid={!!a.price && !cents}
              disabled={!editable} value={a.price} onChange={e => article(i, n, { price: e.target.value, ...(a.proof ? {
                proof: undefined, sourceId: undefined, articleName: undefined, quoteRef: undefined,
              } : {}) })} />
            {cents && <span aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-end px-2 text-sm font-semibold tabular-nums peer-focus:hidden">
              {formatCurrency(cents, currency)}
            </span>}
          </div>
          {a.price && !cents && <p className="text-danger">Prix invalide</p>}
          {a.unitOnly && <p className="font-medium text-brand-blue">PU seul · quantité non transmise</p>}
          {evidence && (!a.price || expanded) && <p className="text-muted-foreground">{evidence}</p>}
          {expanded && <div className="space-y-2 pt-1">
            <label className="flex flex-wrap items-center justify-end gap-2">Délai
              <Input size="sm" className="max-w-48 px-2 text-right" aria-label={"Délai de " + l.title + " chez " + r.supplier}
                disabled={!editable} value={a.delay ?? ""} onChange={e => article(i, n, { delay: e.target.value })} />
            </label>
            {(r.date || r.reference) && <p>{[r.reference, frenchDateOnly(r.date)].filter(Boolean).join(" · ")}</p>}
            {changed && <p>Caractéristiques à rapprocher · {a.title} {a.details} {a.ref}</p>}
          </div>}
          {!expanded && changed && cents && <p className="text-muted-foreground">Caractéristiques à vérifier</p>}
          {applicable && <Button type="button" size="sm" variant="outline"
            aria-label={"Vérifier la reprise de " + l.title + " chez " + r.supplier}
            disabled={!editable || changed || !cents || !isValidDateOnly(r.date) || r.date > today ||
              (!!r.validUntil && (!isValidDateOnly(r.validUntil) || r.validUntil < today))}
            onClick={async () => {
              if (cents && await ready()) onOffer({ id: l.lines[0], cents, supplier: r.supplier, reference: r.reference, date: r.date,
                document: costProof(batch, i, n) });
            }}>Vérifier la reprise</Button>}
        </>}
      </td>;
    })}
  </tr>;
}
