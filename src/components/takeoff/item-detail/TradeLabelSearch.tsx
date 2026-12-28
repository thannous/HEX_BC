"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PDFPageProxy } from "pdfjs-dist";
import { ChevronDown, ChevronUp } from "lucide-react";

import { Button } from "@/components/ui/button";
import { readShare } from "@/components/takeoff/review/plan-search/PlanSearchPanel";
import { indexPlanSheet, type PlanSearchHit, type PlanSearchSheetIndex } from "@/lib/takeoff/plan-search";
import type { Point } from "@/lib/takeoff/vectors/geometry";
import type { PdfPageState } from "@/components/takeoff/review/usePdfPage";

type Detector = typeof import("@/lib/takeoff/plan-trade-detection");
type Reading = { index: PlanSearchSheetIndex; method: "Texte PDF" | "Lecture du scan"; /** The share of the sheet read so far, 1 once whole. */ share: number };
/** `share` and `hits` are of what is read so far, also when the reading failed or was stopped on the way. */
type Result = { status: "loading" | "ready" | "failed"; imageOnly: boolean; share: number; method: Reading["method"] | null; hits: PlanSearchHit[] };

/** How far the open page is read as an image, and what its reading is doing. */
type PageScan = { share: number; phase: "reading" | "failed" | "done" | null };

export type TradeTarget = {
  itemId: string;
  designation: string;
  pdfPage?: PDFPageProxy | null;
  contentHash?: PdfPageState["contentHash"];
  optionalContent?: PdfPageState["optionalContent"];
  /** Where the member looks, in the page's points: a large scan is read from there. */
  near?: () => Point | null;
};

// Use the viewer's page. A vector index already made by free search is reusable, unless
// the PDF hides layers whose text would still be returned by getTextContent.
async function readSheet({ optionalContent, contentHash, near }: TradeTarget, page: PDFPageProxy, sheetId: string,
  previous: PlanSearchSheetIndex | undefined, signal: AbortSignal, imageOnly: boolean, onRead: (reading: Reading) => void): Promise<Reading> {
  const { hiddenOptionalContent } = await import("@/lib/takeoff/plan-traces/drawn-strokes-pdf");
  const config = await optionalContent?.();
  signal.throwIfAborted();
  if (!imageOnly && !hiddenOptionalContent(config).size) {
    let index = previous;
    if (!index) {
      const { readPlanTexts } = await import("@/lib/takeoff/plan-pdf-client");
      const { texts, width, height } = await readPlanTexts(page);
      signal.throwIfAborted();
      index = indexPlanSheet(sheetId, texts, { width, height });
    }
    if (index.pieces.length) return { index, method: "Texte PDF", share: 1 };
  }
  const { readTradeScan } = await import("@/lib/takeoff/plan-trade-ocr");
  signal.throwIfAborted();
  const method = "Lecture du scan";
  return { method, share: 1, index: await readTradeScan(page, sheetId, signal, contentHash,
    { near, onRead: (index, share) => { if (!signal.aborted) onRead({ method, index, share }); } }) };
}

