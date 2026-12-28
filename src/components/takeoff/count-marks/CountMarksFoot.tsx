"use client";

import { viewNoteLabel } from "@/lib/takeoff/count-view-link";
import { ChevronRight, Ellipsis } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from "react";

import type { CountMarksContextValue } from "@/components/takeoff/count-marks/CountMarksScope";
import { countMarkReasonLabel, listedCountMarks } from "@/components/takeoff/count-marks/CountMarksList";
import { CountSymbolEvidence } from "@/components/takeoff/count-marks/CountSymbolCandidate";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { TakeoffCountMark } from "@/lib/takeoff/count-marks";
import {
  countMarkOriginLabel,
  draftCountPreview,
  draftEntryAsksWord,
  isDraftMarkId,
  symbolSearchProposal,
  type CountMarkDraftEntry,
  type CountMarkShown,
  type CountMarkShownState,
} from "@/lib/takeoff/count-marks-view";
import { PARIS_DATE_TIME_FORMAT as dateFormat } from "@/lib/format/fr";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

/**
 * The foot of « Repères du poste », pinned under its scroll: what the mark selected is and the gestures its state admits,
 * each a labelled button with the key that does the same from the list or the plan (« Retenir » R, « Retirer » Suppr…);
 * « Page n vérifiée », or why the page cannot be declared verified yet; then the gestures not saved yet, folded, with
 * « Enregistrer » and « Abandonner ». One ink button at a time: « Enregistrer » once a gesture waits, else « Retenir ».
 */

/** The key of a gesture, beside its label: the list's and the plan's keys only accelerate what the button does. */
export function KeyChip({ children }: { children: ReactNode }) {
  return (
    <kbd aria-hidden="true" className="rounded-tag border border-current/25 px-1 font-mono text-micro font-normal leading-snug opacity-80">
      {children}
    </kbd>
  );
}

const CAPTION_STATES: Record<CountMarkShownState, string> = {
  proposed: "proposé, à vérifier",
  to_attribute: "à attribuer",
  retained: "retenu",
  removed: "retiré",
  pending: "nouvelle lecture à examiner",
  withdrawn: "même objet qu'un repère retenu",
};

function entryLabel(entry: CountMarkDraftEntry, numbers: Record<string, number>) {
  const which = entry.markId && numbers[entry.markId] ? ` du repère ${numbers[entry.markId]}` : "";
  const { gesture } = entry;
  switch (gesture.op) {
    case "add": return `Ajout d'un repère, page ${entry.page}${gesture.object ? " (objet distinct)" : ""}`;
    case "move": return `Déplacement${which}, page ${entry.page}${gesture.object ? " (objet distinct)" : ""}`;
    case "remove": return `Retrait${which} : ${(countMarkReasonLabel(gesture.reason) ?? "").toLowerCase()}${gesture.note ? ` - ${viewNoteLabel(gesture.note)}` : ""}`;
    case "retain": return `${gesture.object === "same" ? "Même objet" : "Retenue"}${which}${gesture.object === "distinct" ? " (objet distinct)" : ""}`;
    case "restore": return `${gesture.object === "same" ? "Même objet" : "Rétablissement"}${which}${gesture.object === "distinct" ? " (objet distinct)" : ""}`;
    case "reattribute": return `Affectation${which} à un autre poste${gesture.object ? " (objet distinct)" : ""}`;
    case "verify": return `Page ${entry.page} déclarée vérifiée`;
  }
}

type Selected = { markId: string; state: CountMarkShownState; mark: TakeoffCountMark | null; unsaved: boolean };

/** The mark selected: one of the page's (as the session leaves it), or a removed one chosen under « Retirés ». */
function selectedMark(marks: CountMarksContextValue): Selected | null {
  if (!marks.activeId) return null;
  const shown: CountMarkShown | undefined = marks.shown.find(({ markId }) => markId === marks.activeId);
  if (shown) return shown;
  const removed = marks.removed?.marks.find(({ markId }) => markId === marks.activeId);
  return removed ? { markId: removed.markId, state: removed.state, mark: removed, unsaved: false } : null;
}

