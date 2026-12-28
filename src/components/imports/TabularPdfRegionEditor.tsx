"use client";

import { PlanViewport } from "@/components/plan-traces/PlanNavigation";

import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { ChevronLeft, ChevronRight, ScanLine } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { DpgfZoneUncertainty } from "@/lib/imports/pdf-zone-reader";
import type { PdfZoneTableKind } from "@/lib/imports/pdf-zone-reader-layout";
import { pdfZoneBoxSchema, reviewedDpgfZoneSchema, type ReviewedDpgfZone } from "@/lib/imports/pdf-zone-contract";

import { TabularPdfRegionCells } from "./TabularPdfRegionCells";
import { TabularPdfRegionOriginal, useTabularPdfRegionDocument, useTabularPdfRegionPage } from "./TabularPdfRegionPreview";

type Props = {
  loadFile: () => Promise<File>;
  onAccept: (zone: ReviewedDpgfZone) => void;
  disabled?: boolean;
  tableKind?: PdfZoneTableKind;
};

type Box = ReviewedDpgfZone["box"];
type Point = { x: number; y: number };
type Review = ReviewedDpgfZone & { uncertainCells?: readonly DpgfZoneUncertainty[] };

const limits = [
  ["left", "Gauche (%)"], ["top", "Haut (%)"], ["right", "Droite (%)"], ["bottom", "Bas (%)"],
] as const;
type Edge = (typeof limits)[number][0];
type Bounds = Record<Edge, string>;
const emptyBounds: Bounds = { left: "", top: "", right: "", bottom: "" };
const maxPage = 200;

function boxFromBounds(bounds: Bounds) {
  function percentage(text: string) {
    return text.trim() === "" ? NaN : Number(text.trim().replace(",", ".")) / 100;
  }
  const x = percentage(bounds.left);
  const y = percentage(bounds.top);
  const box = pdfZoneBoxSchema.safeParse({
    x, y, width: percentage(bounds.right) - x, height: percentage(bounds.bottom) - y,
  });
  return box.success ? box.data : null;
}

function relativePoint(event: PointerEvent<HTMLDivElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
}

function between(start: Point, end: Point): Box {
  return {
    x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y),
  };
}

function boundsFromBox(box: Box): Bounds {
  const percent = (value: number) => String(Number((value * 100).toFixed(3)));
  return { left: percent(box.x), top: percent(box.y), right: percent(box.x + box.width), bottom: percent(box.y + box.height) };
}

function formatZoneError(path: readonly PropertyKey[]) {
  if (path[0] === "headers" && typeof path[1] === "number") {
    return `Le nom de la colonne ${path[1] + 1} dépasse 2 000 caractères.`;
  }
  if (path[0] === "rows" && typeof path[1] === "number" && typeof path[2] === "number") {
    return `La cellule de la ligne ${path[1] + 1}, colonne ${path[2] + 1}, dépasse 2 000 caractères.`;
  }
  return "La zone doit former un tableau de 2 à 64 colonnes et de 1 à 500 lignes. Ajustez le rectangle et relancez la lecture.";
}

export function TabularPdfRegionEditor({ loadFile, onAccept, disabled, tableKind }: Props) {
  const [fileRequest, setFileRequest] = useState<Promise<File | null> | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => setFileRequest(null);

  return (
    <Dialog open={fileRequest !== null} onOpenChange={open => {
      if (!open) close();
      else if (!disabled) setFileRequest(Promise.resolve().then(loadFile).catch(() => null));
    }}>
      <DialogTrigger render={<Button ref={trigger} type="button" variant="outline" disabled={disabled} leftIcon={<ScanLine aria-hidden="true" />} />}>
        Lire une zone du PDF
      </DialogTrigger>
      <DialogContent size="full" initialFocus={title} finalFocus={trigger} className="overflow-hidden">
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>Lire une zone du PDF</DialogTitle>
          <DialogDescription className="sr-only">Sélectionnez un tableau sur la page, puis vérifiez les cellules relevées.</DialogDescription>
        </DialogHeader>
        {fileRequest && <PdfDocumentSession fileRequest={fileRequest} onCancel={close} disabled={disabled} tableKind={tableKind} onAccept={zone => {
          onAccept(zone);
          close();
        }} />}
      </DialogContent>
    </Dialog>
  );
}

