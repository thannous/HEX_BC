"use client";

import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { buildAffaireRegisterHubHref } from "@/lib/affaires/register";
import type { Card } from "@/lib/estimates/review/contract";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import type { Decision } from "./useBeforeSendReview";

const levels = {
  alerte: ["danger", "Alerte"], controle: ["warning", "À vérifier"], info: ["neutral", "Information"],
} as const;

function sources(c: Card, projectId: string, versionId: string) {
  const links: [string, string][] = [];
  const page = c.page ? "#page=" + c.page : "";
  const label = c.page ? "Voir la page " + c.page : "Voir la pièce";
  if (c.copie) links.push([label, `/api/estimates/${versionId}/source-review/copies/${c.copie}/content${page}`]);
  else if (c.piece) links.push([label, `/api/affaires/${projectId}/intake/files/${c.piece}/preview${page}`]);
  if (c.exigence) links.push(["Voir l'exigence", `/dashboard/estimates/${versionId}/source-review/requirements?requirementId=${encodeURIComponent(c.exigence)}`]);
  if (c.registre) links.push(["Voir le registre", buildAffaireRegisterHubHref({ projectId, focusEntryId: c.registre }) + "#register"]);
  if (c.poste) links.push(["Voir le métré", takeoffItemDetailHref({ projectId, versionId,
    itemId: c.poste, planKey: c.plan, jobId: c.lecture, page: c.page })]);
  return links;
}

export function BeforeSendCard({ card, projectId, versionId, decision, decide, lineNames, focus, money, disabled }: {
  card: Card; projectId: string; versionId: string; decision?: Decision; decide(value?: Decision): void;
  lineNames: Map<string, string>; focus(id: string): void; money(cents: number): string; disabled: boolean;
}) {
  const [note, setNote] = useState<string | null>(null);
  const links = sources(card, projectId, versionId);
  const ids = [...new Set([card.ligne, ...(card.lignes ?? [])].filter((id): id is string => !!id))];
  const [variant, label] = levels[card.niveau];
  return <article className="grid min-w-0 shrink-0 gap-2 rounded-control border border-border p-4 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant={variant}>{label}</Badge>
      <h3 className="min-w-0 flex-1 basis-52 font-semibold">{card.titre}</h3>
      {card.impactHtCentimes != null ? <span className="font-medium tabular-nums">Écart estimé - {money(card.impactHtCentimes)} HT</span>
        : card.niveau !== "info" && <span className="text-xs text-muted-foreground">Impact inconnu</span>}
    </div>
    <p className="whitespace-pre-line">{card.constat}</p>
    {card.proposition && <p className="text-muted-foreground">{card.proposition}</p>}
    {(ids.length > 0 || links.length > 0) && <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {links.map(([title, href]) => <a key={href} href={href} target="_blank" rel="noopener noreferrer"
        className="inline-flex items-center gap-1 text-primary underline underline-offset-2">
        {title}<ExternalLink aria-hidden="true" className="size-3" />
      </a>)}
      {ids.map(id => <Button key={id} type="button" variant="link" size="sm" disabled={disabled}
        className="h-auto max-w-full justify-start whitespace-normal px-0 text-left" onClick={() => focus(id)}>
        {lineNames.has(id) ? "Voir la ligne " + lineNames.get(id) : "Voir la ligne"}
      </Button>)}
    </div>}
    {note != null ? <div className="grid gap-2">
      <label className="grid gap-1 font-medium">Motif de l&apos;exception
        <Textarea maxLength={600} autoFocus value={note} onChange={event => setNote(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={disabled || !note.trim()} onClick={() => {
          decide({ kind: "exception", note: note.trim() });
          setNote(null);
        }}>Retenir le motif</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setNote(null)}>Annuler</Button>
      </div>
    </div> : <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
      {decision && <p className="mr-auto min-w-0">
        {decision.kind === "later" ? "À revoir" : "Exception - " + decision.note}
        {decision.date && <span className="ml-2 text-xs text-muted-foreground">Votre note du {new Date(decision.date).toLocaleString("fr-FR")}</span>}
      </p>}
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => setNote(decision?.note ?? "")}>
        {decision?.kind === "exception" ? "Modifier le motif" : "Justifier une exception"}
      </Button>
      {decision ? <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => decide()}>Retirer la décision</Button>
        : <Button type="button" size="sm" variant="ghost" disabled={disabled}
          onClick={() => decide({ kind: "later", note: "" })}>À revoir</Button>}
    </div>}
  </article>;
}
