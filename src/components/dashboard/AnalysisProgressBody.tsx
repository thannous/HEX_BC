"use client";

import { ArrowUpRight } from "lucide-react";
import dynamic from "next/dynamic";
import { useState } from "react";
import useSWR from "swr";
import { moreItemControlsAction } from "@/app/dashboard/affaires/_actions/takeoff-item-control";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { ITEM_CHECK_LABEL } from "@/lib/takeoff/control-hold";

import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { Button, buttonVariants } from "@/components/ui/button";
import type { ControlAddress } from "@/lib/affaires/analysis-progress-contract";
import type { ResumeSelection } from "./AnalysisResume";
import type { ProgressPanelProps, OutlineSelection } from "./AnalysisProgressPopover";
import AnalysisProgressList from "./AnalysisProgressList";

const AnalysisItemControl = dynamic(() => import("./AnalysisItemControl"), {
  loading: () => <p role="status">Chargement de l’ouvrage…</p>,
});
const AnalysisResume = dynamic(() => import("./AnalysisResume"), {
  loading: () => <p role="status">Vérification du relevé…</p>,
});

export default function AnalysisProgressBody({ viewerKey, questions = [], controls = [], moreControls, recent, affaires, active,
  unavailable, pageCursor, nextCursor, onPageChange, onSeen, setSending, close, showOutline, controlLabel, questionLabel
}: ProgressPanelProps & {
  controlLabel: string; questionLabel: string; setSending: (busy: boolean) => void; close: () => void;
  showOutline: (outline: OutlineSelection) => void;
}) {
  const [selection, setSelection] = useState<ResumeSelection | null>(null);
  const [control, setControl] = useState<(ControlAddress & { viewerKey: string }) | null>(null);
  const [receipt, setReceipt] = useState("");
  const [review, setReview] = useState<string>();
  const [needsReview, setNeedsReview] = useState(false);
  const count = controls.length;
  const pending = questions.length;
  const inbox = new Map<string, { first: typeof questions[number]; count: number }>();
  for (const q of questions) {
    const id = [q.projectId, q.target.kind, q.target.id].join(":");
    const existing = inbox.get(id);
    if (existing) existing.count++;
    else inbox.set(id, { first: q, count: 1 });
  }
  return <>
    {control && control.viewerKey === viewerKey ? (
      <AnalysisItemControl key={control.itemId} address={control} onBusyChange={setSending} onClose={() => setControl(null)}
        onDone={(message, href, pending) => { setControl(null); setReceipt(message); setReview(href); setNeedsReview(pending); }} />
    ) : selection && selection.viewerKey === viewerKey ? (
      <AnalysisResume selection={selection} onBusyChange={setSending} onClose={() => setSelection(null)}
        onNavigate={() => close()}
        onDone={message => {
          setSelection(null);
          setNeedsReview(false);
          setReceipt(message);
          if (pageCursor) onPageChange(null);
        }} />
    ) : <>
    {receipt && <p className={needsReview ? "px-2 text-sm text-warning" : "px-2 text-sm text-success"} role="status">{receipt}</p>}
    {receipt && review && <NavigationLink prefetch={false} href={review} onClick={() => close()}
      className="px-2 text-sm font-medium text-primary underline">Vérifier cet ouvrage dans la revue</NavigationLink>}
    {count > 0 && <section className="max-h-[24dvh] space-y-2 overflow-y-auto rounded-control border border-border bg-muted p-2">
      <h3 className="text-sm font-semibold">{controlLabel}</h3>
      <p className="text-xs text-muted-foreground">Les autres ouvrages restent disponibles. Les mesures sont conservées.</p>
      <HeldItems key={viewerKey} viewerKey={viewerKey} controls={controls} more={moreControls}
        select={item => { setReceipt(""); setReview(undefined); setControl({ ...item, viewerKey }); }} />
    </section>}
    {pending > 0 && <div className="max-h-[24dvh] space-y-1 overflow-y-auto rounded-control bg-muted p-2">
      <h3 className="text-sm font-semibold">{questionLabel}</h3>
      {[...inbox.values()].map(({ first: { key, projectId, name, target }, count }) =>
        <Button key={[projectId, target.kind, target.id, key].join(":")} variant="link" size="sm" className="w-full justify-start px-0"
          onClick={() => {
            showOutline({ projectId, name, viewerKey, target, questionKey: key });
            close();
          }}>
          <span className="min-w-0 flex-1 truncate text-left">{name}</span>
          <span className="shrink-0">{count > 1 ? count + " questions" : "Répondre"}</span>
          <ArrowUpRight aria-hidden="true" />
        </Button>)}
    </div>}
    {recent && <Button variant="link" size="sm" className="justify-start px-2" aria-pressed={recent.shown} onClick={recent.toggle}>
      {recent.shown ? "Masquer les métrés consultés" : "Revoir les métrés consultés"}
    </Button>}
    {affaires.length > 0 ? (
      <AnalysisProgressList key={pageCursor} affaires={affaires} onSeen={onSeen} viewerKey={viewerKey}
        resume={(projectId, name, href, reading) => {
          setReceipt("");
          setReview(undefined);
          setSelection({ projectId, name, href, reading, viewerKey });
        }}
        close={() => close()} showOutline={value => showOutline({ ...value, viewerKey })} />
    ) : count || pending ? null : (
      <p className="px-2 text-muted-foreground" role="status">
        {unavailable ? "Le suivi est momentanément indisponible." : "Aucune analyse à suivre."}
      </p>
    )}
    {pageCursor || nextCursor ? (
      <div className="flex flex-wrap justify-end gap-2 px-2">
        {pageCursor && <Button variant="ghost" size="sm" onClick={() => onPageChange(null)}>Première page des analyses</Button>}
        {nextCursor && <Button variant="outline" size="sm" onClick={() => onPageChange(nextCursor)}>Afficher la suite</Button>}
      </div>
    ) : null}
    <NavigationLink
      href="/dashboard/notifications"
      prefetch={false}
      aria-current={active ? "page" : undefined}
      onClick={() => close()}
      className={buttonVariants({ variant: "outline", className: "min-h-11" })}
    >
      Toutes les notifications
    </NavigationLink>
    </>}
  </>;
}

