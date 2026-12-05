"use client";

import { useState } from "react";

import { TakeoffCalibrationReferencePicker } from "@/components/takeoff/TakeoffCalibrationReferencePicker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  briefTakeoffCalibrationSchema, checkBriefTakeoffScale, type BriefTakeoffCalibration, type BriefTakeoffCalibrationTarget,
} from "@/lib/takeoff/brief-takeoff-framing";
import { parseDecimalInput } from "@/lib/numeric-input/parsers";
import { formatDenominator } from "@/lib/takeoff/vectors/scale";

export function TakeoffScaleDialog({ projectId, target, calibration, onApply }: {
  projectId: string;
  target: BriefTakeoffCalibrationTarget;
  calibration?: BriefTakeoffCalibration;
  onApply: (calibration: BriefTakeoffCalibration) => void;
}) {
  const [open, setOpen] = useState(false);
  const [length, setLength] = useState("");
  const [unit, setUnit] = useState<BriefTakeoffCalibration["referenceUnit"]>("m");
  const [declared, setDeclared] = useState("");
  const [reference, setReference] = useState<BriefTakeoffCalibration["referenceLine"]>();
  const [pointing, setPointing] = useState(false);
  const parsed = briefTakeoffCalibrationSchema.safeParse({
    documentId: target.documentId,
    page: target.page,
    referenceLength: parseDecimalInput(length) ?? Number.NaN,
    referenceUnit: unit,
    referenceLine: reference,
    declaredDenominator: declared.trim() ? parseDecimalInput(declared) ?? Number.NaN : undefined,
  });
  const result = parsed.success ? checkBriefTakeoffScale(parsed.data) : null;
  const conflict = result?.comparison?.consistent === false;

  function changeOpen(next: boolean) {
    if (next) {
      setLength(calibration ? String(calibration.referenceLength) : "");
      setUnit(calibration?.referenceUnit ?? "m");
      setDeclared(calibration?.declaredDenominator === undefined ? "" : String(calibration.declaredDenominator));
      setReference(calibration?.referenceLine);
      setPointing(!calibration);
    }
    setOpen(next);
  }

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger render={<Button type="button" size="sm" variant="outline" />}>Vérifier l’échelle sur le plan</DialogTrigger>
    <DialogContent size={pointing ? "full" : "lg"}
      className={pointing ? "h-dvh max-h-dvh max-w-none gap-4 rounded-none border-0 p-4 sm:max-w-none sm:p-4" : undefined}>
      <DialogHeader className="shrink-0">
        <DialogTitle>Vérifier l’échelle du plan</DialogTitle>
        <DialogDescription className="wrap-anywhere">{target.name} · page {target.page}</DialogDescription>
      </DialogHeader>
      <p className="shrink-0">Pointez les deux extrémités d’une cote ou d’un élément de longueur connue sur la page, puis indiquez sa longueur réelle.</p>
      {pointing ? <TakeoffCalibrationReferencePicker projectId={projectId} documentId={target.documentId} page={target.page}
        requireSinglePagePdf={target.requireSinglePagePdf} fillHeight
        onUse={(line) => { setReference(line); setPointing(false); }} onClose={() => setPointing(false)} />
        : <div className="flex flex-wrap items-center gap-2">
          {reference && <span>Référence pointée sur cette page.</span>}
          <Button type="button" size="sm" variant="outline" onClick={() => setPointing(true)}>
            {reference ? "Reprendre le pointage" : "Pointer la référence"}
          </Button>
        </div>}
      <div className="grid shrink-0 grid-cols-2 gap-4 sm:grid-cols-3">
        <label className="space-y-1">
          <span className="block font-medium">Longueur réelle de la référence</span>
          <Input inputMode="decimal" value={length} onChange={(event) => setLength(event.target.value)} />
        </label>
        <label className="space-y-1">
          <span className="block font-medium">Unité de la référence</span>
          <NativeSelect value={unit} onChange={(event) => setUnit(event.target.value as BriefTakeoffCalibration["referenceUnit"])}>
            <option value="m">Mètres</option><option value="cm">Centimètres</option><option value="mm">Millimètres</option>
          </NativeSelect>
        </label>
        <label className="col-span-2 space-y-1 sm:col-span-1">
          <span className="block font-medium">Échelle indiquée sur le plan (facultatif)</span>
          <span className="flex items-center gap-2"><span className="shrink-0 whitespace-nowrap">1 /</span><Input inputMode="decimal" value={declared} onChange={(event) => setDeclared(event.target.value)} /></span>
        </label>
      </div>
      {result && <p role="status" className={conflict ? "shrink-0 text-danger" : "shrink-0 text-foreground"}>
        Échelle calculée à partir du pointage · 1:{formatDenominator(result.denominator)}.
        {conflict ? " Elle diffère de l’échelle saisie. Vérifiez le pointage, la longueur et le cartouche."
          : result.comparison ? " Elle correspond à l’échelle saisie dans la tolérance de mesure." : ""}
      </p>}
      <DialogFooter className="shrink-0">
        <DialogClose render={<Button type="button" variant="outline" />}>Retour à la préparation</DialogClose>
        <Button type="button" disabled={pointing || !result || conflict} onClick={() => {
          if (!parsed.success || !result || conflict) return;
          onApply(parsed.data);
          setOpen(false);
        }}>Appliquer la calibration</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
