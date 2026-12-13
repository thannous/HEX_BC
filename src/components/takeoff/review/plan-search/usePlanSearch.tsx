"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";

import { useWorkspacePanels } from "@/components/workspace";
import type { PlanBox } from "@/lib/takeoff/plan-bring";
import { preparePlanSearch, type PlanSearchHit, type PlanSearchSheet } from "@/lib/takeoff/plan-search";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";

import type { WorkshopPanel } from "../AtelierVectorParts";
import { vectorPagePdfUrl } from "../vector-page-pdf";
import { planSearchStore, type PlanSearchSource } from "./plan-search-index";
import { usePlanSearchShortcut } from "./plan-search-shortcut";
import { PlanSearchPanel } from "./PlanSearchPanel";

/** Why a hit on another sheet does not open while a room, a pipe trace or a surface deduction is in progress on the sheet shown: each is kept
 *  per sheet, and turning the sheet would drop it. */
const BLOCKED_REASONS = {
  room: "Terminez ou annulez la pièce en cours pour ouvrir un résultat sur une autre feuille.",
  trace: "Terminez ou annulez le tracé de conduite en cours pour ouvrir un résultat sur une autre feuille.",
  surface: "Terminez ou annulez la déduction de surface en cours pour ouvrir un résultat sur une autre feuille.",
} as const;

type Reading = TakeoffVectorReadingResponse;
type VectorPage = Reading["pages"][number];
type Aim = { pageId: string; focusKey: string; box?: PlanBox };

/** The query and whether the panel was open, kept per takeoff while the page lives: the viewer is mounted again per post. */
const remembered = new Map<string, { query: string; open: boolean }>();

/** The name the search gives a sheet: its sheet name when the reading has one, else its file, with its page when the file has several. */
export function planSearchSheet(page: VectorPage, pages: readonly VectorPage[]): PlanSearchSheet {
  const file = page.source_file_name?.replace(/\.pdf$/i, "") ?? "Plan";
  const several = pages.filter((entry) => entry.plan_file_id === page.plan_file_id && entry.source_file_name === page.source_file_name).length > 1;
  const name = page.surface_sheet?.name ?? page.pipe_trace_sheet?.name ?? file;
  return { id: page.id, name: several ? `${name} · page ${page.source_page}` : name, level: page.reading.location.level };
}

/**
 * « Rechercher dans les plans » in the workshop: a panel of the start column, opened by its heading or by
 * Ctrl+F / ⌘+F while the viewer is shown. It searches every sheet the takeoff read (`sheets`), not only the post's: a hit
 * on another sheet opens it in the viewer, read-only (`consulting`), until the member goes back to the post's sheet.
 * Opening a hit, « Précédent » and « Suivant » bring it into view (the viewer's bring) and mark it while the panel is
 * open.
 */
