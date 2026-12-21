"use client";

import { useEffect, useRef, useState } from "react";

import { rankTakeoffSheetsAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { LocalSheetSuggestion } from "@/lib/takeoff/local-sheet-classifier";
import { TAKEOFF_PAGE_TYPE_LABELS, takeoffSourceRetainedPages } from "@/lib/takeoff/page-triage";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { plural } from "@/lib/text/plural";
import { useLocalSheetTool } from "./useLocalSheetTool";

type Result = { id: string; sheets: (LocalSheetSuggestion & { page: number })[]; error: string | null };
const PAGE_SIZE = 60;
const BASIS = { title: "Cartouche", text: "Texte", filename: "Nom du fichier", none: "Indices insuffisants" };

function priority(sheet: LocalSheetSuggestion, trade: string) {
  const match = trade ? sheet.trades.includes(trade) || sheet.specialties?.includes(trade)
    : sheet.type === "reseau" || sheet.type === "schema";
  return match ? 0 : sheet.uncertain ? 1 : 2;
}

/** Keep results when the last sheet is unchecked. Never reuse them across versions. */
export function LocalSheetRanking({ projectId, sources, disabled, canEdit, retain }: {
  projectId: string;
  sources: TakeoffPreparationSource[];
  disabled: boolean;
  canEdit?: (id: string) => boolean;
  retain: (id: string, page: number, checked: boolean, count: number) => void;
}) {
  const [results, setResults] = useState<Result[]>([]);
  const [trade, setTrade] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const done = new Set(results.filter(({ error }) => !error).map(({ id }) => id));
  const pending = sources.filter((source) => source.active && !done.has(source.document_id));
  const aborted = useRef(false);
  useEffect(() => () => { aborted.current = true; }, []);

  async function rank() {
    setOffset(0);
    aborted.current = false;
    setOpen(true);
    setBusy(true);
    try {
      // Read one document at a time, showing its sheets as soon as they are available.
      for (const source of pending) {
        const id = source.document_id;
        try {
          const { sheets, error } = unwrapTakeoffActionResult(await rankTakeoffSheetsAction({
            projectId, documentId: id, sourceVersion: source.source_version,
          }));
          if (aborted.current) break;
          setResults((list) => [...list.filter((entry) => entry.id !== id), { id, sheets, error }]);
        } catch (cause) {
          if (aborted.current) break;
          const error = cause instanceof TakeoffActionError ? cause.message : "Lecture impossible. Sélectionnez les pages manuellement.";
          setResults((list) => [...list.filter((entry) => entry.id !== id), { id, sheets: [], error }]);
        }
      }
    } finally {
      setBusy(false);
    }
  }

  const documents = new Map(sources.map((source) => [source.document_id, source]));
  const rows = results.flatMap(({ id, sheets }) => {
    const source = documents.get(id)!;
    const retained = takeoffSourceRetainedPages({ ...source, page_count: sheets.length });
    return sheets.map((sheet) => ({ source, sheet, count: sheets.length, checked: retained.has(sheet.page) }));
  });
  const trades = [...new Set(rows.flatMap(({ sheet }) => sheet.trades))].sort();
  const specialties = [...new Set(rows.flatMap(({ sheet }) => sheet.specialties ?? []))].sort();
  rows.sort((a, b) => priority(a.sheet, trade) - priority(b.sheet, trade));
  const visible = rows.slice(offset, offset + PAGE_SIZE);
  const list = useLocalSheetTool(open && !busy && visible.length > 0 ? {
    lotPrioritaire: trade || null, total: rows.length, debut: offset,
    classementPartiel: pending.length > 0 || results.some(({ error }) => !!error),
    feuilles: visible.map(({ source, sheet, checked }) => ({
      plan: source.document_name, page: sheet.page, type: sheet.type ? TAKEOFF_PAGE_TYPE_LABELS[sheet.type] : null,
      lots: sheet.trades, specialites: sheet.specialties ?? [], source: BASIS[sheet.basis],
      aVerifier: sheet.uncertain, motif: sheet.reviewReason ?? null, cochee: checked,
    })),
  } : null);

  if (!pending.length && !results.length) return null;
  return <div className="min-w-0 space-y-2 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" className="max-w-full whitespace-normal" aria-expanded={open}
        disabled={disabled || busy} onClick={() => results.length ? setOpen(!open) : void rank()}>
        {busy ? "Classement en cours…" : open ? "Masquer le classement" : results.length ? "Afficher le classement" : "Classer sans IA"}
      </Button>
      {open && !busy && pending.length > 0 && <Button type="button" variant="outline" className="max-w-full whitespace-normal"
        disabled={disabled} onClick={() => void rank()}>Classer les plans restants ({pending.length})</Button>}
      <p className="takeoff-prep-note">Lecture du texte et des cartouches dans MergeOne, sans appel facturé.</p>
    </div>
    {open && <>
      <p role="status">{busy ? `Classement en cours · ${plural(pending.length, "document")} en attente` :
        `${plural(rows.length, "feuille")} · ${rows.filter(({ sheet }) => sheet.uncertain).length} à vérifier`}</p>
      {results.map(({ id, error }) => error && <p className="text-warning" key={id}>{documents.get(id)?.document_name} · {error}</p>)}
      {rows.length > 0 && <>
        <label className="flex flex-wrap items-center gap-2">Lot prioritaire
          <NativeSelect wrapperClassName="w-auto max-w-full" value={trade} onChange={(event) => { setTrade(event.target.value); setOffset(0); }}>
            <option value="">Tous les lots</option>
            {trades.map((item) => <option key={item}>{item}</option>)}
            {specialties.length > 0 && <optgroup label="Spécialités">
              {specialties.map((item) => <option key={item}>{item}</option>)}
            </optgroup>}
          </NativeSelect>
        </label>
        <p className="takeoff-prep-note">Le lot change l’ordre des feuilles. Seules vos cases modifient la sélection.</p>
        {rows.length > PAGE_SIZE && <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={!offset} variant="outline" className="max-w-full whitespace-normal"
            onClick={() => setOffset(offset - PAGE_SIZE)}>Précédentes</Button>
          <span>{offset + 1} à {Math.min(offset + PAGE_SIZE, rows.length)} sur {rows.length}</span>
          <Button type="button" disabled={offset + PAGE_SIZE >= rows.length} variant="outline" className="max-w-full whitespace-normal"
            onClick={() => setOffset(offset + PAGE_SIZE)}>Suivantes</Button>
        </div>}
        <ul ref={list} key={offset} aria-label="Classement local des feuilles" className="max-h-80 divide-y divide-border overflow-auto">
          {visible.map(({ source, sheet, count, checked }) => <li key={`${source.document_id}:${sheet.page}`}>
            <label className="flex items-center gap-2 py-2">
              <input type="checkbox" className="size-5 shrink-0" aria-label={`Classement local · Retenir la page ${sheet.page} de ${source.document_name}`}
                checked={checked} disabled={disabled || busy || canEdit?.(source.document_id) === false}
                onChange={(event) => retain(source.document_id, sheet.page, event.target.checked, count)} />
              <span className="min-w-0">
                <span className="block font-medium">Page {sheet.page} · {source.document_name}</span>
                {sheet.type && `${TAKEOFF_PAGE_TYPE_LABELS[sheet.type]} · `}
                {sheet.trades.length > 0 && `${sheet.trades.join(" / ")} · `}
                <span className="text-muted-foreground">{BASIS[sheet.basis]}</span>
                {sheet.uncertain && <span className="font-medium text-warning"> · À vérifier{sheet.reviewReason && ` · ${sheet.reviewReason}`}</span>}
                {!!sheet.specialties?.length && <span className="block text-muted-foreground">{sheet.specialties.join(" / ")}</span>}
              </span>
            </label>
          </li>)}
        </ul>
      </>}
    </>}
  </div>;
}
