"use client";

import {
  useDeferredValue, useEffect, useEffectEvent, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject,
} from "react";
import { Search } from "lucide-react";

import { PlanSearchPanel, readShare } from "@/components/takeoff/review/plan-search/PlanSearchPanel";
import { planSearchStore, type PlanSearchSource } from "@/components/takeoff/review/plan-search/plan-search-index";
import { usePlanSearchShortcut } from "@/components/takeoff/review/plan-search/plan-search-shortcut";
import { PLAN_SEARCH_HELP } from "@/components/takeoff/review/plan-search/plan-search-help";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { WORKSPACE_PANE_ATTRIBUTE } from "@/components/workspace";
import { COUNT_FORMAT } from "@/lib/format/fr";
import {
  compactSearchText, PLAN_SEARCH_MIN_LENGTH, preparePlanSearch, type PlanSearchHit, type PlanSearchSheet, type PlanSearchSheetIndex,
} from "@/lib/takeoff/plan-search";
import { cn } from "@/lib/utils";

import { itemDetailPlanPdfSource, type ItemDetailPageFrame, type ItemDetailPlan } from "./ItemDetailPlanPane";
import { TradeLabelSearch, useTradeLabels, type TradeTarget } from "./TradeLabelSearch";
import styles from "./item-detail.module.css";

/** The page of the plan shown that a sheet of this search is: its id ends with « #page ». */
const pageOf = (sheetId: string) => Number(sheetId.slice(sheetId.lastIndexOf("#") + 1));

/**
 * The text of the plan the detail shows, one store per copy and page count (plan-search-index.ts): the search and
 * « Surbrillance du poste » (useItemDetailPlanPageText) share it, so that a page is read from the PDF once, and hold it,
 * so that the PDF is opened once while its plan is shown.
 */
const detailPlanStore = (sourceKey: string | null, pageCount: number) => planSearchStore(`detail:${sourceKey ?? ""}:${pageCount}`, pageCount);
const detailPlanSource = (sourceKey: string, href: string, page: number, borrowText?: PlanSearchSource["borrowText"]): PlanSearchSource => ({
  borrowText,
  sheetId: `${sourceKey}#${page}`, pdfKey: sourceKey, page, url: () => Promise.resolve(href),
});

/** The plan the detail shows, as its text is read: its copy (itemDetailPlanPdfSource) and its page count. */
type ViewerText = Pick<PlanSearchSource, "borrowText">;
export type ItemDetailPlanText = ViewerText & { key: string; href: string; pageCount: number };
export function itemDetailPlanText(plan: ViewerText & Pick<ItemDetailPlan, "view" | "pageCount">): ItemDetailPlanText | null {
  const source = itemDetailPlanPdfSource(plan.view);
  return source && plan.pageCount ? { ...source, pageCount: plan.pageCount, borrowText: plan.borrowText } : null;
}

/**
 * The text index of one page of the plan shown, read in the browser only once `wanted`, then kept with the search's (a
 * page the search already read is not read again, and the search opened later does not read it again). Null while it
 * is read, when it cannot be, or when the plan has no copy to read.
 */
export function useItemDetailPlanPageText(text: ItemDetailPlanText | null, page: number, wanted: boolean): PlanSearchSheetIndex | null {
  const sourceKey = text?.key ?? null, href = text?.href ?? null, pageCount = text?.pageCount ?? 0;
  const store = useMemo(() => detailPlanStore(sourceKey, pageCount), [pageCount, sourceKey]);
  const index = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  // The plan's PDF stays open while it is shown: a page turned is read from it, not opened again.
  useEffect(() => store.hold(), [store]);
  useEffect(() => {
    if (!wanted || !sourceKey || !href || page < 1 || page > pageCount) return;
    store.start([detailPlanSource(sourceKey, href, page, text?.borrowText)]);
  }, [href, page, pageCount, sourceKey, store, wanted, text?.borrowText]);
  return sourceKey ? index.indexes.get(`${sourceKey}#${page}`) ?? null : null;
}

