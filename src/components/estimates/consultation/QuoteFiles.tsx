"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { Download, FileText, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { downloadBlob } from "@/lib/browser-download";
import type { Recipient, QuoteFile } from "@/lib/estimates/consultation/drafts";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { readQuote } from "./quote-files";

const PdfView = dynamic(() => import("@/components/documents/ContinuousPdfPreview"),
  { ssr: false, loading: () => <p role="status">Ouverture du PDF…</p> });

export type AttachQuote = (file: File) => Promise<string>;

export function SaveQuote({ supplier, attach, file }: { supplier: string; attach: AttachQuote; file?: File }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function save(original: File) {
    setMessage("");
    setBusy(true);
    try { setMessage(await attach(original)); }
    catch (error) { setMessage(userErrorMessage(error, "Devis non enregistré. Réessayez.")); }
    finally { setBusy(false); }
  }
  const label = file ? "Enregistrer ce devis" : "Joindre un devis";
  return <div className="min-w-0">
    {!file && <Input ref={input} type="file" className="hidden" accept=".pdf,.xlsx"
      aria-label={"Fichier du devis de " + supplier} onChange={e => {
        const picked = e.target.files?.[0];
        e.target.value = "";
        if (picked) void save(picked);
      }} />}
    <Button type="button" size="xs" variant="ghost" className="px-1 text-brand-blue" loading={busy}
      aria-label={label + " de " + supplier} title={file?.name ?? "PDF ou Excel - Enregistrement privé dans la consultation"}
      onClick={() => file ? void save(file) : input.current?.click()} leftIcon={<Paperclip aria-hidden="true" />}>
      {label}{file && <span className="max-w-40 truncate">{file.name}</span>}
    </Button>
    {message && <p className="text-xs font-normal text-foreground" role="status">{message}</p>}
  </div>;
}

function QuoteViewer({ scope, quote, supplier, close }: {
  scope: string; quote: QuoteFile; supplier: string; close: () => void;
}) {
  const [source, setSource] = useState<{ url: string; blob: Blob }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    let url: string | undefined;
    void readQuote(scope, quote).then(blob => {
      if (!current) return;
      url = URL.createObjectURL(blob);
      setSource({ url, blob });
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; if (url) URL.revokeObjectURL(url); };
  }, [scope, quote]);
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent size="plan" className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 pr-12">
        <DialogTitle className="min-w-0 break-all">{supplier} - {quote.name}</DialogTitle>
        {source && <Button type="button" size="sm" variant="outline" leftIcon={<Download aria-hidden="true" />}
          onClick={() => downloadBlob(source.blob, quote.name)}>Télécharger l&apos;original</Button>}
      </div>
      {failed ? <p role="alert">Devis indisponible. Vérifiez votre accès puis rouvrez le document.</p>
        : !source ? <p role="status">Ouverture du devis…</p> : <PdfView key={source.url} url={source.url} name={quote.name} />}
    </DialogContent>
  </Dialog>;
}

export function QuoteLinks({ scope, recipient, compact = false }: {
  scope: string; recipient: Recipient; compact?: boolean;
}) {
  const [opened, setOpened] = useState<QuoteFile>();
  const [failed, setFailed] = useState(false);
  const files = recipient.quoteFiles;
  if (!files?.length) return null;
  const supplier = recipient.supplier;
  return <div className="flex min-w-0 flex-wrap items-center gap-1">
    {files.map((quote, i) => {
      const pdf = quote.format === "pdf";
      const label = (pdf ? "Ouvrir le devis" : "Télécharger le devis Excel") + (files.length > 1 ? " " + (i + 1) : "");
      return <Button key={quote.hash} type="button" variant="ghost" size={compact ? "icon-xs" : "xs"}
        className="min-w-0 px-1 text-brand-blue" title={label + " - " + quote.name}
        aria-label={label + " de " + supplier + " - " + quote.name}
        onClick={() => {
          setFailed(false);
          if (pdf) setOpened(quote);
          else void readQuote(scope, quote).then(blob => downloadBlob(blob, quote.name)).catch(() => setFailed(true));
        }}>
        {pdf ? <FileText aria-hidden="true" /> : <Download aria-hidden="true" />}
        {!compact && <span className="truncate">{files.length === 1 ? label : quote.name}</span>}
      </Button>;
    })}
    {failed && <span role="alert" className="text-xs text-danger">Devis indisponible.</span>}
    {opened && files.includes(opened) && <QuoteViewer scope={scope} supplier={supplier} quote={opened} close={() => setOpened(undefined)} />}
  </div>;
}
