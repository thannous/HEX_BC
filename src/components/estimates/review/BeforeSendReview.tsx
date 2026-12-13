"use client";

import { ClipboardList, RefreshCw, Sparkles } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { beforeSendQuestion } from "@/lib/assistant/before-send-question";
import { dpgfSummary } from "@/lib/estimates/review/before-send-summary";
import { formatCurrency, normalizeEstimateCurrency } from "@/lib/money";
import { BeforeSendCard } from "./BeforeSendCard";
import { BeforeSendSummary } from "./BeforeSendSummary";
import { useBeforeSendReview, type Result, type ReviewSession } from "./useBeforeSendReview";

type Props = ReviewSession & {
  items: readonly { id: string; title: string; item_type: string }[];
  close(): void;
  focus(id: string): boolean;
  prepareAssistant?(projectId: string, versionId: string): void;
};

function summaryText({ report, decisions, details, cards }: Result, lines: Map<string, string>) {
  const notes = Object.entries(decisions).map(([index, decision]) => {
    const card = cards.get(Number(index))!;
    return [card.titre, card.ligne && lines.get(card.ligne), card.constat,
      decision.kind === "later" ? "À revoir" : "Exception · " + decision.note].filter(Boolean).join("\n");
  });
  return ["Revue avant envoi · V" + report.bilan?.numero + " · " + report.revision,
    dpgfSummary(details?.dpgf), report.limites.length && "Revue partielle",
    ...notes].filter(Boolean).join("\n\n");
}

export function BeforeSendReview(props: Props) {
  const { open, items, token, projectId, versionId, prepareAssistant, close, focus } = props;
  const { result, stale, error, loading, read, decide } = useBeforeSendReview(props);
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
  return <Dialog open onOpenChange={visible => { if (!visible) leave(); }}>
    <DialogContent size="xl" data-agent-hidden="" data-agent-confirm="" finalFocus={() => !leaving.current}>
      <DialogHeader>
        <DialogTitle>Revue avant envoi</DialogTitle>
        <DialogDescription>Les contrôles ne changent ni les prix ni les quantités. Vous seul décidez des corrections et de l’envoi.</DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" disabled={!token || !!loading} onClick={() => {
          setNotice("");
          void read("refresh");
        }}><RefreshCw />Actualiser la revue</Button>
        {prepareAssistant ? <Button type="button" disabled={!!stale || !!loading || !report || !!error} onClick={() => {
          leave(true);
          prepareAssistant(projectId, versionId);
        }}><Sparkles />Préparer la question à l’IA</Button>
          : <Button type="button" variant="outline" disabled={!!stale || !!loading || !report || !!error}
            onClick={() => void copy(beforeSendQuestion, "Question copiée. Collez-la dans votre assistant connecté au devis.")}>
            <ClipboardList />Copier la question pour l’IA
          </Button>}
        <p className="basis-full text-xs text-muted-foreground">
          Les contrôles ci-dessous sont automatiques. Seule votre demande explicite lance une analyse par l’assistant.
        </p>
      </div>
      {(error || stale) && <p role="alert" className="font-medium text-warning">{error || stale}</p>}
      {loading && <p role="status">{loading === "verify" && report ? "Vérification des pièces en cours…" : "Lecture du devis et des pièces en cours…"}</p>}
      {notice && <p role="status">{notice}</p>}
      {report && !stale && !error && <DialogBody className="min-w-0 overflow-y-auto overscroll-contain pr-1">
        <BeforeSendSummary key={report.empreinte} result={result} money={money} disabled={!!loading}
          show={group => { setNotice(""); void read("group", { group }); }}
          choose={dpgfReference => { setNotice(""); void read("refresh", { dpgfReference }); }} />
        {report.total === 0 && <p>Aucun écart repéré sur les points contrôlés.</p>}
        {report.total > 0 && !result.count && <p>Les prix à vérifier concernent uniquement des quantités nulles. Ouvrez ce groupe pour les examiner.</p>}
        {result.rows.map(({ card, index: i }) => <BeforeSendCard key={report.empreinte + i} card={card}
          projectId={projectId} versionId={versionId} lineNames={lineNames} money={money} focus={showLine}
          decision={result.decisions[i]} disabled={!!loading} decide={choice => { setNotice(""); decide(i, choice); }} />)}
        {result.next != null && <Button type="button" variant="outline" disabled={!!loading} onClick={() => void read("more")}>
          Afficher la suite · {result.rows.length} sur {result.count}
        </Button>}
      </DialogBody>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
        {report && !stale && !error && <p className="mr-auto self-center text-xs text-muted-foreground">
          {report.limites.length > 0 && <strong className="text-warning">Contrôles incomplets · </strong>}
          Décisions conservées dans cet onglet pour cette revue.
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