function PdfDocumentSession({ fileRequest, onCancel, disabled, onAccept, tableKind }: Omit<Props, "loadFile"> & {
  fileRequest: Promise<File | null>;
  onCancel: () => void;
}) {
  const state = useTabularPdfRegionDocument(fileRequest);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [pageError, setPageError] = useState("");
  const inputId = useId();

  if (!state || "error" in state) {
    return <>
      <DialogBody>
        {state
          ? <Alert variant="danger"><AlertDescription>{state.error}</AlertDescription></Alert>
          : <p role="status" className="text-muted-foreground">Ouverture du PDF…</p>}
      </DialogBody>
      <DialogFooter><Button type="button" variant="ghost" onClick={onCancel}>Annuler</Button></DialogFooter>
    </>;
  }

  const pageCount = Math.min(maxPage, state.pdf.document.numPages);
  const changePage = (next: number) => {
    if (!Number.isInteger(next) || next < 1 || next > pageCount) {
      setPageError(`Choisissez une page entre 1 et ${pageCount}.`);
      return;
    }
    setPage(next);
    setPageInput(String(next));
    setPageError("");
  };

  return <>
    <nav aria-label="Pages du PDF" className="flex flex-wrap items-end gap-2">
      <Button type="button" size="icon" variant="outline" aria-label="Page précédente" disabled={page === 1}
        onClick={() => changePage(page - 1)}><ChevronLeft aria-hidden="true" /></Button>
      <Field className="w-24">
        <FieldLabel htmlFor={inputId}>Page du PDF</FieldLabel>
        <Input id={inputId} type="number" inputMode="numeric" min={1} max={pageCount} step={1} value={pageInput}
          aria-invalid={Boolean(pageError)} onChange={event => {
            setPageInput(event.target.value);
            setPageError("");
          }}
          onKeyDown={event => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            changePage(Number(pageInput));
          }} />
      </Field>
      <Button type="button" variant="outline" onClick={() => changePage(Number(pageInput))}>Afficher la page</Button>
      <Button type="button" size="icon" variant="outline" aria-label="Page suivante" disabled={page === pageCount}
        onClick={() => changePage(page + 1)}><ChevronRight aria-hidden="true" /></Button>
      <p role="status" className="self-end pb-2 text-sm text-muted-foreground">Page {page} sur {pageCount} consultables</p>
    </nav>
    {pageError && <p role="alert" className="text-sm text-danger">{pageError}</p>}
    <PdfPageSession key={page} pdf={state.pdf} pageNumber={page} disabled={disabled} onCancel={onCancel} onAccept={onAccept} tableKind={tableKind} />
  </>;
}

