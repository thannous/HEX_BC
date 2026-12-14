"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { reviewQuoteScope, type QuoteDecision, type QuoteInput, type QuoteMention } from "@/lib/affaires/accepted-quote";
import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import { IntakePdfPreview } from "./IntakePdfPreview";

type Row = { id: number; row: QuoteInput; excluded?: boolean };
export type Choices = Record<string, { id: number | null; reason?: string }>;

export function resolveScope(mentions: QuoteMention[], rows: Row[], choices: Choices) {
  const visible = rows.filter(item => !item.excluded);
  const positions = new Map(visible.map((item, index) => [item.id, index]));
  // Store attachments separately from the input. Reassigning or undoing cannot overwrite hand edits.
  const append = new Map<number, string[]>();
  const decisions: QuoteDecision[] = [];
  for (const mention of mentions) {
    const choice = choices[mention.source];
    if (!choice) continue;
    if (choice.id === null) {
      decisions.push({ source: mention.source, target: null, reason: choice.reason });
    } else {
      const target = positions.get(choice.id);
      if (target === undefined) continue;
      decisions.push({ source: mention.source, target });
      const parts = append.get(choice.id) ?? [];
      if (!(" " + visible[target].row.title.trim() + " ").includes(" " + mention.text + " ")) parts.push(mention.text);
      append.set(choice.id, parts);
    }
  }
  const combined = rows.map(({ id, row }) => ({ ...row, title: [row.title, ...(append.get(id) ?? [])].join(" ").trim() }));
  const result = reviewQuoteScope(mentions, combined.filter((_, i) => !rows[i].excluded), decisions);
  return { combined, append, decisions, mentions, positions, pending: new Set(result.pending.map(item => item.source)) };
}

export function QuoteScopeReview({ projectId, documentId, fileName, rows, scope, choices, onChange }: {
  projectId: string; documentId: string; fileName: string; rows: Row[]; scope: ReturnType<typeof resolveScope>;
  choices: Choices; onChange: (value: Choices) => void;
}) {
  const [preview, setPreview] = useState<number | null>(null);
  const { mentions, pending, positions } = scope;
  const [offset, setOffset] = useState(0);
  const review = mentions.filter(m => pending.has(m.source) || choices[m.source]);
  const start = Math.min(offset, Math.max(0, review.length - 1));
  return <section aria-label="Périmètre commercial" className="grid gap-2 rounded-card border p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      {mentions.length > 0 && <strong className={pending.size ? "text-warning" : "text-success"}>
        {pending.size ? `${pending.size} mention(s) à rapprocher avant validation` : "Mentions du PDF rapprochées"}
      </strong>}
      <Button type="button" variant="outline" onClick={() => setPreview(1)}>Consulter l’original</Button>
    </div>
    <Dialog open={preview !== null} onOpenChange={open => { if (!open) setPreview(null); }}>
      <DialogContent size="plan" className="overflow-hidden">
        <DialogHeader><DialogTitle>{fileName}</DialogTitle></DialogHeader>
        {preview !== null && <IntakePdfPreview url={affaireIntakeFileUrl(projectId, documentId, "preview")}
          name={fileName} target={{ page: preview }} />}
      </DialogContent>
    </Dialog>
    {review.length > 1 && <div className="flex items-center gap-2">
      <Button type="button" variant="outline" disabled={!start} onClick={() => setOffset(start - 1)}>Précédente</Button>
      <span>{start + 1} / {review.length}</span>
      <Button type="button" variant="outline" disabled={start + 1 === review.length} onClick={() => setOffset(start + 1)}>Suivante</Button>
    </div>}
    {review.slice(start, start+1).map(({ source, text, option, attachedTo }) => {
      const choice = choices[source];
      const selected = rows.some(item => !item.excluded && item.row.source === attachedTo);
      const optionInTable = option && selected;
      const invalid = pending.has(source) && choice;
      const choose = (value?: Choices[string]) => {
        const next = { ...choices };
        if (value) next[source] = value;
        else delete next[source];
        onChange(next);
      };
      return <div key={source} className="grid gap-2 border-t pt-2">
        <div className="flex flex-wrap items-center gap-2">
          <span>{option ? "Option ou poste sans quantité" : "Extrait du PDF"} · {source}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => setPreview(Number(source.match(/P\. (\d+)/)?.[1]) || 1)}>Voir la page</Button>
        </div>
        <blockquote className="break-words font-medium">{text}</blockquote>
        <NativeSelect aria-label={`Rapprocher ${source}`} value={choice?.id === null ? "exclude"
          : choice && positions.has(choice.id) ? String(choice.id) : ""}
          onChange={event => {
            const value = event.target.value;
            choose(!value ? undefined : value === "exclude" ? { id: null, reason: "" } : { id: Number(value) });
          }}>
          <option value="">Choisir le poste ou préciser l’exclusion</option>
          {rows.map(({ row, id, excluded }) => !excluded && (!option || row.source === attachedTo) ?
            <option key={id} value={id}>Poste {positions.get(id)! + 1} · {row.title}</option> : null)}
          {!optionInTable && <option value="exclude">Hors prestation vendue</option>}
        </NativeSelect>
        {optionInTable && <p>Renseignez la quantité vendue ou écartez ce poste du tableau avant de justifier son exclusion.</p>}
        {choice?.id === null && !optionInTable && <Input aria-label={`Motif pour ${source}`} placeholder="Motif de l’exclusion (3 caractères minimum)"
          maxLength={200} value={choice.reason} onChange={event => choose({ id: null, reason: event.target.value })} />}
        {invalid && choice.id !== null && <p className="text-warning">Vérifiez que le texte appartient à un seul poste encore présent dans la vente.</p>}
        {choice && <Button variant="ghost" type="button" size="sm" className="justify-self-start" onClick={() => choose()}>Annuler le choix</Button>}
      </div>;
    })}
  </section>;
}