function caption(marks: CountMarksContextValue, selected: Selected, numbers: Record<string, number>) {
  const number = numbers[selected.markId];
  const names = marks.loaded?.view.names ?? {};
  const viewerId = marks.loaded?.view.viewerId ?? null;
  const twins = (selected.mark?.possibleDuplicates ?? []).map((markId) => numbers[markId]).filter((n): n is number => Boolean(n));
  const listed = twins.length > 1 ? `${twins.slice(0, -1).join(", ")} et ${twins.at(-1)}` : String(twins[0] ?? "");
  const duplicate = selected.mark?.possibleDuplicates.length
    ? ` - doublon possible${twins.length > 1 ? ` avec les repères ${listed}` : twins.length ? ` avec le repère ${listed}` : ""}` : "";
  const decided = selected.mark?.decidedAt ? [countMarkReasonLabel(selected.mark.reasonCode)?.toLowerCase(), viewNoteLabel(selected.mark.reasonText),
    selected.mark.decidedBy ? (selected.mark.decidedBy === viewerId ? "par vous" : `par ${names[selected.mark.decidedBy] ?? "un membre"}`) : null,
    dateFormat.format(new Date(selected.mark.decidedAt))].filter(Boolean).join(", ") : "";
  return `${number ? `Repère ${number}` : "Repère"} - ${CAPTION_STATES[selected.state]}${selected.unsaved ? " (non enregistré)" : ""}`
    + `${duplicate}${decided ? ` - décision : ${decided}` : ""}`;
}

