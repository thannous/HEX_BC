"use client";

import { useState } from "react";
import { confirmQuoteAction } from "@/app/dashboard/affaires/_actions/accepted-quote";
import { LeaveImportGuard } from "@/components/products/costing-workbook/LeaveImportGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { MAX_QUOTE_LINES, parseQuoteLine, quoteAmount, quoteCents, quoteTotal, type QuoteInput } from "@/lib/affaires/accepted-quote";
import { formatCurrency, SUPPORTED_ESTIMATE_CURRENCIES, type SupportedEstimateCurrency } from "@/lib/money";

const blank = { title: "", unit: "", quantity: "", price: "", source: "Saisie manuelle" };
const columns = [
  ["title", "Poste", "min-w-52"], ["unit", "Unité", "w-24"],
  ["quantity", "Quantité", "w-32"], ["price", "PU HT", "w-36"],
] as const;

export function AcceptedQuoteReview({ projectId, documentId, review }: {
  projectId: string; documentId: string;
  review: { rows: QuoteInput[]; scope: string; ignored: number; sha256: string; updatedAt: string };
}) {
  const [rows, setRows] = useState(() => (review.rows.length ? review.rows : [blank]).map((row, id) => ({ id, row })));
  const [nextId, setNextId] = useState(rows.length);
  const [currency, setCurrency] = useState<SupportedEstimateCurrency>("EUR");
  const [discount, setDiscount] = useState("0");
  const [sold, setSold] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const parsed = rows.map(({ row }) => parseQuoteLine(row));
  const lines = parsed.filter(line => line !== null);
  const total = lines.length === rows.length && rows.length ? quoteTotal(lines) : null;
  const soldCents = quoteCents(sold);
  const discountCents = quoteCents(discount);
  const net = total === null || discountCents === null ? null : total - discountCents;
  const matches = net !== null && net > 0 && net === soldCents;

  function edited() {
    setDirty(true);
    setConfirmed(false);
    setError("");
  }

  async function save() {
    if (!matches || !confirmed || busy) return;
    if (new TextEncoder().encode(JSON.stringify(lines)).length > 950_000) {
      setError("Le devis est trop volumineux. Raccourcissez les libellés avant de confirmer.");
      return;
    }
    setBusy(true);
    try {
      const result = await confirmQuoteAction(projectId, documentId, {
        lines, totalCents: soldCents, discountCents, currency, confirmed, sha256: review.sha256, updatedAt: review.updatedAt,
      });
      if (result.error) setError(result.error);
      else setDirty(false);
    } catch {
      setError("Confirmation interrompue. Vérifiez la référence avant de réessayer.");
    } finally {
      setBusy(false);
    }
  }

  return <fieldset disabled={busy} className="grid min-w-0 gap-4">
    <LeaveImportGuard warn={dirty} guardLinks={dirty} description="Les corrections de ce devis seront perdues si vous quittez maintenant." />
    <div>
      <h2 className="font-semibold">Vérifier les postes vendus</h2>
      <p className="text-sm text-muted-foreground">{review.scope} · {review.rows.length} poste(s) proposé(s).
        {" "}Comparez les lignes avec l’original, complétez les oublis et retirez les sous-totaux.
        {" "}Saisissez les quantités au millième et les prix au centime.</p>
      {!review.rows.length && <p className="text-sm text-warning">Aucun tableau exploitable. Recopiez les postes ou déposez un fichier Excel avec les colonnes Poste, Unité, Quantité et PU HT.</p>}
      {review.ignored > 0 && <p className="text-sm text-warning">{review.ignored} ligne(s) non importée(s). Vérifiez la source avant de poursuivre.</p>}
    </div>
    <div className="max-h-[50vh] overflow-auto rounded-card border">
      <table className="w-full text-left text-sm tabular-nums" aria-label="Postes du devis accepté">
        <thead className="sticky top-0 z-10 bg-surface-subtle"><tr>
          {columns.map(([key, label]) => <th key={key} className="p-2">{label}</th>)}
          <th className="whitespace-nowrap p-2 text-right">Total HT</th><th><span className="sr-only">Actions</span></th>
        </tr></thead>
        <tbody>{rows.map(({ id, row }, index) => {
          const line = parsed[index];
          return <tr key={id} className="border-t align-top">
            {columns.map(([key, label, width]) => <td key={key} className={`p-2 ${width}`}>
              <Input size="sm" className="w-full" aria-label={`${label} ${index + 1}`} value={row[key]}
                inputMode={key === "quantity" || key === "price" ? "decimal" : "text"}
                onChange={event => {
                  const value = event.target.value;
                  edited();
                  setRows(rows.map(item => item.id === id ? { id, row: { ...row, [key]: value } } : item));
                }} />
              {key === "title" && <small className="block pt-1 text-muted-foreground">{row.source}</small>}
            </td>)}
            <td className="whitespace-nowrap p-2 pt-4 text-right">{line ? formatCurrency(quoteAmount(line)!, currency) :
              <span className="text-warning">À vérifier</span>}</td>
            <td className="p-2"><Button variant="ghost" aria-label={`Retirer le poste ${index + 1}`}
              onClick={() => { edited(); setRows(rows.filter(item => item.id !== id)); }}>Retirer</Button></td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    <Button className="justify-self-start" variant="outline" disabled={rows.length >= MAX_QUOTE_LINES}
      onClick={() => { edited(); setRows([...rows, { row: blank, id: nextId }]); setNextId(nextId + 1); }}>Ajouter un poste</Button>
    <section className="grid gap-4 rounded-card border bg-surface p-4">
      <div className="grid gap-4 text-sm font-medium md:grid-cols-3 lg:grid-cols-5">
        <label className="grid gap-2">Devise
          <NativeSelect value={currency} onChange={event => { edited(); setCurrency(event.target.value as SupportedEstimateCurrency); }}>
            {SUPPORTED_ESTIMATE_CURRENCIES.map(code => <option key={code}>{code}</option>)}
          </NativeSelect>
        </label>
        <label className="grid gap-2">Remise globale HT
          <Input inputMode="decimal" value={discount} onChange={event => { edited(); setDiscount(event.target.value); }} />
        </label>
        <label className="grid gap-2">Montant HT vendu
          <Input inputMode="decimal" placeholder="Montant de l’original" value={sold} onChange={event => { edited(); setSold(event.target.value); }} />
        </label>
        <p className="grid gap-2">Total HT des postes<strong className="text-lg">{total === null ? "—" : formatCurrency(total, currency)}</strong></p>
        <p className="grid gap-2" role="status">Écart HT<strong className={matches ? "text-success" : "text-warning"}>
          {matches ? "Montants concordants" : total === null ? "Vérifiez les lignes" : net === null || net <= 0 ? "Vérifiez la remise et le total" : !soldCents ? "Saisissez le montant vendu" : formatCurrency(net - soldCents, currency)}
        </strong></p>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={confirmed} disabled={!matches} onChange={event => setConfirmed(event.target.checked)} />
        Je confirme que le client a accepté ce devis et que les postes correspondent à la vente. La référence sera définitive.
      </label>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <Button className="justify-self-start" disabled={!confirmed || !matches || busy} onClick={save}>
        {busy ? "Validation en cours…" : "Figer la référence"}
      </Button>
    </section>
  </fieldset>;
}
