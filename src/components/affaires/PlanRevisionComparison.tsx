"use client";

import dynamic from "next/dynamic";
import { PlanViewport, type FrameControl } from "@/components/plan-traces/PlanNavigation";

import type { PDFPageProxy } from "pdfjs-dist";
import { createPlanPdfPair, type PlanPdfLocation } from "@/lib/takeoff/plan-pdf-client";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePdfPage, type PdfPageGeometry } from "@/components/takeoff/review/usePdfPage";
import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import type { IntakePlanRevisionImpact, IntakePlanRevisionNotice } from "@/lib/affaires/intake-plan-revisions";
import { alignRevision, inspectRevisionInk, revisionFrame, type ImagePoint, type RevisionZone } from "@/lib/affaires/plan-revision-overlay";
import { IDENTITY, type Affine } from "@/lib/cad/geometry";
import { useRevisionRegistration } from "./useRevisionRegistration";
import { DESIGN_TOKENS } from "@/lib/design-tokens";
import type { TransferContext } from "./RevisionMeasureTransfer";
import type { RevisionRaster } from "@/lib/affaires/revision-transfer";

// The transfer controls are used only after the two plans are aligned.
const RevisionMeasureTransfer = dynamic(
  () => import("./RevisionMeasureTransfer").then(module => module.RevisionMeasureTransfer),
  { loading: () => <p role="status">Chargement du report des mesures…</p> },
);

export type ComparisonPdf = { url: string; label: string; resolveUrl?: () => Promise<PlanPdfLocation> };
type Anchors = [ImagePoint, ImagePoint, ImagePoint, ImagePoint];
type ReviewOverlay = {
  initialAnchors: Anchors | null;
  confirmed: boolean;
  onConfirm?: (anchors: Anchors | null) => void;
  onInvalidate(): void;
};
type Mode = "diff" | "previous" | "current";
const registrationNumber = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
const MODES = { diff: "Superposition", previous: "Plan précédent", current: "Plan déposé" };

function useRevision(version: ComparisonPdf, page: number, canvas: RefObject<HTMLCanvasElement | null>, pair?: ReturnType<typeof createPlanPdfPair>) {
  const [scale, setScale] = useState(1);
  const read = usePdfPage({ canvas, scale, page, source: {
    key: version.url, pair, renderText: pair ? "outlines" : "screen", url: version.resolveUrl ?? (async () => version.url),
  } });
  useEffect(() => {
    if (read.size) setScale(Math.min(3, 1800 / Math.max(read.size.width, read.size.height)));
  }, [read.size]);
  return read;
}

function sameFrame(a: PdfPageGeometry | null, b: PdfPageGeometry | null) {
  return a && b && a.rotation === b.rotation && a.userUnit === b.userUnit && a.viewBox.every((v, i) => Math.abs(v - b.viewBox[i]) < 0.02);
}

function readInk(source: HTMLCanvasElement, matrix: Affine, width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Lecture des pixels indisponible.");
  ctx.fillStyle = "white"; ctx.fillRect(0, 0, width, height);
  ctx.setTransform(...matrix); ctx.drawImage(source, 0, 0);
  return ctx.getImageData(0, 0, width, height).data;
}

function PageNumber({ label, value, total, set }: { label: string; value: number; total: number | null; set(n: number): void }) {
  return <label className="flex min-w-0 items-center gap-2 text-sm"><span className="truncate" title={label}>{label}</span> <Input size="sm" aria-label={"Page de " + label} type="number" min={1} max={total ?? value} value={value}
    className="w-16 shrink-0 px-2" onChange={event => {
      const number = event.target.valueAsNumber;
      if (Number.isInteger(number) && number >= 1 && total && number <= total) set(number);
    }} /> <span className="whitespace-nowrap">/ {total ?? "…"}</span></label>;
}

