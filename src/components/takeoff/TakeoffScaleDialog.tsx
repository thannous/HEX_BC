"use client";

import { createPortal } from "react-dom";
import { useMemo, useState } from "react";

import { TakeoffCalibrationReferencePicker, type PlanWorkspace, type ScaleReading } from "@/components/takeoff/TakeoffCalibrationReferencePicker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { scaleBook, type SheetZone, type ZoneSheet } from "@/lib/takeoff/sheet-zones";
import { drawingPurpose } from "@/lib/takeoff/drawing-view";
import { complementaryViewsHelp } from "./preparation-scope";
import {
  briefTakeoffCalibrationSchema, checkBriefTakeoffScale, type BriefTakeoffCalibration, type BriefTakeoffCalibrationTarget,
} from "@/lib/takeoff/brief-takeoff-framing";
import { QUANTITY_FORMAT as formatDistance } from "@/lib/format/fr";
import { formatDecimalInput, parseDecimalInput } from "@/lib/numeric-input/parsers";
import { formatSheetScaleDenominator, formatSheetScaleRatio, sheetScaleDenominator, SHEET_SCALE_INPUT_HINT } from "@/lib/takeoff/sheet-scale-input";
import type { CheckedSheetScale } from "@/lib/takeoff/sheet-scale-retained";
import { pointedView, type PrintedViews } from "@/lib/takeoff/printed-scale-views";
import { MM_PER_POINT, pointsToMetres, type Point } from "@/lib/takeoff/vectors/geometry";
import { dimensionSpan, formatDenominator } from "@/lib/takeoff/vectors/scale";


const modes = ["Cartouche", "Cote connue", "Plusieurs échelles"] as const;
type Mode = typeof modes[number];

