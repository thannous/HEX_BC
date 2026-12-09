"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { PlanSearchPanel } from "@/components/takeoff/review/plan-search/PlanSearchPanel";
import { planSearchStore, type PlanSearchSource } from "@/components/takeoff/review/plan-search/plan-search-index";
import { usePlanSearchShortcut } from "@/components/takeoff/review/plan-search/plan-search-shortcut";
import {
  compactSearchText, PLAN_SEARCH_MIN_LENGTH, searchPlanSheets, type PlanSearchHit, type PlanSearchSheet, type PlanSearchSheetIndex,
} from "@/lib/takeoff/plan-search";

import { itemDetailPlanPdfSource, type ItemDetailPageFrame, type ItemDetailPlan } from "./ItemDetailPlanPane";

/** The page of the plan shown that a sheet of this search is: its id ends with « #page ». */
const pageOf = (sheetId: string) => Number(sheetId.slice(sheetId.lastIndexOf("#") + 1));

/**
 * The text of the plan the detail shows, one store per copy and page count (plan-search-index.ts): the search and
 * « Surbrillance du poste » (useItemDetailPlanPageText) share it, so that a page is read from the PDF once.
 */
const detailPlanStore = (sourceKey: string | null, pageCount: number) => planSearchStore(`detail:${sourceKey ?? ""}:${pageCount}`, pageCount);
const detailPlanSource = (sourceKey: string, href: string, page: number): PlanSearchSource => ({
  sheetId: `${sourceKey}#${page}`, pdfKey: sourceKey, page, url: () => Promise.resolve(href),
});

/** The plan the detail shows, as its text is read: its copy (itemDetailPlanPdfSource) and its page count. */
export type ItemDetailPlanText = { key: string; href: string; pageCount: number };
export function itemDetailPlanText(plan: Pick<ItemDetailPlan, "view" | "pageCount">): ItemDetailPlanText | null {
  const source = itemDetailPlanPdfSource(plan.view);
  return source && plan.pageCount ? { ...source, pageCount: plan.pageCount } : null;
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
  useEffect(() => {
    if (!wanted || !sourceKey || !href || page < 1 || page > pageCount) return;
    store.start([detailPlanSource(sourceKey, href, page)]);
  }, [href, page, pageCount, sourceKey, store, wanted]);
  return sourceKey ? index.indexes.get(`${sourceKey}#${page}`) ?? null : null;
}

/**
 * « Rechercher dans le plan » in the review of a plan (the poste detail): the workshop's search
 * (usePlanSearch, plan-search.ts) over every page of the plan the detail shows, read in the browser from the copy it shows
 * (the analysis's attested copy, or the dossier's plan) when the panel first opens, then kept for the page's life. An
 * analysis reads one plan, as the workshop's search does; another plan of the affaire is searched once the detail shows
 * it (« Changer de plan »).
 *
 * A hit turns to its page, is brought into view and outlined (the plan's `bringOn`), and stays marked while the panel is
 * open, so that the member then points, follows or traces it with the plan's tools. Ctrl+F / ⌘+F in the plan or the panel
 * opens the panel and focuses its field, instead of the browser's search, which does not read the plan; elsewhere on the
 * page the browser's search stays (plan-search-shortcut.ts). The screen holds the panel's
 * open state (`open`, `onOpen`): it is one of its windows.
 */
export function useItemDetailPlanSearch({ plan, enabled, open, onOpen }: {
  plan: Pick<ItemDetailPlan, "view" | "page" | "pageCount" | "onPage" | "bringOn">;
  /** Offered where the detail shows a plan it can read (a poste shown, its copy available). */
  enabled: boolean;
  open: boolean;
  onOpen: () => void;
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
  const [focusAsked, setFocusAsked] = useState(0);

  const store = useMemo(() => detailPlanStore(sourceKey, pageCount), [pageCount, sourceKey]);
  const index = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  useEffect(() => {
    if (!open || !sourceKey || !href || pageCount === 0) return;
    store.start(Array.from({ length: pageCount }, (_, at) => detailPlanSource(sourceKey, href, at + 1)));
  }, [href, open, pageCount, sourceKey, store]);

  const groups = useMemo(() => searchPlanSheets(sheets, index.indexes, deferredQuery), [deferredQuery, index.indexes, sheets]);
  const hits = useMemo(() => groups.flatMap((group) => group.hits), [groups]);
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

  // Ctrl+F / ⌘+F, while the detail shows a plan it can read, pressed in the plan or the panel.
  const offered = Boolean(sourceKey);
  usePlanSearchShortcut(offered, () => {
    onOpen();
    setFocusAsked((value) => value + 1);
  });
  // The field takes the focus when the panel opens (its rail button or the keys), and at each Ctrl+F.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusAsked, open]);

  const searched = compactSearchText(deferredQuery).length >= PLAN_SEARCH_MIN_LENGTH;
  const panel = !offered ? null : sheets.length === 0
    ? <p className="p-4 text-sm text-muted-foreground" role="status">Ouverture du plan…</p>
    : <PlanSearchPanel inputRef={input} query={query} setQuery={(value) => {
      setQuery(value);
      setCurrentId(null);
    }} groups={groups} hits={hits} current={current} index={index} sheets={sheets} go={go} step={step} back={null} />;

  /** The hit shown, marked over its page while the panel is open: in the page's own frame, it zooms and pans with it. */
  const mark = (frame: ItemDetailPageFrame) => {
    if (!open || !current || pageOf(current.sheetId) !== frame.page) return null;
    const width = frame.size.width * frame.scale, height = frame.size.height * frame.scale, box = current.planBox;
    return (
      <span aria-hidden="true" data-plan-search-hit className="pointer-events-none absolute rounded-tag border-2 border-warning bg-warning/15"
        style={{ left: box.x0 * width - 4, top: box.y0 * height - 4, width: (box.x1 - box.x0) * width + 8, height: (box.y1 - box.y0) * height + 8 }} />
    );
  };

  return { offered, panel, mark, count: searched && index.indexes.size > 0 ? hits.length : undefined };
}
