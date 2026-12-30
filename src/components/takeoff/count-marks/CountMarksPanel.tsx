"use client";

import { ChevronRight } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { describeMarkCoverage } from "@/lib/takeoff/count-mark-schedule";
import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { COUNT_MARKS_PANEL_ID } from "@/components/takeoff/count-marks/countMarksContext";
import { CountSymbolDoubtReview } from "@/components/takeoff/count-marks/CountSymbolDoubtReview";
import { CountSymbolPositionReview } from "@/components/takeoff/count-marks/CountSymbolPositionReview";
import { CountSymbolLegendReview, CountSymbolReview } from "@/components/takeoff/count-marks/CountSymbolReview";
import { useCountSymbolReviewQueue } from "@/components/takeoff/count-marks/CountSymbolReviewQueue";
import { CountSymbolSearchInstruction, CountSymbolSearchSummary, useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { CountMarksDialogs } from "@/components/takeoff/count-marks/CountMarksDialogs";
import { CountMarksFoot, VerifyPage } from "@/components/takeoff/count-marks/CountMarksFoot";
import { CountMarksHistory } from "@/components/takeoff/count-marks/CountMarksHistory";
import { CountMarksList, listedCountMarks, removedOnPage } from "@/components/takeoff/count-marks/CountMarksList";
import { CountMarksSummary, noMarkYet, type CountMarksMeasure } from "@/components/takeoff/count-marks/CountMarksSummary";
import {
  COUNT_MARKS_HOLD, COUNT_MARKS_WINDOW_ICON, CountMarksWindowTools, useCountMarksWaiting,
} from "@/components/takeoff/count-marks/CountMarksTools";
import { CountZoneReview, focusLost } from "@/components/takeoff/count-marks/CountZoneReview";
import { useCountZoneReview } from "@/components/takeoff/count-marks/CountZoneReviewScope";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  focusWindowButton, useWorkspaceToolSheet, useWorkspaceWindowed, useWorkspaceWindowLink, useWorkspaceWindowTab, WORKSPACE_PANE_ATTRIBUTE,
  WorkspaceWindowClose, WorkspaceWindowGrip, WorkspaceWindowIcon,
  workspaceContent,
} from "@/components/workspace";
import {
  TAKEOFF_COUNT_MARKS_READ_CHANGING_MESSAGE,
  TAKEOFF_COUNT_MARKS_READ_ONLY_LABELS,
} from "@/lib/takeoff/count-marks-contracts";
import { countMarksListKey } from "@/lib/takeoff/count-marks-view";
import { isItemDetailFieldTarget } from "@/lib/takeoff/item-detail-keys";
import { cn } from "@/lib/utils";

export type { CountMarksMeasure } from "@/components/takeoff/count-marks/CountMarksSummary";

const ObjectZonesNotRead = dynamic(() => import("@/components/takeoff/object-reading/ObjectZonesNotRead").then((module) => module.ObjectZonesNotRead), { ssr: false });

/**
 * « Repères du poste », beside the plan (lot 5), read as a fiche: what the marks give (CountMarksSummary), the notices that
 * apply, the tools to add a mark or search by example, the marks of the page under a filter (CountMarksList), the
 * history folded, and at the foot the mark selected with its gestures, the page's verification and the gestures not saved
 * yet (CountMarksFoot). Every gesture has a labelled button; its key only accelerates it. With no mark at all, the fiche
 * says what a mark is for and offers the tools alone. The focus stays on the list through a reload. During the review by
 * zones (CountZoneReview), the sheet's map and the zone's gestures take the place of all that, over the same foot.
 */

/** « Historique », closed at first: the journal is read once it is opened. */
function HistoryFold({ numbers }: { numbers: Record<string, number> }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="group border-t border-border" data-testid="reperes-historique-pli" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-sm font-medium text-foreground-secondary
        hover:bg-surface-subtle hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring
        [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform duration-[180ms] group-open:rotate-90
          motion-reduce:transition-none" />
        Historique
      </summary>
      {open ? <CountMarksHistory markNumbers={numbers} /> : null}
    </details>
  );
}