export function TakeoffScaleDialog({ workspace, projectId, target, source, calibration, onApply, onRetain, onRetainZones,
  onInspect, close, initial, onRemoveZones, areas, reviewViews, replacesCalibration }: {
  workspace?: PlanWorkspace;
  projectId: string;
  areas?: readonly TakeoffPlanArea[];
  source: TakeoffPreparationSource;
  target: BriefTakeoffCalibrationTarget;
  initial?: ScaleReading;
  calibration?: BriefTakeoffCalibration;
  replacesCalibration?: boolean;
  onApply?: (calibration: BriefTakeoffCalibration) => void;
  onRemoveZones: () => void;
  onRetainZones: (sha256: string, sheet: ZoneSheet) => string | void;
  close: () => void;
} & ({
  reviewViews: true;
  onRetain?: never;
  onInspect?: never;
} | {
  reviewViews?: false;
  onRetain: (sheet: CheckedSheetScale) => void;
  onInspect: (reading: ScaleReading) => void;
})) {
  const [drafts] = useState(() => new Map<string, SheetZone[]>());
  const book = useMemo(() => scaleBook(source), [source]);
  const view = useMemo(() => ({
    kind: drawingPurpose(source, target.page) ?? "autre" as const, scaleSheets: book }), [book, source, target.page]);
  const [inspected, setInspected] = useState<ScaleReading>();
  const info = inspected?.unreadable && initial?.hash === inspected.hash ? initial : inspected ?? initial;
  const saved = source.sheet_scales;
  const stored = saved?.sha256 === info?.hash ? saved?.pages.find(p => p.page === target.page) : undefined;
  const candidates = info?.candidates ?? [];
  const localOnly = reviewViews || !!book?.sheets.some(s => s.page === target.page) || view.kind === "mixte"
    || !!info?.multiple || candidates.length > 1 || !!initial?.multiple || (initial?.candidates.length ?? 0) > 1;
  const stale = !!inspected && [source.content_hash, book?.sha256, initial?.hash, calibration?.referenceLine.source_sha256,
    (reviewViews || workspace?.tool === "views") && saved?.sha256,
    (reviewViews || workspace?.tool === "views") && source.drawing_view?.scaleSheets?.sha256]
    .some(hash => hash && hash !== inspected.hash);
  const [remove, confirmRemoval] = useState(false);
  const [selected, select] = useState<Mode | null>(null);
  const [length, setLength] = useState(formatDecimalInput(calibration?.referenceLength));
  const [unit, setUnit] = useState<BriefTakeoffCalibration["referenceUnit"]>(calibration?.referenceUnit ?? "m");
  const [input, setDeclared] = useState<string | null>(null);
  const [savedLine, setReference] = useState<BriefTakeoffCalibration["referenceLine"] | undefined>(calibration?.referenceLine);
  const [measuredSpan, setMeasuredSpan] = useState<number | null>(calibration ? dimensionSpan(calibration.referenceLine.points) : null);
  const [views, setReading] = useState<(PrintedViews & { pending?: boolean }) | null>(null);
  // A new pointing, an OCR failure or a closed disclosure must never turn a local ratio into a sheet ratio.
  const reading = views ?? (localOnly ? { views: [] } : null);
  const mode = workspace?.tool === "views" ? "Plusieurs échelles" : selected === "Cote connue" ? selected : selected === "Plusieurs échelles" || localOnly || views
    ? "Plusieurs échelles" : selected ?? (calibration ? "Cote connue" : "Cartouche");
  const pointing = mode === "Cote connue" && (!workspace || workspace.tool === "scale");
  const frames = workspace ? workspace.tool === "views" : mode === "Plusieurs échelles";
  const declared = input ?? formatSheetScaleDenominator(reading ? null :
    calibration?.declaredDenominator ?? stored?.denominator ?? info?.denominator ?? candidates[0]);
  const [points, setPoints] = useState<Point[]>(calibration?.referenceLine.points ?? []);
  // The points are only a preview. The footer is the single confirmation, bound to the PDF in the viewer.
  const reference = savedLine ?? (inspected && points.length === 2
    ? { points: [points[0], points[1]], source_sha256: inspected.hash } : undefined);
  const declaredDenominator = sheetScaleDenominator(declared);
  const parsed = briefTakeoffCalibrationSchema.safeParse({
    documentId: target.documentId,
    page: target.page,
    referenceLength: parseDecimalInput(length) ?? Number.NaN,
    referenceUnit: unit,
    referenceLine: reference,
    declaredDenominator: declared.trim() ? declaredDenominator ?? Number.NaN : undefined,
  });
  const result = parsed.success ? checkBriefTakeoffScale(parsed.data) : null;
  const conflict = result?.comparison?.consistent === false;
  // A local preview never fills the page field or the calibration submitted for retention.
  const proposal = pointedView(reading, points);
  const previewRatio = !declared.trim() && !result ? proposal?.ratio : null;
  const typedRatio = declared.trim() ? declaredDenominator : null;
  const effectiveDenominator = reading
    ? result?.denominator ?? (proposal?.ratio ? typedRatio ?? previewRatio : null)
    : typedRatio ?? result?.denominator;
  const verified = !!inspected && !stale && !reading;
  const hasCote = !!reference || !!points.length || !!length;
  const agrees = reference?.source_sha256 === inspected?.hash && result?.comparison?.consistent;
  const retainable = verified && declaredDenominator !== null && (!(pointing || hasCote) || agrees)
    ? declaredDenominator : null;
  const realDistance = measuredSpan !== null && effectiveDenominator && effectiveDenominator > 0
    ? pointsToMetres(measuredSpan, effectiveDenominator) : null;

  const distance = realDistance !== null && effectiveDenominator
    ? formatDistance.format(realDistance) + " m à 1/" + formatDenominator(effectiveDenominator) : null;
  const awaitPoints = !!reading && points.length !== 2;
  const fields = (
    <div className={`grid shrink-0 grid-cols-2 items-end gap-x-4 gap-y-2 ${workspace ? "" : reading ? "lg:grid-cols-4" : pointing ? "lg:grid-cols-5" : "sm:grid-cols-3"}`}>
      <label className="min-w-0 space-y-1">
        <span className="block font-medium">Échelle indiquée sur le plan (facultatif)</span>
        <span className="flex items-center gap-2"><span aria-hidden="true" className="shrink-0 whitespace-nowrap">1 /</span><Input aria-label="Échelle indiquée sur le plan (facultatif)" disabled={awaitPoints} inputMode="decimal" value={declared} onChange={(event) => setDeclared(event.target.value)} /></span>
      </label>
      <div><p className="font-medium">Distance mesurée sur le PDF</p>
        <p role="status">{measuredSpan === null ? "Pointez deux extrémités" : `${formatDistance.format(measuredSpan * MM_PER_POINT)} mm sur la feuille`}</p>
      </div>
      {!reading && <div><p className="font-medium">Longueur réelle à l’échelle</p>
        <p role="status">{distance ?? (measuredSpan === null ? "—" : "Renseignez l’échelle")}</p>
      </div>}
      <label className="min-w-0 space-y-1">
        <span className="block font-medium">Longueur réelle de la référence</span>
        <Input disabled={awaitPoints} inputMode="decimal" value={length} onChange={(event) => setLength(event.target.value)} />
      </label>
      <label className="min-w-0 space-y-1">
        <span className="block font-medium">Unité de la référence</span>
        <NativeSelect value={unit} onChange={(event) => setUnit(event.target.value as BriefTakeoffCalibration["referenceUnit"])}>
          <option value="m">Mètres</option><option value="cm">Centimètres</option><option value="mm">Millimètres</option>
        </NativeSelect>
      </label>
    </div>
  );

  const settings = <>
      {!reviewViews && workspace?.tool !== "views" && <div role="group" aria-label="Contrôle de l’échelle" className="flex shrink-0 flex-wrap items-center gap-1">
        {modes.filter(name => !workspace || name !== "Plusieurs échelles").map(name => <Button key={name} type="button" size="sm" variant={mode === name ? "primary" : "ghost"}
          disabled={name === "Cartouche" && !!reading} aria-pressed={mode === name}
          onClick={() => select(name)}>{name}</Button>)}
      </div>}
      {stale && <p role="alert" className="text-danger">La version du plan a changé. Rouvrez la préparation avant de retenir une échelle.</p>}
      {pointing && !reading && !onApply && <p className="text-sm text-muted-foreground">
        Pour retenir l’échelle de cette feuille, vérifiez le rapport du cartouche sur une cote connue.
      </p>}
      {pointing && reading && <p className="text-sm">Contrôle local uniquement. Pour conserver une échelle par vue, utilisez « Plusieurs échelles ».</p>}
      {frames && <p className="text-sm">
        {candidates.length > 1 && "Échelles repérées · " + candidates.map(formatSheetScaleRatio).join(", ") + ". "}
        {book?.sheets.some(s => s.page === target.page && !s.reading)
          ? "Seuls les cadres cochés sont mesurés. Pour en ajouter un, contrôlez son échelle sur une cote."
          : complementaryViewsHelp}
        {(stored || calibration || replacesCalibration) && " En validant les vues, vous remplacez l’échelle de cette page dans la préparation."}
      </p>}
      {workspace && !frames && mode === "Plusieurs échelles" && <p className="text-sm">Vérifiez les échelles de chaque cadre dans « Vues ».</p>}
      {mode === "Cartouche" && <div className="flex shrink-0 flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2 font-medium">Échelle du cartouche
          <span aria-hidden="true">1 /</span>
          <Input className="w-28" aria-label="Échelle du cartouche" inputMode="decimal" value={declared}
            onChange={e => setDeclared(e.target.value)} />
        </label>
        {declared && !declaredDenominator ? <span role="alert" className="text-danger">Échelle invalide, {SHEET_SCALE_INPUT_HINT}</span>
          : hasCote && !agrees ? <span>Terminez ou corrigez le contrôle dans « Cote connue ».</span>
          : <span className="text-muted-foreground">{!inspected ? "Lecture du cartouche…" : "Vérifiez que cette échelle vaut pour toute la feuille."}</span>}
      </div>}
      {pointing && <>
      {reading ? <div className="shrink-0 space-y-1">
        {measuredSpan !== null && (!reading.pending || result) && <div role="status" aria-label="Mesure de la vue" aria-atomic="true"
          className="flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-control bg-surface-subtle px-4 py-2">
          <span className="wrap-anywhere font-semibold">{proposal?.title ?? "Vue à vérifier"}</span>
          {distance ? <>
            <strong className="text-lg tabular-nums">{distance}</strong>
            <span className="text-sm">{result ? "Longueur de la cote saisie."
              : "Longueur estimée. Vérifiez-la sur une cote connue."}</span>
          </> : <>
            <strong className="text-sm text-danger">{proposal?.issue ?? "Aucune vue unique"}</strong>
            <span className="text-sm">{proposal
              ? "Vérifiez l’échelle sur une cote de cette vue."
              : "Pointez les deux extrémités dans un même cadre."}</span>
          </>}
        </div>}
        <Disclosure label="Contrôler sur une cote" key={reference ? "reference" : "preview"}
          defaultOpen={Boolean(reference)} contentClassName="py-2">
          {fields}
          <p className="mt-1 text-xs text-muted-foreground">Ce contrôle ne modifie pas l’échelle de la feuille.</p>
        </Disclosure>
      </div> : fields}
      </>}
  </>;
  const viewer = (
      <TakeoffCalibrationReferencePicker workspace={workspace} projectId={projectId} documentId={target.documentId} page={target.page}
        fillHeight previewOnly={!pointing} areas={areas} initialLine={calibration?.referenceLine} onInspect={value => { setInspected(value); onInspect?.(value); }}
        zones={frames && inspected && !stale ? {
          projectId, documentId: target.documentId, name: target.name, editable: true, view, drafts, onSummary: () => {},
          onRetain: (hash, sheet) => {
            if (hash !== inspected.hash || sheet.page !== target.page) return "La version du plan a changé.";
            const issue = onRetainZones(hash, sheet);
            if (issue) return issue;
            close();
          },
        } : undefined}
        reading={pointing ? reading : null} onReading={pointing ? next => {
          // Enter local mode immediately. A page ratio typed before the OCR started has no known frame.
          if (next === "pending") {
            select("Cote connue");
            if (!result) {
              setDeclared("");
              setLength("");
            }
            setReading({ views: [], pending: true });
          } else setReading(next);
        } : undefined}
        onMeasure={(span, next = []) => {
          workspace?.onDirty(true);
          // A typed correction follows a dragged point inside its view, never a new drawing.
          if (reading && (!proposal || pointedView(reading, next) !== proposal)) {
            setDeclared("");
            setLength("");
          }
          setPoints(next);
          setMeasuredSpan(span);
          setReference(undefined);
        }}
        onUse={setReference} onClose={close} />
  );
  const ActionBar = workspace ? "div" : DialogFooter;
  const actions = <>
      {pointing && result && <p role="status" className={conflict ? "shrink-0 text-danger" : "shrink-0 text-foreground"}>
        Échelle calculée à partir du pointage · 1:{formatDenominator(result.denominator)}.
        {conflict ? " Elle diffère de l’échelle saisie. Vérifiez le pointage, la longueur et le cartouche."
          : result.comparison ? " Elle correspond à l’échelle saisie dans la tolérance de mesure."
            : !reading && !onApply ? " Saisissez l’échelle indiquée sur le plan pour la retenir pour cette feuille." : ""}
      </p>}
      <ActionBar className={workspace ? "flex shrink-0 flex-wrap justify-end gap-2" : "shrink-0"}>
        {frames && source.view_scales?.sheets.some(s => s.page === target.page) && (
          remove ? <div className="flex flex-wrap items-center gap-2 text-sm" role="group" aria-label="Retirer les vues">
            <span>Retirer les vues de cette page et reprendre les réglages du dossier ?</span>
            <Button type="button" variant="outline" onClick={() => confirmRemoval(false)}>Annuler</Button>
            <Button type="button" variant="danger" onClick={() => { onRemoveZones(); close(); }}>Retirer les vues</Button>
          </div> : <Button type="button" variant="ghost" onClick={() => confirmRemoval(true)}>Retirer les vues de cette page</Button>
        )}
        {!workspace && <DialogClose render={<Button type="button" variant="outline" />}>Retour à la préparation</DialogClose>}
        {pointing && onApply && !reading && !declared.trim() && <Button type="button"
          disabled={!verified || !result || conflict || reference?.source_sha256 !== inspected?.hash
            || (target.requireSinglePagePdf && inspected?.pageCount !== 1)}
          onClick={() => {
            if (parsed.success && result && !conflict) { onApply(parsed.data); close(); }
          }}>Appliquer la calibration</Button>}
        {onRetain && mode !== "Plusieurs échelles" && !reading && !(pointing && onApply && !declared.trim()) &&
          <Button type="button" disabled={retainable == null} onClick={() => {
            if (retainable == null || !inspected) return;
            onRetain({ documentId: target.documentId, page: target.page, denominator: retainable, sha256: inspected.hash });
            close();
          }}>Retenir cette échelle</Button>}
      </ActionBar>
  </>;
  if (workspace) return <>
    {viewer}
    {(workspace.tool === "scale" || frames) && workspace.panel && createPortal(
      <div className="plan-review-settings" onChange={() => workspace.onDirty(true)}>{settings}{actions}</div>,
      workspace.panel)}
  </>;
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent size="full" className="h-dvh max-h-dvh max-w-none gap-2 rounded-none border-0 p-2 sm:max-w-none sm:p-4">
      <DialogHeader className="shrink-0 gap-1">
        <DialogTitle>{reviewViews ? "Vérifier les vues du plan" : "Vérifier l’échelle du plan"}</DialogTitle>
        <DialogDescription className="wrap-anywhere">{target.name} · page {target.page}
          {reviewViews && (source.revision ? " · Indice " + source.revision : " · Indice à vérifier dans le cartouche")}
        </DialogDescription>
      </DialogHeader>
      {settings}
      {viewer}
      {actions}
    </DialogContent>
  </Dialog>;
}