function HeldItems({ viewerKey, controls, more, select }: {
  viewerKey: string; controls: ControlAddress[]; more?: boolean; select: (item: ControlAddress) => void;
}) {
  const [trail, setTrail] = useState<string[]>([]);
  const after = trail.at(-1);
  const { data, error, mutate, isValidating } = useSWR(after ? ["more-controls", viewerKey, after] : null,
    async ([, viewer, cursor]) => unwrapTakeoffActionResult(await moreItemControlsAction(viewer, cursor)),
    { shouldRetryOnError: false, refreshInterval: 10000 });
  const items = after ? data?.items ?? [] : controls;
  const last = items.at(-1);
  return <>
    {after && <Button variant="link" size="sm" onClick={() => setTrail(trail.slice(0, -1))}>Ouvrages précédents</Button>}
    {error ? <Button variant="outline" size="sm" onClick={() => void mutate()}>Réessayer de charger les ouvrages</Button>
      : !items.length && <p role="status">{isValidating ? "Lecture des ouvrages…" : "Aucun autre ouvrage à traiter."}</p>}
    {items.map(item => <Button key={item.answerId ?? item.itemId} variant="outline" className="h-auto min-h-11 w-full justify-start gap-2 py-2"
      onClick={() => select(item)}>
      <span className="min-w-0 flex-1 text-left"><span className="block truncate">{item.designation}</span>
        <span className="block truncate text-xs font-normal text-muted-foreground">{item.name}</span>
        {item.check && <span className="block text-xs font-normal">{ITEM_CHECK_LABEL[item.check]}</span>}</span>
      <span className="shrink-0 text-primary">{item.check === "running" ? "Suivre" : item.check === "matched" ? "Vérifier" : "Reprendre"}</span>
    </Button>)}
    {last && (after ? data?.more : more) && <Button variant="link" size="sm"
      onClick={() => setTrail([...trail, last.answerId ?? last.itemId])}>Ouvrages suivants</Button>}
  </>;
}
