"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { sellerDocument, type Batch, type Recipient } from "@/lib/estimates/consultation/drafts";
import { userErrorMessage } from "@/lib/http/user-error-message";

import { SaveQuote, type AttachQuote } from "./QuoteFiles";

export function ReplyImport({ batch, recipient, accept, attach }: {
  attach?: AttachQuote;
  batch: Batch; recipient: Recipient; accept: (rows: Recipient["articles"]) => void;
}) {
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [original, setOriginal] = useState<File>();
  const [candidate, setCandidate] = useState<{ basis: Recipient; rows: Recipient["articles"] }>();
  const doc = sellerDocument(batch, recipient);
  if (!doc?.token) return null;
  // Notes and offer metadata do not alter the rows being imported.
  const current = candidate && candidate.basis.token === recipient.token && candidate.basis.articles === recipient.articles;
  async function load(file: File) {
    if (!doc) return;
    setLoading(true);
    setOriginal(undefined);
    setCandidate(undefined);
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("Le classeur dépasse 5 Mo.");
      const { readReply } = await import("./workbook");
      const prices = await readReply(doc, await file.arrayBuffer());
      setOriginal(file);
      let added = 0;
      const rows = recipient.articles.map((a, i) => {
        const match = prices.get(batch.lines[i].marker ?? "A" + (i + 1));
        if (!match || a.price || a.excluded) return a;
        added++;
        return { ...a, price: match.price, proof: file.name.slice(0, 140) + " · Articles L" + match.row, delay: a.delay || match.delay };
      });
      setNotice(added + " prix à ajouter. " + (doc.rows.length - prices.size) + " sans réponse. Les saisies existantes sont conservées.");
      if (added) setCandidate({ basis: recipient, rows });
    } catch (e) { setNotice(userErrorMessage(e, "Classeur illisible.")); }
    finally { setLoading(false); }
  }
  return <div className="space-y-1 text-sm">
    <label>Tableau Excel retourné par {recipient.supplier} (.xlsx, 5 Mo maximum)
      <Input type="file" accept=".xlsx" disabled={loading} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void load(file);
      }} />
    </label>
    {original && attach && <SaveQuote supplier={recipient.supplier} attach={attach} file={original} />}
    <p role="status">{candidate && !current ? "Saisie modifiée, relisez le fichier." : notice}</p>
    {current && <Button type="button" variant="outline" onClick={() => {
      accept(candidate.rows); setCandidate(undefined); setNotice("Prix ajoutés au comparatif uniquement.");
    }}>Ajouter au comparatif</Button>}
  </div>;
}
