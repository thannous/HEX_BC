"use client";

import { ChevronDown, FileText } from "lucide-react";
import { useId, type ReactNode, type Ref } from "react";

import { Button } from "@/components/ui/button";
import { StateSign } from "@/components/ui/state-sign";
import { FIND_REASONS, type UnlistedFind } from "@/lib/takeoff/unlisted-finds";
import { cn } from "@/lib/utils";
import { usePlanPageTurner } from "./planPageTurner";
import { quotedEvidence, type FindRow } from "./reviewFindsModel";

const pdfHref = (find: UnlistedFind) => `/api/takeoff/jobs/${find.jobId}/vector-plans/${find.fileId}#page=${find.page}`;
const pdfLabel = (find: UnlistedFind) => `Ouvrir le PDF de ${find.planName}, page ${find.page}, dans un nouvel onglet`;

/**
 * Where a find was seen: its page, turned in place on the plan beside the list when the plan shows that copy (a find
 * has no coordinates: the page is all the reading gave), the PDF a tap away in a new tab.
 */
export function FindPageTools({ find, compact = false }: { find: UnlistedFind; compact?: boolean }) {
  const turner = usePlanPageTurner();
  const target = { jobId: find.jobId, fileId: find.fileId, page: find.page };
  const shows = turner?.shows(target) ?? false;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      {shows ? (
        <Button type="button" variant={compact ? "link" : "outline"} size="sm" className="pointer-coarse:min-h-11"
          leftIcon={compact ? undefined : <FileText aria-hidden="true" />} onClick={() => turner?.turn(target)}>
          Montrer la page {find.page}
        </Button>
      ) : null}
      <a className="typo-data inline-flex min-h-9 items-center text-primary underline underline-offset-2 pointer-coarse:min-h-11"
        target="_blank" rel="noreferrer" aria-label={pdfLabel(find)} href={pdfHref(find)}>
        {shows ? "PDF" : `PDF · page ${find.page}`}
      </a>
    </span>
  );
}

/** A page's finds: its number and how many, the way to see it. */
export function FindPageHeader({ find, count }: { find: UnlistedFind; count: number }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle">
      <span className="typo-meta">Page {find.page} · {count}</span>
      <FindPageTools find={find} compact />
    </div>
  );
}

/** What the reading saw, in large type: the plan's own words when quoted, the sentence under them. */
function FindEvidence({ find }: { find: UnlistedFind }) {
  const { quote, sentence } = quotedEvidence(find.evidence);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="typo-meta">Lu page {find.page}</span>
      {quote ? <>
        <p className="text-lg font-medium [overflow-wrap:anywhere]">{quote}</p>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{sentence}</p>
      </> : <p className="text-lg font-medium [overflow-wrap:anywhere]">{sentence}</p>}
    </div>
  );
}

const postes = (count: number) => count === 1 ? "1 poste" : `${count} postes`;

/** A decided find, in place: its sign and its state in words, the undo of a dismissal. */
function DecidedRow({ row, onUndo, busy }: { row: Exclude<FindRow, { status: "todo" }>; onUndo?: () => void; busy: boolean }) {
  return (
    <li className="flex min-w-0 items-start gap-2 py-2">
      <span className="flex min-h-6 items-center"><StateSign kind={row.status === "added" ? "validated" : "manual"} /></span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-sm [overflow-wrap:anywhere]">{row.find.designation}</span>
        {row.status === "added" ? (
          <span className="text-xs text-muted-foreground">
            Ajouté au métré{row.toMeasure ? ` · ${postes(row.postes)} · à mesurer` : row.postes > 1 ? ` · ${postes(row.postes)}` : ""}
          </span>
        ) : (
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="[overflow-wrap:anywhere]">
              Écarté · {row.decision.reason ? FIND_REASONS[row.decision.reason] : "sans motif"}{row.decision.detail ? ` · ${row.decision.detail}` : ""}
            </span>
            {onUndo ? (
              <Button type="button" variant="link" size="sm" className="pointer-coarse:min-h-11" disabled={busy}
                aria-label={`Annuler la mise à l’écart de « ${row.find.designation} »`} onClick={onUndo}>Annuler</Button>
            ) : null}
          </span>
        )}
      </div>
    </li>
  );
}

/**
 * A find of the list. To sort: its tick (writers), its designation that opens it, and the whole evidence (no hover on a
 * tablet: nothing lives only in a tooltip). Open, it is a short fiche: what was read, large, where, then `children` (the
 * editor and the decision). Decided, it stays in place with its sign.
 */
export function ReviewFindRow({ row, open, onToggle, toggleHeld = false, tick, toggleRef, onUndo, busy, children }: {
  row: FindRow;
  open: boolean;
  onToggle: () => void;
  /** The find stays as it is (open or closed) while a task holds it: its editors open for the finds ticked. */
  toggleHeld?: boolean;
  tick: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void } | null;
  toggleRef?: Ref<HTMLButtonElement>;
  onUndo?: () => void;
  busy: boolean;
  children?: ReactNode;
}) {
  const ficheId = useId();
  if (row.status !== "todo") return <DecidedRow row={row} onUndo={onUndo} busy={busy} />;
  const { find } = row;
  return (
    <li className={cn("flex min-w-0 flex-col gap-2 py-2", open && "rounded-control bg-surface-subtle p-2")}>
      <div className="flex min-w-0 items-start gap-1">
        {tick ? (
          <label className="flex min-h-9 min-w-9 shrink-0 cursor-pointer items-center justify-center pointer-coarse:min-h-11 pointer-coarse:min-w-11">
            <input type="checkbox" className="size-4" aria-label={`Sélectionner l’ouvrage « ${find.designation} »`}
              checked={tick.checked} disabled={tick.disabled} onChange={(event) => tick.onChange(event.target.checked)} />
          </label>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Button ref={toggleRef} variant="ghost" aria-expanded={open} aria-controls={ficheId} onClick={onToggle} disabled={toggleHeld}
            className={cn("h-auto min-h-9 w-full min-w-0 justify-between rounded-tag px-0 text-start font-normal whitespace-normal text-foreground",
              "hover:bg-transparent aria-expanded:bg-transparent disabled:opacity-100 pointer-coarse:min-h-11")}>
            <span className={cn("min-w-0 text-sm font-medium [overflow-wrap:anywhere]", open && "font-semibold")}>{find.designation}</span>
            <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground motion-safe:transition-transform",
              open ? "rotate-180" : "-rotate-90")} />
          </Button>
          {open ? null : <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{find.evidence}</p>}
        </div>
      </div>
      <div id={ficheId} hidden={!open} className="flex min-w-0 flex-col gap-4">
        {open ? <>
          <FindEvidence find={find} />
          <FindPageTools find={find} />
          {children}
        </> : null}
      </div>
    </li>
  );
}
