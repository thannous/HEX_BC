"use client";

import { ArrowUpRight, BellIcon, LoaderCircle } from "lucide-react";
import dynamic from "next/dynamic";
import { useId, useState } from "react";
import useSWR from "swr";
import { moreItemControlsAction } from "@/app/dashboard/affaires/_actions/takeoff-item-control";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { TakeoffAnalysisTarget } from "@/lib/takeoff/analysis-settings-contract";

import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { Button, buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import type { AnalysisProgress, ControlAddress } from "@/lib/affaires/analysis-progress-contract";
import type { ResumeSelection } from "./AnalysisResume";

import styles from "../DashboardShell.module.css";

// Keep the navigation badge live without loading the plan list in every dashboard page.
const AnalysisProgressList = dynamic(() => import("./AnalysisProgressList"), {
  loading: () => <p role="status" className="px-2 text-muted-foreground">Chargement des analyses…</p>,
});

const LABEL = "Suivi des analyses";
const AnalysisItemControl = dynamic(() => import("./AnalysisItemControl"), {
  loading: () => <p role="status">Chargement de l’ouvrage…</p>,
});
const AnalysisResume = dynamic(() => import("./AnalysisResume"), {
  loading: () => <p role="status">Vérification du relevé…</p>,
});
const OutlineDialog = dynamic(() => import("@/components/takeoff/TakeoffEstimateOutline")
  .then(module => module.OutlineDialog));

export default function AnalysisProgressPopover({ viewerKey, questions = [], controls = [], moreControls, recent, side = "bottom", affaires, hasUnread, active, isReading, open, unavailable, pageCursor, nextCursor, onPageChange, onOpenChange, onSeen }: {
  viewerKey: string;
  questions?: AnalysisProgress["questions"];
  controls?: AnalysisProgress["controls"];
  moreControls?: boolean;
  recent?: { shown: boolean; toggle: () => void };
  side?: "top" | "right" | "bottom";
  affaires: AnalysisProgress["affaires"];
  hasUnread: boolean;
  active: boolean;
  isReading: boolean;
  open: boolean;
  unavailable: boolean;
  pageCursor: string | null;
  nextCursor: string | null;
  onPageChange: (cursor: string | null) => void;
  onOpenChange: (open: boolean) => void;
  onSeen: (keys: string[]) => void;
}) {
  const unreadDescription = useId();
  const [selection, setSelection] = useState<ResumeSelection | null>(null);
  const [control, setControl] = useState<(ControlAddress & { viewerKey: string }) | null>(null);
  const [sending, setSending] = useState(false);
  const [receipt, setReceipt] = useState("");
  const [review, setReview] = useState<string>();
  function changeOpen(next: boolean) {
    if (sending && !next) return;
    setSelection(null);
    setControl(null);
    setReceipt("");
    setReview(undefined);
    onOpenChange(next);
  }
  const pending = questions.length;
  const count = controls.length;
  const controlLabel = count === 1 ? "1 ouvrage à reprendre" : count + (moreControls ? "+" : "") + " ouvrages à reprendre";
  const inbox = new Map<string, { first: typeof questions[number]; count: number }>();
  for (const q of questions) {
    const id = [q.projectId, q.target.kind, q.target.id].join(":");
    const existing = inbox.get(id);
    if (existing) existing.count++;
    else inbox.set(id, { first: q, count: 1 });
  }
  const questionLabel = pending === 1 ? "1 question de l’IA en attente" : pending + " questions de l’IA en attente";
  const tasks = [pending && questionLabel, count && controlLabel].filter(Boolean).join(" · ");
  const [outline, setOutline] = useState<{ projectId: string; name: string; target: TakeoffAnalysisTarget; viewerKey: string; questionKey?: string } | null>(null);
  return (
    <>
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger
        render={<Button variant="ghost" size="icon" />}
        className={styles.action}
        aria-label={LABEL}
        data-active={active || undefined}
        aria-description={tasks || (isReading ? "Analyse en cours" : undefined)}
        aria-describedby={hasUnread ? unreadDescription : undefined}
      >
        {isReading ? <LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" />
          : <BellIcon aria-hidden="true" />}
        {/* Shown beside the bell when the shell's rail opens to its full form. */}
        <span className={styles.railLabel}>{LABEL}</span>
        {tasks && <span role="status" className="absolute top-0 left-6 min-w-4 rounded-full bg-primary px-1 text-center text-xs font-semibold text-primary-foreground">
          <span aria-hidden="true">{pending + count}{moreControls && "+"}</span><span className="sr-only">{tasks}</span>
        </span>}
        {hasUnread && <span id={unreadDescription} className={tasks ? "sr-only" : styles.unread}>
          <span className="sr-only">Résultats d’analyse non consultés</span>
        </span>}
      </PopoverTrigger>
      <PopoverContent side={side} align="end" sideOffset={8}
        className="no-print max-h-[calc(100dvh-1rem)] w-[min(27rem,calc(100vw-1rem))] overflow-y-auto border border-border p-4 max-sm:left-[max(0.5rem,calc(50vw-13.5rem))]!">
        <PopoverTitle className="px-2 text-base font-semibold">{LABEL}</PopoverTitle>
        {open && control && control.viewerKey === viewerKey ? (
          <AnalysisItemControl key={control.itemId} address={control} onBusyChange={setSending} onClose={() => setControl(null)}
            onDone={(message, href) => { setControl(null); setReceipt(message); setReview(href); }} />
        ) : open && selection && selection.viewerKey === viewerKey ? (
          <AnalysisResume selection={selection} onBusyChange={setSending} onClose={() => setSelection(null)}
            onNavigate={() => changeOpen(false)}
            onDone={message => {
              setSelection(null);
              setReceipt(message);
              if (pageCursor) onPageChange(null);
            }} />
        ) : <>
        {receipt && <p className="px-2 text-sm text-success" role="status">{receipt}</p>}
        {receipt && review && <NavigationLink prefetch={false} href={review} onClick={() => changeOpen(false)}
          className="px-2 text-sm font-medium text-primary underline">Vérifier cet ouvrage dans la revue</NavigationLink>}
        {count > 0 && <section className="max-h-[24dvh] space-y-2 overflow-y-auto rounded-control border border-border bg-muted p-2">
          <h3 className="text-sm font-semibold">{controlLabel}</h3>
          <p className="text-xs text-muted-foreground">Les mesures sont conservées. Le reste du métré continue.</p>
          <HeldItems key={viewerKey} viewerKey={viewerKey} controls={controls} more={moreControls}
            select={item => { setReceipt(""); setReview(undefined); setControl({ ...item, viewerKey }); }} />
        </section>}
        {pending > 0 && <div className="max-h-[24dvh] space-y-1 overflow-y-auto rounded-control bg-muted p-2">
          <h3 className="text-sm font-semibold">{questionLabel}</h3>
          {[...inbox.values()].map(({ first: { key, projectId, name, target }, count }) =>
            <Button key={[projectId, target.kind, target.id, key].join(":")} variant="link" size="sm" className="w-full justify-start px-0"
              onClick={() => {
                setOutline({ projectId, name, viewerKey, target, questionKey: key });
                changeOpen(false);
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
          open && <AnalysisProgressList key={pageCursor} affaires={affaires} onSeen={onSeen} viewerKey={viewerKey}
            resume={(projectId, name, href, reading) => {
              setReceipt("");
              setReview(undefined);
              setSelection({ projectId, name, href, reading, viewerKey });
            }}
            close={() => changeOpen(false)} showOutline={value => setOutline({ ...value, viewerKey })} />
        ) : tasks ? null : (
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
          onClick={() => changeOpen(false)}
          className={buttonVariants({ variant: "outline", className: "min-h-11" })}
        >
          Toutes les notifications
        </NavigationLink>
        </>}
      </PopoverContent>
    </Popover>
    {outline && outline.viewerKey === viewerKey && <OutlineDialog {...outline} close={() => setOutline(null)} />}
    </>
  );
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
        <span className="block truncate text-xs font-normal text-muted-foreground">{item.name} · {item.answerId ? "Lecture" : "Contrôle"}</span></span>
      <span className="shrink-0 text-primary">Reprendre</span>
    </Button>)}
    {last && (after ? data?.more : more) && <Button variant="link" size="sm"
      onClick={() => setTrail([...trail, last.answerId ?? last.itemId])}>Ouvrages suivants</Button>}
  </>;
}
