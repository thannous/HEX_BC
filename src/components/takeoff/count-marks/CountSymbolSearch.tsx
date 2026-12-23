"use client";

import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { ChevronDown, ChevronUp, List, RotateCw, ScanSearch, Search, SquareX, Target, X } from "lucide-react";
import {
  createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ReactNode,
} from "react";

import { useCountSymbolReviewQueue } from "@/components/takeoff/count-marks/CountSymbolReviewQueue";
import { CountMarkSign } from "@/components/takeoff/count-marks/CountMarkSign";
import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { paintExcerpt, PREVIEW_HEIGHT, PREVIEW_WIDTH } from "@/components/takeoff/count-marks/countSymbolExcerpt";
import { useCountSymbolTools } from "@/components/takeoff/count-marks/useCountSymbolTools";
import { isRightRefusal } from "@/components/takeoff/item-detail/useCompletions";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { PlanOutline, PlanRectangle } from "@/components/takeoff/item-detail/PlanRectangle";
import { Button } from "@/components/ui/button";
import { userErrorMessage } from "@/lib/http/user-error-message";
import {
  callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS,
} from "@/lib/takeoff/client-http";
import {
  symbolAreaSchema, symbolSearchRequestSchema, symbolSearchResponseSchema,
  type SymbolArea, type SymbolExample, type SymbolSearchPageStatus, type SymbolSearchResponse,
} from "@/lib/takeoff/count-marks-symbol-contracts";
import type { ItemDetailReading } from "@/lib/takeoff/item-detail";
import { symbolDoubtSummary } from "@/lib/takeoff/symbol-doubt-words";
import type { Box } from "@/lib/takeoff/vectors/geometry";

type AreaKind = "example" | "exclusion";
export type SymbolReviewPlace = Pick<SymbolArea, "answerId" | "page">;
type Place = SymbolReviewPlace;
export type SymbolCountScopeRead = Place & { confirmed: boolean; historical: readonly string[] };
type Selection = { example: SymbolExample | null; exclusions: SymbolArea[] };
type Plan = SymbolSearchResponse["report"]["plans"][number];
type OpenPlan = Pick<Plan, "planKey" | "jobId" | "answerId">;
const EMPTY: Selection = { example: null, exclusions: [] };
/**
 * A return to the window reads the search outside the scope, or the page's marks, again at most once per 30 s: a member
 * who keeps switching windows does not read them at each switch. A return within the 30 s is read once when they end (if
 * the page is shown then), so that another session's change never waits for a later return.
 */
const FOCUS_READ_GAP_MS = 30_000;

/**
 * Calls `read` when the window comes back, at most once per FOCUS_READ_GAP_MS after `readAt()`; a return sooner is read once
 * when that time comes. The cleanup it returns drops that read (the page, the poste or the scope changed).
 */
function readOnReturn(read: () => void, readAt: () => number) {
  let trailing: ReturnType<typeof setTimeout> | undefined;
  const onReturn = () => {
    const wait = readAt() + FOCUS_READ_GAP_MS - Date.now();
    if (wait > 0) {
      trailing ??= setTimeout(() => {
        trailing = undefined;
        if (document.visibilityState === "visible") read();
      }, wait);
      return;
    }
    clearTimeout(trailing);
    trailing = undefined;
    read();
  };
  window.addEventListener("focus", onReturn);
  return () => {
    clearTimeout(trailing);
    window.removeEventListener("focus", onReturn);
  };
}

type SearchContext = {
  source: Place | null;
  planName: string | null;
  current: Place | null;
  selection: Selection;
  selecting: AreaKind | null;
  start: (kind: AreaKind) => void;
  cancel: () => void;
  addArea: (box: Box) => void;
  clearExclusions: () => void;
  setExampleIsEquipment: (isEquipment: boolean) => void;
  busy: boolean;
  canRun: boolean;
  search: () => void;
  result: SymbolSearchResponse | null;
  error: string | null;
  // Another plan tool (« Symboles identiques ») clears a leftover error before it arms: the error says what went wrong
  // with the last search, it does not hold the plan.
  dismissError: () => void;
  verifiedTotal: number | null;
  previousSearch: boolean;
  historicalCounts: readonly string[];
  checkingScope: boolean;
  openPage: (plan: OpenPlan, page: number) => void;
  openedExample: SymbolExample | null;
  hasPage: (answerId: string, page: number) => boolean;
  openExample: (example: SymbolExample, plan?: OpenPlan) => void;
};
const Context = createContext<SearchContext | null>(null);
export const useCountSymbolSearch = () => useContext(Context);
export const sameSymbolPage = (a: Place | null, b: Place) => a?.answerId === b.answerId && a.page === b.page;

