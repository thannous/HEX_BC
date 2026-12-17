"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import Image from "next/image";
import { draftFile, messageHtml } from "./mail";
import { ReplyImport } from "./ReplyImport";
import { QuoteImport } from "./QuoteImport";
import { offerSummary } from "@/lib/estimates/consultation/quote";
import { costProof } from "@/lib/estimates/consultation/costs";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { frenchDateOnly, isValidDateOnly } from "@/lib/date-only";
import { downloadBlob } from "@/lib/browser-download";
import { NativeSelect } from "@/components/ui/native-select";
import { offerCents, requestTypes, sellerDocument, type Batch, type Recipient } from "@/lib/estimates/consultation/drafts";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";

export type ProposedCost = { document?: string; id: string; cents: number; supplier: string; date: string; reference: string };

export function SupplierDrafts({ scope, offers, batch, currency, editable, update, ready, onOffer, canApply, today }: {
  scope: string; offers: boolean; batch: Batch; currency: SupportedEstimateCurrency; editable: boolean; today: string;
  update: (next: Batch) => void; ready: () => Promise<boolean>; onOffer: (offer: ProposedCost) => void;
  canApply: (id: string) => boolean;
}) {
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState("");
  const recipient = batch.recipients[index];
  const revision = useRef(0);
  useLayoutEffect(() => () => { revision.current++; }, [update, index, offers, editable]);

  const answered = recipient.articles.some(a => a.price.trim() || a.delay?.trim()) || !!(recipient.date || recipient.reference || recipient.conditions || recipient.validUntil);
  const frozen = answered || recipient.requested;
  const doc = sellerDocument(batch, recipient);
  const message = doc?.parts.join("\n");
  async function excel() {
    if (!doc || !await ready()) return;
    try {
      const { workbook } = await import("./workbook");
      downloadBlob(await workbook(doc), "demande-de-prix.xlsx");
    } catch { setCopied("Export Excel indisponible."); }
  }
  async function loadSavedText() {
    const revisionAtStart = revision.current;
    try {
      const { readMyConsultationTemplate } = await import("@/lib/estimates/consultation/read");
      const { renderConsultationMessage } = await import("@/lib/material-requests/consultation-template");
      const template = await readMyConsultationTemplate(scope);
      if (!template) { setCopied("Aucun modèle personnel ou entreprise enregistré."); return; }
      // Only reuse the envelope. Article identity and quantity belong to the consultation.
      const body = renderConsultationMessage({
        template: { message: template.message, line: "{désignation}" }, supplierName: recipient.supplier,
        affaireName: recipient.project ?? "", deliveryPlace: null, withReferences: false,
        lines: [{ position: 1, designation: "ARTICLES_MERGEONE", quantity: null, unit: null,
          material: null, dimension: null, precision: null, reference: null, originalText: null, supplierSku: null }],
      });
      const sections = body.split("ARTICLES_MERGEONE");
      if (sections.length !== 2) { setCopied("Le modèle doit contenir un bloc de lignes."); return; }
      if (revision.current !== revisionAtStart) return;
      patch(index, { intro: sections[0].replace(/^Bonjour[,]?\s*/iu, "").trim(), signature: sections[1].trim() });
    } catch { setCopied("Modèle indisponible. Le brouillon reste inchangé."); }
  }
  function patch(i: number, fields: Partial<Recipient>) {
    setCopied("");
    update({ ...batch, recipients: batch.recipients.map((r, n) => n === i ? { ...r, ...fields, token: offers ? r.token : crypto.randomUUID() } : r) });
  }
  function article(i: number, row: number, value: Partial<Recipient["articles"][number]>) {
    patch(i, { articles: batch.recipients[i].articles.map((a, n) => n === row ? { ...a, ...value } : a) });
  }
  return <fieldset disabled={loading} className="min-w-0 space-y-4">
    {!offers && <><div className="flex flex-wrap gap-2">
      {batch.recipients.map((r, i) => <Button key={r.supplier} type="button" aria-pressed={i === index}
        variant={i === index ? "primary" : "outline"} onClick={() => { setIndex(i); setCopied(""); }}>{r.supplier}</Button>)}
    </div>
    <div className="grid gap-4 md:grid-cols-2">
      <fieldset disabled={!editable || frozen} className="space-y-4">
        <legend className="font-semibold">Brouillon pour {recipient.supplier}</legend>
        {frozen && <p>{answered ? "Réponse saisie." : "En attente de réponse."} Préparez une nouvelle version pour modifier la demande.</p>}
        <label className="block text-xs">Adresse du fournisseur
          <Input type="email" maxLength={254} autoComplete="off" placeholder="Facultative" value={recipient.address ?? ""}
            onChange={e => patch(index, { address: e.target.value })} /></label>
        <label className="block text-xs">Objet du mail
          <Input placeholder="Généré à partir du projet et de la famille" maxLength={240} value={recipient.subject ?? ""}
            onChange={e => patch(index, { subject: e.target.value })} /></label>
        <label className="block text-xs">Projet public<Input value={recipient.project ?? ""} onChange={e => patch(index, { project: e.target.value })} /></label>
        <NativeSelect aria-label="Type de demande" value={recipient.kind ?? "supply"}
          onChange={e => patch(index, { kind: e.target.value as Recipient["kind"] })}>
          <option value="supply">Fourniture simple</option><option value="sizing">Dimensionnement</option>
          <option value="service">Fourniture avec prestation</option>
        </NativeSelect>
        <Button type="button" variant="outline" disabled={!!(recipient.intro || recipient.signature)}
          onClick={async () => { setLoading(true); try { await loadSavedText(); } finally { setLoading(false); } }}>
          Utiliser mon modèle ou celui de l’entreprise
        </Button>
        <label className="block text-xs">Salutation<Input placeholder="Bonjour," maxLength={160}
          value={recipient.greeting ?? ""} onChange={e => patch(index, { greeting: e.target.value })} /></label>
        <label className="block text-xs">Introduction personnalisée
          <Textarea value={recipient.intro ?? ""} placeholder={requestTypes[recipient.kind ?? "supply"]}
            onChange={e => patch(index, { intro: e.target.value })} /></label>
        <label className="block text-xs">Précisions après les articles<Textarea maxLength={2000}
          value={recipient.closing ?? ""} onChange={e => patch(index, { closing: e.target.value })} /></label>
        <label className="block text-xs">Signature<Textarea className="block w-full border p-2" value={recipient.signature ?? ""}
          onChange={e => patch(index, { signature: e.target.value })} /></label>
        {recipient.logo ? <Button type="button" variant="outline" onClick={() => patch(index, { logo: undefined })}>Retirer le logo</Button>
          : <label className="block text-xs">Logo de signature (PNG ou JPEG, 100 Ko maximum)
            <Input type="file" accept="image/png,image/jpeg" onChange={event => {
              const file = event.target.files?.[0];
              if (!file) return;
              if (file.size > 100000 || !["image/png", "image/jpeg"].includes(file.type)) { setCopied("Logo invalide ou trop lourd."); return; }
              const start = revision.current;
              const reader = new FileReader();
              reader.onload = () => {
                if (start === revision.current && typeof reader.result === "string" && /^data:image\/(png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/)/.test(reader.result))
                  patch(index, { logo: reader.result });
                else setCopied("Vérifiez votre logo.");
              };
              reader.readAsDataURL(file);
            }} />
          </label>}
        <label className="block text-xs">Réponse souhaitée
          <Input type="date" min={today} value={recipient.deadline} onChange={e => patch(index, { deadline: e.target.value })} /></label>
        {batch.lines.map((l, n) => <div key={l.key} className="space-y-1">
          <label className="text-sm"><input type="checkbox" checked={!recipient.articles[n].excluded}
            onChange={e => article(index, n, { excluded: !e.target.checked })} /> {l.marker ?? "A" + (n + 1)} · {l.title} {l.provisional && "· Provisoire"}</label>
          {!recipient.articles[n].excluded && <>
          <label className="block text-xs"><input type="checkbox" checked={!!recipient.articles[n].unitOnly}
            onChange={e => article(index, n, { unitOnly: e.target.checked })} /> Prix unitaire seul</label>
          <Input aria-label={"Famille de " + l.title} placeholder="Famille publique" value={recipient.articles[n].family ?? ""}
            onChange={e => article(index, n, { family: e.target.value })} />
          <Input aria-label={"Référence fabricant de " + l.title} placeholder="Référence fabricant" value={recipient.articles[n].ref ?? ""}
            onChange={e => article(index, n, { ref: e.target.value })} />
          <label className="block text-xs">{formatDecimalInput(l.quantity)} {l.unit}
            <Input aria-label={"Désignation de " + l.title} value={recipient.articles[n].title}
              onChange={e => article(index, n, { title: e.target.value })} /></label>
          <Input aria-label={"Caractéristiques de " + l.title} placeholder="Caractéristiques techniques" value={recipient.articles[n].details}
            onChange={e => article(index, n, { details: e.target.value })} />
          <Disclosure className="text-xs text-muted-foreground" label="Sources internes">
            {l.sources.map((s, j) => <p key={j}>{s}</p>)}</Disclosure></>}
        </div>)}
      </fieldset>
      <section className="min-w-0 space-y-4 self-start rounded-card border border-border bg-surface p-4">
        <h3 className="font-semibold">Aperçu fournisseur</h3>
        <p className="text-xs text-muted-foreground">Brouillon MergeOne à copier dans votre messagerie. Aucun envoi depuis cette page.</p>
        {doc && <><p className="break-words font-medium">{doc.subject}</p>
          {doc.address && <p className="break-all text-sm">À {doc.address}</p>}
          <Button type="button" variant="ghost" disabled={!editable} onClick={async () => {
            try { await navigator.clipboard.writeText(doc.subject); setCopied("Objet copié."); }
            catch { setCopied("Sélectionnez l’objet dans l’aperçu."); }
          }}>Copier l’objet</Button></>}
        {doc ? <pre className="whitespace-pre-wrap break-words rounded-control border border-border p-4 font-sans"
          data-testid="supply-consultation-preview">{doc.parts.map((line, i) =>
            <span key={i}>{i > 0 && "\n"}{doc.headings.includes(i) ? <u>{line}</u> : line}</span>)}</pre>
          : <p role="alert">Vérifiez le destinataire, la date, les désignations et les caractéristiques. Retirez les mentions de prix, de marge ou de concurrents.</p>}
        {doc?.logo && <Image src={doc.logo} width={140} height={60} unoptimized alt="Logo de signature" className="h-auto" />}
        <Button type="button" variant="outline" disabled={!message || !editable || recipient.deadline < today} onClick={async () => {
          if (!message || !await ready()) return;
          try {
            if (doc && navigator.clipboard.write && typeof ClipboardItem !== "undefined") {
              await navigator.clipboard.write([new ClipboardItem({
                "text/plain": new Blob([message], { type: "text/plain" }),
                "text/html": new Blob([messageHtml(doc)], { type: "text/html" }),
              })]);
            } else await navigator.clipboard.writeText(message);
            setCopied("Brouillon copié."); }
          catch { setCopied("Copie indisponible. Sélectionnez le texte de l’aperçu."); }
        }}>Copier le brouillon</Button>
        {doc && !doc.token && <p role="status">Pour exporter cet ancien brouillon en Excel, ouvrez Besoins, revoyez la sélection et confirmez une nouvelle version.</p>}
        <Button type="button" variant="outline" disabled={!doc?.token || !message || !editable || recipient.deadline < today}
          onClick={() => void excel()}>Exporter Excel</Button>
        <Button type="button" variant="outline" disabled={!doc || !editable || recipient.deadline < today}
          onClick={async () => { if (doc && await ready()) downloadBlob(draftFile(doc), "consultation.eml"); }}>Brouillon .eml</Button>
        {editable && !answered && <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!!recipient.requested} disabled={!doc && !recipient.requested}
            onChange={e => update({ ...batch, recipients: batch.recipients.map((r, i) =>
              i === index ? { ...r, requested: e.target.checked } : r) })} />
          J’ai envoyé cette demande depuis ma messagerie
        </label>}
        {copied && <p role="status">{copied}</p>}
      </section>
    </div>
    </>}
    {offers && <section className="space-y-4 border-t border-border pt-4">
      <h3 className="font-semibold">Comparer les offres reçues</h3>
      <p className="text-xs">Saisie interne des prix unitaires HT en {currency}. Pour reprendre une offre, vérifiez la ligne puis confirmez le coût chantier dans le devis.</p>
      {batch.recipients.map((r, i) => {
        const summary = offerSummary(batch, r);
        return <fieldset disabled={!editable} key={r.supplier} className="flex min-w-0 flex-wrap items-end gap-2 rounded-control border border-border p-4">
        <legend className="font-medium">{r.supplier} · {summary.answered ? summary.answered === summary.requested ?
          "Offre reçue" : "Offre partielle" : r.requested ? "En attente" : "Brouillon"}</legend>
        <p className="w-full text-sm">{summary.answered} / {summary.requested} prix reçus
          {summary.total !== null ? " · " + formatCurrency(summary.total, currency) + " HT hors frais" :
            summary.answered > 0 ? " · Comparer article par article" : ""}
          {r.validUntil && r.validUntil < today && " · Offre expirée"}</p>
        {editable && <QuoteImport batch={batch} recipient={r} accept={articles => patch(i, { articles })} />}
        {editable && <ReplyImport batch={batch} recipient={r} accept={articles => patch(i, { articles })} />}
        <label className="text-xs">Conditions<Input aria-label={"Conditions de " + r.supplier} value={r.conditions ?? ""}
          onChange={e => patch(i, { conditions: e.target.value })} /></label>
        <label className="text-xs">Date de l’offre<Input type="date" aria-label={"Date de l’offre de " + r.supplier} max={today}
          value={r.date} onChange={e => patch(i, { date: e.target.value })} /></label>
        <label className="text-xs">Valable jusqu’au<Input type="date" min={r.date} aria-label={"Validité de " + r.supplier}
          value={r.validUntil ?? ""} onChange={e => patch(i, { validUntil: e.target.value })} /></label>
        <label className="grow text-xs">Référence de l’offre<Input maxLength={120} aria-label={"Référence de l’offre de " + r.supplier}
          value={r.reference} onChange={e => patch(i, { reference: e.target.value })} /></label>
      </fieldset>;
      })}
      {batch.lines.map((l, n) => <div className="rounded-control border border-border p-4" key={l.key}>
        <p className="font-medium">{l.marker ?? "A" + (n + 1)} · {l.title} · {formatDecimalInput(l.quantity)} {l.unit}</p>
        <p className="text-xs">{l.lines.length === 1 && canApply(l.lines[0])
          ? "Quantité du devis " + formatDecimalInput(l.estimate) + " " + l.unit + " · vérifiez les conditions de volume."
          : "Rapprochement manuel requis pour ce besoin."}</p>
        {batch.recipients.map((r, i) => {
          const a = r.articles[n], cents = offerCents(a.price);
          if (a.excluded) return <p key={i}>{r.supplier} · Non demandé</p>;
          const changed = (r.kind ?? "supply") !== "supply" || a.unitOnly || l.provisional || !!a.ref || a.title !== l.title || a.details !== l.details;
          return <div key={i} className="mt-2 flex flex-wrap items-center gap-2">
            <div className="min-w-36 flex-1 text-xs">{r.supplier} · {frenchDateOnly(r.date) ?? "Date à préciser"}
              {!a.price && <p>Prix non reçu</p>}
              {a.proof && <p className="break-words">{a.articleName} {a.quoteRef} · {a.proof}</p>}
              {changed && <p>Caractéristiques à rapprocher · {a.title} {a.details} {a.ref}</p>}</div>
            <Input className="w-32" aria-label={"Délai de " + l.title + " chez " + r.supplier} placeholder="Délai"
              disabled={!editable} value={a.delay ?? ""} onChange={e => article(i, n, { delay: e.target.value })} />
            <Input className="w-32" inputMode="decimal" aria-label={"Prix HT de " + l.title + " chez " + r.supplier}
              placeholder={"HT / " + l.unit} disabled={!editable} value={a.price} onChange={e => article(i, n, { price: e.target.value, ...(a.proof ? {
                proof: undefined, sourceId: undefined, articleName: undefined, quoteRef: undefined,
              } : {}) })} />
            <span className="min-w-24">{cents ? formatCurrency(cents, currency) : a.price ? "Prix invalide" : "—"}</span>
            {l.lines.length === 1 && canApply(l.lines[0]) && <Button type="button" size="sm" variant="outline"
              aria-label={"Vérifier la reprise de " + l.title + " chez " + r.supplier}
              disabled={!editable || changed || !cents || !isValidDateOnly(r.date) || r.date > today ||
                (!!r.validUntil && (!isValidDateOnly(r.validUntil) || r.validUntil < today))}
              onClick={async () => {
                if (cents && await ready()) onOffer({ id: l.lines[0], cents, supplier: r.supplier, reference: r.reference, date: r.date,
                  document: costProof(batch, i, n) });
              }}>Vérifier la reprise</Button>}
          </div>;
        })}
      </div>)}
    </section>}
  </fieldset>;
}