export function useTradeLabels(target: TradeTarget | undefined, source: string | null, page: number, open: boolean,
  previous: PlanSearchSheetIndex | undefined) {
  const [detector, setDetector] = useState<Detector | null>(null);
  const [answer, setAnswer] = useState<{ key: string; imageOnly: boolean } | null>(null);
  // A large scan takes minutes. Its reading belongs to the sheet: it goes on while the card is closed or another poste is opened.
  const job = useRef<{ entry: string; controller: AbortController } | null>(null);
  const [state, setState] = useState<{ entry: string; phase: "reading" | "failed" | "done" } | null>(null);
  const lastSheet = useRef<string | null>(null);
  const sheetId = source && `${source}#${page}`;
  const designation = target?.designation;
  const key = JSON.stringify([sheetId, target?.itemId, designation]);
  // One small cache for this copy, across poste switches. Discard OCR buffers after
  // recognition, keep only the indexes of the four most recently visited sheets.
  const [stored, setStored] = useState<{ source: string; entries: Map<string, Reading> } | null>(null);
  const cache = stored?.source === source ? stored.entries : undefined;
  const { scans, scanShares } = useMemo(() => {
    const scans = new Map<string, PlanSearchSheetIndex>(), scanShares = new Map<string, number>();
    for (const { method, index, share } of cache?.values() ?? []) {
      if (method !== "Lecture du scan") continue;
      scans.set(index.sheetId, index);
      scanShares.set(index.sheetId, share);
    }
    return { scans, scanShares };
  }, [cache]);
  useEffect(() => {
    if (!open || !designation || detector) return;
    let active = true;
    void import("@/lib/takeoff/plan-trade-detection").then((module) => {
      if (active) setDetector(module);
    }).catch(() => { /* Free text search is always available. */ });
    return () => { active = false; };
  }, [open, designation, detector]);
  const stop = () => {
    job.current?.controller.abort();
    job.current = null;
    setState(null);
  };
  useEffect(() => setAnswer(null), [key]);
  useEffect(() => {
    // While the plan of the next poste is looked up, no sheet is shown for a moment. It is often the same one.
    if (!sheetId || lastSheet.current === sheetId) return;
    lastSheet.current = sheetId;
    job.current?.controller.abort();
    job.current = null;
    setState(null);
  }, [sheetId]);
  useEffect(() => () => {
    job.current?.controller.abort();
    job.current = null;
  }, []);
  // The end of a reading is told by the closed field, until the card is opened.
  const over = open && state?.phase === "done";
  useEffect(() => { if (over) setState(null); }, [over]);
  const label = useMemo(() => designation && detector ? detector.tradeSearchLabel(designation) : null, [designation, detector]);
  const entryOf = (imageOnly: boolean) => imageOnly ? `image:${sheetId}` : `${sheetId}`;
  const read = async (imageOnly = false) => {
    const sheet = target?.pdfPage;
    if (!source || !sheetId || !target || !sheet || sheet.pageNumber !== page) return;
    const entry = entryOf(imageOnly);
    if (cache?.get(entry)?.share === 1 || job.current?.entry === entry) return;
    job.current?.controller.abort();
    const controller = new AbortController();
    job.current = { entry, controller };
    setState({ entry, phase: "reading" });
    const store = (reading: Reading) => setStored((old) => {
      const entries = new Map(old?.source === source ? old.entries : undefined);
      entries.delete(entry);
      if (entries.size >= 4) entries.delete(entries.keys().next().value!);
      return { source, entries: entries.set(entry, reading) };
    });
    let phase: "done" | "failed" = "done";
    try {
      const reading = await readSheet(target, sheet, sheetId, previous, controller.signal, imageOnly, store);
      if (!controller.signal.aborted) store(reading);
    } catch {
      phase = "failed";
    }
    if (controller.signal.aborted) return;
    job.current = null;
    setState({ entry, phase });
  };
  const search = (imageOnly = false) => {
    if (!detector || !label) return;
    setAnswer({ key, imageOnly });
    void read(imageOnly);
  };
  const asked = answer?.key === key ? answer : null;
  const shown = asked && cache?.get(entryOf(asked.imageOnly));
  const hits = useMemo(() => shown && detector && designation ? detector.detectTradeLabels(shown.index, designation) : [], [shown, detector, designation]);
  const phase = asked && state?.entry === entryOf(asked.imageOnly) && state.phase !== "done" ? state.phase : null;
  const result: Result | null = asked && (phase || shown) ? { status: phase === "reading" ? "loading" : phase ?? "ready", imageOnly: asked.imageOnly,
    share: shown?.share ?? 0, method: shown?.method ?? null, hits } : null;
  // The open page read as an image, whoever asked for it: what a stopped reading had found stays searchable.
  const scan: PageScan | null = sheetId ? { share: scanShares.get(sheetId) ?? 0, phase: state?.phase ?? null } : null;
  return { detector, label, result, search, read, scans, scanShares, scan, stop, clear: () => setAnswer(null), available: target?.pdfPage?.pageNumber === page };
}

