"use client";

import { viewNoteLabel } from "@/lib/takeoff/count-view-link";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import type { CountMarksContextValue } from "@/components/takeoff/count-marks/CountMarksScope";
import { CountMarkSign, CountMarksLegend } from "@/components/takeoff/count-marks/CountMarkSign";
import { CountSymbolThumbnail } from "@/components/takeoff/count-marks/CountSymbolCandidate";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { TAKEOFF_COUNT_MARK_REASON_LABELS } from "@/lib/takeoff/count-marks";
import {
  COUNT_MARKS_LIST_KEYS_HELP,
  countMarkPlace,
  countMarksListKey,
  countSymbolSimilarity,
  symbolSearchProposal,
  type CountMarkShown,
} from "@/lib/takeoff/count-marks-view";
import { isItemDetailFieldTarget } from "@/lib/takeoff/item-detail-keys";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

/**
 * The marks of the page shown, in « Repères du poste »: a filter (to look at again, retained, removed) over one column of
 * rows, each as tall as a finger, its number, the sign it has on the plan and a short label. A row selects its mark and
 * brings it into view (the gestures are at the window's foot); the keys of the list step through the rows of the filter
 * and act on the mark selected. The mark selected stays listed when a gesture takes it out of the filter (retained under
 * « À relire »), so a gesture never takes it from under the member; a mark removed or withdrawn leaves the list, and the
 * next one of the filter is selected, so ↓ goes on from there. The removed marks are read when « Retirés » is chosen.
 */

const LIST_PAGE = 50;

export type CountMarksFilter = "review" | "retained" | "removed";

const REVIEW_STATES: readonly string[] = ["proposed", "to_attribute", "pending"];
const inFilter = (mark: CountMarkShown, filter: CountMarksFilter) =>
  filter === "review" ? REVIEW_STATES.includes(mark.state) : filter === "retained" ? mark.state === "retained" : false;

export const countMarkReasonLabel = (code: string | null) => code && Object.hasOwn(TAKEOFF_COUNT_MARK_REASON_LABELS, code)
  ? TAKEOFF_COUNT_MARK_REASON_LABELS[code as keyof typeof TAKEOFF_COUNT_MARK_REASON_LABELS] : null;

/** The marks the list holds: those drawn on the plan (removed and withdrawn ones are read under « Retirés »). */
export const listedCountMarks = (shown: readonly CountMarkShown[]) =>
  shown.filter((mark) => mark.state !== "removed" && mark.state !== "withdrawn");

/** How many removed marks the page holds, as the server counts them (or as read, when more were read since). */
export function removedOnPage(marks: CountMarksContextValue) {
  const facts = marks.summary?.pages.find((entry) => entry.page === marks.page)?.removed ?? 0;
  return Math.max(facts, marks.removed?.total ?? 0);
}

/** The state of a mark in a word or two, for a row of the list (the sign says it too). */
export const COUNT_MARK_SHORT_STATES: Record<CountMarkShown["state"], string> = {
  proposed: "Proposé", to_attribute: "À attribuer", retained: "Retenu", pending: "Nouvelle lecture", removed: "Retiré",
  withdrawn: "Même objet",
};

/** Where a mark comes from, in a few muted words: « analyse », « recherche par exemple », « ajouté par vous »… */
export function countMarkShortOrigin(mark: CountMarkShown, names: Record<string, string>, viewerId: string | null) {
  const read = mark.mark;
  if (!read) return "ajouté par vous";
  if (read.origin === "manual") {
    return !read.createdBy ? "ajouté à la main" : read.createdBy === viewerId ? "ajouté par vous"
      : `ajouté par ${names[read.createdBy] ?? "un membre"}`;
  }
  const proposal = symbolSearchProposal(read);
  if (!proposal) return "analyse";
  // How close this place is to its example, first (a narrow row cuts the end), then the poste searched for:
  // « ressemblance 89 % · exemple « WC » ».
  const item = proposal.symbolProof?.reference?.itemLabel;
  const similarity = countSymbolSimilarity(proposal);
  return [similarity ? `ressemblance ${similarity}` : null, item ? `exemple « ${item} »` : "recherche par exemple"]
    .filter(Boolean).join(" - ");
}