/**
 * « Rechercher dans le plan » in the review of a plan (the poste detail): the workshop's search
 * (usePlanSearch, plan-search.ts) over every page of the plan the detail shows, read in the browser from the copy it shows
 * (the analysis's attested copy, or the dossier's plan) when its card first opens, then kept for the page's life. An
 * analysis reads one plan, as the workshop's search does; another plan of the affaire is searched once the detail shows
 * it (« Changer de plan »).
 *
 * Its field stands over the plan, at the top beside the plan's tabs (the Workspace's `topTools`, kept in « Plan seul »);
 * what it finds opens in a card under it (the workshop's panel without its own field), which Échap or a press outside
 * closes, the field keeping the query. A hit turns to its page, is brought into view and outlined (the plan's `bringOn`),
 * and stays marked while the field holds the query, so that the member then points, follows or traces it with the
 * plan's tools. Ctrl+F / ⌘+F in the plan or the search focuses the field and opens its card, instead of the browser's
 * search, which does not read the plan; elsewhere on the page the browser's search stays (plan-search-shortcut.ts).
 */
export function useItemDetailPlanSearch({ plan, enabled, target }: {
  target?: TradeTarget;
  plan: ViewerText & Pick<ItemDetailPlan, "view" | "page" | "pageCount" | "onPage" | "bringOn">;
  /** Offered where the detail shows a plan it can read (a poste shown, its copy available). */
  enabled: boolean;
}) {
  const source = enabled ? itemDetailPlanPdfSource(plan.view) : null;
  const sourceKey = source?.key ?? null;
  const href = source?.href ?? null;
  const pageCount = sourceKey ? plan.pageCount ?? 0 : 0;
  const name = plan.view?.plan.name.replace(/\.pdf$/i, "") ?? "Plan";
  const sheets = useMemo<PlanSearchSheet[]>(() => (sourceKey ? Array.from({ length: pageCount }, (_, index) => ({
    id: `${sourceKey}#${index + 1}`, name: pageCount > 1 ? `${name} · page ${index + 1}` : name, level: null,
  })) : []), [name, pageCount, sourceKey]);

  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // The card under the field, and whether it was ever opened: the plan's text is read from then on.
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(false);
  const show = () => {
    setOpen(true);
    // A trade lookup uses only the open page. Index the whole document for free text.
    if (!target) setAsked(true);
  };

  const store = useMemo(() => detailPlanStore(sourceKey, pageCount), [pageCount, sourceKey]);
  const index = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  useEffect(() => store.hold(), [store]);
  useEffect(() => {
    if (!asked || !sourceKey || !href || pageCount === 0) return;
    store.start(Array.from({ length: pageCount }, (_, at) => detailPlanSource(sourceKey, href, at + 1, plan.borrowText)));
  }, [asked, href, pageCount, sourceKey, store, plan.borrowText]);

  const sheetId = `${sourceKey}#${plan.page}`;
  const pageText = index.indexes.get(sheetId);
  const trade = useTradeLabels(target, sourceKey, plan.page, open, pageText);
  const byPoste = !query && trade.label && sheets.length > 0;
  const search = useMemo(() => preparePlanSearch(deferredQuery), [deferredQuery]);
  const groups = useMemo(() => search(sheets, index.indexes, trade.scans), [search, index.indexes, sheets, trade.scans]);
  const freeHits = useMemo(() => groups.flatMap((group) => group.hits), [groups]);
  const [originId, setOriginId] = useState<string | null>(null);
  const from = !byPoste && query === deferredQuery ? freeHits.find(hit => hit.id === (originId ?? currentId)) : undefined;
  const definitions = useMemo(() => from && compactSearchText(from.text) === compactSearchText(deferredQuery)
    ? trade.detector?.conflictingDefinitions(groups, from, index.indexes, trade.scans) ?? [] : [],
    [deferredQuery, from, groups, index.indexes, trade.detector, trade.scans]);
  const inDefinitions = originId !== null && definitions.length > 0;
  const hits = byPoste ? trade.result?.hits ?? []
    : inDefinitions ? definitions.flatMap(group => group.hits) : freeHits;
  const current = hits.find((hit) => hit.id === currentId) ?? null;

  const go = (hit: PlanSearchHit) => {
    const page = pageOf(hit.sheetId);
    setCurrentId(hit.id);
    if (page !== plan.page) plan.onPage?.(page);
    plan.bringOn(page, hit.planBox, { outline: true });
  };
  const step = (by: 1 | -1) => {
    if (!hits.length) return;
    const at = hits.findIndex((hit) => hit.id === currentId);
    go(hits[at < 0 ? (by === 1 ? 0 : hits.length - 1) : (at + by + hits.length) % hits.length]);
  };

  // Ctrl+F / ⌘+F, while the detail shows a plan it can read, pressed in the plan or the search: the field, selected.
  const offered = Boolean(sourceKey);
  usePlanSearchShortcut(offered, () => {
    show();
    input.current?.focus();
    input.current?.select();
  });

  const searched = compactSearchText(deferredQuery).length >= PLAN_SEARCH_MIN_LENGTH;
  const count = byPoste ? undefined : searched && index.indexes.size > 0 ? hits.length : undefined;
  // A typed query never starts OCR. Only offer the action for the open page.
  const { scan } = trade;
  const scanShare = scan && readShare(scan.share);
  const scanAction = searched && trade.available && pageText && !pageText.pieces.length && scan && scan.share < 1 ? (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-xs text-muted-foreground" role="status">
        {scan.phase === "failed" ? scanShare ? `Lecture interrompue à ${scanShare}` : "Lecture impossible" : scan.phase === "reading" ? scanShare ? `Lecture du scan ${scanShare}` : "Lecture du scan…"
          : scanShare ? `Scan lu à ${scanShare}` : "Page sans texte"} · p. {plan.page}
      </span>
      <Button size="xs" variant="outline" onClick={() => {
        input.current?.focus();
        if (scan.phase === "reading") trade.stop();
        else void trade.read();
      }}>{scan.phase === "reading" ? "Arrêter" : scanShare ? "Reprendre" : scan.phase === "failed" ? "Réessayer" : "Lire le scan"}</Button>
    </div>
  ) : null;
  const field = !offered ? null : (
    <ItemDetailPlanSearchField inputRef={input} query={query} count={count} open={open} onOpen={show}
      reading={!scan?.phase ? null : scan.phase === "reading" ? scanShare ? `Lecture ${scanShare}` : "Lecture…" : scan.phase === "failed" ? "Lecture interrompue" : scan.share ? "Scan lu" : null} onClose={() => setOpen(false)} step={step}
      onQuery={(value) => {
        trade.clear();
        if (value) setAsked(true);
        setOriginId(null);
        setQuery(value);
        setCurrentId(null);
        if (value) show();
      }}>
      {sheets.length === 0
        ? <p className="p-4 text-sm text-muted-foreground" role="status">Ouverture du plan…</p>
        : byPoste && trade.label ? <TradeLabelSearch {...trade} label={trade.label} page={plan.page} current={current} go={go} step={step}
          search={(imageOnly) => { if (!trade.result || trade.result.imageOnly !== Boolean(imageOnly)) setCurrentId(null); input.current?.focus(); trade.search(imageOnly); }}
          stop={() => { trade.stop(); input.current?.focus(); }}
          reset={() => { trade.clear(); setCurrentId(null); input.current?.focus(); }} />
        : target && !query ? <p className="p-4 text-xs text-muted-foreground">Saisissez un repère, un réseau ou un diamètre.</p>
        : <PlanSearchPanel key={inDefinitions ? "sources" : "matches"} field={false} inputRef={input}
          query={query} setQuery={setQuery} groups={inDefinitions ? definitions : groups} hits={hits} current={current}
          imageSearch={{ current: sheetId, read: trade.scanShares, action: inDefinitions ? null : scanAction }}
          index={index} sheets={sheets} go={go} step={step}
          openDefinitions={!inDefinitions && definitions.length ? () => {
            setOriginId(currentId);
            setCurrentId(null);
            input.current?.focus();
          } : undefined}
          back={inDefinitions && from ? {
            name: "mon repère", hint: "Définitions différentes pour " + from.text,
            go: () => { setOriginId(null); go(from); input.current?.focus(); },
          } : null} />}
    </ItemDetailPlanSearchField>
  );

  /** The hit shown, marked over its page while the field holds the query: in the page's own frame, it zooms and pans with it. */
  const mark = (frame: ItemDetailPageFrame) => {
    if (!current || pageOf(current.sheetId) !== frame.page) return null;
    const width = frame.size.width * frame.scale, height = frame.size.height * frame.scale, box = current.planBox;
    return (
      <span aria-hidden="true" data-plan-search-hit className="pointer-events-none absolute rounded-tag border-2 border-warning bg-warning/15"
        style={{ left: box.x0 * width - 4, top: box.y0 * height - 4, width: (box.x1 - box.x0) * width + 8, height: (box.y1 - box.y0) * height + 8 }} />
    );
  };

  return { offered, field, mark };
}

