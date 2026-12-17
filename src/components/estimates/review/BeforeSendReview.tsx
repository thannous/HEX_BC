"use client";

import { ClipboardList, RefreshCw, Sparkles } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { beforeSendQuestion } from "@/lib/assistant/before-send-question";
import { dpgfSummary } from "@/lib/estimates/review/before-send-summary";
import { formatCurrency, normalizeEstimateCurrency } from "@/lib/money";
import { StudyWorkspace, firstView } from "./StudyWorkspace";
import { BeforeSendCard } from "./BeforeSendCard";
import { BeforeSendSummary } from "./BeforeSendSummary";
import { useBeforeSendReview, type Result, type ReviewSession } from "./useBeforeSendReview";

type Props = ReviewSession & {
  items: readonly { id: string; title: string; item_type: string }[];
  explore?(): void;
  canAskAssistant?: boolean;
  consult?(ids: string[]): void;
  close(): void;
  focus(id: string): boolean;
  prepareAssistant?(projectId: string, versionId: string): void;
};

function summaryText({ report, decisions, details, cards }: Result, lines: Map<string, string>) {
  const notes = Object.entries(decisions).map(([index, decision]) => {
    const card = cards.get(Number(index));
    return [card?.titre ?? details?.study?.titles[Number(index)], card?.ligne && lines.get(card.ligne), card?.constat,
      decision.kind === "later" ? "À revoir" : "Exception · " + decision.note].filter(Boolean).join("\n");
  });
  return ["Revue de fin d’étude · V" + report.bilan?.numero + " · " + report.revision,
    dpgfSummary(details?.dpgf), report.limites.length && "Revue partielle",
    ...notes].filter(Boolean).join("\n\n");
}

export function BeforeSendReview(props: Props) {
  const { open, items, token, projectId, versionId, prepareAssistant, close, focus } = props;
  const { result, stale, error, loading, read, decide, storageError } = useBeforeSendReview(props);
  const [view, setView] = useState(firstView);
  const [notice, setNotice] = useState("");
  const leaving = useRef(false);
  const lineNames = useMemo(() => new Map(open ? items.filter(i => i.item_type === "line")
    .map((item, index) => [item.id, (index + 1) + " · " + item.title]) : []), [items, open]);
  if (!open) return null;
  const report = result?.report;
  const currency = normalizeEstimateCurrency(report?.devise);
  const money = (cents: number) => currency ? formatCurrency(cents, currency) : "Devise inconnue";
  const count = Object.keys(result?.decisions ?? {}).length;
  function leave(redirect = false) {
    leaving.current = redirect;
    setNotice("");
    close();
  }
  function showLine(id: string) {
    if (!focus(id)) { setNotice("Ligne indisponible. Actualisez la revue."); return; }
    leave(true);
  }
  async function copy(text: string, success: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(success);
    } catch { setNotice("Copie indisponible dans ce navigateur."); }
  }
  const point = (i: number) => {
    const card = result?.cards.get(i);
    if (!card || !result || !report) return null;
    return <BeforeSendCard key={report.empreinte + i} card={card}
      projectId={projectId} versionId={versionId} lineNames={lineNames} money={money} focus={showLine}
      decision={result.decisions[i]} disabled={!!loading} decide={choice => { setNotice(""); decide(i, choice); }} />;
  };
  const controls = result && report && <>
    <BeforeSendSummary key={report.empreinte} result={result} money={money} disabled={!!loading}
      show={group => { setNotice(""); void read("group", { group }); }}
      choose={dpgfReference => { setNotice(""); void read("refresh", { dpgfReference }); }} />
    {report.total === 0 && <p>Aucun écart repéré sur les points contrôlés.</p>}
    {report.total > 0 && !result.count && <p>Les prix à vérifier concernent uniquement des quantités nulles. Ouvrez ce groupe pour les examiner.</p>}
    {result.rows.map(({ index }) => point(index))}
    {result.next != null && <Button type="button" variant="outline" disabled={!!loading} onClick={() => void read("more")}>
      Afficher la suite · {result.rows.length} sur {result.count}
    </Button>}
  </>;
  return <Dialog open onOpenChange={visible => { if (!visible) leave(); }}>
    <DialogContent size="full" className="gap-2 sm:max-w-6xl" data-agent-hidden="" data-agent-confirm="" finalFocus={() => !leaving.current}>
      <DialogHeader>
        <DialogTitle>Revue de fin d’étude</DialogTitle>
        <DialogDescription>Vérifiez les ouvrages et leurs justificatifs. Seule une correction dans le devis modifie le chiffrage.</DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" disabled={!token || !!loading} onClick={() => {
          setNotice("");
          setView({ ...view, point: undefined });
          void read("refresh");
        }}><RefreshCw />Actualiser la revue</Button>
        {props.explore && <Button type="button" variant="outline" disabled={!!loading || !!stale || !!error}
          onClick={() => { leave(true); props.explore?.(); }}>Approfondir le chiffrage</Button>}
        {props.canAskAssistant !== false && (prepareAssistant ? <Button type="button" disabled={!!stale || !!loading || !report || !!error} onClick={() => {
          leave(true);
          prepareAssistant(projectId, versionId);
        }}><Sparkles />Préparer la question à l’IA</Button>
          : <Button type="button" variant="outline" disabled={!!stale || !!loading || !report || !!error}
            onClick={() => void copy(beforeSendQuestion, "Question copiée. Collez-la dans votre assistant connecté au devis.")}>
            <ClipboardList />Copier la question pour l’IA
          </Button>)}
      </div>
      {(error || stale) && <p role="alert" className="font-medium text-warning">{error || stale}</p>}
      {loading && <p role="status">{loading === "verify" && report ? "Vérification des pièces en cours…" : "Lecture du devis et des pièces en cours…"}</p>}
      {notice && <p role="status">{notice}</p>}
      {report && !stale && !error && <DialogBody className="min-w-0 overflow-y-auto overscroll-contain pr-1">
        {result.details?.study ? <StudyWorkspace key={report.empreinte} study={result.details.study}
          session={props} view={view} setView={setView} result={result} money={money} focus={showLine}
          consult={props.consult && !loading ? ids => { leave(true); props.consult?.(ids); } : undefined}
          disabled={!!loading} openPoint={index => { if (!result.cards.has(index)) void read("point", { point: index }); }}
          renderPoint={point}>{controls}</StudyWorkspace> : controls}
      </DialogBody>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
        {report && !stale && !error && <p className="mr-auto self-center text-xs text-muted-foreground">
          {report.limites.length > 0 && <strong className="text-warning">Contrôles incomplets · </strong>}
          {storageError ? "Stockage indisponible. Copiez vos décisions." :
            result.details?.study ? "Notes privées sur cet appareil · aucun effet sur le visa." : "Décisions conservées dans cet onglet pour cette revue."}
        </p>}
        {report && !stale && !error && count > 0 && <Button type="button" variant="outline" disabled={!!loading}
          onClick={() => void copy(summaryText(result, lineNames), "Décisions copiées.")}>
          <ClipboardList />Copier les décisions ({count})
        </Button>}
        <Button type="button" variant="ghost" onClick={() => leave()}>Fermer la revue</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
