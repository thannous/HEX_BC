"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { offerCents, type Batch, type Recipient } from "@/lib/estimates/consultation/drafts";
import { quoteLines, suggestQuoteLine, type QuoteLine } from "@/lib/estimates/consultation/quote";
import { SaveQuote, type AttachQuote } from "./QuoteFiles";

type Source = { label: string; hash: string; limited: boolean; lines: QuoteLine[] };

export function QuoteImport({ batch, recipient, accept, source, attach }: {
  attach?: AttachQuote;
  source: "pdf" | "text";
  batch: Batch; recipient: Recipient; accept: (rows: Recipient["articles"]) => void;
}) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<Source>();
  const [original, setOriginal] = useState<File>();
  const [filter, setFilter] = useState("");
  const [row, setRow] = useState<QuoteLine>();
  const [target, setTarget] = useState(-1);
  const [price, setPrice] = useState("");
  const [reference, setReference] = useState("");
  const [name, setName] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState("");
  const [reading, setReading] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => { controller.current?.abort(); }, []);

  async function read(pdf?: File) {
    setFile(undefined);
    setOriginal(undefined);
    if (pdf && (!/\.pdf$/i.test(pdf.name) || !pdf.size || pdf.size > 10 * 1024 * 1024)) {
      setStatus("Choisissez un PDF de 10 Mio maximum."); return;
    }
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setReading(true);
    setOriginal(pdf); setRow(undefined); setFilter(""); setStatus("");
    const timer = setTimeout(() => abort.abort(), 30000);
    try {
      const input = pdf ? await pdf.arrayBuffer() : new TextEncoder().encode(text);
      const digest = await crypto.subtle.digest("SHA-256", input);
      const hash = Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, "0")).join("");
      const data = pdf ? await (await import("../review/extract-offer")).extractOffer(pdf, abort.signal) :
        { pages: [text], limited: false };
      abort.signal.throwIfAborted();
      const extracted = quoteLines(data.pages, !!pdf);
      if (!extracted.lines.length) { setStatus("Aucun texte lisible. Saisissez les prix manuellement."); return; }
      setFile({ label: pdf?.name.slice(0, 120) || "Réponse collée", hash, lines: extracted.lines,
        limited: !!data.limited || extracted.limited });
    } catch { setStatus("Lecture impossible. Copiez le texte du devis ou saisissez ses prix."); }
    finally { clearTimeout(timer); setReading(false); }
  }

  function choose(line: QuoteLine) {
    const suggestion = suggestQuoteLine(line.text, batch, recipient);
    setRow(line); setPrice(suggestion.price); setTarget(suggestion.target);
    setReference(""); setName(""); setConfirmed(false); setStatus("");
  }
  const sourceId = (line: QuoteLine) => file?.hash + "/" + line.position;
  const used = new Set(recipient.articles.map(a => a.sourceId));
  const remaining = recipient.articles.map((a, i) => ({ a, i })).filter(({ a }) => !a.excluded && !a.price.trim());
  const selected = remaining.find(x => x.i === target);
  const filtered = file?.lines.filter(l => l.text.toLowerCase().includes(filter.trim().toLowerCase())) ?? [];
  function add() {
    if (!confirmed || !file || !row || !selected || !offerCents(price) || used.has(sourceId(row))) return;
    const proof = file.label + " · " + row.position;
    accept(recipient.articles.map((a, i) => i !== target ? a : {
      ...a, price, proof, sourceId: sourceId(row), articleName: name.trim() || a.title.slice(0, 240), quoteRef: reference.trim(),
    }));
    setStatus("Article ajouté au comparatif. Le chiffrage reste inchangé.");
    setRow(undefined);
  }
  return <fieldset className="min-w-0 space-y-2 text-sm" disabled={reading}>
      {source === "pdf" ? <>
      <p className="text-xs">Lecture locale. Enregistrez le PDF pour le retrouver dans cette consultation. Seuls les prix confirmés rejoignent le comparatif.</p>
      <label className="block">Devis PDF avec texte (10 Mio maximum)
        <Input type="file" accept=".pdf,application/pdf" onChange={e => {
          const input = e.target.files?.[0]; e.target.value = ""; if (input) void read(input);
        }} /></label>
      {original && attach && !reading && <SaveQuote supplier={recipient.supplier} attach={attach} file={original} />}
      </> : <>
      <label className="block">Texte du devis ou du mail
        <Textarea value={text} maxLength={100000} onChange={e => setText(e.target.value)} /></label>
      <Button type="button" variant="outline" disabled={!text.trim()} onClick={() => void read()}>Lire le texte</Button>
      </>}
      {reading && <p role="status">Lecture du devis…</p>}
      {file && <>
        <p className="break-all">{file.label} · {file.lines.length} lignes</p>
        {file.limited && <p role="alert">Lecture partielle. Vérifiez les pages originales et les lignes manquantes.</p>}
        <Input type="search" aria-label="Filtrer les lignes du devis" placeholder="Rechercher un article ou une référence…" value={filter} onChange={e => setFilter(e.target.value)} />
        <div className="max-h-48 divide-y divide-border overflow-auto rounded-control border border-border">
          {filtered.slice(0, 100).map(line => <Button variant="ghost" key={line.position} type="button"
            className="block h-auto w-full break-words whitespace-normal p-2 text-left hover:bg-surface-subtle aria-pressed:bg-accent disabled:opacity-60"
            aria-pressed={row === line} disabled={used.has(sourceId(line))} onClick={() => choose(line)}>
            <strong>{line.position}</strong> · {line.text.slice(0, 500)} {used.has(sourceId(line)) && " · Déjà rapprochée"}</Button>)}
        </div>
        {filtered.length > 100 && <p>100 premiers résultats. Précisez la recherche.</p>}
        {!remaining.length && <p>Tous les articles demandés ont déjà un prix.</p>}
        {row && !!remaining.length && <>
          <p className="max-h-32 overflow-auto break-words">{row.position} · {row.text}</p>
          <label className="block">Rattacher au besoin
            <NativeSelect value={selected ? target : -1} onChange={e => { setTarget(Number(e.target.value)); setConfirmed(false); }}>
              <option value={-1}>Choisir un article demandé</option>
              {remaining.map(({ a, i }) => <option key={i} value={i}>{batch.lines[i].marker} · {a.title} · {batch.lines[i].quantity} {batch.lines[i].unit}</option>)}
            </NativeSelect></label>
          {selected && <>
            <div className="grid gap-2 sm:grid-cols-2">
              <label>Article de l’affaire<Input maxLength={240} placeholder={selected.a.title} value={name} onChange={e => setName(e.target.value)} /></label>
              <label>Référence proposée<Input maxLength={120} value={reference} onChange={e => setReference(e.target.value)} /></label>
              <label>PU net HT ({batch.currency} / {batch.lines[target].unit})<Input inputMode="decimal" value={price}
                onChange={e => { setPrice(e.target.value); setConfirmed(false); }} /></label>
            </div>
            <label className="flex items-center gap-2"><input type="checkbox" checked={confirmed}
              onChange={e => setConfirmed(e.target.checked)} />J’ai vérifié l’article, l’unité, la quantité, les remises et la devise.</label>
            <Button type="button" disabled={!confirmed || !offerCents(price)} onClick={add}>Ajouter cet article au comparatif</Button>
          </>}
        </>}
      </>}
      {status && <p role="status">{status}</p>}
    </fieldset>;
}