/**
 * The search's field over the plan and the card of what it found under it. The field opens the card when it is pressed
 * or typed in (Ctrl+F opens it too, ItemDetailPlanSearch); Échap, from the field or the card, closes the card alone (the plan's tools keep their own Échap:
 * the card is marked open, the field takes its keys) and leaves the focus in the field; a press outside closes it too.
 */
function ItemDetailPlanSearchField({ inputRef, query, count, reading, open, onOpen, onClose, onQuery, step, children }: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  count: number | undefined;
  /** What the reading of the scan is doing, while the card that says it is closed. */
  reading: string | null;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onQuery: (value: string) => void;
  step: (by: 1 | -1) => void;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const card = useId();
  const help = useId();
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!open) return;
    const onPress = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", onPress, true);
    return () => document.removeEventListener("pointerdown", onPress, true);
  }, [open]);
  return (
    // The search's own scope for Ctrl+F (plan-search-shortcut.ts), and a pane of the workspace for F6.
    <div ref={root} role="search" aria-label="Rechercher dans le plan" className={styles.planSearch} data-plan-search=""
      {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
        inputRef.current?.focus();
      }}>
      <div className={cn(styles.floating, styles.planSearchField)}>
        <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <Input ref={inputRef} size="sm" type="search" autoComplete="off" spellCheck={false} aria-label="Rechercher dans le plan"
          placeholder="Rechercher dans le plan" value={query} aria-controls={open ? card : undefined} aria-describedby={help}
          className={styles.planSearchInput}
          onPointerDown={onOpen} onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            onOpen();
            step(event.shiftKey ? -1 : 1);
          }} />
        {/* Its help beside it, read whether the card is open or not (the card's own says it again, shown). */}
        <span id={help} className="sr-only">{PLAN_SEARCH_HELP}</span>
        {reading && !open ? <span role="status" className={styles.planSearchCount}>{reading}</span>
          : count !== undefined ? <span className={styles.planSearchCount}>{COUNT_FORMAT.format(count)}<span className="sr-only">{count > 1 ? " résultats" : " résultat"}</span></span> : null}
      </div>
      <div id={card} role="region" aria-label="Résultats de la recherche dans le plan" className={styles.planSearchCard} hidden={!open}
        data-open={open ? "" : undefined}>
        {children}
      </div>
    </div>
  );
}