export function usePlanSearch({ enabled, jobId, planSetId, attested, reading, sheets, pageId, setPageId, setReading, setAimed, navigationBlocked = null }: {
  enabled: boolean;
  /** A room outline, a batch of rooms, a pipe trace or a surface deduction in progress on the sheet shown: the search opens
   *  no other sheet meanwhile. */
  navigationBlocked?: keyof typeof BLOCKED_REASONS | null;
  jobId: string;
  planSetId: string | null;
  attested: boolean;
  reading: Reading | null;
  /** Every page the takeoff read, before the viewer kept the post's. */
  sheets: readonly VectorPage[];
  pageId: string | null;
  setPageId: Dispatch<SetStateAction<string | null>>;
  setReading: Dispatch<SetStateAction<Reading | null>>;
  setAimed: (aim: Aim) => void;
}) {
  const memory = remembered.get(jobId) ?? { query: "", open: false };
  const panels = useWorkspacePanels(["recherche"], { recherche: false }, memory.open ? { recherche: true } : {});
  const open = enabled && panels.open.recherche === true;
  const [query, setQuery] = useState(memory.query);
  const deferredQuery = useDeferredValue(query);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [consulted, setConsulted] = useState<ReadonlySet<string>>(() => new Set());
  const input = useRef<HTMLInputElement>(null);
  const [focusAsked, setFocusAsked] = useState(0);
  useEffect(() => {
    remembered.set(jobId, { query, open: panels.open.recherche === true });
  }, [jobId, query, panels.open.recherche]);

  const storeKey = `${jobId}:${attested}:${sheets.map((sheet) => sheet.id).join(",")}`;
  const store = useMemo(() => planSearchStore(storeKey, sheets.length), [storeKey, sheets.length]);
  const index = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  useEffect(() => {
    if (!open || sheets.length === 0) return;
    const uploadUrl = reading?.source_download_url ?? null;
    store.start(sheets.map((sheet): PlanSearchSource => ({
      sheetId: sheet.id, pdfKey: sheet.plan_file_id ?? "upload", page: sheet.source_page,
      url: () => vectorPagePdfUrl({ jobId, planSetId, attested, planFileId: sheet.plan_file_id, uploadUrl: sheet.plan_file_id ? null : uploadUrl }),
    })));
  }, [attested, jobId, open, planSetId, reading?.source_download_url, sheets, store]);

  const named = useMemo(() => sheets.map((sheet) => planSearchSheet(sheet, sheets)), [sheets]);
  const search = useMemo(() => preparePlanSearch(deferredQuery), [deferredQuery]);
  const groups = useMemo(() => search(named, index.indexes), [search, index.indexes, named]);
  const hits = useMemo(() => groups.flatMap((group) => group.hits), [groups]);
  const current = hits.find((hit) => hit.id === currentId) ?? null;

  const go = useCallback((hit: PlanSearchHit) => {
    const target = sheets.find((sheet) => sheet.id === hit.sheetId);
    // Work in progress (a room, a pipe trace, a surface deduction) is kept per sheet: no hit turns the sheet under it.
    if (!target || (navigationBlocked && target.id !== pageId)) return;
    if (!reading?.pages.some((page) => page.id === target.id)) {
      setReading((value) => value && !value.pages.some((page) => page.id === target.id) ? { ...value, pages: [...value.pages, target] } : value);
      setConsulted((value) => new Set(value).add(target.id));
    }
    setPageId(target.id);
    setCurrentId(hit.id);
    setAimed({ pageId: target.id, focusKey: `recherche:${hit.id}`, box: hit.planBox });
  }, [navigationBlocked, pageId, reading?.pages, setAimed, setPageId, setReading, sheets]);
  const step = useCallback((by: 1 | -1) => {
    // While work is in progress, « Précédent » and « Suivant » stay on the sheet shown.
    const reachable = navigationBlocked ? hits.filter((hit) => hit.sheetId === pageId) : hits;
    if (!reachable.length) return;
    const at = reachable.findIndex((hit) => hit.id === currentId);
    go(reachable[at < 0 ? (by === 1 ? 0 : reachable.length - 1) : (at + by + reachable.length) % reachable.length]);
  }, [currentId, go, hits, navigationBlocked, pageId]);

  // Ctrl+F / ⌘+F in the viewer or the panel opens the search instead of the browser's, which does not read the plans.
  usePlanSearchShortcut(enabled, () => {
    panels.set("recherche", true);
    setFocusAsked((value) => value + 1);
  });
  useEffect(() => {
    if (!focusAsked) return;
    const frame = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusAsked, open]);

  const consulting = pageId !== null && consulted.has(pageId);
  const home = reading?.pages.find((page) => !consulted.has(page.id)) ?? null;
  const panel: WorkshopPanel | null = enabled && sheets.length > 0 ? {
    panelKey: "recherche-plans", title: "Rechercher dans les plans", control: panels.control("recherche"),
    count: deferredQuery && index.indexes.size ? hits.length : undefined,
    children: <PlanSearchPanel inputRef={input} query={query} setQuery={(value) => {
      setQuery(value);
      setCurrentId(null);
    }} groups={groups} hits={hits} current={current} index={index} sheets={named} go={go} step={step}
    back={consulting && home ? { name: planSearchSheet(home, sheets).name, go: () => { if (!navigationBlocked) setPageId(home.id); } } : null}
    blocked={navigationBlocked ? { pageId, reason: BLOCKED_REASONS[navigationBlocked] } : null} />,
  } : null;
  /** The hit shown, marked over the sheet while the panel is open (`size`: the sheet drawn, in pixels). */
  const mark = (size: { width: number; height: number }) => open && current && current.sheetId === pageId ? (
    <span aria-hidden="true" data-plan-search-hit className="pointer-events-none absolute rounded-tag border-2 border-warning bg-warning/15"
      style={{ left: current.planBox.x0 * size.width - 4, top: current.planBox.y0 * size.height - 4,
        width: (current.planBox.x1 - current.planBox.x0) * size.width + 8, height: (current.planBox.y1 - current.planBox.y0) * size.height + 8 }} />
  ) : null;
  return { panels: panel ? [panel] : [], consulting, mark };
}
