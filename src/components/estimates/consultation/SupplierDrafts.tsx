"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { frenchDateOnly, isValidDateOnly } from "@/lib/date-only";
import { offerCents, previewMessage, type Batch, type Recipient } from "@/lib/estimates/consultation/drafts";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";

export type ProposedCost = { id: string; cents: number; supplier: string; date: string; reference: string };

export function SupplierDrafts({ batch, currency, editable, update, ready, onOffer, canApply, today }: {
  batch: Batch; currency: SupportedEstimateCurrency; editable: boolean; today: string;
  update: (next: Batch) => void; ready: () => Promise<boolean>; onOffer: (offer: ProposedCost) => void;
  canApply: (id: string) => boolean;
}) {
  const [index, setIndex] = useState(0);
  const [copied, setCopied] = useState("");
  const recipient = batch.recipients[index];
  const message = previewMessage(batch, recipient);
  function patch(i: number, fields: Partial<Recipient>) {
    setCopied("");
    update({ ...batch, recipients: batch.recipients.map((r, n) => n === i ? { ...r, ...fields } : r) });
  }
  function article(i: number, row: number, value: Partial<Recipient["articles"][number]>) {
    patch(i, { articles: batch.recipients[i].articles.map((a, n) => n === row ? { ...a, ...value } : a) });
  }
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2">
      {batch.recipients.map((r, i) => <Button key={r.supplier} type="button" aria-pressed={i === index}
        variant={i === index ? "primary" : "outline"} onClick={() => { setIndex(i); setCopied(""); }}>{r.supplier}</Button>)}
    </div>
    <div className="grid gap-4 md:grid-cols-2">
      <fieldset disabled={!editable} className="space-y-4">
        <legend className="font-semibold">Brouillon pour {recipient.supplier}</legend>
        <label className="block text-xs">Réponse souhaitée
          <Input type="date" min={today} value={recipient.deadline} onChange={e => patch(index, { deadline: e.target.value })} /></label>
        {batch.lines.map((l, n) => <div key={l.key} className="space-y-1">
          <label className="block text-xs">{formatDecimalInput(l.quantity)} {l.unit}
            <Input aria-label={"Désignation de " + l.title} value={recipient.articles[n].title}
              onChange={e => article(index, n, { title: e.target.value })} /></label>
          <Input aria-label={"Caractéristiques de " + l.title} placeholder="Caractéristiques techniques" value={recipient.articles[n].details}
            onChange={e => article(index, n, { details: e.target.value })} />
          <Disclosure className="text-xs text-muted-foreground" label="Sources internes">
            {l.sources.map((s, j) => <p key={j}>{s}</p>)}</Disclosure>
        </div>)}
      </fieldset>
      <section className="space-y-4">
        <h3 className="font-semibold">Aperçu fournisseur</h3>
        {message ? <pre className="whitespace-pre-wrap break-words rounded-control border border-border p-4 font-sans"
          data-testid="supply-consultation-preview">{message}</pre>
          : <p role="alert">Vérifiez la date, les désignations et les caractéristiques. Retirez les mentions de prix, de marge ou de concurrents.</p>}
        <Button type="button" variant="outline" disabled={!message || !editable || recipient.deadline < today} onClick={async () => {
          if (!message || !await ready()) return;
          try { await navigator.clipboard.writeText(message); setCopied("Brouillon copié."); }
          catch { setCopied("Copie indisponible. Sélectionnez le texte de l’aperçu."); }
        }}>Copier le brouillon</Button>
        {copied && <p role="status">{copied}</p>}
      </section>
    </div>
    <section className="space-y-4 border-t border-border pt-4">
      <h3 className="font-semibold">Comparer les offres reçues</h3>
      <p className="text-xs">Saisie interne des prix unitaires HT en {currency}. Pour reprendre une offre, vérifiez la ligne puis confirmez le coût chantier dans le devis.</p>
      {batch.recipients.map((r, i) => <fieldset disabled={!editable} key={r.supplier} className="flex flex-wrap items-end gap-2">
        <legend className="font-medium">{r.supplier} · {r.articles.some(a => offerCents(a.price)) ? "Offre reçue" : "Brouillon"}</legend>
        <label className="text-xs">Date de l’offre<Input type="date" aria-label={"Date de l’offre de " + r.supplier} max={today}
          value={r.date} onChange={e => patch(i, { date: e.target.value })} /></label>
        <label className="grow text-xs">Référence de l’offre<Input maxLength={120} aria-label={"Référence de l’offre de " + r.supplier}
          value={r.reference} onChange={e => patch(i, { reference: e.target.value })} /></label>
      </fieldset>)}
      {batch.lines.map((l, n) => <div className="rounded-control border border-border p-4" key={l.key}>
        <p className="font-medium">{l.title} · {formatDecimalInput(l.quantity)} {l.unit}</p>
        <p className="text-xs">{l.lines.length === 1 && canApply(l.lines[0])
          ? "Quantité du devis " + formatDecimalInput(l.estimate) + " " + l.unit + " · vérifiez les conditions de volume."
          : "Rapprochement manuel requis pour ce besoin."}</p>
        {batch.recipients.map((r, i) => {
          const a = r.articles[n], cents = offerCents(a.price);
          const changed = a.title !== l.title || a.details !== l.details;
          return <div key={i} className="mt-2 flex flex-wrap items-center gap-2">
            <div className="min-w-36 flex-1 text-xs">{r.supplier} · {frenchDateOnly(r.date) ?? "Date à préciser"}
              {changed && <p>Caractéristiques à rapprocher · {a.title} {a.details}</p>}</div>
            <Input className="w-32" inputMode="decimal" aria-label={"Prix HT de " + l.title + " chez " + r.supplier}
              placeholder={"HT / " + l.unit} disabled={!editable} value={a.price} onChange={e => article(i, n, { price: e.target.value })} />
            <span className="min-w-24">{cents ? formatCurrency(cents, currency) : a.price ? "Prix invalide" : "—"}</span>
            {l.lines.length === 1 && canApply(l.lines[0]) && <Button type="button" size="sm" variant="outline"
              aria-label={"Vérifier la reprise de " + l.title + " chez " + r.supplier}
              disabled={!editable || changed || !cents || !isValidDateOnly(r.date) || r.date > today}
              onClick={async () => {
                if (cents && await ready()) onOffer({ id: l.lines[0], cents, supplier: r.supplier, reference: r.reference, date: r.date });
              }}>Vérifier la reprise</Button>}
          </div>;
        })}
      </div>)}
    </section>
  </div>;
}