function PdfPageSession({ pdf, pageNumber, onCancel, onAccept, disabled, tableKind }: Omit<Props, "loadFile"> & {
  pdf: Parameters<typeof useTabularPdfRegionPage>[0];
  pageNumber: number;
  onCancel: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pageState = useTabularPdfRegionPage(pdf, pageNumber, canvas);
  const currentPage = pageState && "page" in pageState ? pageState.page : null;
  const [bounds, setBounds] = useState<Bounds>(emptyBounds);
  const [draft, setDraft] = useState<Box | null>(null);
  const [reading, setReading] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const pointer = useRef<{ id: number; anchor: Point } | null>(null);
  const activeRead = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const firstLimit = useRef<HTMLInputElement>(null);
  const readButton = useRef<HTMLButtonElement>(null);
  const fieldId = useId();
  const box = boxFromBounds(bounds);
  const shownBox = draft ?? box;
  const reviewing = review !== null;

  useEffect(() => () => activeRead.current?.abort(), []);
  useEffect(() => {
    if (reviewing) heading.current?.focus();
  }, [reviewing]);

  function clearReading() {
    activeRead.current?.abort();
    activeRead.current = null;
    setReview(null);
    setReading(false);
    setError("");
  }

  function startSelection(event: PointerEvent<HTMLDivElement>) {
    if (!currentPage || disabled || event.button !== 0 || !event.isPrimary) return;
    const anchor = relativePoint(event);
    pointer.current = { id: event.pointerId, anchor };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraft(between(anchor, anchor));
  }

  function moveSelection(event: PointerEvent<HTMLDivElement>) {
    if (pointer.current?.id !== event.pointerId) return;
    setDraft(between(pointer.current.anchor, relativePoint(event)));
  }

  function endSelection(event: PointerEvent<HTMLDivElement>) {
    if (pointer.current?.id !== event.pointerId) return;
    const selected = between(pointer.current.anchor, relativePoint(event));
    pointer.current = null;
    setDraft(null);
    const rect = event.currentTarget.getBoundingClientRect();
    if (selected.width * rect.width >= 4 && selected.height * rect.height >= 4) {
      clearReading();
      setBounds(boundsFromBox(selected));
    }
  }

  function cancelSelection(event: PointerEvent<HTMLDivElement>) {
    if (pointer.current?.id !== event.pointerId) return;
    pointer.current = null;
    setDraft(null);
  }

  async function readZone() {
    if (!box || !currentPage || activeRead.current || disabled) return;
    const controller = new AbortController();
    activeRead.current = controller;
    setReading(true);
    setError("");

    let reader: typeof import("@/lib/imports/pdf-zone-reader") | undefined;
    try {
      reader = await import("@/lib/imports/pdf-zone-reader");
      if (controller.signal.aborted) return;
      const { method, headers, rows, uncertainCells } = tableKind === "supplier-prices"
        ? await reader.readDpgfZone(currentPage.source, box, controller.signal, tableKind)
        : await reader.readDpgfZone(currentPage.source, box, controller.signal);
      if (controller.signal.aborted || activeRead.current !== controller) return;
      const result = reviewedDpgfZoneSchema.safeParse({ method, headers, rows, page: pageNumber, box });
      if (result.success) setReview({ ...result.data, uncertainCells });
      else setError(formatZoneError(result.error.issues[0].path));
    } catch (failure) {
      if (!controller.signal.aborted && activeRead.current === controller) {
        setError(reader && failure instanceof reader.DpgfZoneReadError ? failure.message
          : "Impossible de lire un tableau dans ce rectangle. Ajustez la zone et réessayez.");
      }
    } finally {
      if (activeRead.current === controller) {
        activeRead.current = null;
        setReading(false);
      }
    }
  }

  function confirm() {
    if (!review || disabled) return;
    const { page, box, method, headers, rows } = review;
    const result = reviewedDpgfZoneSchema.safeParse({ page, box, method, headers, rows });
    if (!result.success) {
      setError(formatZoneError(result.error.issues[0].path));
      return;
    }
    onAccept(result.data);
  }

  return <>
    <DialogBody className="overflow-y-auto overscroll-contain px-1 pb-1">
      {pageState && "error" in pageState && <Alert variant="danger"><AlertDescription>{pageState.error}</AlertDescription></Alert>}
      {!pageState && <p role="status" className="text-muted-foreground">Affichage de la page…</p>}
      {error && <Alert variant="danger"><AlertDescription>{error}</AlertDescription></Alert>}
      <div hidden={reviewing || !currentPage}>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(16rem,1fr)]">
          <div className="min-w-0 rounded-control border border-border bg-surface-subtle p-2">
            <PlanViewport label="Sélection dans le PDF" dragTool cancelTool={() => { pointer.current = null; setDraft(null); }}>
              <div className="relative mx-auto max-w-full touch-none cursor-crosshair select-none overflow-hidden bg-paper"
                data-testid="dpgf-zone-selection" style={currentPage ? {
                  width: "100%", aspectRatio: `${currentPage.width} / ${currentPage.height}`,
                } : undefined}
                onPointerDown={startSelection} onPointerMove={moveSelection} onPointerUp={endSelection}
                onPointerCancel={cancelSelection} onLostPointerCapture={cancelSelection}>
                <canvas ref={canvas} role="img" aria-label={`Page ${pageNumber} du PDF`}
                  className="pointer-events-none absolute inset-0 size-full" />
                {shownBox && <div aria-hidden="true" className="pointer-events-none absolute border-2 border-primary bg-primary/15"
                  style={{
                    left: `${shownBox.x * 100}%`, top: `${shownBox.y * 100}%`,
                    width: `${shownBox.width * 100}%`, height: `${shownBox.height * 100}%`,
                  }} />}
              </div>
            </PlanViewport>
          </div>
          <FieldSet className="gap-4 rounded-control border border-border p-4" disabled={disabled}>
            <FieldLegend>Limites de la zone</FieldLegend>
            <p className="text-sm text-muted-foreground">Tracez le rectangle ou indiquez ses limites de 0 à 100 %.</p>
            <div className="grid grid-cols-2 gap-4">
              {limits.map(([key, label]) => (
                <Field key={key}>
                  <FieldLabel htmlFor={`${fieldId}-${key}`}>{label}</FieldLabel>
                  <Input id={`${fieldId}-${key}`} ref={key === "left" ? firstLimit : undefined}
                    inputMode="decimal" value={bounds[key]} onChange={event => {
                      clearReading();
                      setBounds(prior => ({ ...prior, [key]: event.target.value }));
                    }} />
                </Field>
              ))}
            </div>
            {!box && Object.values(bounds).every(Boolean) &&
              <p role="status" className="text-sm text-muted-foreground">Les limites doivent former un rectangle à l&apos;intérieur de la page.</p>}
          </FieldSet>
        </div>
      </div>
      {reading && <p role="status" className="text-muted-foreground">Lecture de la zone en cours…</p>}
      {review && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
          <section aria-label="Original du PDF" className="min-w-0 space-y-2">
            <h3 className="font-medium">Original - page {review.page}</h3>
            <TabularPdfRegionOriginal canvas={canvas} box={review.box} page={review.page} />
          </section>
          <section className="min-w-0 space-y-2" aria-label="Vérification du tableau">
            <h3 ref={heading} tabIndex={-1} className="font-medium">Cellules relevées</h3>
            <p className="text-sm text-muted-foreground">{review.method === "ocr" ? "Reconnaissance OCR" : "Couche texte du PDF"}</p>
            {Boolean(review.uncertainCells?.length) && <p className="text-sm text-warning">Vérifiez les fragments signalés dans les cellules.</p>}
            <TabularPdfRegionCells headers={review.headers} rows={review.rows} uncertainCells={review.uncertainCells} disabled={disabled}
              onHeaderChange={(column, value) => {
                setError("");
                setReview(prior => prior && { ...prior, headers: prior.headers.map((cell, index) => index === column ? value : cell) });
              }}
              onCellChange={(row, column, value) => {
                setError("");
                setReview(prior => {
                  if (!prior) return prior;
                  const rows = [...prior.rows];
                  rows[row] = [...rows[row]];
                  rows[row][column] = value;
                  return { ...prior, rows };
                });
              }} />
          </section>
        </div>
      )}
    </DialogBody>
    <DialogFooter>
      <Button type="button" variant="ghost" onClick={onCancel}>Annuler</Button>
      {review ? <>
        <Button type="button" variant="outline" onClick={() => {
          clearReading();
          setBounds(emptyBounds);
          requestAnimationFrame(() => firstLimit.current?.focus());
        }}>Recommencer</Button>
        <Button type="button" disabled={disabled} onClick={confirm}>Valider cette zone</Button>
      </> : <>
        {reading && <Button type="button" variant="outline" onClick={() => {
          clearReading();
          requestAnimationFrame(() => readButton.current?.focus());
        }}>Annuler la lecture</Button>}
        <Button ref={readButton} type="button" disabled={!box || !currentPage || disabled} loading={reading}
          onClick={() => { void readZone(); }}>Lire la zone</Button>
      </>}
    </DialogFooter>
  </>;
}