function MarkRow({ mark, marks, number, active, onChoose }: { mark: CountMarkShown; marks: CountMarksContextValue; number: number;
  active: boolean; onChoose: () => void }) {
  const names = marks.loaded?.view.names ?? {};
  const viewerId = marks.loaded?.view.viewerId ?? null;
  const proposal = symbolSearchProposal(mark.mark);
  const others = [...new Set((mark.mark?.others ?? []).map((other) => marks.itemLabels[other.itemId] ?? "un autre poste"))];
  const flags = [
    mark.mark?.possibleDuplicates.length ? "doublon possible" : null,
    mark.unsaved ? "non enregistré" : null,
    ...others.map((label) => `aussi pour « ${label} »`),
  ].filter(Boolean);
  const state = `${COUNT_MARK_SHORT_STATES[mark.state]}${flags.map((flag) => ` - ${flag}`).join("")}`;
  const origin = countMarkShortOrigin(mark, names, viewerId);
  // One compact row: the full words of its origin are in « Preuve du repère », at the foot, once it is selected.
  return (
    <div id={`repere-${mark.markId}`} role="option" aria-selected={active} data-mark={mark.markId} data-testid="repere-ligne"
      className={cn("flex min-h-11 cursor-pointer items-center gap-2 border-b border-border-subtle px-4 py-1 text-xs last:border-b-0",
        active ? "bg-primary/10" : "hover:bg-surface-subtle")}
      onClick={onChoose}>
      <span className="w-7 shrink-0 text-end font-mono tabular-nums text-muted-foreground">{number}</span>
      <CountMarkSign state={mark.state} />
      {proposal ? <CountSymbolThumbnail proposal={proposal} /> : null}
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className={cn("truncate", mark.unsaved ? "text-primary" : "text-foreground")} title={state}>{state}</span>
        <span className="truncate text-muted-foreground" title={origin}>{origin}</span>
      </span>
    </div>
  );
}

/**
 * The removed marks of the page, each by its number in this list and its reason. A row selects the mark and brings the plan
 * to its place (removed marks are not drawn there; a symbol search's proposal is outlined); « Rétablir le repère retiré n »
 * gives the keyboard to the next row's button, else to the list.
 */
function RemovedList({ marks }: { marks: CountMarksContextValue }) {
  const list = useRef<HTMLUListElement>(null);
  const removed = marks.removed;
  if (!removed) return <p className="px-4 py-2 text-xs text-muted-foreground"><Spinner aria-label="Chargement" className="mr-1 inline size-3" />Lecture des repères retirés…</p>;
  if (!removed.marks.length) return <p className="px-4 py-2 text-xs text-muted-foreground">Aucun repère retiré sur cette page.</p>;
  const restoring = new Set((marks.draft?.entries ?? []).filter((entry) => entry.gesture.op === "restore").map((entry) => entry.markId));
  const names = marks.loaded?.view.names ?? {};
  const viewerId = marks.loaded?.view.viewerId ?? null;
  const restore = (markId: string, button: HTMLElement) => {
    const buttons = [...(list.current?.querySelectorAll<HTMLElement>("[data-restore]") ?? [])];
    const at = buttons.indexOf(button);
    const next = buttons[at + 1] ?? buttons[at - 1] ?? list.current;
    marks.decide("restore", markId);
    next?.focus({ preventScroll: true });
  };
  return (
    <ul ref={list} tabIndex={-1} aria-label="Repères retirés" className="text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      data-testid="reperes-retires">
      {removed.marks.map((mark, index) => {
        const proposal = symbolSearchProposal(mark);
        const number = index + 1;
        const reason = `${countMarkReasonLabel(mark.reasonCode) ?? "Retiré"}${mark.reasonText ? ` - ${viewNoteLabel(mark.reasonText)}` : ""}`;
        const origin = countMarkShortOrigin({ markId: mark.markId, x: mark.x, y: mark.y, state: mark.state, origin: mark.origin, mark,
          unsaved: false }, names, viewerId);
        const place = proposal ?? mark;
        return <li key={mark.markId} data-mark={mark.markId}
          className={cn("flex min-h-11 items-center gap-2 border-b border-border-subtle px-4", marks.activeId === mark.markId && "bg-primary/10")}>
          <Button variant="ghost" size="md" aria-pressed={marks.activeId === mark.markId}
            aria-label={`Repère retiré ${number} - ${reason}${restoring.has(mark.markId) ? " - rétabli, non enregistré" : ""} - ${origin}`}
            className="h-auto min-h-11 min-w-0 flex-1 justify-start gap-2 whitespace-normal rounded-none px-0 py-1 text-left text-xs font-normal
              text-foreground hover:bg-transparent aria-pressed:bg-transparent active:scale-100"
            onClick={() => {
              marks.select(mark.markId, { centre: false, announce: false });
              marks.centreOn(marks.page, place);
            }}>
            <span className="w-7 shrink-0 text-end font-mono tabular-nums text-muted-foreground">{number}</span>
            <CountMarkSign state="removed" />
            {proposal ? <CountSymbolThumbnail proposal={proposal} /> : null}
            <span className="flex min-w-0 flex-1 flex-col leading-tight">
              <span className="truncate text-foreground" title={reason}>
                {reason}{restoring.has(mark.markId) ? " - rétabli, non enregistré" : ""}
              </span>
              <span className="truncate text-muted-foreground" title={countMarkPlace(mark)}>{origin} - {countMarkPlace(mark)}</span>
            </span>
          </Button>
          {marks.canEdit && !restoring.has(mark.markId) ? (
            <Button size="sm" variant="outline" className="shrink-0 pointer-coarse:h-11" data-restore=""
              aria-label={`Rétablir le repère retiré ${number}`}
              onClick={(event) => restore(mark.markId, event.currentTarget)}>Rétablir</Button>
          ) : null}
        </li>;
      })}
      {/* The next lot follows the cursor, never a count: a lot is read once, and the last removed mark stays reachable. */}
      {removed.nextAfter || removed.total > removed.marks.length ? (
        <li className="flex min-h-11 items-center gap-2 px-4 py-1 text-muted-foreground">
          {removed.total > removed.marks.length ? (removed.total - removed.marks.length > 1
            ? `${removed.total - removed.marks.length} autres repères retirés.` : "1 autre repère retiré.") : null}
          {removed.nextAfter ? <Button size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={marks.loadMoreRemoved}>Afficher la suite</Button> : null}
        </li>
      ) : null}
    </ul>
  );
}

