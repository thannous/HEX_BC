"use client";

import { ClipboardList, RefreshCw, Sparkles } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { beforeSendQuestion } from "@/lib/assistant/before-send-question";
import type { Report } from "@/lib/estimates/review/contract";
import { formatCurrency, normalizeEstimateCurrency } from "@/lib/money";
import { BeforeSendCard } from "./BeforeSendCard";
import { useBeforeSendReview, type Decision, type ReviewSession } from "./useBeforeSendReview";

type Props = ReviewSession & {
  items: readonly { id: string; title: string; item_type: string }[];
  close(): void;
  focus(id: string): boolean;
  prepareAssistant?(projectId: string, versionId: string): void;
};

function summaryText(report: Report, decisions: Record<number, Decision>) {
  const notes = Object.entries(decisions).map(([index, decision]) => {
    const card = report.observations[Number(index)];
    return [card.titre, card.constat, decision.kind === "later" ? "À revoir" : "Exception · " + decision.note].join("\n");
  });
  return ["Revue avant envoi · V" + report.bilan?.numero + " · " + report.revision, ...notes].join("\n\n");
}

function Summary({ report, money }: { report: Report; money(cents: number): string }) {
  const { bilan, limites } = report;
  if (!bilan) return null;
  return <section className="grid gap-2 rounded-control bg-surface-subtle p-3 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h3 className="font-semibold">Version {bilan.numero} · {money(bilan.montantHtCentimes)} HT</h3>
      <span className="text-xs text-muted-foreground">Enregistrée le {new Date(report.revision).toLocaleString("fr-FR")}</span>
    </div>
    <div className="flex flex-wrap gap-2">
      <Badge variant={bilan.alertes ? "danger" : "neutral"}>{bilan.alertes} alerte{bilan.alertes > 1 ? "s" : ""}</Badge>
      <Badge variant={bilan.aVerifier ? "warning" : "neutral"}>{bilan.aVerifier} à vérifier</Badge>
      <Badge>{bilan.informations} information{bilan.informations > 1 ? "s" : ""}</Badge>
    </div>
    <Disclosure label="Pièces, indices et contrôles réalisés" count={bilan.pieces.length + " pièce" + (bilan.pieces.length > 1 ? "s" : "")}>
      <ul className="ml-5 mt-1 list-disc space-y-1">
        {[...bilan.pieces, ...bilan.controles].map((text, i) => <li key={i}>{text}</li>)}
      </ul>
    </Disclosure>
    {limites.length > 0 && <Disclosure label={<span className="text-warning">Revue partielle</span>}
      count={limites.length + " limite" + (limites.length > 1 ? "s" : "")}>
      <ul className="ml-5 mt-1 list-disc space-y-1">{limites.map((text, i) => <li key={i}>{text}</li>)}</ul>
    </Disclosure>}
  </section>;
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
        <Summary report={report} money={money} />
        <p className="text-xs text-muted-foreground">
          Les écarts estimés peuvent se recouper. Ne les additionnez pas. Les décisions restent dans cet onglet tant que la revue est à jour.
        </p>
        {report.total === 0 && <p>Aucun écart repéré sur les points contrôlés.</p>}
        {report.observations.map((card, i) => <BeforeSendCard key={report.empreinte + i} card={card}
          projectId={projectId} versionId={versionId} lineNames={lineNames} money={money} focus={showLine}
          decision={result.decisions[i]} disabled={!!loading} decide={choice => { setNotice(""); decide(i, choice); }} />)}
        {report.suite != null && <Button type="button" variant="outline" disabled={!!loading} onClick={() => void read("more")}>
          Afficher la suite · {report.observations.length} sur {report.total}
        </Button>}
      </DialogBody>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
        {report && !stale && !error && count > 0 && <Button type="button" variant="outline" disabled={!!loading}
          onClick={() => void copy(summaryText(report, result.decisions), "Décisions copiées.")}>
          <ClipboardList />Copier les décisions ({count})
        </Button>}
        <Button type="button" variant="ghost" onClick={() => leave()}>Fermer la revue</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