/** Registration is visual. A common PDF page size does not establish a common drawing scale. */
function PrintedScaleNotice({ previous, current }: { previous: PDFPageProxy; current: PDFPageProxy }) {
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let active = true;
    async function read() {
      const { readPlanTexts } = await import("@/lib/takeoff/plan-pdf-client");
      const { cartoucheScale } = await import("@/lib/takeoff/vectors/scale");
      const ratios = await Promise.all([previous, current].map(async page => {
        const { texts } = await readPlanTexts(page);
        return cartoucheScale(texts).candidates;
      }));
      if (!active || new Set(ratios.flat()).size < 2) return;
      const label = (values: number[]) => values.length ? values.map(n => "1:" + n).join(", ") : "indéterminée";
      setNotice("Échelles imprimées à vérifier · " + label(ratios[0]) + " → " + label(ratios[1]) +
        ". Placez les deux repères dans la même vue. Le calage visuel ne valide pas les longueurs des autres zones.");
    }
    void read().catch(() => undefined);
    return () => { active = false; };
  }, [previous, current]);
  return notice ? <p className="rounded-control bg-surface-subtle p-2 text-xs">{notice}</p> : null;
}

export function PlanPdfComparison({ previous, current, transfer, review }: { previous: ComparisonPdf; current: ComparisonPdf;
  transfer?: Omit<TransferContext,"previousPage"|"currentPage"|"oldHash"|"newHash"|"targetGeometry">;
  review?: Omit<ReviewOverlay, "onConfirm"> & { before: number; after: number;
    onPages(before: number, after: number): void; onConfirm?: (before: number, after: number, anchors: Anchors | null) => void };
}) {
  const [beforePage, setBefore] = useState(1), [afterPage, setAfter] = useState(1);
  const before = review?.before ?? beforePage, after = review?.after ?? afterPage;
  const oldCanvas = useRef<HTMLCanvasElement>(null), newCanvas = useRef<HTMLCanvasElement>(null);
  const [pair] = useState(createPlanPdfPair);
  const old = useRevision(previous, before, oldCanvas, pair), next = useRevision(current, after, newCanvas, pair);
  const ready = old.painted && next.painted;
  return <div className="grid min-h-0 min-w-0 gap-2 overflow-auto text-sm">
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-2">
      <PageNumber label={previous.label} value={before} total={old.pageCount} set={page => review ? review.onPages(page, after) : setBefore(page)} />
      <PageNumber label={current.label} value={after} total={next.pageCount} set={page => review ? review.onPages(before, page) : setAfter(page)} />
    </div>
    {ready && old.pdfPage && next.pdfPage && <PrintedScaleNotice key={[previous.url, before, current.url, after].join("/")}
      previous={old.pdfPage} current={next.pdfPage} />}
    <canvas hidden ref={oldCanvas} /><canvas hidden ref={newCanvas} />
    {old.currentFailure || next.currentFailure ? <p role="alert">Impossible d’ouvrir le PDF de {old.currentFailure ? previous.label : current.label}.</p>
      : ready && oldCanvas.current && newCanvas.current
        ? <RevisionOverlay key={[previous.url, before, current.url, after].join("/")} older={oldCanvas.current} newer={newCanvas.current}
          matched={!!sameFrame(old.geometry, next.geometry)}
          transfer={transfer ? {...transfer,previousPage:before,currentPage:after,oldHash:old.contentHash,newHash:next.contentHash,targetGeometry:next.geometry} : undefined}
          review={review ? { ...review, onConfirm: review.onConfirm ? anchors => review.onConfirm?.(before, after, anchors) : undefined } : undefined} />
        : <p role="status">Lecture des deux pages…</p>}
  </div>;
}

