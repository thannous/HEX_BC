"use client";

import { usePlanNavigation, PlanNavigationControls, planViewportClass } from "@/components/plan-traces/PlanNavigation";

import { createPortal } from "react-dom";
import { useEffect, useId, useRef, useState, type RefObject, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

import { getTakeoffPreparationSourcePreviewAction, proposeTakeoffPlanAreaAction, readPlanAreaOfferAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { usePdfPage } from "@/components/takeoff/review/usePdfPage";
import { svgPointsOf } from "@/components/takeoff/plan-overlay-geometry";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { actionErrorMessage } from "@/lib/http/action-refusal";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { areasForPlan, MAX_TAKEOFF_AREA_POINTS, MAX_TAKEOFF_PLAN_AREAS, takeoffPlanAreaSchema, type TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import type { ScopeInstruction } from "@/lib/affaires/scope-instruction";
import { canOutlinePage, retainedContour } from "./preparation-scope";
import { outlineTarget } from "@/lib/takeoff/scope-restrictions";
import { sheetPointIn } from "@/lib/takeoff/plan-pointer-arbitration";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";

import type { PreparationSourceOption } from "./TakeoffPreparationFields";

type Props = {
  projectId: string;
  instruction?: ScopeInstruction;
  openOnMount?: boolean;
  plans: PreparationSourceOption[];
  sources?: PreparationSourceOption[];
  areas: readonly TakeoffPlanArea[];
  disabled: boolean;
  onChange: (areas: TakeoffPlanArea[]) => void;
};

const closest = (value: number) => Math.max(0, Math.min(1, value));
const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as const;

/** Removing the last inclusion broadens the measurement to the rest of its
 * page. Show that change before making it, from either list of contours. */
export function RemovePlanArea({ area, areas, disabled, onRemove }: {
  area: TakeoffPlanArea;
  areas: readonly TakeoffPlanArea[];
  disabled: boolean;
  onRemove: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const others = areas.filter(entry => entry.id !== area.id && entry.document_id === area.document_id &&
    entry.source_sha256 === area.source_sha256 && entry.page === area.page);
  const expands = area.mode === "exclude" || !others.some(entry => entry.mode === "include");
  if (confirming && expands) return <div className="flex basis-full flex-wrap items-center gap-2 text-sm">
    <span role="status" className="text-warning">{area.mode === "exclude"
      ? `L’exclusion « ${area.label} » ne s’appliquera plus à la page ${area.page}.`
      : `La page ${area.page} sera mesurée en entier${others.length ? ", sauf les exclusions" : ""}.`}</span>
    <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setConfirming(false)}>Annuler</Button>
    <Button type="button" size="sm" disabled={disabled} onClick={onRemove}>Confirmer le retrait</Button>
  </div>;
  return <Button type="button" size="sm" variant="ghost" disabled={disabled}
    aria-label={`Retirer le tracé de ${area.label}, page ${area.page}`}
    onClick={() => expands ? setConfirming(true) : onRemove()}>Retirer</Button>;
}

export function TakeoffPlanAreas({ projectId, plans, sources = plans, areas, disabled, onChange, instruction, openOnMount }: Props) {
  const [selection, setSelection] = useState<{ area: TakeoffPlanArea | null } | null>(() => {
    if (!openOnMount || !plans.length) return null;
    const retained = areas.filter(area => plans.some(plan => retainedContour(plan, area)));
    const existing = retained.find(area => area.mode === "include");
    const pending = plans.find(plan => plan.plan_scope === "zone" &&
      !retained.some(area => area.document_id === plan.document_id && area.mode === "include"));
    if (existing && !pending) return { area: existing };
    return areas.length < MAX_TAKEOFF_PLAN_AREAS ? { area: null } : null;
  });
  return <section className="space-y-4" aria-label="Zones délimitées sur plan">
    <h4 className="text-sm font-semibold">Zones délimitées sur plan</h4>
    <p className="takeoff-prep-note">Un tracé ne limite que sa page. Les autres pages de mesure sont prises en entier, hors exclusions.</p>
    {areas.length > 0 && <ul className="space-y-2">
      {areas.map((area) => {
        const plan = plans.find((candidate) => candidate.document_id === area.document_id);
        const current = plan && retainedContour(plan, area);
        return <li key={area.id} className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border px-4 py-2">
          <svg aria-hidden="true" viewBox="0 0 100 100" className="size-12 shrink-0 rounded border border-border text-primary">
            <polygon points={svgPointsOf(area.outline, 100, 100)} fill="currentColor" fillOpacity={0.15} stroke="currentColor" strokeWidth={3} />
          </svg>
          <div className="min-w-0 flex-1">
            <p className="wrap-anywhere font-medium">{area.label} · {!current ? "Contour à vérifier" : area.mode === "include" ? "À mesurer" : "À exclure"}</p>
            <p className="wrap-anywhere text-xs text-muted-foreground">{sources.find(source => source.document_id === area.document_id)?.document_name ?? "Plan retiré"} · p. {area.page}</p>
          </div>
          {!disabled && <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={!plan || !canOutlinePage(plan, area.page) || (!!plan.pages.length && !plan.pages.includes(area.page))} aria-label={`Modifier la zone ${area.label}`} onClick={() => setSelection({ area })}>Modifier</Button>
            {current ? <RemovePlanArea area={area} areas={areas} disabled={disabled}
              onRemove={() => onChange(areas.filter(entry => entry.id !== area.id))} />
              : <Button type="button" size="sm" variant="ghost" aria-label={`Retirer la zone ${area.label}`}
                onClick={() => onChange(areas.filter(entry => entry.id !== area.id))}>Retirer</Button>}
          </div>}
        </li>;
      })}
    </ul>}
    {plans.length === 0 ? <p className="takeoff-prep-note">Retenez un plan PDF à mesurer pour tracer une zone.</p> : null}
    {!disabled && <>
      <Button type="button" size="sm" variant="outline" disabled={!plans.length || areas.length >= MAX_TAKEOFF_PLAN_AREAS}
        onClick={() => setSelection({ area: null })}>Délimiter une zone</Button>
      {selection && <PlanAreaDialog projectId={projectId} plans={plans} areas={areas} area={selection.area}
        instruction={instruction} include={Boolean(openOnMount || instruction?.mode === "areas")}
        onClose={() => setSelection(null)} onSave={(area, keepOpen) => {
          onChange([...areas.filter((entry) => entry.id !== area.id), area]);
          if (!keepOpen) setSelection(null);
        }} />}
    </>}
  </section>;
}

export function PlanAreaDialog({ projectId, plans, areas, area, onClose, onSave, include, instruction, initialTarget }: Pick<Props, "projectId" | "plans" | "areas" | "instruction"> & {
  include: boolean;
  initialTarget?: { document_id: string; page: number };
  area: TakeoffPlanArea | null;
  onClose: () => void;
  onSave: (area: TakeoffPlanArea, keepOpen?: boolean) => void;
}) {
  const [target] = useState(() => {
    if (initialTarget) return initialTarget;
    if (!area && include) {
      for (const plan of [...plans].sort((a, b) => Number(b.plan_scope === "zone") - Number(a.plan_scope === "zone"))) {
        const { page } = outlineTarget(plan, areas.filter(entry => retainedContour(plan, entry)));
        if (page) return { document_id: plan.document_id, page };
      }
    }
    return area;
  });
  const [documentId, setDocumentId] = useState(target?.document_id ?? plans[0]?.document_id ?? "");
  const selected = plans.find((source) => source.document_id === documentId);
  const [pageText, setPageText] = useState(String(target?.page ?? (selected && outlineTarget(selected, []).page) ?? 1));
  const [label, setLabel] = useState(area?.label ?? "");
  const [mode, setMode] = useState<TakeoffPlanArea["mode"]>(area?.mode ?? (include ? "include" : "exclude"));
  const page = Number(pageText);
  const otherInclusions = areas.some(entry => entry.id !== area?.id && entry.document_id === documentId
    && entry.page === page && entry.mode === "include" && selected && retainedContour(selected, entry));
  const validPage = selected && Number.isSafeInteger(page) && page > 0
    && page <= (selected.sealed_page_count ?? selected.page_count ?? Infinity)
    && canOutlinePage(selected, page)
    && (selected.pages.length === 0 || selected.pages.includes(page));
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent size="plan">
      <DialogHeader>
        <DialogTitle>Délimiter une zone sur le plan</DialogTitle>
        <DialogDescription>{instruction && <strong className="block wrap-anywhere">{instruction.text}</strong>}
          Placez les sommets, ajustez le contour et retenez le périmètre de cette page.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="min-w-0 space-y-1 text-sm"><span>Plan</span>
          <NativeSelect disabled={!!area} value={documentId} onChange={(event) => {
            const source = plans.find(({ document_id }) => document_id === event.target.value);
            setDocumentId(event.target.value);
            setPageText(String((source && outlineTarget(source, []).page) ?? 1));
          }}>
            {!selected && <option value="">Choisir un plan</option>}
            {plans.map((plan) => <option key={plan.document_id} value={plan.document_id}>{plan.document_name}</option>)}
          </NativeSelect>
        </label>
        <label className="min-w-0 space-y-1 text-sm"><span>Page du plan</span>
          {selected?.pages.length ? <NativeSelect disabled={!!area} value={pageText} onChange={(event) => setPageText(event.target.value)}>
            {!validPage && <option value={pageText}>Page retirée</option>}
            {selected.pages.map((entry) => <option key={entry} disabled={!canOutlinePage(selected, entry)}>{entry}</option>)}
          </NativeSelect> : <Input type="number" disabled={!!area} min={1} max={selected?.sealed_page_count ?? selected?.page_count ?? undefined} value={pageText} onChange={(event) => setPageText(event.target.value)} />}
        </label>
        <label className="min-w-0 space-y-1 text-sm"><span>Nom de la zone</span><Input value={label} maxLength={80} onChange={(event) => setLabel(event.target.value)} /></label>
      </div>
      {selected && validPage ? <PlanAreaDrawing key={`${documentId}:${page}:${selected.source_version}`}
        projectId={projectId} documentId={documentId} page={page} label={label} mode={mode} existing={area}
        areas={areas} onSave={(entry, keepOpen) => {
          onSave(entry, keepOpen);
          if (keepOpen) setLabel("");
        }} onMode={setMode} otherInclusions={otherInclusions} /> : <p className="text-sm">Choisissez une page à mesurer. Les vues de recoupement ne nécessitent aucun tracé.</p>}
    </DialogContent>
  </Dialog>;
}

export type AreaToolProps = {
  onDirty?: (value: boolean) => void;
  onMode: (mode: TakeoffPlanArea["mode"]) => void;
  otherInclusions: boolean;
  projectId: string;
  documentId: string;
  page: number;
  label: string;
  mode: TakeoffPlanArea["mode"];
  existing: TakeoffPlanArea | null;
  areas: readonly TakeoffPlanArea[];
  onSave: (area: TakeoffPlanArea, keepOpen?: boolean) => void;
};

function PlanAreaDrawing(props: AreaToolProps) {
  const { projectId, documentId, page } = props;
  const [zoom, setZoom] = useState(1);
  const [fittedScale, setFittedScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const detailCanvas = useRef<HTMLCanvasElement>(null);
  const spareDetailCanvas = useRef<HTMLCanvasElement>(null);
  const cancel = useRef<(() => void) | null>(null);
  const source = { key: documentId, url: async () => unwrapTakeoffActionResult(await getTakeoffPreparationSourcePreviewAction({ projectId, documentId })).url };
  const scale = zoom * fittedScale;
  const plan = usePdfPage({ canvas, detailCanvas, spareDetailCanvas, frame, page, source, scale, offset });
  const { size } = plan;
  const navigation = usePlanNavigation({ frame, sheet: canvas, zoom, setZoom, min: 1, max: 16,
    cancelTool: () => {
      cancel.current?.();
    },
  });
  useEffect(() => {
    const node = frame.current;
    if (!size || !node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.floor(entry.contentRect.width);
      const height = Math.floor(entry.contentRect.height);
      if (width > 0 && height > 0) setFittedScale(Math.min(width / size.width, height / size.height));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [size]);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return <div className="flex min-h-0 flex-col gap-2">
    <div ref={frame} {...navigation.viewport} aria-label="Vue du périmètre" role="region"
      className={planViewportClass + " h-[72dvh] min-h-56 rounded-control border border-border bg-surface-subtle"}
      onScroll={(event) => setOffset({ x: -event.currentTarget.scrollLeft, y: -event.currentTarget.scrollTop })}>
      <div ref={setHost} className="relative mx-auto w-max">
          <canvas aria-hidden ref={canvas} className="block max-w-none" />
          <canvas aria-hidden ref={detailCanvas} hidden className="pointer-events-none absolute" />
          <canvas aria-hidden ref={spareDetailCanvas} hidden className="pointer-events-none absolute" />
      </div>
    </div>
    <PlanAreaTool {...props} canvas={canvas} plan={plan} scale={scale} navigation={navigation} cancel={cancel} host={host} />
  </div>;
}

/** Both the brief and the plan review use the same normalized geometry and version checks. */
export function PlanAreaTool({ projectId, documentId, page, label, mode, existing, areas, onSave, onMode, otherInclusions,
  canvas, plan, scale, navigation, cancel, host, panel, onCancel, onDirty }: AreaToolProps & {
  canvas: RefObject<HTMLCanvasElement | null>;
  host: HTMLElement | null;
  plan: ReturnType<typeof usePdfPage>;
  scale: number;
  navigation: ReturnType<typeof usePlanNavigation>;
  cancel: RefObject<(() => void) | null>;
  panel?: boolean;
  onCancel?: () => void;
}) {
  const pointer = useRef<HTMLButtonElement>(null);
  const helpId = useId();
  const [shape, setShape] = useState<"Polygone" | "Rectangle">("Polygone");
  const { size, painted, contentHash } = plan;
  const [outline, setOutline] = useState<PlanTracePoint[] | null>(null);
  const [cursor, setCursor] = useState({ x: 0.5, y: 0.5 });
  const [sourceHash, setSourceHash] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [proposalMessage, setProposalMessage] = useState("");
  type Offer = Extract<Awaited<ReturnType<typeof readPlanAreaOfferAction>>, { ok: true }>["data"];
  const [review, setReview] = useState<{ key: string; data: Offer } | null>(null);
  const offerKey = JSON.stringify([projectId, documentId, page, sourceHash, label]);
  const preview = review?.key === offerKey ? review.data : null;
  const [proposing, setProposing] = useState(false);
  const currentLabel = useRef(label);
  currentLabel.current = label;
  const [saving, setSaving] = useState(false);
  const drag = useRef<{ id: number; before: PlanTracePoint[] | null } | null>(null);
  useEffect(() => {
    cancel.current = () => {
      if (drag.current) setOutline(drag.current.before);
      drag.current = null;
    };
    return () => { cancel.current = null; };
  }, [cancel]);
  useEffect(() => {
    if (sourceHash || !painted || !contentHash) return;
    let active = true;
    void contentHash().then((hash) => { if (active) setSourceHash(hash); }, () => {
      if (active) setError("Impossible de vérifier la version du plan.");
    });
    return () => { active = false; };
  }, [contentHash, painted, sourceHash]);
  const samePage = existing?.document_id === documentId && existing.page === page;
  const matchingOriginal = samePage && sourceHash === existing?.source_sha256;
  const points = outline ?? (matchingOriginal ? existing.outline : []);
  const areasHere = areasForPlan(areas, documentId, sourceHash).filter((area) => area.page === page && area.id !== existing?.id);
  const schemaCandidate = (id: string) => takeoffPlanAreaSchema.safeParse({ id, document_id: documentId, source_sha256: sourceHash, page, label, mode, outline: points });
  const canSave = schemaCandidate(existing?.id ?? "00000000-0000-4000-8000-000000000000").success;
  const attributes = (list: readonly PlanTracePoint[]) => svgPointsOf(list, size!.width, size!.height);

  function locate(event: Pick<MouseEvent, "clientX" | "clientY">) {
    const bounds = canvas.current?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return cursor;
    return sheetPointIn(bounds, event);
  }
  function move(event: KeyboardEvent<HTMLButtonElement>, index?: number) {
    const step = directions[event.key as keyof typeof directions];
    if (index !== undefined && (event.key === "Delete" || event.key === "Backspace")) {
      event.preventDefault();
      setOutline(points.filter((_, position) => position !== index));
      return;
    }
    if (!step || !size) return;
    event.preventDefault();
    const current = index === undefined ? cursor : points[index]!;
    const speed = event.shiftKey ? 12 : 2;
    const next = { x: closest(current.x + step[0] * speed / size.width), y: closest(current.y + step[1] * speed / size.height) };
    if (index === undefined) setCursor(next);
    else setOutline(points.map((point, position) => index === position ? next : point));
  }
  function shiftVertex(event: PointerEvent<HTMLButtonElement>, index: number) {
    if (event.pointerId !== drag.current?.id) return;
    const next = locate(event);
    setOutline(points.map((point, position) => index === position ? next : point));
  }
  useEffect(() => {
    if (outline?.length || (existing && outline) || mode !== (existing?.mode ?? "include")) onDirty?.(true);
  }, [outline, existing, mode, onDirty]);
  const atLimit = !existing && areas.length >= MAX_TAKEOFF_PLAN_AREAS;
  function save(keepOpen = false) {
    if (!sourceHash || saving || proposing || atLimit) return;
    const checked = schemaCandidate(existing?.id ?? crypto.randomUUID());
    if (!checked.success) return;
    if (keepOpen) {
      setOutline([]);
      setProposalMessage("");
      setReview(null);
      pointer.current?.focus({ preventScroll: true });
    } else setSaving(true);
    onSave(checked.data, keepOpen);
  }
  async function propose() {
    if (!sourceHash || !label.trim() || proposing || points.length) return;
    setProposing(true);
    setProposalMessage("");
    try {
      if (!preview) {
        setReview({ key: offerKey, data: unwrapTakeoffActionResult(await readPlanAreaOfferAction(projectId)) });
        return;
      }
      setReview(null);
      const { outline: suggestion } = unwrapTakeoffActionResult(await proposeTakeoffPlanAreaAction({ projectId, documentId, page, sourceHash, label, offer: preview.offer }));
      if (currentLabel.current !== label) return;
      if (suggestion) setOutline(suggestion);
      setProposalMessage(suggestion ? "Proposition de l’IA. Vérifiez les limites et ajustez les sommets avant de retenir."
        : "L’IA n’a pas pu délimiter cette zone. Vous pouvez tracer le contour sur le plan.");
    } catch (error) {
      setProposalMessage(actionErrorMessage(error, "La proposition est indisponible."));
    } finally {
      setProposing(false);
    }
  }
  const controls = <>
    <div className="flex flex-wrap gap-1">
      {(["Polygone", "Rectangle"] as const).map(tool => <Button key={tool} type="button" variant={shape === tool ? "outline" : "ghost"} size="sm"
        disabled={!!points.length} aria-pressed={shape === tool} onClick={() => setShape(tool)}>{tool}</Button>)}
    </div>
    <p id={helpId} className="text-sm text-muted-foreground">
      {navigation.hand ? "Faites glisser le plan. Désactivez Déplacer pour reprendre le tracé."
        : shape === "Rectangle" ? "Pointez deux coins opposés du rectangle." : "Cliquez pour placer un sommet ou faites glisser le plan pour vous déplacer. Au clavier, utilisez les flèches puis Entrée."}
      {" "}Pincez ou utilisez Ctrl/⌘ + molette pour zoomer.
    </p>
    <div className="flex flex-wrap items-center gap-4">
      <div role="group" aria-label="Règle du tracé" className="inline-flex gap-1 rounded-control border border-border bg-surface-subtle p-1">
        {(["include", "exclude"] as const).map(rule => <Button key={rule} type="button" size="sm"
          variant={mode === rule ? "outline" : "ghost"} aria-pressed={mode === rule}
          disabled={saving || proposing} onClick={() => onMode(rule)}>
          <span aria-hidden className={rule === "include" ? "size-3 rounded-control border-2 border-info bg-info/20"
            : "size-3 rounded-control border-2 border-dashed border-warning bg-warning/20"} />
          {rule === "include" ? "Inclure" : "Exclure"}
        </Button>)}
      </div>
      <p className="min-w-48 flex-1 text-sm text-muted-foreground" role="status">
        {mode === "include" || otherInclusions
          ? "Seules les zones incluses seront mesurées, déduction faite des exclusions."
          : "Toute la page sera mesurée, sauf les zones exclues."}
      </p>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {!panel && <PlanNavigationControls navigation={navigation} step={2} />}
      <Button type="button" size="sm" variant="outline" disabled={!points.length} onClick={() => setOutline(shape === "Rectangle" ? [] : points.slice(0, -1))}>Retirer le dernier sommet</Button>
      <Button type="button" size="sm" variant="ghost" disabled={!points.length} onClick={() => setOutline([])}>Redessiner</Button>
      <Button type="button" size="sm" variant="outline" disabled={!sourceHash || !label.trim() || proposing || points.length > 0}
        onClick={() => void propose()}>{proposing ? "Chargement…" : preview ? "Confirmer la demande de contour" : "Proposer un contour avec l’IA"}</Button>
      {preview && !points.length && <span role="status" className="text-sm">{preview.label}</span>}
    </div>
    {proposalMessage && <p role="status" className="text-sm">{proposalMessage}</p>}
    <p role="status" className="text-sm text-muted-foreground">{plan.currentFailure ? "Cette page ne peut pas être affichée."
      : error || (!sourceHash ? "Ouverture du plan…" : samePage && !matchingOriginal && outline === null
        ? "La version du plan a changé. Redessinez le contour." : `${points.length} sommet${points.length > 1 ? "s" : ""}`)}</p>
    {points.length >= 3 && !takeoffPlanAreaSchema.shape.outline.safeParse(points).success && <p role="alert" className="text-sm text-danger">Tracez un contour fermé dont les côtés ne se croisent pas.</p>}
    {areasHere.length > 0 && <ul aria-label="Zones retenues sur cette page" className="flex flex-wrap gap-2 text-xs">
      {areasHere.map(entry => <li key={entry.id} className={entry.mode === "include" ? "text-primary" : "text-warning"}>
        {entry.mode === "include" ? "Inclus" : "Exclu"} · {entry.label}
      </li>)}
    </ul>}
    {atLimit && <p role="status">Limite de tracés atteinte.</p>}
    <div className="flex flex-wrap justify-end gap-2">
      {onCancel ? <Button type="button" variant="outline" onClick={onCancel}>Annuler</Button> : <DialogClose render={<Button type="button" variant="outline" />}>{areasHere.length && !points.length ? "Terminer" : "Annuler"}</DialogClose>}
      {!existing && areas.length + 1 < MAX_TAKEOFF_PLAN_AREAS && <Button type="button" variant="outline"
        disabled={!canSave || saving || proposing} onClick={() => save(true)}>Ajouter et continuer</Button>}
      <Button type="button" disabled={!canSave || saving || proposing || atLimit} onClick={() => save()}>Retenir le périmètre</Button>
    </div>
  </>;
  return <>
    {controls}
    {host && createPortal(<>
        <Button ref={pointer} type="button" variant="ghost" aria-label={`Pointer sur le plan, page ${page}`} aria-describedby={helpId} disabled={!painted || !sourceHash || saving || proposing}
          className="absolute inset-0 block size-full cursor-crosshair rounded-none border-0 p-0 focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-100"
          style={{ scale: 1 }}
          onClick={(event) => {
            if (navigation.hand || points.length >= MAX_TAKEOFF_AREA_POINTS) return;
            const next = event.detail === 0 ? cursor : locate(event);
            setCursor(next);
            if (shape === "Polygone") setOutline([...points, next]);
            else if (!points.length) setOutline([next]);
            else if (points.length === 1) setOutline([points[0], { x: next.x, y: points[0].y }, next, { x: points[0].x, y: next.y }]);
          }} onKeyDown={(event) => move(event)}>
          {size && <svg aria-hidden className="pointer-events-none absolute inset-0"
            style={{ width: size.width * scale, height: size.height * scale }} viewBox={`0 0 ${size.width} ${size.height}`}>
            {areasHere.map((area) => <polygon key={area.id} points={attributes(area.outline)} fill={area.mode === "include" ? "var(--color-info)" : "var(--warning)"} fillOpacity={0.12}
              stroke={area.mode === "include" ? "var(--color-info)" : "var(--warning)"} strokeDasharray={area.mode === "exclude" ? "5 3" : undefined} strokeWidth={2} vectorEffect="non-scaling-stroke" />)}
            {points.length > 2 ? <polygon points={attributes(points)} fill={mode === "include" ? "var(--color-info)" : "var(--warning)"} fillOpacity={0.18}
              stroke={mode === "include" ? "var(--color-info)" : "var(--warning)"} strokeDasharray={mode === "exclude" ? "5 3" : undefined} strokeWidth={2} vectorEffect="non-scaling-stroke" />
              : <polyline points={attributes(points)} fill="none" stroke={mode === "include" ? "var(--color-info)" : "var(--warning)"} strokeWidth={2} vectorEffect="non-scaling-stroke" />}
            <circle cx={cursor.x * size.width} cy={cursor.y * size.height} r={5 / scale} fill="none" stroke="var(--color-info)" vectorEffect="non-scaling-stroke" />
          </svg>}
        </Button>
        {size && points.map((point, index) => <Button data-plan-handle="" key={index} type="button" variant="ghost" size="icon-sm" aria-label={`Sommet ${index + 1}`}
          className="absolute size-8 -translate-x-1/2 -translate-y-1/2 touch-none cursor-grab rounded-full p-0"
          style={{ left: point.x * size.width * scale, top: point.y * size.height * scale }}
          onKeyDown={(event) => move(event, index)} onPointerDown={(event) => {
            if (event.button !== 0) return;
            drag.current = { id: event.pointerId, before: outline };
            event.currentTarget.setPointerCapture(event.pointerId);
          }} onPointerMove={(event) => shiftVertex(event, index)} onLostPointerCapture={() => { drag.current = null; }}>
          <span aria-hidden className="size-3 rounded-full border-2 border-paper bg-info" />
        </Button>)}
    </>, host)}
  </>;
}
