"use client";

import dynamic from "next/dynamic";
import type { Deal } from "./NetReview";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ClipboardPaste, FileSpreadsheet, FileText, X } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Disclosure } from "@/components/ui/disclosure";
import Image from "next/image";
import { draftFile, messageHtml } from "./mail";
import { ReplyImport } from "./ReplyImport";
import { QuoteImport } from "./QuoteImport";
import { QuoteLinks, SaveQuote, type AttachQuote } from "./QuoteFiles";
import { offerSummary } from "@/lib/estimates/consultation/quote";
import { ArticleComparison } from "./ArticleComparison";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { frenchDateOnly } from "@/lib/date-only";
import { downloadBlob } from "@/lib/browser-download";
import { NativeSelect } from "@/components/ui/native-select";
import { INTERNAL_NOTE_LIMIT, requestTypes, sellerDocument, type Batch, type Recipient } from "@/lib/estimates/consultation/drafts";
import { localDay } from "@/lib/estimates/kit-price-sources";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { displayUnit } from "@/lib/units/display";

export type ProposedCost = { document?: string; id: string; cents: number; supplier: string; date: string; reference: string };

// Sources stay in the internal view, separate from the supplier preview and all exports.
function InternalSources({ batch }: { batch: Batch }) {
  const sources = new Map<string, string[]>();
  batch.lines.forEach((line, index) => {
    for (const source of new Set(line.sources)) {
      const markers = sources.get(source) ?? [];
      markers.push(line.marker ?? "A" + (index + 1));
      sources.set(source, markers);
    }
  });
  if (!sources.size) return null;
  return <Disclosure label="Sources internes" className="text-sm" contentClassName="space-y-2 py-2">
    {Array.from(sources, ([source, markers]) => {
      // Only link a Gmail message permalink whose id matches the recorded reference.
      const mail = /Gmail ([0-9a-f]{16}) (https:\/\/mail\.google\.com\/mail\/u\/\?authuser=[\w.%+-]+#all\/\1)$/i.exec(source);
      return <p key={source} className="break-words">
        {markers.length !== batch.lines.length && <strong>{markers.join(", ")} - </strong>}
        {mail ? <>{source.slice(0, mail.index)}<a href={mail[2]} target="_blank" rel="noopener noreferrer"
          className="text-brand-blue underline" aria-label={"Ouvrir dans Gmail " + source.slice(0, mail.index).trim()}>
          Ouvrir dans Gmail</a></> : source}
      </p>;
    })}
  </Disclosure>;
}

function SentRequest({ batch, recipient }: { batch: Batch; recipient: Recipient }) {
  const due = frenchDateOnly(recipient.deadline);
  return <section className="space-y-2 rounded-card border border-border p-4 text-sm">
    <div>
      <h3 className="font-semibold">Demande envoyée à {recipient.supplier}</h3>
      <p className="break-words">{[recipient.subject, recipient.address].filter(Boolean).join(" - ")}</p>
      <p className="text-muted-foreground">{due ? "Réponse souhaitée le " + due : "Aucune échéance précisée dans la demande."}</p>
    </div>
    {recipient.intro && <p>{recipient.intro}</p>}
    <ul className="divide-y divide-border">
      {batch.lines.map((line, i) => {
        const article = recipient.articles[i];
        return !article.excluded && <li key={line.key} className="flex items-baseline justify-between gap-2 py-2">
          <span className="min-w-0 break-words">{[article.title, article.details, article.ref].filter(Boolean).join(" - ")}</span>
          <strong className="shrink-0 tabular-nums">{article.unitOnly ? "PU / " : formatDecimalInput(line.quantity) + " "}{displayUnit(line.unit)}</strong>
        </li>;
      })}
    </ul>
    {recipient.closing && <p className="whitespace-pre-line">{recipient.closing}</p>}
    <InternalSources batch={batch} />
  </section>;
}

const NetTable = dynamic(() => import("./NetTable").then(m => m.NetTable));

function SupplierResponse({ batch, recipient: r, editable, today, patch, scope, attach }: {
  scope: string; attach?: AttachQuote;
  batch: Batch; recipient: Recipient; editable: boolean; today: string; patch: (value: Partial<Recipient>) => void;
}) {
  const note = useRef<HTMLTextAreaElement>(null);
  const noteText = r.internalNote ?? "";
  const focusAfterDate = useRef(false);
  useLayoutEffect(() => {
    if (!focusAfterDate.current) return;
    focusAfterDate.current = false;
    note.current?.focus();
    note.current?.setSelectionRange(noteText.length, noteText.length);
  }, [noteText]);
  const datePrefix = noteText && !noteText.endsWith("\n") ? "\n" : "";
  const summary = offerSummary(batch, r);
  const complete = summary.answered > 0 && summary.answered === summary.requested;
  const expired = !!r.validUntil && r.validUntil < today;
  const detailsId = useId();
  const [details, setDetails] = useState(false);
  const [source, setSource] = useState<"pdf" | "excel" | "text" | null>(null);
  const excel = editable && !!sellerDocument(batch, r)?.token;
  const importTrigger = useRef<HTMLButtonElement>(null);
  const accept = (articles: Recipient["articles"]) => patch({ articles: articles.map((a,n) => a === r.articles[n] ? a :
    { ...a, retained: false, reusable: undefined, pack: undefined, publicPrice: undefined, discount: undefined }) });
  function addDate() {
    const value = noteText + datePrefix + frenchDateOnly(localDay()) + " ";
    if (value.length > INTERNAL_NOTE_LIMIT) return;
    focusAfterDate.current = true;
    patch({ internalNote: value });
  }
  return <fieldset aria-label={r.supplier}
    className="@container/supplier min-w-0 space-y-2 rounded-card border border-border bg-surface px-4 pb-2">
    <div className="-mx-4 flex flex-wrap items-center gap-2 border-b border-border-subtle px-4 py-2">
        <h4 className="mr-auto min-w-0 break-words font-semibold">{r.supplier}</h4>
        {summary.total !== null && <strong className="text-sm tabular-nums">{formatCurrency(summary.total, batch.currency)} HT hors frais</strong>}
        <span className="text-xs tabular-nums text-muted-foreground">{summary.answered}/{summary.requested} prix</span>
        <Badge variant={expired ? "danger" : complete ? "success" : summary.answered ? "info" : "neutral"}>
          {expired ? "Offre expirée" : complete ? "Offre reçue" : summary.answered ? "Offre partielle" : r.quoteFiles?.length ? "Devis joint" : r.requested ? "En attente" : "Brouillon"}
        </Badge>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {attach && <QuoteLinks scope={scope} recipient={r} />}
      {editable && attach && <SaveQuote supplier={r.supplier} attach={attach} />}
    </div>
    <fieldset className="min-w-0 space-y-2" disabled={!editable}>
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <span className="text-xs font-medium">Note interne</span>
        {editable && <Button type="button" size="xs" variant="ghost" className="px-1 text-brand-blue"
          aria-label={"Ajouter la date à la note de " + r.supplier} onClick={addDate}
          disabled={noteText.length + datePrefix.length + 11 > INTERNAL_NOTE_LIMIT}>Ajouter la date</Button>}
      </div>
      <Textarea ref={note} rows={1} maxLength={INTERNAL_NOTE_LIMIT} value={noteText} aria-label={"Note interne de " + r.supplier}
        className="min-h-9 max-h-64 resize-y bg-surface-subtle px-4 py-2 text-sm" placeholder={editable ? "Transfert, relance…" : "Aucune note"}
        onChange={e => patch({ internalNote: e.target.value })} />
      {noteText.length >= INTERNAL_NOTE_LIMIT - 100 && <p className="mt-1 text-right text-xs" role="status">
        {noteText.length} / {INTERNAL_NOTE_LIMIT} caractères</p>}
    </div>
    <label className="block text-xs font-medium">Retour et conditions
      <Textarea rows={1} className="mt-1 min-h-9 max-h-48 resize-y px-4 py-2 text-sm font-normal"
        aria-label={"Conditions de " + r.supplier} value={r.conditions ?? ""} placeholder="Disponibilité, règlement, livraison…"
        onChange={e => patch({ conditions: e.target.value })} /></label>
    {editable && <div className="flex flex-wrap items-center justify-between gap-1">
      <Button type="button" variant="ghost" size="xs" className="px-1" aria-controls={detailsId} aria-expanded={details}
        aria-label={"Détails de l'offre de " + r.supplier} onClick={() => setDetails(!details)}>
        Détails de l&apos;offre <ChevronDown aria-hidden="true" className={details ? "rotate-180" : ""} />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="sm" type="button" variant="outline" className="px-2 text-xs"
          ref={importTrigger} aria-label={"Importer une réponse de " + r.supplier} />}>
          Importer une réponse <ChevronDown aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onSelect={() => setSource("pdf")}><FileText aria-hidden="true" />Devis PDF</DropdownMenuItem>
          {excel && <DropdownMenuItem onSelect={() => setSource("excel")}><FileSpreadsheet aria-hidden="true" />Tableau Excel</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => setSource("text")}><ClipboardPaste aria-hidden="true" />Coller du texte</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>}
    <div id={detailsId} hidden={editable && !details}>
    <div className="grid gap-2 pb-1 @min-[19rem]/supplier:grid-cols-2 @min-[29rem]/supplier:grid-cols-3">
      <label className="col-span-full min-w-0 text-xs @min-[29rem]/supplier:col-span-1">Référence de l&apos;offre
        <Input size="sm" className="mt-1 px-2" maxLength={120} aria-label={"Référence de l'offre de " + r.supplier}
          value={r.reference} onChange={e => patch({ reference: e.target.value })} /></label>
      <label className="min-w-0 text-xs">Date de l&apos;offre
        <Input size="sm" className="mt-1 px-2" type="date" aria-label={"Date de l'offre de " + r.supplier} max={today}
          value={r.date} onChange={e => patch({ date: e.target.value })} /></label>
      <label className="min-w-0 text-xs">Valable jusqu&apos;au
        <Input size="sm" className="mt-1 px-2" type="date" min={r.date} aria-label={"Validité de " + r.supplier}
          value={r.validUntil ?? ""} onChange={e => patch({ validUntil: e.target.value })} /></label>
    </div>
    </div>
    {editable && <div hidden={!source} className="relative border-t border-border py-2">
      <Button type="button" size="icon-xs" variant="ghost" className="absolute right-0 top-1"
        aria-label={"Fermer l'import de " + r.supplier} onClick={() => { setSource(null); importTrigger.current?.focus(); }}>
        <X aria-hidden="true" />
      </Button>
      <div hidden={source !== "pdf"} className="pr-8"><QuoteImport source="pdf" attach={attach} batch={batch} recipient={r} accept={accept} /></div>
      <div hidden={source !== "excel"} className="pr-8"><ReplyImport attach={attach} batch={batch} recipient={r} accept={accept} /></div>
      <div hidden={source !== "text"} className="pr-8"><QuoteImport source="text" batch={batch} recipient={r} accept={accept} /></div>
    </div>}
    </fieldset>
  </fieldset>;
}

