"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PDFPageProxy } from "pdfjs-dist";
import { ChevronDown, ChevronUp } from "lucide-react";

import { Button } from "@/components/ui/button";
import { indexPlanSheet, type PlanSearchHit, type PlanSearchSheetIndex } from "@/lib/takeoff/plan-search";
import type { PdfPageState } from "@/components/takeoff/review/usePdfPage";

type Detector = typeof import("@/lib/takeoff/plan-trade-detection");
type Reading = { index: PlanSearchSheetIndex; method: "Texte PDF" | "Lecture du scan" };
type Result = { status: "loading" } | { status: "failed"; imageOnly: boolean } | { status: "ready"; imageOnly: boolean; method: Reading["method"]; hits: PlanSearchHit[] };

export type TradeTarget = {
  itemId: string;
  designation: string;
  pdfPage?: PDFPageProxy | null;
  optionalContent?: PdfPageState["optionalContent"];
};

// Use the viewer's page. A vector index already made by free search is reusable, unless
// the PDF hides layers whose text would still be returned by getTextContent.
async function readSheet(page: PDFPageProxy, optionalContent: TradeTarget["optionalContent"], sheetId: string,
  previous: PlanSearchSheetIndex | undefined, signal: AbortSignal, imageOnly: boolean): Promise<Reading> {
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
    if (index.pieces.length) return { index, method: "Texte PDF" };
  }
  const { readTradeScan } = await import("@/lib/takeoff/plan-trade-ocr");
  signal.throwIfAborted();
  return { index: await readTradeScan(page, sheetId, signal), method: "Lecture du scan" };
}

export function useTradeLabels(target: TradeTarget | undefined, source: string | null, page: number, open: boolean,
  previous: PlanSearchSheetIndex | undefined) {
  const [detector, setDetector] = useState<Detector | null>(null);
  const [answer, setAnswer] = useState<{ key: string; result: Result } | null>(null);
  const job = useRef<AbortController | null>(null);
  const sheetId = source && `${source}#${page}`;
  const designation = target?.designation;
  const key = JSON.stringify([sheetId, target?.itemId, designation]);
  // One small cache for this copy, across poste switches. Discard OCR buffers after
  // recognition, keep only the indexes of the four most recently visited sheets.
  const cache = useMemo(() => source ? new Map<string, Reading>() : null, [source]);
  useEffect(() => {
    if (!open || !designation || detector) return;
    let active = true;
    void import("@/lib/takeoff/plan-trade-detection").then((module) => {
      if (active) setDetector(module);
    }).catch(() => { /* Free text search is always available. */ });
    return () => { active = false; };
  }, [open, designation, detector]);
  useEffect(() => {
    setAnswer(null);
    return () => job.current?.abort();
  }, [key]);
  const label = useMemo(() => designation && detector ? detector.tradeSearchLabel(designation) : null, [designation, detector]);
  const reset = () => {
    job.current?.abort();
    setAnswer(null);
  };
  const search = async (imageOnly = false) => {
    if (!cache || !sheetId || !target?.pdfPage || !detector || !label || target.pdfPage.pageNumber !== page) return;
    job.current?.abort();
    const controller = new AbortController();
    job.current = controller;
    setAnswer({ key, result: { status: "loading" } });
    try {
      const cacheKey = imageOnly ? `image:${sheetId}` : sheetId;
      const reading = cache.get(cacheKey) ?? await readSheet(target.pdfPage, target.optionalContent, sheetId, previous, controller.signal, imageOnly);
      if (controller.signal.aborted) return;
      const hits = detector.detectTradeLabels(reading.index, target.designation);
      cache.delete(cacheKey);
      if (cache.size >= 4) cache.delete(cache.keys().next().value!);
      cache.set(cacheKey, reading);
      setAnswer({ key, result: { status: "ready", imageOnly, method: reading.method, hits } });
    } catch {
      if (!controller.signal.aborted) setAnswer({ key, result: { status: "failed", imageOnly } });
    }
  };
  const result = answer?.key === key ? answer.result : null;
  return { label, result, reset, search, available: target?.pdfPage?.pageNumber === page };
}

export function TradeLabelSearch({ label, page, result, available, search, reset, go, current, step }: {
  label: string;
  page: number;
  result: Result | null;
  available: boolean;
  search: (imageOnly?: boolean) => void;
  reset: () => void;
  go: (hit: PlanSearchHit) => void;
  current: PlanSearchHit | null;
  step: (by: 1 | -1) => void;
}) {
  const hits = result?.status === "ready" ? result.hits : [];
  const position = current ? hits.indexOf(current) + 1 : 0;
  return <div className="space-y-2 p-3">
    <div className="flex items-center justify-between gap-2">
      <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{label} · p. {page}</span>
      {result?.status === "loading" || result?.status === "ready"
        ? <Button size="xs" variant="ghost" onClick={reset}>{result.status === "loading" ? "Annuler" : "Effacer"}</Button>
        : <Button size="xs" variant="secondary" disabled={!available} onClick={() => search(result?.imageOnly)}>
          {result ? "Réessayer" : "Repérer ce poste"}
        </Button>}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-1">
      <p role="status" aria-atomic="true" className="text-xs text-muted-foreground">
        {!result ? "Recherche aussi les variantes du libellé."
          : result.status === "loading" ? "Lecture de la page en cours…"
            : result.status === "failed" ? "Lecture impossible. Vérifiez le plan ou réessayez."
              : !hits.length ? "Aucune mention sûre. Vérifiez le dessin."
                : `${position ? position + " / " : ""}${hits.length} mention${hits.length > 1 ? "s" : ""} à vérifier · ${result.method}`}
      </p>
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
      <Button size="xs" variant={hits.length ? "ghost" : "outline"} disabled={!available} onClick={() => search(true)}>Lire l’image de la page</Button>}
    {result && result.status !== "loading" && result.imageOnly && <Button size="xs" variant="ghost" disabled={!available} onClick={() => search()}>Revenir au texte PDF</Button>}
  </div>;
}