export function CountSymbolSearchScope({ projectId, itemId, source, planName = null, readings, onSaved, onScopeRead, onPage, onRefused, children }: {
  projectId: string;
  itemId: string;
  source: Place | null;
  planName?: string | null;
  readings: readonly ItemDetailReading[];
  onSaved: (answerIds: string[]) => void;
  onScopeRead?: (value: SymbolCountScopeRead | null) => void;
  onPage: (plan: OpenPlan, page: number) => void;
  onRefused?: (error: unknown) => boolean;
  children: ReactNode;
}) {
  const marks = useCountMarks();
  const review = useCountSymbolReviewQueue();
  const [last, setLast] = useState<SymbolSearchResponse | null>(null);
  const [confirmedOutside, setConfirmedOutside] = useState<Place | null>(null);
  const [draft, setDraft] = useState<Selection | null>(null);
  const [openedExample, setOpenedExample] = useState<SymbolExample | null>(null);
  const [mode, setMode] = useState<({ kind: AreaKind } & Place) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sent = useRef<AbortController | null>(null);
  const searchVersion = useRef(0);
  // When a return to the window last read the page's marks: the first return reads them, as SWR's focus throttle.
  const pageFocusReadAt = useRef(Number.NEGATIVE_INFINITY);
  // The search belongs to the item shown: what was searched, framed or chosen for another item is dropped when the item
  // changes, as a remount would drop it. The detail keeps its workspace mounted from one item to the next (the list
  // keeps the keyboard), so the scope resets itself instead of being keyed by the item.
  const [scopeItemId, setScopeItemId] = useState(itemId);
  if (scopeItemId !== itemId) {
    setScopeItemId(itemId);
    setLast(null);
    setConfirmedOutside(null);
    setDraft(null);
    setOpenedExample(null);
    setMode(null);
    setBusy(false);
    setError(null);
  }
  // A search still running for the item left is aborted, as at unmount: its answer never lands on the next item.
  useLayoutEffect(() => {
    searchVersion.current++;
    return () => {
      sent.current?.abort();
      sent.current = null;
    };
  }, [itemId]);
  const path = `/api/affaires/${encodeURIComponent(projectId)}/takeoff/count-marks/symbol-search`;
  const hasReadings = readings.some(({ answer }) => answer !== null);
  const outside = marks?.status === "outside";
  const loadedSearch = marks?.loaded?.view.symbolSearch;
  const refreshPage = marks?.readAgain;
  const result = hasReadings ? last : null;
  const answerId = marks?.answer?.answerId;
  const page = marks?.page;
  const current = answerId && page ? { answerId, page } : null;
  const confirmed = last?.stale !== null && (outside ? Boolean(current && sameSymbolPage(confirmedOutside, current))
    : loadedSearch !== undefined && loadedSearch === last && !marks?.reloading && !marks?.readFailed);
  const selection = draft ?? (result ? { example: result.report.example, exclusions: result.report.exclusions } : EMPTY);
  const selecting = mode && sameSymbolPage(source, mode) && marks?.mode.kind === "idle" ? mode.kind : null;
  const idle = !busy && !selecting && !marks?.saving && !marks?.draft?.entries.length;
  const canRun = idle && selection.example !== null
    && readings.some(({ answer, sent }) => !sent && answer?.answerId === selection.example?.answerId);

  useEffect(() => {
    if (loadedSearch !== undefined && hasReadings) setLast(loadedSearch);
  }, [hasReadings, loadedSearch]);
  useEffect(() => {
    if (!hasReadings || !outside || !answerId || !page) return;
    let controller: AbortController | null = null;
    const query = new URLSearchParams({ poste: itemId });
    let readAt = Number.NEGATIVE_INFINITY;
    const refresh = () => {
      readAt = Date.now();
      setConfirmedOutside(null);
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const version = searchVersion.current;
      void callTakeoffApi(`${path}?${query}`, { signal, cache: "no-store" }, symbolSearchResponseSchema.nullable(),
        "Impossible de relire la recherche de symboles.", TAKEOFF_READ_REQUEST_TIMEOUT_MS).then((value) => {
          if (!signal.aborted && version === searchVersion.current) {
            setLast(value);
            setConfirmedOutside({ answerId, page });
          }
        }, (caught: unknown) => { if (!signal.aborted && isRightRefusal(caught)) onRefused?.(caught); });
    };
    refresh();
    const stop = readOnReturn(refresh, () => readAt);
    return () => { stop(); controller?.abort(); };
  }, [path, itemId, hasReadings, outside, answerId, page, onRefused]);
  useEffect(() => {
    if (!hasReadings || outside || !refreshPage) return;
    return readOnReturn(() => {
      pageFocusReadAt.current = Date.now();
      refreshPage();
    }, () => pageFocusReadAt.current);
  }, [hasReadings, outside, refreshPage]);

  function start(kind: AreaKind) {
    if (!source || busy) return;
    if (kind === selecting) {
      setMode(null);
      return;
    }
    marks?.cancelMode();
    // The marks' panel says what the tool waits for, as it shows what the search found: it opens with the tool.
    marks?.panel.set(true);
    setOpenedExample(null);
    setError(null);
    setMode({ ...source, kind });
  }

  function addArea(box: Box) {
    if (!source || !selecting) return;
    const area = symbolAreaSchema.safeParse({ ...source, box });
    if (!area.success || (selecting === "example" && (box.x1 - box.x0 > 0.35 || box.y1 - box.y0 > 0.35))) {
      setError(selecting === "example" ? "Encadrez de près un seul symbole." : "Encadrez la zone de légende à exclure.");
      setMode(null);
      return;
    }
    setDraft(selecting === "example"
      ? { example: area.data, exclusions: selection.exclusions }
      : { ...selection, exclusions: [...selection.exclusions, area.data] });
    if (selecting === "exclusion") marks?.panel.set(true);
    setMode(null);
  }

  async function search(example: SymbolExample, externalSignal?: AbortSignal): Promise<SymbolSearchResponse | { erreur: string }> {
    if (!idle || !source || sent.current || externalSignal?.aborted || !readings.some(({ answer, sent }) => !sent && answer?.answerId === example.answerId)) {
      return { erreur: "Terminez la sélection ou les corrections en cours avant de relancer la recherche." };
    }
    const request = symbolSearchRequestSchema.safeParse({ example, exclusions: selection.exclusions,
      itemId, intentKey: crypto.randomUUID() });
    if (!request.success) return { erreur: "Encadrez de près un seul symbole lisible." };
    const controller = new AbortController();
    const signal = externalSignal ? AbortSignal.any([controller.signal, externalSignal]) : controller.signal;
    sent.current = controller;
    review?.setQueue(null);
    setBusy(true);
    setError(null);
    searchVersion.current++;
    try {
      const result = await callTakeoffApi(path, { method: "POST", body: JSON.stringify(request.data), signal },
        symbolSearchResponseSchema, "La recherche a été interrompue. Réessayez.", TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
      if (signal.aborted) return { erreur: "La recherche a été interrompue." };
      setLast(result);
      setDraft(null);
      marks?.panel.set(true);
      marks?.readAgain();
      if (result.answerIds.length) onSaved(result.answerIds);
      return result;
    } catch (caught) {
      const message = userErrorMessage(caught, "La recherche a été interrompue.");
      if (!signal.aborted && (!isRightRefusal(caught) || !onRefused?.(caught))) setError(message);
      return { erreur: message };
    } finally {
      if (sent.current === controller) sent.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  /**
   * An agent's or the assistant's example, framed in the draft selection as a member's rectangle would be: the member
   * checks it and starts the search. Refused while another selection, search or correction holds the sheet.
   */
  function frame(example: SymbolExample): true | { erreur: string } {
    if (!source || !sameSymbolPage(source, example)) return { erreur: "La feuille ou le poste a changé. Relisez la feuille de comptage." };
    if (!idle) return { erreur: "Terminez la sélection, la recherche ou les corrections en cours avant de proposer un exemple." };
    if (!readings.some(({ answer, sent }) => !sent && answer?.answerId === example.answerId)) {
      return { erreur: "Cette lecture ne permet plus de rechercher le symbole." };
    }
    const area = symbolAreaSchema.safeParse({ answerId: example.answerId, page: example.page, box: example.box });
    if (!area.success || example.box.x1 - example.box.x0 > 0.35 || example.box.y1 - example.box.y0 > 0.35) {
      return { erreur: "Encadrez de près un seul symbole." };
    }
    marks?.cancelMode();
    setMode(null);
    setOpenedExample(null);
    setError(null);
    setDraft({ example: { ...area.data, ...(example.isEquipment && { isEquipment: true as const }) }, exclusions: selection.exclusions });
    marks?.panel.set(true);
    marks?.centreOn(example.page, { x: (example.box.x0 + example.box.x1) / 2, y: (example.box.y0 + example.box.y1) / 2 });
    return true;
  }

  const painted = marks?.planFrame?.painted && marks.planFrame.drawing?.answerId === source?.answerId
    && marks.planFrame.page === source?.page;
  // The tools follow the sheet, not its rendering: a zoom or a refit draws the same page again without withdrawing them.
  const toolAvailable = Boolean(source && marks?.canEdit && !marks.pointingBlocked);
  const hasOlderReading = result?.report.plans.some((plan) => plan.pages.some(({ status }) =>
    status === "vector" || status === "raster" || status === "limited")
    && readings.some(({ planKey, answer }) => planKey === plan.planKey && answer && answer.answerId !== plan.answerId));
  const previousSearch = Boolean(result?.stale || hasOlderReading);
  const historicalCounts = useMemo(() => result?.report.plans.filter((plan) => previousSearch
    || plan.pages.some(({ status }) => status === "outside" || status === "not_read" || status === "revision" || status === "revision_unresolved" || status === "duplicate"))
    .map(({ answerId }) => answerId) ?? [], [result, previousSearch]);
  useEffect(() => {
    onScopeRead?.(hasReadings && answerId && page ? { answerId, page, confirmed, historical: historicalCounts } : null);
  }, [answerId, page, hasReadings, confirmed, historicalCounts, onScopeRead]);
  useCountSymbolTools(toolAvailable, source && toolAvailable ? {
    ...source, projectId, itemId, planName, frame,
    review: marks?.status === "ready" && marks.summary && source.answerId === answerId && source.page === page &&
      !busy && !marks.reloading && !marks.readFailed && !marks.saving && !marks.draft?.entries.length && confirmed
      ? { summary: marks.summary, search: result, historical: historicalCounts.includes(source.answerId) } : null,
    example: selection.example && sameSymbolPage(source, selection.example) ? selection.example : null,
  } : null, Boolean(painted));

  const verifiedTotal = previousSearch || !confirmed ? null : result?.verifiedTotal ?? null;

  return (
    <Context.Provider value={{ source, planName, current, selection, selecting, start, cancel: () => setMode(null), addArea,
      clearExclusions: () => setDraft({ ...selection, exclusions: selection.exclusions.filter((area) => !sameSymbolPage(current, area)) }),
      setExampleIsEquipment: (isEquipment) => {
        if (selection.example) setDraft({ ...selection, example: { ...selection.example, isEquipment: isEquipment ? true : undefined } });
      },
      busy, canRun: Boolean(canRun), search: () => { if (selection.example) void search(selection.example); }, result, error, dismissError: () => setError(null), verifiedTotal, previousSearch,
      historicalCounts, checkingScope: hasReadings && !confirmed, openPage: onPage, openedExample,
      hasPage: (answerId, page) => readings.some(({ answer }) => answer?.answerId === answerId
        && (answer.searchedPages.includes(page) || answer.unreadablePages.includes(page))),
      openExample: (example, plan) => {
        setOpenedExample({ ...example, box: { ...example.box } });
        if (plan) onPage(plan, example.page);
        else if (!sameSymbolPage(current, example)) marks?.centreOn(example.page, {
          x: (example.box.x0 + example.box.x1) / 2, y: (example.box.y0 + example.box.y1) / 2,
        });
      } }}>
      {children}
    </Context.Provider>
  );
}

export function CountSymbolSearchTools() {
  const [expanded, setExpanded] = useState(true);
  const controlsId = useId();
  const state = useCountSymbolSearch();
  const marks = useCountMarks();
  if (!state?.source) return null;
  const Chevron = expanded ? ChevronDown : ChevronUp;
  const example = state.selection.example;
  const summary = marks?.summary;
  const toReview = state.result && summary ? summary.proposed + summary.toAttribute + summary.pending : null;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-center gap-1">
      <div id={controlsId} hidden={!expanded} className={expanded ? "flex min-w-0 flex-wrap items-center justify-center gap-1" : undefined}>
        <CountSymbolSearchCommands state={state} source={state.source} />
      </div>
      {/* Folded, the bar keeps what it searched for and what is left to look at. */}
      {!expanded && example ? <SymbolExampleThumbnail example={example} /> : null}
      {toReview !== null && toReview > 0 ? (
        <span role="status" className="inline-flex h-6 items-center gap-1 rounded-full bg-warning/15 px-2 text-xs text-foreground"
          data-testid="symbol-search-to-review">
          <CountMarkSign state="proposed" className="size-4" />{toReview} à relire
        </span>
      ) : null}
      <Button size="xs" variant="ghost" className="size-7 p-0 pointer-coarse:size-11" aria-label="Recherche de symboles"
        title={expanded ? "Replier la recherche de symboles" : "Déplier la recherche de symboles"}
        aria-expanded={expanded} aria-controls={controlsId} onClick={() => setExpanded((open) => !open)}>
        <Chevron aria-hidden="true" className="size-4" />
      </Button>
    </div>
  );
}

/** The example framed, as a small excerpt of the sheet drawn (its sign when the sheet is not the one drawn). */
function SymbolExampleThumbnail({ example }: { example: SymbolExample }) {
  const marks = useCountMarks();
  const preview = useRef<HTMLCanvasElement>(null);
  const frame = marks?.planFrame;
  const drawing = frame?.drawing;
  const sheet = drawing && drawing.answerId === example.answerId && frame?.page === example.page && !marks?.pointingBlocked
    ? drawing.canvas : null;
  const painted = frame?.painted;
  const { x0, y0, x1, y1 } = example.box;
  useLayoutEffect(() => {
    if (sheet?.current && preview.current && painted) paintExcerpt(sheet.current, preview.current, [x0, y0, x1, y1]);
  }, [painted, sheet, x0, x1, y0, y1]);
  return (
    <span className="inline-flex h-7 w-10 shrink-0 items-center justify-center overflow-hidden rounded-tag border border-border bg-paper"
      aria-hidden="true" data-testid="symbol-search-example">
      {sheet ? <canvas ref={preview} width={PREVIEW_WIDTH} height={PREVIEW_HEIGHT} className="block h-full w-full" />
        : <ScanSearch className="size-4 text-muted-foreground" />}
    </span>
  );
}

/**
 * One row: the example (its excerpt, which changes it), what it shows (a symbol to count or a legend entry), the legend
 * zones to leave out, and the search. Before any example, one button frames it. The long words are in the names and the
 * titles, not on the bar.
 */
function CountSymbolSearchCommands({ state, source }: { state: SearchContext; source: Place }) {
  const marks = useCountMarks();
  const legendHint = useId();
  const excludedHint = useId();
  const painted = marks?.planFrame?.painted && marks.planFrame.geometry && marks.planFrame.page === source.page;
  const example = state.selection.example;
  const excluding = state.selecting === "exclusion";
  const selecting = state.selecting === "example";
  const exclusions = state.selection.exclusions.length;
  const onPage = state.selection.exclusions.some((area) => sameSymbolPage(state.current, area));
  const frameButton = (
    <Button size="xs" variant={selecting || !example ? "primary" : "outline"} aria-pressed={selecting} disabled={!painted || state.busy}
      aria-label={selecting ? "Annuler le rectangle" : example ? "Changer d’exemple" : "Encadrer le symbole"}
      title={selecting ? "Annuler le rectangle" : example ? "Changer d’exemple" : "Encadrer le symbole sur le plan"}
      className={example && !selecting ? "h-8 w-11 p-0" : undefined}
      onClick={() => state.start("example")}>
      {example && !selecting ? <SymbolExampleThumbnail example={example} />
        : <><ScanSearch aria-hidden="true" className="mr-1 size-4" />{selecting ? "Annuler" : "Encadrer le symbole"}</>}
    </Button>
  );
  if (!example) {
    return (
      <>
        {frameButton}
        {!selecting ? <span className="text-xs text-muted-foreground" data-workspace-hint="">sur le plan, puis Rechercher</span> : null}
        <SearchStatus state={state} />
      </>
    );
  }
  return (
    <>
      {frameButton}
      <SegmentedControl aria-label="Ce que montre l’exemple" aria-describedby={legendHint} value={example.isEquipment ? "symbol" : "legend"}
        loop={false} disabled={state.busy || Boolean(state.selecting)}
        className="relative isolate inline-grid auto-cols-fr grid-flow-col rounded-control border border-border p-0"
        onValueChange={(value) => { if (value) state.setExampleIsEquipment(value === "symbol"); }}>
        <SegmentedControlIndicator className="absolute -z-10 top-(--segmented-control-indicator-top) left-(--segmented-control-indicator-left)
          w-(--segmented-control-indicator-width) h-(--segmented-control-indicator-height) rounded-tag bg-primary/15 [&:not([data-visible])]:hidden" />
        <SegmentedControlItem value="symbol" title="L’exemple est un équipement à compter"
          className="inline-flex h-7 items-center gap-1 rounded-tag px-2 text-xs text-foreground-secondary pointer-coarse:h-10
            data-checked:font-medium data-checked:text-foreground data-disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          <Target aria-hidden="true" className="size-4" />Symbole
        </SegmentedControlItem>
        <SegmentedControlItem value="legend" title="L’exemple est une case de légende : encadrez la légende à exclure"
          className="inline-flex h-7 items-center gap-1 rounded-tag px-2 text-xs text-foreground-secondary pointer-coarse:h-10
            data-checked:font-medium data-checked:text-foreground data-disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          <List aria-hidden="true" className="size-4" />Légende
        </SegmentedControlItem>
      </SegmentedControl>
      <span id={legendHint} className="sr-only">Symbole : l’exemple est un équipement à compter. Légende : l’exemple est une case de légende, encadrez ensuite la zone à exclure.</span>
      <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
      <Button size="xs" variant={excluding ? "primary" : "ghost"} aria-pressed={excluding}
        aria-label={excluding ? "Annuler l’exclusion" : "Exclure une zone de légende"}
        title={excluding ? "Annuler l’exclusion" : "Exclure une zone de légende"}
        aria-describedby={!excluding && exclusions > 0 ? excludedHint : undefined}
        disabled={!painted || state.busy || exclusions >= 24} onClick={() => state.start("exclusion")}>
        <SquareX aria-hidden="true" className="mr-1 size-4" />{excluding ? "Annuler" : "Exclure"}
        {!excluding && exclusions > 0 ? <span aria-hidden="true" className="ml-1 rounded-full bg-surface-subtle px-2 text-micro tabular-nums">{exclusions}</span> : null}
      </Button>
      {exclusions > 0 ? <span id={excludedHint} className="sr-only">{exclusions === 1 ? "1 zone exclue" : `${exclusions} zones exclues`}</span> : null}
      {onPage ? (
        <Button size="xs" variant="ghost" className="size-7 p-0 pointer-coarse:size-11" disabled={state.busy}
          aria-label="Effacer les zones de cette page" title="Effacer les zones exclues de cette page" onClick={state.clearExclusions}>
          <X aria-hidden="true" className="size-4" />
        </Button>
      ) : null}
      <Button size="xs" variant={state.result ? "outline" : "primary"} disabled={!state.canRun} onClick={state.search}
        aria-label={state.result ? "Relancer la recherche" : "Rechercher les occurrences"}>
        {state.result ? <RotateCw aria-hidden="true" className="mr-1 size-4" /> : <Search aria-hidden="true" className="mr-1 size-4" />}
        {state.result ? "Relancer" : "Rechercher"}
      </Button>
      <SearchStatus state={state} />
    </>
  );
}

function SearchStatus({ state }: { state: SearchContext }) {
  return (
    <>
      {state.busy ? <p className="text-xs text-muted-foreground" role="status">Recherche sur les feuilles retenues…</p> : null}
      {state.error ? <p className="basis-full text-xs text-danger" role="alert">{state.error}</p> : null}
    </>
  );
}

/**
 * What the rectangle waits for, said in the marks' panel the tool opens: not on the tool's card above the toolbar, whose
 * growing would refit the plan under the gesture the tool asks for.
 */
export function CountSymbolSearchInstruction() {
  const state = useCountSymbolSearch();
  if (!state?.selecting) return null;
  return (
    <p className="shrink-0 border-b border-border px-4 py-2 text-xs text-foreground" role="status">
      {state.selecting === "example" ? "Tracez un rectangle serré autour du symbole sur la feuille." : "Encadrez la légende à écarter sur cette page."}
    </p>
  );
}

const COVERAGE: Record<SymbolSearchPageStatus, string> = {
  vector: "dessin vectoriel", raster: "image du plan", limited: "recherche partielle",
  unreadable: "non traitée · page ou symbole illisible", not_read: "non traitée · page sans lecture pour ce poste",
  limit: "non traitée · limite de recherche",
  revision: "écartée · révision non retenue", revision_unresolved: "non traitée · révision indisponible ou à confirmer",
  sent: "non traitée · plan envoyé",
  duplicate: "écartée · copie identique", outside: "écartée · hors périmètre",
};

type SearchPage = Plan["pages"][number];
export const searchedSymbolPage = ({ status }: SearchPage) => status === "vector" || status === "raster" || status === "limited";
const needsInspection = (page: SearchPage) => page.status === "limited" || page.status === "limit" || page.status === "unreadable"
  || (searchedSymbolPage(page) && page.matches === 0);

const symbolPageFor = (search: SearchContext) => search.result?.report.plans.find(({ answerId }) => answerId === search.current?.answerId)
  ?.pages.find(({ page }) => page === search.current?.page);
const canInspect = (search: SearchContext) => !search.previousSearch && !search.checkingScope && search.result?.stale === false;

export function CountSymbolVerifyPage() {
  const search = useCountSymbolSearch();
  const marks = useCountMarks();
  if (!search || !marks?.canEdit || !canInspect(search)) return null;
  const sheet = symbolPageFor(search);
  if (!sheet || !(searchedSymbolPage(sheet) || sheet.status === "limit" || sheet.status === "unreadable")) return null;
  const pageState = marks.summary?.pages.find(({ page }) => page === marks.page)?.state;
  const pageChanges = marks.draft?.entries.filter(({ page }) => page === marks.page) ?? [];
  const verifyStaged = pageChanges.some(({ gesture }) => gesture.op === "verify");
  if (!pageChanges.length && (pageState === "verified" || pageState === "no_mark_retained")) return null;
  return (
    <Button size="xs" variant="outline" disabled={verifyStaged || marks.saving || !marks.planFrame?.painted || !!marks.pointingBlocked}
      onClick={marks.verifyPage}>Vérifier cette page</Button>
  );
}

export function CountSymbolSearchSummary() {
  const state = useCountSymbolSearch();
  const marks = useCountMarks();
  if (!state?.result) return null;
  const { report, added } = state.result;
  const sheet = symbolPageFor(state);
  const priorityPlans = report.plans.map((plan) => ({ plan, pages: plan.pages.filter(needsInspection) })).filter(({ pages }) => pages.length);
  const addMissing = marks?.canEdit && canInspect(state) && sheet && needsInspection(sheet) && !state.selecting
    && !marks.pointingBlocked && marks.planFrame?.painted && marks.planFrame.drawing?.answerId === state.current?.answerId;
  const pageButton = (plan: Plan, page: SearchPage) => {
    // What the search doubted on the page: the questions among its detections, the others only announced or set aside.
    const doubts = searchedSymbolPage(page)
      ? symbolDoubtSummary({ doubtful: page.doubtful ?? 0, unpresented: page.unpresented, setAside: page.setAside }) : "";
    return (
      <Button size="xs" variant="ghost" key={page.page} onClick={() => state.openPage(plan, page.page)}
        aria-current={sameSymbolPage(state.current, { answerId: plan.answerId, page: page.page }) ? "page" : undefined}>
        Page {page.page}{searchedSymbolPage(page) ? ` · ${page.matches} ${page.matches === 1 ? "détection" : "détections"}` : ""}
        {doubts ? ` · dont ${doubts}` : ""}
        {` · ${COVERAGE[page.status]}`}
      </Button>
    );
  };
  return (
    <section className="space-y-1 border-b border-border px-4 py-2 text-xs" aria-label="Recherche par exemple" data-testid="symbol-search-report">
      {state.previousSearch ? <p role="status" className="font-medium text-warning" data-testid="symbol-search-stale">
        Recherche précédente · la sélection des feuilles ou des révisions a changé.
      </p> : state.result.stale === null ? <p role="status" className="text-muted-foreground">
        Le périmètre de cette recherche reste à confirmer.
      </p> : null}
      <p role="status" className="font-medium">
        {added === 1 ? "1 nouveau repère proposé" : `${added} nouveaux repères proposés`}
        {" · "}{(report.elapsedMs / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} s
      </p>
      {priorityPlans.length ? (
        <section className="rounded-tag border border-border bg-surface-subtle px-2 py-1" aria-label="Feuilles à contrôler en priorité">
          <h3 className="font-medium">Feuilles à contrôler en priorité</h3>
          {priorityPlans.map(({ plan, pages }) => (
            <div key={plan.answerId} data-plan={plan.fileId} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span>{plan.planName}{plan.revision ? ` · indice ${plan.revision}` : ""}</span>
              {pages.map((page) => pageButton(plan, page))}
            </div>
          ))}
          {addMissing ? <Button size="xs" variant="outline" disabled={marks.saving}
            onClick={marks.startAdd}>Ajouter un repère manquant</Button> : null}
        </section>
      ) : null}
      <CountSymbolVerifyPage />
      {state.verifiedTotal !== null ? (
        <p data-testid="symbol-search-verified-total">Total vérifié du périmètre · {state.verifiedTotal}</p>
      ) : null}
      {report.plans.filter((plan) => plan.omitted || plan.pages.some((page) => !needsInspection(page))).map((plan) => (
        <div key={plan.answerId} data-plan={plan.fileId} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="font-medium">{plan.planName}{plan.revision ? ` · indice ${plan.revision}` : ""}</span>
          {plan.pages.filter((page) => searchedSymbolPage(page) && !needsInspection(page)).map((page) => pageButton(plan, page))}
          {Object.entries(COVERAGE).filter(([status]) => !["vector", "raster", "limited"].includes(status)).map(([status, label]) => {
            const pages = plan.pages.filter((page) => page.status === status && !needsInspection(page)).map(({ page }) => page);
            return pages.length ? <span className="text-muted-foreground" key={status}>
              {pages.length === 1 ? "Page" : "Pages"} {pages.join(", ")} · {label}
            </span> : null;
          })}
          {plan.omitted ? <span className="text-muted-foreground">{plan.omitted} pages au-delà de la limite</span> : null}
        </div>
      ))}
      {report.unreadPlans?.map((plan) => (
        <p key={plan.fileId} className="text-muted-foreground">
          <span className="font-medium text-foreground">{plan.planName}{plan.revision ? ` · indice ${plan.revision}` : ""}</span>
          {plan.pages?.length ? ` · ${plan.pages.length === 1 ? "Page" : "Pages"} ${plan.pages.join(", ")}` : " · Pages non recensées"}
          {` · ${COVERAGE.not_read}`}{plan.omitted ? ` · ${plan.omitted} pages au-delà de la limite` : ""}
        </p>
      ))}
      {report.omittedPlans ? <p className="text-muted-foreground">{report.omittedPlans} autres plans sans recherche.</p> : null}
    </section>
  );
}

export function CountSymbolSearchLayer({ frame }: { frame: ItemDetailPageFrame }) {
  const state = useCountSymbolSearch();
  const { centre } = frame;
  // A page once drawn stays on screen while it is drawn again at another scale (a panel, a sheet or a card refits the
  // plan; a zoom): its pixels are stretched to the new size meanwhile. The rectangle stays on it, so a drag begun then
  // is not lost; another page, cleared until it is drawn, takes none, nor the same page of another plan (its drawing's
  // reading tells them apart), whose rectangle would be read against the plan the search is on.
  const shownPage = `${frame.drawing?.answerId ?? ""}:${frame.page}`;
  const [drawnPage, setDrawnPage] = useState<string | null>(null);
  const settledPage = frame.painted ? shownPage : drawnPage === shownPage ? drawnPage : null;
  if (settledPage !== drawnPage) setDrawnPage(settledPage);
  const drawn = settledPage === shownPage && (!frame.drawing || frame.drawing.answerId === state?.current?.answerId);
  const box = state?.openedExample && drawn && state.current?.page === frame.page && sameSymbolPage(state.current, state.openedExample)
    ? state.openedExample.box : null;
  const focused = useRef<Box | null>(null);
  useEffect(() => {
    if (box === focused.current) return;
    if (box) {
      centre({ x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 });
      focused.current = box;
    }
  }, [box, centre]);
  if (!state?.current || state.current.page !== frame.page || !drawn) return null;
  const example = state.selection.example;
  const exclusions = state.selection.exclusions.filter((area) => sameSymbolPage(state.current, area));
  return (
    <>
      {box || (example && sameSymbolPage(state.current, example)) || exclusions.length ? (
        <div className="pointer-events-none absolute left-0 top-0" style={{ width: frame.size.width * frame.scale, height: frame.size.height * frame.scale }}>
          {box ? <PlanOutline box={box} /> : example && sameSymbolPage(state.current, example) ? <PlanOutline box={example.box} /> : null}
          {exclusions.map(({ box }, index) => <PlanOutline key={index} box={box} exclusion />)}
        </div>
      ) : null}
      {state.selecting ? <PlanRectangle key={`${state.current.answerId}:${frame.page}:${state.selecting}`} testId="symbol-search-rectangle"
        frame={frame} label={state.selecting === "example" ? "Rectangle de l’exemple" : "Rectangle de la légende"}
        exclusion={state.selecting === "exclusion"} onAdd={state.addArea} onCancel={state.cancel} /> : null}
    </>
  );
}
