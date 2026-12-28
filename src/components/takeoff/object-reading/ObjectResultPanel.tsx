"use client";

import { useEffect, useRef } from "react";
import { ChevronRight } from "lucide-react";
import Link from "next/link";

import { countMarkShapeClass } from "@/components/takeoff/count-marks/CountMarkSign";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { StateSign } from "@/components/ui/state-sign";
import { OBJECT_KIND_HOLDS, OBJECT_READING_STOPS, type ObjectReadingStatus } from "@/lib/takeoff/object-reading/contracts";
import { aboutEuros, kindStep, moreZonesEuroCents, paidEuroCents, readingProgress, type FoundKind } from "@/lib/takeoff/object-reading/screen";
import { euroInputFromCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { KindSign, UNREAD_VEIL, unreadHatch } from "./ObjectPlanLayer";
import { KEY_HREF } from "./ObjectRefusal";
import { PostePicker, type CountedPostes } from "./PostePicker";

const TOUCH = "pointer-coarse:min-h-11";
const plural = (count: number) => (count > 1 ? "s" : "");

/** The reading of the sheet: how far it is, then what it found, kind by kind, each with the one thing to do next. */
export function ObjectResultPanel({ projectId, jobId, status, signs, chosen, postes, busy, readOnly, posteHref, onChoose, onLink, onPropose, onReread, onUnread }: {
  projectId: string;
  jobId: string;
  status: ObjectReadingStatus;
  signs: ReadonlyMap<string, string>;
  /** The kind the person opened, null once they closed it; undefined: the first one that has something left to do. */
  chosen: string | null | undefined;
  postes: CountedPostes;
  /** What is on its way: « Relire », « Proposer », or a kind being given its poste. */
  busy: "publish" | "reread" | { linking: string } | null;
  readOnly: boolean;
  posteHref: (itemId: string) => string;
  onChoose: (kind: string | null) => void;
  onLink: (kind: string, itemId: string) => void;
  /** Proposes the finds of a kind; `again` over what the person had decided on its poste. */
  onPropose: (kind: string, again: boolean) => void;
  onReread: (tiles: number[]) => void;
  onUnread: () => void;
}) {
  const { total, done, unread } = readingProgress(status), reading = status.state === "reading", ended = status.state === "done" || status.state === "stopped";
  const missing = status.kinds.filter(({ objects }) => objects === 0), found = status.kinds.filter(({ objects }) => objects > 0);
  const rows = ended ? [...found.filter(({ checked }) => !checked), ...found.filter(({ checked }) => checked)] : found;
  // Stopped before its end, a reading goes on first: that is the one black button, unless its ceiling stands in the way.
  const goesOn = status.mine && status.state === "stopped" && done < total && status.stopReason !== "BUDGET_EXHAUSTED";
  const next = ended && !readOnly && !goesOn ? rows.find((kind) => !kind.checked && kindStep(kind, ended) !== null && kindStep(kind, ended) !== "again") : undefined;
  const opened = chosen === undefined ? next?.key : chosen;
  const again = status.state === "done" && status.mine && !readOnly ? unread.filter(({ mayReread }) => mayReread) : [], price = moreZonesEuroCents(status, again.length);
  const lost = unread.filter(({ state, mayReread }) => state === "unread" && !mayReread).length;
  // Just stopped, what was read is what it cost: what was on its way may still arrive. At its ceiling, what is held is what filled it.
  const soFar = status.state === "stopped" && status.stopReason !== "BUDGET_EXHAUSTED";
  return (
    <>
      {reading || status.state === "interrupted" ? (
        <div className="grid gap-2">
          <p className="text-2xl font-semibold tabular-nums">{done} / {total} zone{plural(total)}</p>
          <div role="progressbar" aria-label="Zones lues" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} className="h-2 overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${total > 0 ? done / total * 100 : 0}%` }} />
          </div>
          {reading ? <p className="text-xs text-muted-foreground">{status.mine ? "Vous pouvez fermer cette page, pas MergeOne." : "Lecture lancée par un collègue."}</p> : null}
        </div>
      ) : null}
      {status.state === "interrupted" ? <Alert variant="warning" hideIcon>La lecture s&apos;est interrompue.</Alert>
        : status.state === "stopped" ? <Alert variant="warning" hideIcon>
          {/* The other reasons speak to who pays. */}
          <p>{OBJECT_READING_STOPS[status.stopReason && status.mine ? status.stopReason : "PERSON"]}</p>
          {status.stopReason === "KEY_REFUSED" && status.mine ? <Link href={KEY_HREF} className={buttonVariants({ size: "sm", className: `mt-2 ${TOUCH}` })}>Voir ma clé</Link> : null}</Alert> : null}
      {status.nothing && ended ? <Alert variant="warning" hideIcon>Rien n&apos;a été vu : ce n&apos;est pas un zéro. Encadrez des exemples, puis relisez la feuille.</Alert> : null}
      {unread.length > 0 && !reading ? (
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={onUnread} className="h-auto min-h-11 min-w-0 flex-1 shrink justify-start px-1 text-start font-normal whitespace-normal text-foreground">
            <span aria-hidden="true" style={unread.some(({ state }) => state === "unread") ? unreadHatch : undefined} className={cn("size-6 shrink-0 border border-warning", UNREAD_VEIL)} />
            <span>{unread.length} zone{plural(unread.length)} non lue{plural(unread.length)}
              {lost > 0 ? <span className="block text-xs text-muted-foreground">{lost === unread.length ? "À compter à la main." : `${lost} à compter à la main.`}</span> : null}
            </span>
          </Button>
          {again.length > 0 ? (
            <Button variant="outline" className={TOUCH} loading={busy === "reread"} onClick={() => onReread(again.map(({ tile }) => tile))}>Relire{price === null ? "" : ` - ${aboutEuros(price)}`}</Button>
          ) : null}
        </div>
      ) : null}
      {rows.length > 0 ? (
        <ul aria-label="Objets trouvés" className="divide-y divide-border-subtle">
          {rows.map((kind) => {
            const open = opened === kind.key;
            return (
              <FoundRow key={kind.key} kind={kind} sign={signs.get(kind.key) ?? ""} open={open} asked={chosen === kind.key} ended={ended} onChoose={() => onChoose(open ? null : kind.key)}>
                {readOnly ? null : <NextStep projectId={projectId} jobId={jobId} kind={kind} step={kindStep(kind, ended)} postes={postes} busy={busy === "publish"}
                  linking={busy !== null && typeof busy === "object" && busy.linking === kind.key} posteHref={posteHref}
                  onLink={(itemId) => onLink(kind.key, itemId)} onPropose={(over) => onPropose(kind.key, over)} />}
              </FoundRow>
            );
          })}
        </ul>
      ) : null}
      {ended && !status.nothing && missing.length > 0 && status.tiles.some(({ state }) => state === "read") ? <p className="text-xs text-muted-foreground">Rien vu{unread.length > 0 ? " dans les zones lues" : ""} : {missing.map(({ label }) => label).join(", ")}.</p> : null}
      {ended && status.mine && paidEuroCents(status) > 0 ? <p className="text-xs text-muted-foreground">Coût : {euroInputFromCents(paidEuroCents(soFar ? { ...status, heldNanoUsd: 0 } : status))} €{status.heldNanoUsd === 0 ? "" : soFar ? " pour l'instant" : " au plus"}</p> : null}
    </>
  );
}

