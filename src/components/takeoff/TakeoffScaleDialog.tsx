"use client";

import { useState } from "react";

import { TakeoffCalibrationReferencePicker } from "@/components/takeoff/TakeoffCalibrationReferencePicker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { PreparationSourceOption } from "@/components/takeoff/TakeoffPreparationFields";
import {
  briefTakeoffCalibrationSchema, checkBriefTakeoffScale, type BriefTakeoffCalibration, type BriefTakeoffCalibrationTarget,
} from "@/lib/takeoff/brief-takeoff-framing";
import { QUANTITY_FORMAT as formatDistance } from "@/lib/format/fr";
import { formatDecimalInput, parseDecimalInput } from "@/lib/numeric-input/parsers";
import { formatSheetScaleDenominator, SHEET_SCALE_DENOMINATOR_MAX } from "@/lib/takeoff/sheet-scale-input";
import type { CheckedSheetScale } from "@/lib/takeoff/sheet-scale-retained";
import { pointedView, type PrintedViews } from "@/lib/takeoff/printed-scale-views";
import { MM_PER_POINT, pointsToMetres, type Point } from "@/lib/takeoff/vectors/geometry";
import { dimensionSpan, formatDenominator } from "@/lib/takeoff/vectors/scale";


/**
 * « Vérifier l’échelle sur une page »: a cote pointed on any retained sheet checks the ratio its title block prints.
 * The checked ratio can be retained for that sheet, as « Échelles des feuilles » retains one: the pointing is not lost
 * when the check closes, and the ratio is not typed a second time.
 */
export function TakeoffScalePreview({ projectId, plans, onRetain }: {
  projectId: string;
  plans: PreparationSourceOption[];
  onRetain: (sheet: CheckedSheetScale) => void;
}) {
  const [documentId, setDocumentId] = useState("");
  const [pageInput, setPageInput] = useState<string | null>(null);
  const [retained, setRetained] = useState<{ documentId: string; page: number } | null>(null);
  const plan = plans.find((source) => source.document_id === documentId) ?? plans[0];
  if (!plan) return null;
  // Said from the preparation itself: the line follows a ratio changed later in « Échelles des feuilles ».
  const retainedPlan = retained ? plans.find((source) => source.document_id === retained.documentId) : undefined;
  const kept = retained ? retainedPlan?.sheet_scales?.pages.find((entry) => entry.page === retained.page) : undefined;

  const defaultPage = plan.pages[0] ?? 1;
  const selectedPage = plan.pages.length > 0 && !plan.pages.includes(Number(pageInput))
    ? String(defaultPage) : pageInput ?? String(defaultPage);
  const page = Number(selectedPage);
  const validPage = Number.isSafeInteger(page) && page > 0 && (plan.page_count == null || page <= plan.page_count)
    && (plan.pages.length === 0 || plan.pages.includes(page));

  return <details className="space-y-2 text-sm">
    <summary className="min-h-11 cursor-pointer py-2 font-medium sm:pointer-fine:min-h-0">Vérifier l’échelle sur une page</summary>
    <div className="space-y-2">
      <p className="takeoff-prep-note">Le contrôle ne change la préparation que si vous retenez l’échelle vérifiée.</p>
      <div className="takeoff-prep-scale-row">
        <label className="takeoff-prep-field"><span>Plan à vérifier</span>
          <NativeSelect value={plan.document_id} onChange={(event) => { setDocumentId(event.target.value); setPageInput(null); }}>
            {plans.map((source) => <option key={source.document_id} value={source.document_id}>{source.document_name}</option>)}
          </NativeSelect>
        </label>
        <label className="takeoff-prep-field"><span>Page du PDF</span>
          {plan.pages.length > 0 ? <NativeSelect value={page} onChange={(event) => setPageInput(event.target.value)}>
            {plan.pages.map((number) => <option key={number} value={number}>{number}</option>)}
          </NativeSelect> : <Input type="number" min={1} max={plan.page_count ?? undefined} step={1} value={selectedPage} onChange={(event) => setPageInput(event.target.value)} />}
        </label>
        <TakeoffScaleDialog key={`${plan.document_id}:${page}:${plan.source_version}:${plan.content_hash}`} projectId={projectId}
          target={{ documentId: plan.document_id, name: plan.document_name, page, requireSinglePagePdf: false }} disabled={!validPage}
          onRetain={(sheet) => {
            onRetain(sheet);
            setRetained({ documentId: sheet.documentId, page: sheet.page });
          }} />
      </div>
      {/* Mounted before its text: a status filled later is announced. */}
      <div role="status">
        {retainedPlan && kept && <p className="takeoff-prep-note">
          Échelle 1/{formatSheetScaleDenominator(kept.denominator)} retenue pour {retainedPlan.document_name}, page {kept.page}.
        </p>}
      </div>
    </div>
  </details>;
}