export function SupplierDrafts({ scope, offers, batch, currency, editable, update, ready, onOffer, canApply, today, attach, deal, catalogue }: {
  deal?: Deal; catalogue?: boolean;
  attach?: (index: number, file: File) => Promise<string>;
  scope: string; offers: boolean; batch: Batch; currency: SupportedEstimateCurrency; editable: boolean; today: string;
  update: (next: Batch) => void; ready: () => Promise<boolean>; onOffer: (offer: ProposedCost) => void;
  canApply: (id: string) => boolean;
}) {
  const [matrix, setMatrix] = useState(() => typeof window !== "undefined" && new URLSearchParams(location.search).get("tableau") === "1");
  const shared = currency === "EUR" && (catalogue || (deal && matrix));
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState("");
  const recipient = batch.recipients[index];
  const revision = useRef(0);
  useLayoutEffect(() => () => { revision.current++; }, [update, index, offers, editable]);

  const answered = !!recipient.quoteFiles?.length || recipient.articles.some(a => a.price.trim() || a.delay?.trim()) || !!(recipient.date || recipient.reference || recipient.conditions || recipient.validUntil);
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
    const current=batch.recipients[i];
    if ((fields.reference!==undefined&&fields.reference!==current.reference) ||
      (fields.date!==undefined&&fields.date!==current.date) ||
      (fields.validUntil!==undefined&&fields.validUntil!==current.validUntil)) {
      fields.articles=current.articles.map(a=>({...a,retained:false,reusable:deal?false:a.reusable}));
    }
    update({ ...batch, recipients: batch.recipients.map((r, n) => n === i ? { ...r, ...fields, token: offers ? r.token : crypto.randomUUID() } : r) });
  }
  function article(i: number, row: number, value: Partial<Recipient["articles"][number]>) {
    patch(i, { articles: batch.recipients[i].articles.map((a, n) => n === row ? { ...a, ...value, ...(value.price !== undefined ? {retained: false, reusable: undefined} : {}) } : a) });
  }
  return <fieldset disabled={loading} className="min-w-0 space-y-4">
    {!offers && <><div className="flex flex-wrap gap-2">
      {batch.recipients.map((r, i) => <Button key={r.supplier} type="button" aria-pressed={i === index}
        variant={i === index ? "primary" : "outline"} onClick={() => { setIndex(i); setCopied(""); }}>{r.supplier}</Button>)}
    </div>
    {recipient.requested && <SentRequest batch={batch} recipient={recipient} />}
    <div className={recipient.requested ? "space-y-2" : "grid gap-4 md:grid-cols-2"}>
      {!recipient.requested && <fieldset disabled={!editable || frozen} className="min-w-0 space-y-4">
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
          Utiliser mon modèle ou celui de l&apos;entreprise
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
            onChange={e => article(index, n, { excluded: !e.target.checked })} /> {l.marker ?? "A" + (n + 1)} - {l.title} {l.provisional && "- Provisoire"}</label>
          {!recipient.articles[n].excluded && <>
          <label className="block text-xs"><input type="checkbox" checked={!!recipient.articles[n].unitOnly}
            onChange={e => article(index, n, { unitOnly: e.target.checked })} /> Prix unitaire seul</label>
          <Input aria-label={"Famille de " + l.title} placeholder="Famille publique" value={recipient.articles[n].family ?? ""}
            onChange={e => article(index, n, { family: e.target.value })} />
          <Input aria-label={"Référence fabricant de " + l.title} placeholder="Référence fabricant" value={recipient.articles[n].ref ?? ""}
            onChange={e => article(index, n, { ref: e.target.value })} />
          <label className="block text-xs">{formatDecimalInput(l.quantity)} {displayUnit(l.unit)}
            <Input aria-label={"Désignation de " + l.title} value={recipient.articles[n].title}
              onChange={e => article(index, n, { title: e.target.value })} /></label>
          <Input aria-label={"Caractéristiques de " + l.title} placeholder="Caractéristiques techniques" value={recipient.articles[n].details}
            onChange={e => article(index, n, { details: e.target.value })} />
          <Disclosure className="text-xs text-muted-foreground" label="Sources internes">
            {l.sources.map((s, j) => <p key={j}>{s}</p>)}</Disclosure></>}
        </div>)}
      </fieldset>}
      {(!recipient.requested || doc) && <Disclosure label="Aperçu et exports" folds={!!recipient.requested} className="self-start">
      <section className="min-w-0 space-y-4 rounded-card border border-border bg-surface p-4">
        <h3 className="font-semibold">Aperçu fournisseur</h3>
        <p className="text-xs text-muted-foreground">À copier dans votre messagerie : rien n&apos;est envoyé d&apos;ici.</p>
        {doc && <><p className="break-words font-medium">{doc.subject}</p>
          {doc.address && <p className="break-all text-sm">À {doc.address}</p>}
          <Button type="button" variant="ghost" disabled={!editable} onClick={async () => {
            try { await navigator.clipboard.writeText(doc.subject); setCopied("Objet copié."); }
            catch { setCopied("Sélectionnez l'objet dans l'aperçu."); }
          }}>Copier l&apos;objet</Button></>}
        {doc ? <pre className="whitespace-pre-wrap break-words rounded-control border border-border p-4 font-sans"
          data-testid="supply-consultation-preview">{doc.parts.map((line, i) =>
            <span key={i}>{i > 0 && "\n"}{doc.headings.includes(i) ? <u>{line}</u> : line}</span>)}</pre>
          : <p role="alert">Vérifiez le destinataire et la date. Relisez le texte et retirez prix, marge et concurrents.</p>}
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
          catch { setCopied("Copie indisponible. Sélectionnez le texte de l'aperçu."); }
        }}>Copier le brouillon</Button>
        {doc && !doc.token && <p role="status">Ancien brouillon : confirmez une nouvelle version dans Besoins pour l&apos;exporter.</p>}
        <Button type="button" variant="outline" disabled={!doc?.token || !message || !editable || recipient.deadline < today}
          onClick={() => void excel()}>Exporter Excel</Button>
        <Button type="button" variant="outline" disabled={!doc || !editable || recipient.deadline < today}
          onClick={async () => { if (doc && await ready()) downloadBlob(draftFile(doc), "consultation.eml"); }}>Brouillon .eml</Button>
      </section>
      </Disclosure>}
      {editable && !answered && <label className="flex items-center gap-2 text-sm md:col-span-full">
        <input type="checkbox" checked={!!recipient.requested} disabled={!doc && !recipient.requested}
          onChange={e => update({ ...batch, recipients: batch.recipients.map((r, i) =>
            i === index ? { ...r, requested: e.target.checked } : r) })} />
        J&apos;ai envoyé cette demande depuis ma messagerie
      </label>}
      {copied && <p role="status">{copied}</p>}
    </div>
    </>}
    {offers && deal && currency === "EUR" && <Button type="button" variant="outline" onClick={()=>setMatrix(!matrix)}>
      {matrix ? "Saisie détaillée" : "Tableau des prix nets"}</Button>}
    {offers && <Disclosure key={String(!!shared)} folds={!!shared} label="Suivi et import des réponses" className="space-y-4 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <div>
          <h3 className="font-semibold">Suivi par fournisseur</h3>
        </div>
        <InternalSources batch={batch} />
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] items-start gap-4">
        {batch.recipients.map((r, i) => <SupplierResponse key={r.supplier} batch={batch} recipient={r}
          scope={scope} attach={attach && (file => attach(i, file))}
          today={today} editable={editable} patch={fields => patch(i, fields)} />)}
      </div>
      {!shared && <ArticleComparison scope={scope} batch={batch} currency={currency} editable={editable} today={today}
        article={article} canApply={canApply} ready={ready} onOffer={onOffer} />}
    </Disclosure>}
    {offers && shared && <NetTable {...{scope, batch, editable, update, ready, today, deal}} />}
  </fieldset>;
}