/**
 * Where the member continues in the panel: the list's current row (the grid holds it) or, during the review by zones, the
 * zone shown on the sheet's map; else the panel's heading.
 */
function continueInPanel(panel: HTMLElement | null, heading: HTMLElement | null) {
  (panel?.querySelector<HTMLElement>("[data-testid='reperes-liste'], [data-testid='reperes-zones-carte'] [aria-current]") ?? heading)
    ?.focus({ preventScroll: true });
}

export function CountMarksPanel({ sent = false, confirmationHref = null, sheet = false, measured = null, objectsOf = null, className }: {
  sent?: boolean; confirmationHref?: string | null;
  /** Laid in a Workspace slot of its own, not in a WorkspacePanel (which already is one): under 64rem it is a bottom
   *  sheet and obeys the frame's rule, one sheet at a time: opening it folds the others, another sheet opening folds it.
   *  While one of its tools waits for a gesture on the plan (the search's rectangle, a mark placed or moved), whose
   *  instruction it shows, it is held: neither folded nor folding, beside the other sheet. Where the frame shows its end
   *  column as windows (from 64rem, with rails), it is one of them: a heading with a cross, opened from its rail button;
   *  held the same way, neither its cross nor its button closes it then, each disabled and the reason said. In a zone of
   *  tabs (WorkspaceWindowTabs), it is its tab's panel: shown while its tab is, the zone's cross and frame its own. */
  sheet?: boolean;
  /** What the reading measured for this poste on this plan, when the screen knows it: said beside the marks. */
  measured?: CountMarksMeasure | null;
  /** The poste shown, where the objects of a sheet may be counted: said when the count that feeds it is not whole. */
  objectsOf?: string | null;
  className?: string;
} = {}) {
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const setPanelOpen = marks?.panel.set;
  const armed = useCountMarksWaiting();
  useWorkspaceToolSheet(Boolean(sheet) && marks?.panel.open === true, () => setPanelOpen?.(false), armed, marks?.panel);
  const symbolReview = Boolean(search?.result);
  const guideQueue = useCountSymbolReviewQueue()?.queue;
  const guiding = Boolean(guideQueue?.length);
  const zones = useCountZoneReview();
  const refusal = useRef<HTMLParagraphElement>(null);
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const windowed = useWorkspaceWindowed() && Boolean(sheet);
  const tab = useWorkspaceWindowTab(COUNT_MARKS_PANEL_ID);
  const tabbed = windowed && tab !== null;
  // As a window, hovered, it is linked to its button in the end rail (WorkspaceWindowLink).
  const link = useWorkspaceWindowLink();
  const holdId = useId();
  // A window closed under the focus by another way than its cross (the screen, another item): the focus goes to its
  // button in the rail, never to a part no longer shown. As WorkspacePanel does for its own windows.
  const closedWindow = windowed && (tabbed ? !tab.shown : marks?.panel.open === false);
  useLayoutEffect(() => {
    if (closedWindow && panel.current?.contains(document.activeElement)) focusWindowButton(panel.current);
  }, [closedWindow]);
  // « Enregistrer » is disabled while its save runs (a browser takes the focus off it then) and goes with the session bar
  // once its gestures are saved. When the save ends — whichever came first, the focus dropped or the bar unmounted — a
  // keyboard left on the bar or on the document goes where the member continues: the list's current row (the list holds
  // it), else the panel's heading. A focus the member moved elsewhere meanwhile stays where it is.
  const bar = useRef<HTMLDivElement>(null);
  const save = marks?.save;
  const saveFromBar = useCallback(() => {
    if (!save) return;
    void save().then(() => {
      if (focusLost() || bar.current?.contains(document.activeElement)) continueInPanel(panel.current, heading.current);
    });
  }, [save]);
  const status = marks?.status;
  useEffect(() => {
    if (status === "refused") refusal.current?.focus();
  }, [status]);
  // « Réessayer » goes with the error it answers: once the marks are read, a keyboard left on nothing goes where the member
  // continues (as after a save), back to « Réessayer » when the read failed again, else to what the panel says instead.
  // The intent is the button clicked, held until it has left: React may run the effects of the error the click answers
  // only once the click is handled, and that error, its « Réessayer » still there, is not what the read gave.
  const retried = useRef<HTMLButtonElement | null>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const readAgain = useRef<HTMLButtonElement>(null);
  const stateLine = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!retried.current || status === "loading" || retried.current.isConnected) return;
    retried.current = null;
    if (!focusLost()) return;
    if (status === "error") retry.current?.focus({ preventScroll: true });
    else if (status === "ready") continueInPanel(panel.current, heading.current);
    else (readAgain.current ?? stateLine.current)?.focus({ preventScroll: true });
  }, [status]);
  // The review by zones left: a keyboard left on nothing goes where the member continues, as after a save.
  const reviewingZones = zones !== null;
  const reviewedZones = useRef(false);
  useEffect(() => {
    if (reviewedZones.current && !reviewingZones && focusLost()) continueInPanel(panel.current, heading.current);
    reviewedZones.current = reviewingZones;
  }, [reviewingZones]);
  const numbers = useMemo(() => Object.fromEntries((marks?.shown ?? []).map((mark, index) => [mark.markId, index + 1])), [marks?.shown]);
  if (!marks || marks.status === "none") return null;
  if (marks.status === "sent-changed") {
    return <p ref={stateLine} tabIndex={-1} role="status" className={cn("border-t border-border px-4 py-2 text-sm", className)}>Repères corrigés après l&apos;envoi.</p>;
  }
  /** The keys of the review by zones, then those of the mark selected: its list, which hears them otherwise, is put away. */
  const onZoneKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!zones || !(event.target instanceof Node) || !event.currentTarget.contains(event.target) || isItemDetailFieldTarget(event.target)
      || zones.onKey(event)) return;
    const action = event.defaultPrevented || !marks.activeId ? null : countMarksListKey({ key: event.key, ctrlKey: event.ctrlKey,
      metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing }, false);
    if (action?.kind !== "retain" && action?.kind !== "remove") return;
    event.preventDefault();
    if (action.kind === "retain") marks.decide("retain");
    else marks.openDialog("remove");
  };
  const loaded = marks.loaded;
  const empty = noMarkYet(marks);
  const pageHasMarks = listedCountMarks(marks.shown).length > 0 || removedOnPage(marks) > 0;
  const hasHistory = !empty && Boolean((marks.summary?.retained ?? 0) + (marks.summary?.proposed ?? 0) + (marks.summary?.toAttribute ?? 0)
    + (marks.summary?.pending ?? 0) + (marks.summary?.removed ?? 0) || marks.shown.length);

  const head = (
    <>
      <p role="status" aria-live="polite" className="sr-only" data-testid="reperes-annonce">{marks.announcement}</p>
      {tabbed ? <h2 ref={heading} tabIndex={-1} className="sr-only">Repères du poste</h2> : windowed ? (
        <div className={workspaceContent.windowHeader}>
          <WorkspaceWindowIcon icon={COUNT_MARKS_WINDOW_ICON} />
          <h2 ref={heading} tabIndex={-1}>Repères du poste</h2>
          <WorkspaceWindowClose title="Repères du poste" onClose={() => marks.panel.set(false)} disabled={armed}
            describedBy={armed ? holdId : undefined} />
        </div>
      ) : null}
      {windowed && armed ? <p id={holdId} className={workspaceContent.windowLocked}>{COUNT_MARKS_HOLD}</p> : null}
    </>
  );
  const notices = loaded ? (
    <>
      {!marks.canEdit && loaded.view.edit.reason ? (
        <p className="border-b border-border bg-surface-subtle px-4 py-2 text-xs text-foreground-secondary" data-testid="reperes-lecture-seule">
          {TAKEOFF_COUNT_MARKS_READ_ONLY_LABELS[loaded.view.edit.reason]}
        </p>
      ) : null}
      {marks.pointingBlocked ? <p className="border-b border-border bg-warning-light px-4 py-2 text-xs">{marks.pointingBlocked}</p> : null}
      {marks.notice ? (
        <p className="flex items-start justify-between gap-2 border-b border-border bg-surface-subtle px-4 py-2 text-xs text-foreground" data-testid="reperes-avis">
          <span className="min-w-0">{marks.notice}</span>
          <Button size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={marks.dismissNotice}>Fermer</Button>
        </p>
      ) : null}
      {loaded.view.coverage ? <p className="border-b border-border px-4 py-2 text-xs">{describeMarkCoverage(loaded.view.coverage)}</p> : null}
    </>
  ) : null;
  const content = (
    <>
      <CountSymbolSearchInstruction />
      {/* Everything between the heading and the foot scrolls in this one region; the foot is its sibling after it, never
          over it: a row brought into view is never under the foot's buttons. Once the marks are read, the region keeps room
          for the filter and two rows however short the window: the foot gives way first and scrolls inside itself. The
          guided review keeps its place first in it, whatever the marks' state, so it is never mounted again by a read. */}
      <div className={cn("flex-[1_1_auto] overflow-y-auto overscroll-contain", marks.status === "ready" && loaded ? "min-h-28" : "min-h-0")}
        data-testid="reperes-defilement">
      <CountSymbolReview enabled={marks.panel.open} />
      {marks.status === "refused" ? (
        <p ref={refusal} tabIndex={-1} className="px-4 py-2 text-sm text-danger" data-testid="reperes-refus">
          Les repères de ce poste ne vous sont pas accessibles.
        </p>
      ) : marks.status === "outside" ? (
        <div>
        <p ref={stateLine} tabIndex={-1} className="px-4 py-2 text-xs text-muted-foreground">
          La page {marks.page} n&apos;a pas été lue pour ce poste : elle n&apos;a pas de repères.
          {marks.answer?.scopePages.length ? ` Pages lues : ${marks.answer.scopePages.join(", ")}.` : ""}
        </p>
        <CountSymbolSearchSummary />
        </div>
      ) : marks.status === "error" ? (
        <div className="px-4 py-2"><Alert variant="danger">
          <span className="flex flex-wrap items-center gap-2">Les repères de ce poste n&apos;ont pas pu être lus.
            {/* A read already under way (the window regained) holds the button: never two reads at once. */}
            <Button ref={retry} size="sm" variant="outline" className="pointer-coarse:h-11" loading={marks.reloading} focusableWhenDisabled
              onClick={() => { retried.current = retry.current; marks.retry(); }}>Réessayer</Button>
          </span>
        </Alert></div>
      ) : marks.status === "changing" ? (
        <p className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs text-foreground" data-testid="reperes-changent">
          {TAKEOFF_COUNT_MARKS_READ_CHANGING_MESSAGE}
          <Button ref={readAgain} size="sm" variant="outline" className="pointer-coarse:h-11" onClick={marks.retry}>Relire</Button>
        </p>
      ) : marks.status === "loading" || !loaded ? (
        <p className="flex items-center gap-2 px-4 py-2 text-xs text-muted-foreground"><Spinner aria-label="Chargement" />Chargement des repères…</p>
      ) : (
        <>
          {windowed ? null : (
            <header className="flex items-center gap-2 px-4 pt-2">
              <h2 ref={heading} tabIndex={-1} className="text-sm font-semibold text-foreground">Repères du poste</h2>
            </header>
          )}
          {marks.reloading ? <p className="px-4 pt-2"><Spinner aria-label="Rechargement des repères" className="size-3" /></p> : null}
          {objectsOf ? <ObjectZonesNotRead itemId={objectsOf} /> : null}
          {zones ? <>
            <CountZoneReview />
            {notices}
            {marks.mode.kind !== "idle" ? <CountMarksWindowTools /> : null}
          </> : <>
          <CountSymbolLegendReview key={`${loaded.answerId}:${marks.page}`} returnFocus={heading} />
          <CountSymbolDoubtReview key={`doubts:${loaded.answerId}:${marks.page}`} returnFocus={heading} />
          {marks.panel.open && !guiding && symbolReview ? <CountSymbolPositionReview key={`positions:${loaded.answerId}:${marks.page}`} /> : null}
          {/* No mark at all: the action first (the tools under « Aucun repère »), then what a mark is for, then the page
              declared verified, quietly; there is no foot. */}
          <CountMarksSummary marks={marks} sent={sent} symbolReview={symbolReview} confirmationHref={confirmationHref} measured={measured}
            tools={empty ? <CountMarksWindowTools bare /> : null}
            after={empty && marks.canEdit && marks.summary?.counted ? <VerifyPage marks={marks} inBody /> : null} />
          {notices}
          {empty ? null : <CountMarksWindowTools />}
          {!guiding ? <>
            <CountSymbolSearchSummary />
            {pageHasMarks ? <CountMarksList key={`${loaded.answerId}:${marks.page}`} marks={marks} numbers={numbers} />
              : empty ? null : <p className="px-4 py-2 text-xs text-muted-foreground" data-testid="reperes-page-vide">Aucun repère sur cette page.</p>}
          </> : null}
          {hasHistory ? <HistoryFold numbers={numbers} /> : null}
          </>}
        </>
      )}
      </div>
      {marks.status === "ready" && loaded ? (
        <CountMarksFoot marks={marks} numbers={numbers} bar={bar} onSave={saveFromBar} capped={sheet && !windowed} empty={empty}
          review={zones && (zones.left && !zones.full ? "open" : "reviewed")}
          onFocusLost={() => continueInPanel(panel.current, heading.current)} />
      ) : null}
    </>
  );
  // As a window it shares its column with the others (no cap of its own), as tall as the member sizes it.
  return (
    <section ref={panel} id={COUNT_MARKS_PANEL_ID} hidden={tabbed ? !tab.shown : !marks.panel.open}
      {...(tabbed ? { role: "tabpanel", "aria-labelledby": tab.tabId, tabIndex: -1 } : { "aria-label": "Repères du poste" })}
      onKeyDown={zones ? onZoneKey : undefined}
      className={cn("flex flex-col border-t border-border bg-surface", !windowed && "max-h-[28rem] shrink-0", className)}
      data-testid="reperes-panneau" data-workspace-tabbed={tabbed ? "" : undefined} data-zone-review={zones ? "" : undefined}
      {...(windowed && !tabbed ? { [WORKSPACE_PANE_ATTRIBUTE]: "", tabIndex: -1, "data-workspace-window": "", ...link } : {})}>
      {/* A panel of its own (a sheet, a window) scrolls under its heading in a box of its own, clipped to its corners: the
          window's grip stands outside it, in the gap under the window, and the foot under that scroll, beside it. */}
      {head}
      {sheet ? <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", windowed ? "rounded-b-[inherit]" : "rounded-[inherit]")}>
        {content}</div> : content}
      {windowed && !tabbed ? <WorkspaceWindowGrip sizeKey={COUNT_MARKS_PANEL_ID} title="Repères du poste" /> : null}
      <CountMarksDialogs marks={marks} numbers={numbers} fallbackFocus={() => panel.current?.querySelector<HTMLElement>(
        "[data-testid='reperes-gestes'] button") ?? panel.current?.querySelector<HTMLElement>("[data-testid='reperes-liste']")
        ?? heading.current} />
    </section>
  );
}