export function TradeLabelSearch({ label, page, result, scan, available, search, stop, reset, go, current, step }: {
  label: string;
  page: number;
  result: Result | null;
  scan: PageScan | null;
  available: boolean;
  search: (imageOnly?: boolean) => void;
  stop: () => void;
  reset: () => void;
  go: (hit: PlanSearchHit) => void;
  current: PlanSearchHit | null;
  step: (by: 1 | -1) => void;
}) {
  const hits = result?.hits ?? [];
  const position = current ? hits.indexOf(current) + 1 : 0;
  const found = `${position ? position + " / " : ""}${hits.length} mention${hits.length > 1 ? "s" : ""} à vérifier`;
  const status = result ? result.status : scan?.phase === "reading" ? "loading" : null;
  const share = readShare((result ?? scan)?.share ?? 0);
  const said = status === "loading" ? !share ? "Lecture de la page en cours…"
      : hits.length ? `${found} - lecture ${share}` : `Lecture du scan - ${share}. Quelques minutes, vous pouvez continuer à travailler.`
    : status === "failed" ? share ? `${hits.length ? found + " - l" : "L"}ecture interrompue à ${share}` : "Lecture impossible. Vérifiez le plan ou réessayez."
      : status === "ready" ? share ? `${hits.length ? found : "Aucune mention pour l'instant"} - scan lu à ${share}`
        : hits.length ? `${found} - ${result!.method}` : "Aucune mention sûre. Vérifiez le dessin."
        : share ? `Scan lu à ${share}` : "Recherche aussi les variantes du libellé.";
  return <div className="space-y-2 p-4">
    <div className="flex items-center justify-between gap-2">
      <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{label} - p. {page}</span>
      <div className="flex shrink-0 gap-1">
        {status === "loading" ? <Button size="xs" variant="outline" onClick={stop}>Arrêter</Button>
          : (hits.length > 0 || (status === "ready" && !share)) && <Button size="xs" variant="ghost" onClick={reset}>Effacer</Button>}
        {(!result || status === "failed" || (status === "ready" && share)) &&
          <Button size="xs" variant="outline" disabled={!available} onClick={() => search(result?.imageOnly)}>
            {!result ? "Repérer ce poste" : share ? "Reprendre" : "Réessayer"}
          </Button>}
      </div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-1">
      <p role="status" aria-atomic="true" className="text-xs text-muted-foreground">{said}</p>
      {hits.length > 1 && <div className="flex gap-1">
        <Button size="icon-xs" variant="outline" aria-label="Mention précédente" onClick={() => step(-1)}><ChevronUp aria-hidden="true" /></Button>
        <Button size="icon-xs" variant="outline" aria-label="Mention suivante" onClick={() => step(1)}><ChevronDown aria-hidden="true" /></Button>
      </div>}
    </div>
    {hits.length > 0 && <ul aria-label="Mentions du poste">
      {hits.slice(0, 40).map(hit => <li key={hit.id}>
        <Button size="sm" variant="ghost" aria-current={hit === current || undefined} onClick={() => go(hit)}
          className="w-full justify-start px-2 font-normal text-foreground aria-current:bg-warning-light">
          <span className="truncate">{hit.text}</span>
        </Button>
      </li>)}
    </ul>}
    {hits.length > 40 && <p className="text-xs text-muted-foreground">40 premières mentions affichées. Parcourez les autres avec les flèches.</p>}
    {result?.status === "ready" && result.method === "Texte PDF" &&
      <Button size="xs" variant={hits.length ? "ghost" : "outline"} disabled={!available} onClick={() => search(true)}>Lire l&apos;image de la page</Button>}
    {result && result.status !== "loading" && result.imageOnly && <Button size="xs" variant="ghost" disabled={!available} onClick={() => search()}>Revenir au texte PDF</Button>}
  </div>;
}