/** What is left to do with a kind once its sheet is read, in the fewest words; null: nothing to say. */
function leftToDo(kind: FoundKind) {
  if (kind.held !== null) return <span className="text-warning">{OBJECT_KIND_HOLDS[kind.held].replace(/\.$/, "")}</span>;
  if (kind.checked) return <span className="inline-flex items-center gap-1 align-bottom text-success"><StateSign kind="validated" />Vérifié</span>;
  if (kind.toPropose > 0) return null;
  return <span className="text-warning">{kind.toCheck > 0 ? `${kind.toCheck} à vérifier` : "page à vérifier"}</span>;
}

function FoundRow({ kind, sign, open, asked, ended, onChoose, children }: {
  kind: FoundKind; sign: string; open: boolean;
  /** Opened by the person, not by itself: brought into view with what it holds. */
  asked: boolean;
  ended: boolean; onChoose: () => void; children: React.ReactNode;
}) {
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (open && asked) row.current?.scrollIntoView?.({ block: "nearest" }); }, [asked, open]);
  const left = ended ? leftToDo(kind) : null;
  // Its marks are on its poste: what waits there says more than what was asked here.
  const questions = kind.questions > 0 && (!ended || kind.toPropose > 0) ? (
    <span className="inline-flex items-center gap-1 align-bottom text-danger"><span aria-hidden="true" className={cn("size-3 shrink-0", countMarkShapeClass("to_attribute"))} />{kind.questions} question{plural(kind.questions)}</span>
  ) : null;
  // A poste named like its kind adds nothing under its name.
  const poste = kind.poste === kind.label || left && kind.held !== null ? null : kind.poste, says = [questions, left, poste].filter(Boolean);
  return (
    <li ref={row} data-kind={kind.key}>
      <Button variant="ghost" aria-expanded={open} onClick={onChoose} className="h-auto min-h-12 w-full justify-start px-1 py-1 text-start font-normal text-foreground aria-expanded:bg-transparent">
        <KindSign sign={sign} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{kind.label}</span>
          {says.length > 0 ? <span className="block truncate text-xs text-muted-foreground">{says.map((part, index) => <span key={index}>{index > 0 ? " - " : ""}{part}</span>)}</span> : null}
        </span>
        <span className="text-lg font-semibold tabular-nums">{kind.objects}</span>
        <ChevronRight aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-90")} />
      </Button>
      {open ? <div className="grid gap-2 pb-4 ps-8 empty:hidden">{children}</div> : null}
    </li>
  );
}

function NextStep({ projectId, jobId, kind, step, postes, busy, linking, posteHref, onLink, onPropose }: {
  projectId: string; jobId: string; kind: FoundKind; step: ReturnType<typeof kindStep>; postes: CountedPostes; busy: boolean; linking: boolean;
  posteHref: (itemId: string) => string; onLink: (itemId: string) => void; onPropose: (again: boolean) => void;
}) {
  const check = kind.itemId && kind.held !== "poste_removed" ? (variant: "primary" | "outline", words: string) => (
    <Link href={posteHref(kind.itemId!)} className={buttonVariants({ variant, className: TOUCH })}>{words}</Link>
  ) : null;
  if (linking) return <Button className={TOUCH} loading>Mise en place des repères</Button>;
  if (step === "check") return kind.checked ? check?.("outline", "Voir") ?? null : check?.("primary", "Vérifier") ?? null;
  if (step === "link") return <PostePicker main projectId={projectId} jobId={jobId} kind={kind.label} value={null} postes={postes} onPick={(itemId) => { if (itemId) onLink(itemId); }} />;
  if (step === "propose") return <Button className={TOUCH} loading={busy} onClick={() => onPropose(false)}>Proposer les repères</Button>;
  if (step === "again") return <>{check?.("outline", "Voir")}<Button variant="outline" className={TOUCH} loading={busy} onClick={() => onPropose(true)}>Proposer quand même</Button></>;
  return null;
}