function MarkGestures({ marks, selected, held, quiet }: { marks: CountMarksContextValue; selected: Selected; quiet: boolean;
  /** The button of these that holds the keyboard: a gesture that takes it away gives the keyboard to the next one. */
  held: MutableRefObject<HTMLElement | null> }) {
  const moving = useRef(false);
  const { state, markId } = selected;
  const entries = marks.draft?.entries.length ?? 0;
  const canRetain = state === "proposed" || state === "to_attribute" || state === "pending";
  const canRestore = state === "removed";
  const canRemove = state === "proposed" || state === "to_attribute" || state === "retained";
  const canMove = canRemove;
  const canGive = canRemove && !isDraftMarkId(markId) && !selected.mark?.others.some((other) => other.state === "retained");
  const pointing = !marks.pointingBlocked && Boolean(marks.planFrame);
  const big = "h-11 min-w-0 flex-1 gap-2 px-2";
  const more = "Autres gestes : déplacer, affecter à un autre poste";
  // A mark withdrawn as the same object as a retained one admits no gesture: no empty group.
  if (!canRetain && !canRestore && !canRemove && !canMove && !canGive) return null;
  return (
    <div role="group" aria-label="Gestes sur le repère" className="flex flex-nowrap gap-2" data-testid="reperes-gestes"
      onFocus={(event) => { held.current = event.target; }}
      onBlur={(event) => { if (held.current === event.target) held.current = null; }}>
      {canRetain ? (
        <Button size="md" variant={entries || quiet ? "outline" : "primary"} className={big} onClick={() => marks.decide("retain", markId)}>
          Retenir<KeyChip>R</KeyChip>
        </Button>
      ) : null}
      {canRestore ? (
        <Button size="md" variant="outline" className={big} onClick={() => marks.decide("restore", markId)}>
          Rétablir<KeyChip>T</KeyChip>
        </Button>
      ) : null}
      {canRemove ? (
        <Button size="md" variant="outline" className={big} onClick={() => marks.openDialog("remove", markId)}>
          Retirer<KeyChip>Suppr</KeyChip>
        </Button>
      ) : null}
      {canMove || canGive ? (
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger render={<DropdownMenuTrigger render={<Button size="icon" variant="outline" className="size-11 shrink-0" aria-label={more} />} />}>
              <Ellipsis aria-hidden="true" className="size-4" />
            </TooltipTrigger>
            <TooltipContent>Déplacer (D), affecter à un autre poste (A)</TooltipContent>
          </Tooltip>
          {/* « Déplacer » gives the keyboard to the plan, where the mark is moved: the menu never takes it back. */}
          <DropdownMenuContent align="end" className="w-auto! min-w-56" finalFocus={() => {
            if (!moving.current) return null;
            moving.current = false;
            return document.querySelector<HTMLElement>("[data-testid='reperes-calque']");
          }}>
            {canMove ? (
              <DropdownMenuItem className="min-h-11 px-4" disabled={!pointing} onSelect={() => { moving.current = true; marks.startMove(markId); }}>
                Déplacer<DropdownMenuShortcut aria-hidden="true">D</DropdownMenuShortcut>
              </DropdownMenuItem>
            ) : null}
            {canGive ? (
              <DropdownMenuItem className="min-h-11 px-4" onSelect={() => marks.openDialog("reattribute", markId)}>
                Affecter à un autre poste<DropdownMenuShortcut aria-hidden="true">A</DropdownMenuShortcut>
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

/**
 * « Page n vérifiée », only while the member can use it: the page not verified, no mark of it left to decide, no lot of it
 * still unread. Otherwise it is not shown (the summary's chip says what is left; the key P says why). `inBody`: with no
 * mark at all, a quiet button after the tools, not the foot's full-width one.
 */
export function VerifyPage({ marks, inBody = false }: { marks: CountMarksContextValue; inBody?: boolean }) {
  const pageState = marks.summary?.pages.find(({ page }) => page === marks.page)?.state;
  const pageEntries = marks.draft?.entries.filter(({ page }) => page === marks.page) ?? [];
  if (pageEntries.some(({ gesture }) => gesture.op === "verify")) return null;
  if (!pageEntries.length && (pageState === "verified" || pageState === "no_mark_retained")) return null;
  // Judged as the key P judges it (useCountMarksPageVerification): the server's facts of the page, then the session.
  if (marks.pageLeft === null || marks.pageLeft > 0
    || marks.shown.some(({ state }) => state === "proposed" || state === "to_attribute")) return null;
  return (
    <div className={cn("flex flex-col", inBody && "px-4 pb-2")}>
      <Button size="md" variant="outline" className={cn("h-11 gap-2 px-4", inBody ? "w-fit" : "w-full")} onClick={marks.verifyPage}>
        Page {marks.page} vérifiée<KeyChip>P</KeyChip>
      </Button>
    </div>
  );
}

/**
 * « Preuve du repère », closed at first: the full words of where the mark comes from (its readings, who corrected it) and,
 * for a symbol search's proposal, the example it matched. Its fold stays as the member left it from one mark to the next.
 */
function MarkProof({ marks, selected, open, onToggle }: { marks: CountMarksContextValue; selected: Selected; open: boolean;
  onToggle: (open: boolean) => void }) {
  const names = marks.loaded?.view.names ?? {};
  const viewerId = marks.loaded?.view.viewerId ?? null;
  const proposal = symbolSearchProposal(selected.mark);
  return (
    <details className="group text-xs" data-testid="reperes-preuve" open={open} onToggle={(event) => onToggle(event.currentTarget.open)}>
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1 font-medium text-foreground-secondary pointer-coarse:min-h-11
        [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform duration-[180ms] group-open:rotate-90
          motion-reduce:transition-none" />
        Preuve du repère
      </summary>
      <div className="flex max-h-48 flex-col gap-2 overflow-y-auto overscroll-contain pb-1 pl-6">
        <p className="text-muted-foreground [overflow-wrap:anywhere]" data-testid="reperes-origine">
          {selected.mark ? countMarkOriginLabel(selected.mark, names, viewerId) : "Ajouté par vous, non enregistré"}
        </p>
        {proposal ? <CountSymbolEvidence proposal={proposal} /> : null}
      </div>
    </details>
  );
}

/**
 * The review by zones over the foot: `open` while a zone waits (it holds the main action, the foot's buttons stay plain
 * and the gestures to save are one button), `reviewed` once the sheet is, or once the gestures must be saved to go on.
 */
type FootReview = "open" | "reviewed" | null;

function DraftBar({ marks, numbers, bar, onSave, review }: { marks: CountMarksContextValue; numbers: Record<string, number>; review: FootReview;
  bar: RefObject<HTMLDivElement | null>; onSave: () => void }) {
  const entries = marks.draft?.entries ?? [];
  // The gestures stay folded, unless one of them waits for the member's word or changed under them.
  const needsLook = entries.some((entry) => marks.staleEntries.has(entry.id) || (marks.askWords && draftEntryAsksWord(entry)));
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (needsLook) setOpen(true);
  }, [needsLook]);
  if (!entries.length) return null;
  const save = (
    <Button size="md" variant={review === "open" ? "outline" : "primary"} className="h-11 flex-1 px-4" disabled={!marks.canEdit || marks.saving} onClick={onSave}>
      {marks.saving ? <Spinner aria-label="Enregistrement" className="mr-1 size-3" /> : null}Enregistrer ({entries.length})
    </Button>
  );
  // The review above undoes its own gestures: here only the save, a plain button while zones wait.
  const folded = review !== null && !needsLook;
  if (folded && review === "open") {
    return (
      <div ref={bar} className="flex shrink-0" data-testid="reperes-session">{save}</div>
    );
  }
  const preview = marks.summary ? draftCountPreview(marks.summary, marks.draft,
    new Map(marks.shown.flatMap((mark) => (mark.mark ? [[mark.markId, mark.mark.state] as const] : [])))) : null;
  return (
    <div ref={bar} className="flex flex-col gap-2 text-xs" data-testid="reperes-session">
      <p className="font-medium text-foreground">
        {plural(entries.length, "geste non enregistré", "gestes non enregistrés")}
        {preview ? <span className="font-normal text-foreground-secondary" data-testid="reperes-apres">
          {" - après enregistrement : "}{plural(preview.retained, "retenu", "retenus")}, {preview.proposed} à relire
        </span> : null}
      </p>
      {folded ? null : <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className="flex min-h-9 cursor-pointer items-center font-medium text-foreground-secondary pointer-coarse:min-h-11">
          {entries.length > 1 ? `Voir les ${entries.length} gestes` : "Voir le geste"}
        </summary>
        <ul className="flex max-h-32 flex-col gap-1 overflow-y-auto overscroll-contain">
          {entries.map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-center gap-2">
              <span>{entryLabel(entry, numbers)}</span>
              {marks.inFlight.has(entry.id) ? <span className="text-muted-foreground">en cours d&apos;enregistrement</span> : null}
              {marks.staleEntries.has(entry.id) ? <span className="text-danger">à revoir : ce repère a changé</span> : null}
              {marks.askWords && draftEntryAsksWord(entry) ? (
                <Button size="xs" variant="outline" className="pointer-coarse:h-11" onClick={() => marks.giveDistinct(entry.id)}>Objet distinct</Button>
              ) : null}
              <Button size="xs" variant="ghost" className="pointer-coarse:h-11" disabled={marks.inFlight.has(entry.id)}
                onClick={() => marks.withoutEntry(entry.id)}>
                Annuler ce geste
              </Button>
            </li>
          ))}
        </ul>
      </details>}
      <div className="flex flex-wrap gap-2">
        {save}
        {folded ? null : <Button size="md" variant="outline" className="h-11 px-4" disabled={marks.saving} onClick={marks.discard}>Abandonner</Button>}
      </div>
    </div>
  );
}

export function CountMarksFoot({ marks, numbers, bar, onSave, capped = false, review = null, onFocusLost, empty }: { marks: CountMarksContextValue;
  numbers: Record<string, number>; bar: RefObject<HTMLDivElement | null>; onSave: () => void;
  /** A bottom sheet (under 64rem): the foot takes half the sheet at most. Everywhere it gives way to the list first. */
  capped?: boolean;
  review?: FootReview;
  /** No mark at all: no foot (« Page n vérifiée » follows the tools in the body). */
  empty: boolean;
  /** Where the keyboard goes when a gesture took away the button it was on and left none: the list, else the heading. */
  onFocusLost: () => void }) {
  const foot = useRef<HTMLDivElement>(null);
  const held = useRef<HTMLElement | null>(null);
  const [proofOpen, setProofOpen] = useState(false);
  // A mark chosen on the plan unfolds its proof; the member folds it again as they like.
  const proofAsked = marks.proofAsked;
  useEffect(() => {
    if (proofAsked > 0) setProofOpen(true);
  }, [proofAsked]);
  // Once unfolded for a mark chosen on the plan, the proof is brought into the foot's view.
  useEffect(() => {
    if (proofAsked > 0 && proofOpen) foot.current?.querySelector("[data-testid=reperes-preuve]")?.scrollIntoView?.({ block: "nearest" });
  }, [proofAsked, proofOpen]);
  // « Retenir » goes once the mark is retained, « Retirer » once it is removed: the keyboard goes to the next gesture.
  // Only when the button that held the keyboard went away while holding it: a member who moved it elsewhere, or let it
  // go, keeps it there.
  useLayoutEffect(() => {
    const button = held.current;
    if (!button || button.isConnected) return;
    held.current = null;
    const focused = document.activeElement;
    if (focused && focused !== document.body && focused.isConnected) return;
    const next = foot.current?.querySelector<HTMLElement>("[data-testid='reperes-gestes'] button");
    if (next) next.focus({ preventScroll: true });
    else onFocusLost();
  });
  const selected = selectedMark(marks);
  const quiet = review === "open";
  const listed = listedCountMarks(marks.shown).length > 0;
  const editing = marks.canEdit && marks.status === "ready";
  const counted = Boolean(marks.summary?.counted);
  const showVerify = editing && !empty && (listed || counted || Boolean(marks.draft?.entries.length));
  const parts = [
    selected ? (
      <div key="selected" className="flex flex-col gap-2">
        <p className="text-xs text-foreground-secondary" data-testid="reperes-selection">{caption(marks, selected, numbers)}</p>
        <MarkProof marks={marks} selected={selected} open={proofOpen} onToggle={setProofOpen} />
        {editing ? <MarkGestures marks={marks} selected={selected} held={held} quiet={quiet} /> : null}
      </div>
    ) : editing && listed && !review ? <p key="none" className="truncate text-xs text-muted-foreground">Choisissez un repère pour agir.</p> : null,
    showVerify ? <VerifyPage key="verify" marks={marks} /> : null,
    <DraftBar key="draft" marks={marks} numbers={numbers} bar={bar} onSave={onSave} review={review} />,
  ];
  if (!selected && !(editing && listed && !review) && !showVerify && !marks.draft?.entries.length) return null;
  return (
    // The foot follows the scroll region, beside it, never over it, and never covers a row. When the window is short it
    // gives way (the list keeps its minimum) and its own parts scroll inside it.
    <div ref={foot} className={cn("flex min-h-0 flex-[0_1_auto] flex-col gap-2 overflow-y-auto overscroll-contain border-t border-border",
      "bg-surface px-4 py-2", capped && "max-h-[max(9.5rem,calc(var(--workspace-sheet-max-block-size)/2))]",
      // A proof unfolded is read in full: the foot stops giving way to the body above, up to half the window (a sheet keeps
      // its own cap).
      selected && proofOpen ? cn("shrink-0", !capped && "max-h-[50%]")
        // The review by zones above it gives way first: its map, last, is what the window cuts.
        : review && cn("shrink-0", !capped && "max-h-[60%]"))}
      data-testid="reperes-pied">
      {parts}
    </div>
  );
}
