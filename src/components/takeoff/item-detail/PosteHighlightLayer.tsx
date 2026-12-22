"use client";

import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { ChevronLeft, ChevronRight, Highlighter, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FocusEvent, type RefObject } from "react";
import { createPortal } from "react-dom";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { useCountZoneReview } from "@/components/takeoff/count-marks/CountZoneReviewScope";
import { useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { useHandMeasures } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { IdenticalSymbolsDisplayPicker, useIdenticalSymbolsDisplay } from "@/components/takeoff/identical-symbols/IdenticalSymbolsDisplayPicker";
import { highlightedPage, IdenticalSymbolsHighlight } from "@/components/takeoff/identical-symbols/IdenticalSymbolsHighlight";
import { anotherPlanToolActive } from "@/components/takeoff/identical-symbols/IdenticalSymbolsLayer";
import identicalStyles from "@/components/takeoff/identical-symbols/IdenticalSymbols.module.css";
import { WorkspaceCanvasBar, WorkspaceCanvasBarButton, WorkspaceToolAction, WorkspaceToolbarText, WorkspaceToolButton } from "@/components/workspace";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import type { TakeoffCountMarkSummary } from "@/lib/takeoff/count-marks";
import { countMarkBringBox, isDrawnCountMark } from "@/lib/takeoff/count-marks-view";
import {
  drawnOnPage, POSTE_HIGHLIGHT_DEFAULT, POSTE_HIGHLIGHT_GROUPS, POSTE_HIGHLIGHT_WORDS, posteHighlightBringBox, posteHighlightChosen,
  posteHighlightCited, posteHighlightCitedEvidence, posteHighlightCitedStatus, posteHighlightElsewhere, posteHighlightGroup,
  posteHighlightGroups, posteHighlightKey, posteHighlightOtherPages, posteHighlightStatus, readPosteHighlight, subscribePosteHighlight,
  writePosteHighlight, type PosteHighlightChoice, type PosteHighlightCitedHit, type PosteHighlightGroupChoice,
  type PosteHighlightObservation,
} from "@/lib/takeoff/poste-highlight";

import { ItemDetailLocateMarks } from "./ItemDetailLocateMarks";
import type { ItemDetailPageFrame } from "./ItemDetailPlanPane";
import { useItemDetailPlanPageText, type ItemDetailPlanText } from "./ItemDetailPlanSearch";

/**
 * « Surbrillance du poste » (poste-highlight.ts): the poste shown stands out on its plan. Its located elements on the page
 * (the count marks the plan draws for its answer) are set apart as « Symboles identiques » sets its copies apart, with the
 * same « Affichage »; the plan is brought once to fit them all, per poste and page, never after a move or a navigation of
 * the member's own since the poste was chosen. A bar (the toolbar's slot at the bottom of the plan) counts them by where
 * they were located (the schematic's labels, the rooms' fixtures), lets the member keep one group, visits them one by one,
 * turns to the page that holds them, or offers « Situer sur le plan » when none is located. Its toolbar toggle (pressed by
 * default) and the group chosen are kept on this device. One veil at a time: it hides while « Symboles identiques » is
 * engaged, another plan tool takes the plan or the marks are reviewed by zones, and comes back after.
 *
 * An answer with no mark anywhere and none ever on the page shown (a reading from before positions were recorded) is not
 * left without a place: the text its observations on the page cite, found in the page's text layer (read in the browser
 * only then, with the plan search's store), is set apart and brought the same way, and the bar says it is the cited
 * text. It counts nothing and writes nothing; « Situer sur le plan » stays offered to make marks to verify.
 */

/**
 * The poste chosen on the plan: since when the plan's place is the highlight's to decide (the choice, its own bring, or
 * the member's press in its bar), and the answers' pages already brought for it (`answerId:page`). Held by the screen
 * (usePosteHighlightSelection), above the plan's frame: a page turn may mount the layer again, which is no new choice.
 */
export type PosteHighlightSelection = { posteKey: string; at: number; brought: Set<string> };

/** The screen's selection, started afresh each time another poste is chosen (`posteKey`). */
export function usePosteHighlightSelection(posteKey: string) {
  const selection = useRef<PosteHighlightSelection>({ posteKey: "", at: 0, brought: new Set() });
  useLayoutEffect(() => {
    selection.current = { posteKey, at: performance.now(), brought: new Set() };
  }, [posteKey]);
  return selection;
}

/** A page the member turns to from the bar: theirs to see brought, from now. */
function ownTurn(selection: PosteHighlightSelection, posteKey: string, placeKey: string) {
  if (selection.posteKey !== posteKey) return;
  selection.at = performance.now();
  selection.brought.delete(placeKey);
}

/**
 * The answer's summary over all its pages, as last read, kept by the screen above the plan's frame: on a page outside the
 * reading the marks' scope reads none, and the layer, mounted again while that page is drawn, still says where the
 * elements are and leads back to them.
 */
export type PosteHighlightSummaries = {
  kept: { answerId: string; summary: TakeoffCountMarkSummary } | null;
  keep: (answerId: string, summary: TakeoffCountMarkSummary) => void;
};
export function usePosteHighlightSummary(): PosteHighlightSummaries {
  const [kept, setKept] = useState<PosteHighlightSummaries["kept"]>(null);
  const keep = useCallback((answerId: string, summary: TakeoffCountMarkSummary) =>
    setKept((value) => (value?.answerId === answerId && value.summary === summary ? value : { answerId, summary })), []);
  return useMemo(() => ({ kept, keep }), [kept, keep]);
}

const IDS = { drawing: "surbrillance-poste", ring: "surbrillance-poste-element", colour: "surbrillance-poste-couleur" };

/** The member's choice on this device, and how to change it. Read on the server and at hydration as the default. */
export function usePosteHighlight() {
  const user = useOptionalUserContext();
  const key = posteHighlightKey({ tenantId: user?.tenantId, userId: user?.profile?.id });
  const choice = useSyncExternalStore(subscribePosteHighlight, () => readPosteHighlight(key), () => POSTE_HIGHLIGHT_DEFAULT);
  const change = useCallback((part: Partial<PosteHighlightChoice>) => writePosteHighlight(key, part), [key]);
  return { choice, change };
}

/** The toolbar's toggle (under 64rem a worded action, from 64rem an icon of the rail), beside « Symboles identiques ». */
export function PosteHighlightToggle({ rail = false }: { rail?: boolean }) {
  const { choice, change } = usePosteHighlight();
  const toggle = () => change({ on: !choice.on });
  return rail
    ? <WorkspaceToolButton label={POSTE_HIGHLIGHT_WORDS.tool} icon={<Highlighter />} pressed={choice.on} onClick={toggle} />
    : <WorkspaceToolAction icon={<Highlighter aria-hidden="true" />} pressed={choice.on} compactLabel onClick={toggle}>
      {POSTE_HIGHLIGHT_WORDS.tool}</WorkspaceToolAction>;
}

/** The toggle of the screen around the plan, by its name: where the focus goes back when the bar closes it. */
function toggleButton(overlay: HTMLElement | null) {
  const root = overlay?.closest<HTMLElement>("[data-workspace]") ?? overlay?.closest<HTMLElement>("section") ?? document.body;
  // Its name: its words (under 64rem), or the label its tooltip gives the rail's icon.
  const named = (button: HTMLElement) => [button.getAttribute("aria-label"), button.textContent,
    ...(button.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent)]
    .some((name) => name?.trim().startsWith(POSTE_HIGHLIGHT_WORDS.tool));
  return [...root.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(named) ?? null;
}

const NO_OBSERVATIONS: readonly PosteHighlightObservation[] = [];

export function PosteHighlightLayer({ frame, selection, summaries, posteKey, answerId, counted, symbolsEngaged, movedAt, aimAt, onPage, locate, findInRooms,
  observations = NO_OBSERVATIONS, planText = null }: {
  frame: ItemDetailPageFrame;
  /** The screen's selection (usePosteHighlightSelection), for this poste. */
  selection: RefObject<PosteHighlightSelection>;
  /** The answer's last summary, kept by the screen (usePosteHighlightSummary). */
  summaries: PosteHighlightSummaries;
  /** The poste shown: choosing another is a new selection (its plan brought again, its count announced). */
  posteKey: string;
  /** The answer whose marks are the poste's (CountMarksScope's answer): marks of another are never highlighted. */
  answerId: string;
  /** How many the answer counted, when it counts pieces: « sur 9 comptés ». */
  counted: number | null;
  /** « Symboles identiques » is armed, searching or showing: its veil, not this one. */
  symbolsEngaged: boolean;
  /** When the view was last moved on the member's word (the plan's movedAt). */
  movedAt: () => number;
  /** When the screen last asked to aim the plan at an observation (« Voir la preuve »), or null: newer than the choice, it wins. */
  aimAt: number | null;
  onPage: (page: number) => void;
  /** « Situer sur le plan » where the proof offers it and does not show it already (ItemDetailLocateMarks decides the rest). */
  locate?: { projectId: string; locatable: boolean };
  /**
   * « Trouver dans les pièces »: opens « Mesurer ce poste » with its proposals ticked (count-mark-blocks.ts), offered where
   * the page shows the poste's elements in its schematic and none in its rooms, when the member may measure.
   */
  findInRooms?: () => void;
  /** The answer's observations: with no element located, the text they cite on the page shown stands in for them. */
  observations?: readonly PosteHighlightObservation[];
  /** The plan shown, as its text is read (itemDetailPlanText): null when it has no copy to read. */
  planText?: ItemDetailPlanText | null;
}) {
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const hand = useHandMeasures();
  const shownDisplay = useIdenticalSymbolsDisplay();
  const { choice, change } = usePosteHighlight();
  // The review by zones veils the plan its own way: the marks alone show in the zone.
  const reviewing = useCountZoneReview() !== null;
  const pointing = Boolean(marks && marks.mode.kind !== "idle") || reviewing;
  const unavailable = !choice.on || symbolsEngaged || anotherPlanToolActive(null, search, hand);
  const hidden = unavailable || pointing;
  const page = frame.page;
  const ours = marks?.answer?.answerId === answerId;
  const ready = ours && marks?.status === "ready" && marks.page === page;
  // The answer's summary covers all its pages: the last one read stays good on a page outside its reading's scope.
  // Kept by the screen (usePosteHighlightSummary): the layer is mounted again while a page turned to is drawn.
  const read = ours ? marks?.summary ?? null : null;
  const { kept, keep } = summaries;
  useEffect(() => { if (read) keep(answerId, read); }, [answerId, keep, read]);
  const summary = read ?? (kept?.answerId === answerId ? kept.summary : null);

  // What a pan or a zoom changes is not read here: the marks, their boxes and groups are computed once per read.
  const size = frame.size;
  const shown = ready ? marks.shown : null;
  const located = useMemo(() => (shown ?? []).filter(isDrawnCountMark).map((mark) => ({ markId: mark.markId,
    box: countMarkBringBox(mark, mark.mark, size), group: posteHighlightGroup({ origin: mark.origin, proposals: mark.mark?.proposals }) })),
  [shown, size]);
  const groups = useMemo(() => posteHighlightGroups(located), [located]);
  const group = groups.both ? choice.group : "all";
  const marked = useMemo(() => posteHighlightChosen(located, group), [located, group]);

  // No mark anywhere, none ever on this page (none removed either: a member's decision stands), an observation here citing
  // terms of its own: the page's text is read, and the cited text found stands in for the elements.
  const pageFacts = summary?.pages.find((facts) => facts.page === page);
  const unmarked = ready && !located.length && (!pageFacts || drawnOnPage(pageFacts) + pageFacts.removed === 0)
    && (summary?.pages ?? []).every((facts) => drawnOnPage(facts) === 0);
  const evidences = useMemo(() => posteHighlightCitedEvidence(observations, page), [observations, page]);
  const pageText = useItemDetailPlanPageText(planText, page, !hidden && unmarked && evidences.length > 0);
  const cited = useMemo(() => (unmarked && pageText && evidences.length ? posteHighlightCited(pageText, evidences) : null),
    [evidences, pageText, unmarked]);
  const citedHits = cited?.hits ?? NO_HITS;
  const citing = !marked.length && citedHits.length > 0;
  const chosen = citing ? citedHits : marked;
  const boxesKey = useMemo(() => (citing ? citedHits.map(({ id }) => id) : marked.map(({ markId }) => markId)).join(","),
    [citedHits, citing, marked]);
  const setKey = `${posteKey}:${answerId}:${page}:${group}${citing ? ":texte-cite" : ""}`;
  const [visited, setVisited] = useState<{ key: string; index: number } | null>(null);
  const current = visited?.key === setKey && visited.index < chosen.length ? visited.index : -1;

  // The latest frame and facts, read when the member acts or a bring is decided (a pan changes the frame each step).
  const latest = useRef({ frame, chosen, movedAt });
  useLayoutEffect(() => { latest.current = { frame, chosen, movedAt }; });
  const bring = useCallback((box: Parameters<ItemDetailPageFrame["bring"]>[0], options?: Parameters<ItemDetailPageFrame["bring"]>[1]) => {
    const now = latest.current.frame;
    (now.latest?.() ?? now).bring(box, options);
  }, []);

  useEffect(() => {
    const chose = selection.current;
    const placeKey = `${answerId}:${page}`;
    if (hidden || !frame.painted || !ready || !boxesKey || chose.posteKey !== posteKey || chose.brought.has(placeKey)) return;
    chose.brought.add(placeKey);
    // A move of the member's own, or an observation they aimed at (« Voir la preuve »), since the choice: theirs stands.
    if (latest.current.movedAt() > chose.at || (aimAt !== null && aimAt > chose.at)) return;
    const box = posteHighlightBringBox(latest.current.chosen.map(({ box: each }) => each));
    if (!box) return;
    bring(box);
    chose.at = performance.now();
  }, [aimAt, answerId, boxesKey, bring, frame.painted, hidden, page, posteKey, ready, selection]);

  const visit = (index: number) => {
    const set = latest.current.chosen;
    if (!set.length) return;
    const next = (index + set.length) % set.length;
    setVisited({ key: setKey, index: next });
    bring(set[next].box, { keepCloser: true });
  };
  /** Another group shown: the plan fits it, on the member's word. */
  const choose = (next: PosteHighlightGroupChoice) => {
    change({ group: next });
    const box = posteHighlightBringBox(posteHighlightChosen(located, next).map(({ box: each }) => each));
    if (box) bring(box);
  };
  const close = () => {
    change({ on: false });
    toggleButton(frame.overlay)?.focus({ preventScroll: true });
  };
  // The member's own press: the page it turns to is brought to its elements, again if it was before. The bar changes or
  // goes with the page: the keyboard waits on the toggle.
  const turn = (to: number) => {
    ownTurn(selection.current, posteKey, `${answerId}:${to}`);
    toggleButton(frame.overlay)?.focus({ preventScroll: true });
    onPage(to);
  };

  // The keyboard in the bar: when what held it goes (« Situer sur le plan » done, an action that changes the bar), it
  // goes back to the toggle, never to the page.
  const barFocused = useRef(false);
  const keepFocus = {
    onFocus: () => { barFocused.current = true; },
    onBlur: (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) barFocused.current = false;
    },
  };
  useLayoutEffect(() => {
    if (!barFocused.current || (document.activeElement && document.activeElement !== document.body)) return;
    barFocused.current = false;
    toggleButton(latest.current.frame.overlay)?.focus({ preventScroll: true });
  });

  const elsewhere = summary ? posteHighlightOtherPages(summary.pages, page) : [];
  // Known once the page's marks are read, or, on a page outside the reading, once the answer's summary is.
  const known = ours && (ready || (marks?.status === "outside" && summary !== null));
  const overall = (summary?.scopePages ?? 0) > 1;
  const citedText = citing && cited ? posteHighlightCitedStatus(cited.terms) : null;
  const status = !known ? null
    : marked.length ? posteHighlightStatus(groups, counted, overall)
      : citedText ? { text: citedText, announced: citedText }
      : elsewhere.length ? { text: posteHighlightElsewhere(elsewhere[0].count, elsewhere[0].page), announced: posteHighlightElsewhere(elsewhere[0].count, elsewhere[0].page) }
        : { text: POSTE_HIGHLIGHT_WORDS.none, announced: POSTE_HIGHLIGHT_WORDS.none };
  // Said when the poste, the page, the group, the count or the element visited changes; never blanked while hidden.
  const announcement = !status ? null : current >= 0 ? POSTE_HIGHLIGHT_WORDS.position(current + 1, chosen.length) : status.announced;
  const sayKey = `${setKey}:${announcement}`;
  const [said, say] = useState({ key: "", text: "" });
  if (!hidden && announcement !== null && said.key !== sayKey) say({ key: sayKey, text: announcement });
  const overlay = frame.overlay;
  const announced = overlay ? createPortal(<p role="status" aria-live="polite" className="sr-only"
    data-testid="surbrillance-poste-annonce">{said.text}</p>, overlay) : null;
  const slot = frame.symbols.barSlot;
  if (unavailable || !status || (pointing && !slot)) return <>{announced}</>;

  const { page: pagePixels, visible, around } = highlightedPage(frame);
  // Removing the bottom bar would refit the sheet and move the target under
  // the pointer. Keep its exact space, with no active controls or highlight.
  const bar = (
    <div className="contents" inert={pointing} aria-hidden={pointing || undefined}
      style={pointing ? { visibility: "hidden" } : undefined} {...keepFocus}>
      <WorkspaceCanvasBar label={POSTE_HIGHLIGHT_WORDS.tool} status={status.text} area={slot ? undefined : frame.free} announce={false}>
        {groups.both ? (
          <SegmentedControl aria-label={POSTE_HIGHLIGHT_WORDS.show} value={choice.group} className={identicalStyles.choices}
            onValueChange={(value) => { if (value) choose(value as PosteHighlightGroupChoice); }}>
            <SegmentedControlIndicator className={identicalStyles.choiceIndicator} />
            {POSTE_HIGHLIGHT_GROUPS.map((each) => (
              <SegmentedControlItem key={each} value={each} className={identicalStyles.choice}>{POSTE_HIGHLIGHT_WORDS.groups[each]}</SegmentedControlItem>
            ))}
          </SegmentedControl>
        ) : null}
        {chosen.length > 1 ? <>
          <WorkspaceCanvasBarButton label={POSTE_HIGHLIGHT_WORDS.previous} onClick={() => visit(current < 0 ? chosen.length - 1 : current - 1)}>
            <ChevronLeft className="size-4" aria-hidden="true" />
          </WorkspaceCanvasBarButton>
          {current >= 0 ? <WorkspaceToolbarText>{`${current + 1} / ${chosen.length}`}</WorkspaceToolbarText> : null}
          <WorkspaceCanvasBarButton label={POSTE_HIGHLIGHT_WORDS.next} onClick={() => visit(current + 1)}>
            <ChevronRight className="size-4" aria-hidden="true" />
          </WorkspaceCanvasBarButton>
        </> : null}
        {chosen.length ? <IdenticalSymbolsDisplayPicker {...shownDisplay} /> : null}
        {findInRooms && groups.label > 0 && groups.room === 0 ? <WorkspaceCanvasBarButton onClick={findInRooms}>
          {POSTE_HIGHLIGHT_WORDS.findInRooms}</WorkspaceCanvasBarButton> : null}
        {!marked.length && elsewhere.length ? <WorkspaceCanvasBarButton onClick={() => turn(elsewhere[0].page)}>
          {POSTE_HIGHLIGHT_WORDS.goTo(elsewhere[0].page)}</WorkspaceCanvasBarButton> : null}
        {!marked.length && !elsewhere.length && locate ? <ItemDetailLocateMarks projectId={locate.projectId} answerId={answerId}
          locatable={locate.locatable} size="md" /> : null}
        <WorkspaceCanvasBarButton label={POSTE_HIGHLIGHT_WORDS.close} onClick={close}><X className="size-4" aria-hidden="true" /></WorkspaceCanvasBarButton>
      </WorkspaceCanvasBar>
    </div>
  );
  return (
    <>
      {announced}
      {!pointing && chosen.length ? <IdenticalSymbolsHighlight counted={chosen} legend={NO_LEGEND} current={current} page={pagePixels} visible={visible}
        around={around} appearKey={setKey} display={shownDisplay.display} ids={IDS} /> : null}
      {slot ? createPortal(bar, slot) : overlay ? createPortal(bar, overlay) : null}
    </>
  );
}

const NO_LEGEND: readonly [] = [];
const NO_HITS: readonly PosteHighlightCitedHit[] = [];