export function TakeoffScaleDialog({ projectId, target, calibration, onApply, onRetain, disabled }: {
  projectId: string;
  target: BriefTakeoffCalibrationTarget;
  calibration?: BriefTakeoffCalibration;
  onApply?: (calibration: BriefTakeoffCalibration) => void;
  /** The check may retain the sheet's ratio: the one typed from the plan, once the pointed cote agrees with it. */
  onRetain?: (sheet: CheckedSheetScale) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [length, setLength] = useState("");
  const [unit, setUnit] = useState<BriefTakeoffCalibration["referenceUnit"]>("m");
  const [declared, setDeclared] = useState("");
  const [reference, setReference] = useState<BriefTakeoffCalibration["referenceLine"]>();
  const [measuredSpan, setMeasuredSpan] = useState<number | null>(null);
  const [pointing, setPointing] = useState(false);
  const [reading, setReading] = useState<(PrintedViews & { pending?: boolean }) | null>(null);
  const [points, setPoints] = useState<Point[]>([]);
  const declaredDenominator = parseDecimalInput(declared);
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
  // Retained as typed from the plan, never as measured: the pointing checks a ratio, it does not replace it by « 1/100,2 ».
  const retainable = onRetain && !reading && reference && result?.comparison?.consistent && declaredDenominator !== null
    && declaredDenominator <= SHEET_SCALE_DENOMINATOR_MAX ? declaredDenominator : null;
  const realDistance = measuredSpan !== null && effectiveDenominator && effectiveDenominator > 0
    ? pointsToMetres(measuredSpan, effectiveDenominator) : null;

  function changeOpen(next: boolean) {
    if (next) {
      setReading(null);
      setPoints([]);
      setLength(calibration ? formatDecimalInput(calibration.referenceLength) : "");
      setUnit(calibration?.referenceUnit ?? "m");
      setDeclared(formatDecimalInput(calibration?.declaredDenominator));
      setReference(calibration?.referenceLine);
      setMeasuredSpan(calibration ? dimensionSpan(calibration.referenceLine.points) : null);
      setPointing(!calibration);
    }
    setOpen(next);
  }

  const distance = realDistance !== null && effectiveDenominator
    ? formatDistance.format(realDistance) + " m à 1/" + formatDenominator(effectiveDenominator) : null;
  const awaitPoints = !!reading && points.length !== 2;
  const fields = (
    <div className={`grid shrink-0 grid-cols-2 items-end gap-x-4 gap-y-2 ${reading ? "lg:grid-cols-4" : pointing ? "lg:grid-cols-5" : "sm:grid-cols-3"}`}>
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

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger disabled={disabled} render={<Button type="button" size="sm" variant="outline" />}>Vérifier l’échelle sur le plan</DialogTrigger>
    <DialogContent size={pointing ? "full" : "lg"}
      className={pointing ? "h-dvh max-h-dvh max-w-none gap-2 rounded-none border-0 p-2 sm:max-w-none sm:p-2" : undefined}>
      <DialogHeader className="shrink-0 gap-1">
        <DialogTitle>Vérifier l’échelle du plan</DialogTitle>
        <DialogDescription className="wrap-anywhere">{target.name} · page {target.page}</DialogDescription>
      </DialogHeader>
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
      {pointing ? <TakeoffCalibrationReferencePicker projectId={projectId} documentId={target.documentId} page={target.page}
        requireSinglePagePdf={target.requireSinglePagePdf} fillHeight
        reading={reading} onReading={onRetain ? next => {
          // Enter local mode immediately. A page ratio typed before the OCR started has no known frame.
          if (next === "pending") {
            if (!result) {
              setDeclared("");
              setLength("");
            }
            setReading({ views: [], pending: true });
          } else setReading(next);
        } : undefined}
        onMeasure={(span, next = []) => {
          // A typed correction follows a dragged point inside its view, never a new drawing.
          if (reading && (!proposal || pointedView(reading, next) !== proposal)) {
            setDeclared("");
            setLength("");
          }
          setPoints(next);
          setMeasuredSpan(span);
          setReference(undefined);
        }}
        onUse={setReference} onClose={() => setPointing(false)} />
        : <div className="flex flex-wrap items-center gap-2">
          {reference && <span>Référence pointée sur cette page.</span>}
          <Button type="button" size="sm" variant="outline" onClick={() => {
            setReference(undefined);
            if (reading) {
              setDeclared("");
              setLength("");
              setReading(null);
            }
            setPoints([]);
            setMeasuredSpan(null);
            setPointing(true);
          }}>
            {reference ? "Reprendre le pointage" : "Pointer la référence"}
          </Button>
        </div>}
      {result && <p role="status" className={conflict ? "shrink-0 text-danger" : "shrink-0 text-foreground"}>
        Échelle calculée à partir du pointage · 1:{formatDenominator(result.denominator)}.
        {conflict ? " Elle diffère de l’échelle saisie. Vérifiez le pointage, la longueur et le cartouche."
          : result.comparison ? " Elle correspond à l’échelle saisie dans la tolérance de mesure."
            : onRetain && !reading ? " Saisissez l’échelle indiquée sur le plan pour la retenir pour cette feuille." : ""}
      </p>}
      <DialogFooter className="shrink-0">
        <DialogClose render={<Button type="button" variant="outline" />}>Retour à la préparation</DialogClose>
        {onApply && <Button type="button" disabled={!result || conflict} onClick={() => {
          if (!parsed.success || !result || conflict) return;
          onApply(parsed.data);
          setOpen(false);
        }}>Appliquer la calibration</Button>}
        {onRetain && !reading && <Button type="button" disabled={retainable == null} onClick={() => {
          if (retainable == null || !reference) return;
          onRetain({ documentId: target.documentId, page: target.page, denominator: retainable, sha256: reference.source_sha256 });
          setOpen(false);
        }}>{retainable == null ? "Retenir l’échelle de cette feuille"
          : `Retenir 1/${formatSheetScaleDenominator(retainable)} pour cette feuille`}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