export function PlanPdfSingle({ pdf, page, onPage, onConfirm, framing }: {
  framing?: Omit<FrameControl, "ready">;
  pdf: ComparisonPdf; page: number; onPage(page: number): void; onConfirm?: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const read = useRevision(pdf, page, canvas);
  return <div className="grid gap-4">
    <PageNumber label={pdf.label} value={page} total={read.pageCount} set={onPage} />
    {read.currentFailure ? <p role="alert">Impossible d’ouvrir le PDF de {pdf.label}.</p>
      : !read.painted ? <p role="status">Lecture de la page…</p> : null}
    <PlanViewport label={pdf.label} framing={framing && { ...framing, ready: read.painted }}>
      <canvas hidden={!read.painted} ref={canvas} role="img" aria-label={pdf.label} className="h-auto! w-full!" />
    </PlanViewport>
    {read.painted && onConfirm ? <Button variant="outline" className="justify-self-start" onClick={onConfirm}>Utiliser cette page</Button> : null}
  </div>;
}

function registration(anchors: Anchors, older: HTMLCanvasElement, newer: HTMLCanvasElement) {
  const [oldA, newA, oldB, newB] = anchors.map((point, index) => {
    const side = index % 2 === 0 ? older : newer;
    return { x: point.x * side.width, y: point.y * side.height };
  });
  const fit = alignRevision(oldA, newA, oldB, newB);
  if (!fit) return null;
  // Reopening the stored fractional landmarks must recover an integer shift exactly: a tiny
  // floating-point error would otherwise add a whole row/column to the union of both pages.
  const snap = (value: number) => Math.abs(value - Math.round(value)) < 1e-9 ? Math.round(value) : value;
  return [snap(fit[0]), snap(fit[1]), snap(fit[2]), snap(fit[3]), snap(fit[4]), snap(fit[5])] satisfies Affine;
}

function RevisionOverlay({ older, newer, matched, transfer, review }: {
  older: HTMLCanvasElement; newer: HTMLCanvasElement; matched: boolean; transfer?: TransferContext; review?: ReviewOverlay;
}) {
  const [placed, setPlaced] = useState<Anchors | null>(review?.initialAnchors ?? null);
  const [mode, setMode] = useState<Mode>(matched || placed ? "diff" : "previous");
  const [anchors, setAnchors] = useState<ImagePoint[] | null>(null);
  const { search, reset, propose, confirm } = useRevisionRegistration(older, newer);
  const visibleAnchors = search.status === "proposed" ? search.result.anchors : placed;
  const matrix = useMemo(() => visibleAnchors ? registration(visibleAnchors, older, newer) : null, [visibleAnchors, older, newer]);
  const [coordinates, setCoordinates] = useState({ x: "", y: "" });
  const [error, setError] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const [comparison, setComparison] = useState<{ raster: RevisionRaster & { newer: Affine }; zones: RevisionZone[]; raw: boolean; fit: Affine | null } | null>(null);
  const [raw, setRaw] = useState(false);
  const transformed = matrix && (matrix[0] !== 1 || matrix[1] !== 0);
  const [showLandmarks, setShowLandmarks] = useState(false);
  const [selectedZone, setSelectedZone] = useState<RevisionZone | null>(null);
  const shown = anchors ? (anchors.length % 2 === 0 ? "previous" : "current") : mode === "diff" && !matched && !matrix ? "previous" : mode;
  const aligned = comparison && comparison.fit === matrix && shown === "diff" ? comparison : null;
  const result = aligned?.raw === raw ? aligned : null;
  const awaitingDecision = search.status === "proposed" || search.status === "working" || search.status === "unavailable";
  useEffect(() => {
    const target = canvas.current, ctx = target?.getContext("2d");
    if (!target || !ctx) return;
    const controller = new AbortController();
    async function paint(target: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
      // Toggling edge smoothing must not unmount a transfer prepared for the same fit.
      setComparison(previous => shown === "diff" && previous?.fit === matrix ? previous : null);
      setSelectedZone(null); setError("");
      if (shown !== "diff") {
        const source = shown === "previous" ? older : newer;
        target.width = source.width; target.height = source.height;
        ctx.drawImage(source, 0, 0);
        const first = anchors?.[shown === "previous" ? 0 : 1];
        if (first) { ctx.strokeStyle = DESIGN_TOKENS.brandBlue; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(first.x * source.width, first.y * source.height, 6, 0, 2 * Math.PI); ctx.stroke(); }
        return;
      }
      if (!matched && !matrix) return;
      const frame = revisionFrame(older, newer, matrix ?? IDENTITY);
      target.width = frame.width; target.height = frame.height;
      const image = ctx.createImageData(frame.width, frame.height);
      const changes = new Uint8Array(frame.width*frame.height);
      const diff = await inspectRevisionInk(readInk(older, frame.older, frame.width, frame.height),
        readInk(newer, frame.newer, frame.width, frame.height), image.data, changes, frame.width, frame.height, controller.signal, !!transformed && !raw);
      if (!diff || controller.signal.aborted) return;
      ctx.putImageData(image, 0, 0);
      setComparison({raster: {...frame, changes}, zones: diff.zones, raw, fit: matrix});
    }
    void paint(target, ctx).catch(() => {
      if (!controller.signal.aborted) {
        setComparison(null);
        setError("Impossible de produire la superposition de ces deux pages.");
      }
    });
    return () => controller.abort();
  }, [older, newer, shown, matched, anchors, matrix, transformed, raw]);
  function place(point: ImagePoint) {
    if (!anchors) return;
    const points = [...anchors, point];
    if (points.length === 4) {
      const positions: Anchors = [points[0], points[1], points[2], points[3]];
      const fit = registration(positions, older, newer);
      if (!fit) { setError("Choisissez deux repères plus éloignés."); setAnchors(points.slice(0, 2)); return; }
      setPlaced(positions); setMode("diff"); setAnchors(null);
    } else setAnchors(points);
    setError(""); setCoordinates({ x: "", y: "" });
  }
  const proposal = search.status === "proposed" ? search.result : null;
  const hasAlignment = !!matrix || !!review?.confirmed;
  const toolbar = useRef<HTMLDivElement>(null);
  const manual = <Button variant="outline" size="sm" onClick={() => {
    toolbar.current?.focus();
    reset(); review?.onInvalidate(); setAnchors([]); setCoordinates({ x: "", y: "" }); setError("");
  }}>Recaler sur deux repères</Button>;
  const auto = <Button size="sm" variant="outline" onClick={() => {
    toolbar.current?.focus();
    review?.onInvalidate(); setMode("diff"); propose();
  }}>Proposer un calage</Button>;
  return <>
    <div ref={toolbar} tabIndex={-1} role="group" aria-label="Affichage et calage" className="flex flex-wrap items-center gap-2">
      {!anchors && <NativeSelect size="sm" wrapperClassName="w-auto" aria-label="Afficher le plan" value={shown} onChange={event => setMode(event.target.value as Mode)}>
        {Object.entries(MODES).map(([value,label]) => <option key={value} value={value} disabled={value === "diff" && !matched && !matrix}>{label}</option>)}
      </NativeSelect>}
      {anchors ? <Button variant="outline" size="sm" onClick={() => { setAnchors(null); setError(""); }}>Annuler le calage</Button>
        : proposal ? <>
          {shown === "diff" ? <Button size="sm" disabled={!result} onClick={() => {
            toolbar.current?.focus();
            setPlaced(proposal.anchors); confirm(); review?.onConfirm?.(proposal.anchors);
          }}>Confirmer le calage proposé</Button>
            : <Button size="sm" onClick={() => setMode("diff")}>Vérifier la superposition</Button>}
          <Button size="sm" variant="ghost" aria-label="Écarter la proposition" onClick={() => { toolbar.current?.focus(); reset(); }}>Écarter</Button>
        </> : search.status === "working" ? <p role="status">Recherche de repères communs…</p>
        : search.status === "unavailable" ? <>
          {manual}
          {matched && <Button size="sm" variant="ghost" onClick={() => {
            setPlaced(null); reset(); setMode("diff");
          }}>Revenir aux cadres d’origine</Button>}
        </> : !hasAlignment ? <>{auto}{manual}</> : null}
      {!awaitingDecision && result && (review?.confirmed || (!review && search.status === "confirmed")) &&
        <p role="status" className="font-medium text-success">{review ? "Pages et calage confirmés." : "Calage confirmé pour ces deux pages."}</p>}
    </div>
    {search.status === "unavailable" ? <p role="status">Calage incertain. Placez deux repères communs pour vérifier les écarts.</p>
      : !matched && !matrix && !anchors && !awaitingDecision && <p>Les cadres des pages diffèrent. Calez les plans pour les superposer.</p>}
    {proposal && shown === "diff" && <p role="status" className="font-medium">Vérifiez que les traits communs se superposent avant de confirmer.</p>}
    {anchors && <fieldset className="flex flex-wrap items-end gap-2">
      <legend>Repère {Math.floor(anchors.length / 2) + 1} sur le {MODES[shown].toLowerCase()}. Cliquez sur le plan ou saisissez sa position.</legend>
      {(["x", "y"] as const).map(axis => <label key={axis}>{axis.toUpperCase()} (%) <Input size="sm" className="w-20" type="number" step="any" min={0} max={100}
        value={coordinates[axis]} onChange={event => setCoordinates({ ...coordinates, [axis]: event.target.value })} /></label>)}
      <Button variant="outline" size="sm" disabled={Object.values(coordinates).some(v => !v.trim() || !Number.isFinite(+v) || +v < 0 || +v > 100)}
        onClick={() => place({ x: +coordinates.x / 100, y: +coordinates.y / 100 })}>Placer le repère</Button>
    </fieldset>}
    {shown === "diff" && <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <p role="status">{error ? null : result ? result.zones.length ? "Différences visibles à cette résolution." : "Aucune différence visible à cette résolution." : "Comparaison en cours…"}</p>
        {transformed && <span className="text-muted-foreground">
          {registrationNumber.format(Math.atan2(matrix[1], matrix[0]) * 180 / Math.PI)}° · {registrationNumber.format(Math.hypot(matrix[0], matrix[1]) * 100)} % · {raw ? "Écarts bruts" : "Bords atténués"}
        </span>}
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span><span className="font-semibold text-success">Vert</span> · ajouté</span>
        <span><span className="font-semibold text-brand-orange">Orange</span> · retiré</span>
        <span><span className="font-semibold text-violet">Violet</span> · couleur modifiée</span>
        <span>Gris · commun</span>
      </p>
    </>}
    {error && <p role="alert">{error}</p>}
    <PlanViewport label="Comparaison des plans">
      {showLandmarks && visibleAnchors && result && [visibleAnchors[1], visibleAnchors[3]].map((point, index) => {
        const [a,b,c,d,e,f] = result.raster.newer;
        const x = point.x * newer.width, y = point.y * newer.height;
        return <span key={index} aria-label={`Repère ${index+1}`} className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded-full border bg-background px-1 text-xs font-bold"
          style={{ left: `${100 * (a*x + c*y + e) / result.raster.width}%`, top: `${100 * (b*x + d*y + f) / result.raster.height}%` }}>{index+1}</span>;
      })}
      {result && selectedZone && result.zones.includes(selectedZone) && <span aria-hidden="true" className="pointer-events-none absolute border-2 border-dashed border-current"
        style={{ left: `${100 * selectedZone.left / result.raster.width}%`, top: `${100 * selectedZone.top / result.raster.height}%`,
          width: `${100 * (selectedZone.right-selectedZone.left) / result.raster.width}%`, height: `${100 * (selectedZone.bottom-selectedZone.top) / result.raster.height}%` }} />}
      <canvas ref={canvas} role="img" aria-label={MODES[shown]}
      className="block h-auto w-full" onClick={event => {
        if (!anchors) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width && rect.height) place({ x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height });
      }} />
    </PlanViewport>
    {result && result.zones.length > 0 && <Disclosure label="Localiser les écarts" count={result.zones.length} folds={result.zones.length > 3}>
      <fieldset className="flex flex-wrap items-center gap-2">
      <legend className="sr-only">Localiser les écarts sur la superposition</legend>
      {result.zones.map(zone => <Button key={`${zone.row}-${zone.column}`} size="sm" variant={selectedZone === zone ? "secondary" : "outline"} aria-pressed={selectedZone === zone}
        onClick={() => setSelectedZone(selectedZone === zone ? null : zone)}>
        {[["Haut gauche", "Haut centre", "Haut droit"], ["Milieu gauche", "Centre", "Milieu droit"], ["Bas gauche", "Bas centre", "Bas droit"]][zone.row][zone.column]}
        {" · "}{[zone.additions && "ajout", zone.removals && "retrait", zone.recolored && "couleur"].filter(Boolean).join(", ")}
      </Button>)}
    </fieldset>
    </Disclosure>}
    {!awaitingDecision && result && review?.onConfirm && !review.confirmed && !error &&
      <Button variant="outline" className="justify-self-start" onClick={() => review.onConfirm?.(placed)}>Confirmer les pages et le calage</Button>}
    {!anchors && hasAlignment && search.status !== "working" && search.status !== "unavailable" &&
      <Disclosure label="Réglages du calage" contentClassName="grid gap-2 pt-2">
        {shown === "diff" && transformed && <p className="text-muted-foreground">
          La rotation et la taille ne changent que l’affichage. Les écarts bruts incluent les décalages d’un pixel au bord des traits.
        </p>}
        <div className="flex flex-wrap gap-2">
          {visibleAnchors && shown === "diff" && <Button size="sm" variant={showLandmarks ? "secondary" : "outline"} aria-pressed={showLandmarks}
            onClick={() => setShowLandmarks(value => !value)}>Voir les deux repères</Button>}
          {shown === "diff" && transformed && <Button size="sm" variant={raw ? "secondary" : "outline"} aria-pressed={raw}
            onClick={() => setRaw(value => !value)}>Voir les écarts bruts</Button>}
          {!proposal && auto}
          {manual}
          {!proposal && matrix && <Button variant="ghost" size="sm" onClick={() => {
            toolbar.current?.focus();
            reset(); review?.onInvalidate(); setPlaced(null); setMode(matched ? "diff" : "previous");
          }}>Réinitialiser le calage</Button>}
        </div>
      </Disclosure>}
    {shown === "diff" && !anchors && !awaitingDecision && aligned && transfer && <RevisionMeasureTransfer key={(matrix ?? IDENTITY).join(",")} context={transfer}
      raster={aligned.raster} registration={matrix ?? IDENTITY} source={older} target={newer} />}
  </>;
}