export function CountMarksList({ marks, numbers }: { marks: CountMarksContextValue; numbers: Record<string, number> }) {
  const box = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const listed = useMemo(() => listedCountMarks(marks.shown), [marks.shown]);
  const counts = useMemo(() => ({
    review: listed.filter((mark) => inFilter(mark, "review")).length,
    retained: listed.filter((mark) => inFilter(mark, "retained")).length,
    removed: removedOnPage(marks),
  }), [listed, marks]);
  const [chosen, setChosen] = useState<CountMarksFilter | null>(null);
  const fallback: CountMarksFilter = counts.review > 0 ? "review" : "retained";
  const filter = chosen && counts[chosen] > 0 ? chosen : fallback;
  // The mark selected stays listed whatever a gesture made of it, until another one is selected.
  const rows = useMemo(() => listed.filter((mark) => inFilter(mark, filter) || mark.markId === marks.activeId),
    [filter, listed, marks.activeId]);
  const activeIndex = rows.findIndex((mark) => mark.markId === marks.activeId);
  const [chosenPage, setChosenPage] = useState(0);
  const pages = Math.max(1, Math.ceil(rows.length / LIST_PAGE));
  const listPage = activeIndex >= 0 ? Math.floor(activeIndex / LIST_PAGE) : Math.min(chosenPage, pages - 1);
  const shownRows = rows.slice(listPage * LIST_PAGE, (listPage + 1) * LIST_PAGE);
  const loaded = marks.loaded;
  const unread = loaded && loaded.nextAfter ? Math.max(0, loaded.view.total - loaded.marks.length) : 0;

  const choose = (next: CountMarksFilter) => {
    if (next === filter) return;
    if (next === "removed") marks.showRemoved(true);
    else if (filter === "removed") marks.showRemoved(false);
    setChosen(next);
    setChosenPage(0);
  };

  /** ↑ ↓ Début Fin go through the rows of the filter, the mark selected included. */
  const stepTo = (by: -1 | 1 | "first" | "last") => {
    if (!rows.length) return;
    const next = by === "first" ? 0 : by === "last" ? rows.length - 1
      : activeIndex < 0 ? (by > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, activeIndex + by));
    marks.select(rows[next]!.markId);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const action = countMarksListKey({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey,
      shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing },
    isItemDetailFieldTarget(event.target) && event.target !== event.currentTarget);
    if (!action) return;
    event.preventDefault();
    switch (action.kind) {
      case "step": stepTo(action.step); break;
      case "edge": stepTo(action.to); break;
      case "retain": marks.decide("retain"); break;
      case "restore": marks.decide("restore"); break;
      case "remove": marks.openDialog("remove"); break;
      case "reattribute": marks.openDialog("reattribute"); break;
      case "move": marks.startMove(); break;
      case "add": marks.startAdd(); break;
      case "verify": marks.verifyPage(); break;
    }
  };

  // A mark removed or withdrawn leaves the list: the next row of the filter (else the one before) is selected instead.
  const previousRows = useRef<CountMarkShown[]>([]);
  const select = marks.select;
  const shown = marks.shown;
  useEffect(() => {
    const before = previousRows.current;
    previousRows.current = rows;
    const gone = shown.find((mark) => mark.markId === marks.activeId);
    if (!gone || (gone.state !== "removed" && gone.state !== "withdrawn")) return;
    const at = before.findIndex((mark) => mark.markId === gone.markId);
    if (at < 0) return;
    const next = [...before.slice(at + 1), ...before.slice(0, at).reverse()].find((mark) => rows.some(({ markId }) => markId === mark.markId));
    if (next) select(next.markId, { centre: false });
  }, [marks.activeId, rows, select, shown]);

  // The active row is kept in view inside the list (not the page): the list keeps the focus, a reload included.
  useEffect(() => {
    if (!marks.activeId) return;
    const row = box.current?.querySelector<HTMLElement>(`[data-mark="${CSS.escape(marks.activeId)}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [marks.activeId]);

  const segments: Array<[CountMarksFilter, string]> = [["review", "À relire"], ["retained", "Retenus"],
    ...(counts.removed > 0 ? [["removed", "Retirés"] as [CountMarksFilter, string]] : [])];
  return (
    <div className="flex flex-col" data-testid="reperes-filtre-liste">
      <div className="px-4 pb-1 pt-2">
        <SegmentedControl aria-label="Repères affichés" value={filter} loop={false}
          className="relative isolate grid auto-cols-fr grid-flow-col rounded-control border border-border p-1"
          onValueChange={(value) => { if (value) choose(value as CountMarksFilter); }}>
          <SegmentedControlIndicator className="absolute -z-10 top-(--segmented-control-indicator-top) left-(--segmented-control-indicator-left)
            w-(--segmented-control-indicator-width) h-(--segmented-control-indicator-height) rounded-tag bg-primary [&:not([data-visible])]:hidden" />
          {segments.map(([value, label]) => (
            <SegmentedControlItem key={value} value={value} disabled={value !== filter && counts[value] === 0}
              className="inline-flex min-h-9 min-w-0 items-center justify-center rounded-tag px-1 text-center text-xs font-medium text-foreground-secondary
                pointer-coarse:min-h-11 data-checked:text-primary-foreground data-disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2
                focus-visible:outline-ring">
              {label} ({counts[value]})
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      <CountMarksLegend />
      {filter === "removed" ? <RemovedList marks={marks} /> : (
        <>
          <div ref={box} role="listbox" tabIndex={0} aria-label="Repères du poste sur la page"
            aria-activedescendant={marks.activeId && shownRows.some(({ markId }) => markId === marks.activeId) ? `repere-${marks.activeId}` : undefined}
            aria-keyshortcuts={marks.canEdit ? "ArrowUp ArrowDown Home End R Delete T D A N P" : "ArrowUp ArrowDown Home End"}
            aria-describedby={helpId} data-testid="reperes-liste" data-filter={filter}
            className="flex flex-col focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            onKeyDown={onKeyDown}>
            {shownRows.map((mark) => (
              <MarkRow key={mark.markId} mark={mark} marks={marks} number={numbers[mark.markId] ?? 0} active={mark.markId === marks.activeId}
                onChoose={() => { marks.select(mark.markId); box.current?.focus({ preventScroll: true }); }} />
            ))}
          </div>
          <p id={helpId} className="sr-only">{marks.canEdit ? COUNT_MARKS_LIST_KEYS_HELP : "↑ ↓ repère - Début Fin"}</p>
          {!shownRows.length ? (
            <p className="px-4 py-2 text-xs text-muted-foreground">
              {filter === "review" ? "Aucun repère à relire sur cette page." : "Aucun repère retenu sur cette page."}
            </p>
          ) : null}
          {pages > 1 ? (
            <nav aria-label="Pages de la liste des repères" className="flex flex-wrap items-center gap-2 px-4 py-1 text-xs text-muted-foreground">
              <Button size="sm" variant="ghost" className="pointer-coarse:h-11" disabled={listPage === 0} onClick={() => { marks.select(null); setChosenPage(listPage - 1); }}>Précédents</Button>
              <span>Repères {listPage * LIST_PAGE + 1} à {Math.min(rows.length, (listPage + 1) * LIST_PAGE)} sur {rows.length}</span>
              <Button size="sm" variant="ghost" className="pointer-coarse:h-11" disabled={listPage >= pages - 1} onClick={() => { marks.select(null); setChosenPage(listPage + 1); }}>Suivants</Button>
            </nav>
          ) : null}
          {loaded?.nextAfter ? (
            <p className="flex flex-wrap items-center gap-2 px-4 py-1 text-xs text-muted-foreground">
              {unread > 0 ? `${plural(unread, "autre repère", "autres repères")} sur la page.` : null}
              <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={marks.loadMore}>Charger la suite</Button>
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