export function PlanRevisionComparison({ projectId, documentId, name, notice, canManage = false, impacts = [] }: {
  projectId: string; documentId: string; name: string; notice: IntakePlanRevisionNotice; canManage?: boolean; impacts?: readonly IntakePlanRevisionImpact[];
}) {
  const [open, setOpen] = useState(false);
  const versionOnly = notice.kind === "dalux_version";
  const caption = (name: string, index: string, version?: string) => name + (versionOnly ? "" : " · indice " + index)
    + (version ? " · version Dalux " + version : "");
  const [selectedId,setSelectedId]=useState(notice.previousDocumentId);
  const copies=[{documentId:notice.previousDocumentId,name:notice.previousName,revision:notice.previousRevision,version:notice.dalux?.previousVersion},...(notice.previousCopies??[])];
  const selected=copies.find(copy=>copy.documentId===selectedId)??copies[0];
  const title = versionOnly ? "Comparer les versions Dalux" : "Comparer les indices";
  return <>
    <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{title}</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent size="plan" className="overflow-auto"><DialogHeader><DialogTitle>{title}</DialogTitle>
        <DialogDescription>Superposition des deux PDF déposés dans l’affaire.</DialogDescription></DialogHeader>
        {copies.length>1&&<label>Plan de référence<NativeSelect value={selected.documentId} onChange={event=>setSelectedId(event.target.value)}>{copies.map(copy=><option value={copy.documentId} key={copy.documentId}>{caption(copy.name,copy.revision,copy.version)}</option>)}</NativeSelect></label>}
        {open && <PlanPdfComparison key={selected.documentId} previous={{ label: caption(selected.name, selected.revision, selected.version),
          url: affaireIntakeFileUrl(projectId, selected.documentId, "preview") }}
          current={{ label: caption(name, notice.currentRevision, notice.dalux?.currentVersion), url: affaireIntakeFileUrl(projectId, documentId, "preview") }}
          transfer={{projectId,canManage,currentId:documentId,previousId:selected.documentId,currentUrl:affaireIntakeFileUrl(projectId,documentId,"preview"),name,impacts}} />}
      </DialogContent>
    </Dialog>
  </>;
}
