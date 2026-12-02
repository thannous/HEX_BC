"use client";

import { useId, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { CalibrationCheck, CalibrationCheckInput, StoredCote } from "@/lib/takeoff/vectors/calibration-check";
import type { Point } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

export type ScaleCapture = { points: Point[]; zoned: boolean };
const POINT_LABELS = ["Début de la première cote", "Fin de la première cote", "Début de la seconde cote", "Fin de la seconde cote"];
const ZONE_LABELS = ["Premier coin de la zone d’échelle", "Coin opposé de la zone d’échelle"];
const metres = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 4, maximumFractionDigits: 6 });
const millimetres = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1, signDisplay: "exceptZero" });
const percent = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 4, signDisplay: "exceptZero", style: "percent" });
const toleranceRate = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 4, style: "percent" });

export function captureLabels(zoned: boolean) {
  return zoned ? [...ZONE_LABELS, ...POINT_LABELS] : POINT_LABELS;
}

function Comparison({ cote, name }: { cote: StoredCote; name: string }) {
  const delta = cote.delta_m ?? (cote.measured_m - cote.value_m);
  return (
    <li className="space-y-1 rounded-md border border-border p-2 text-xs">
      <p className="font-medium">{name}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 tabular-nums">
        <dt>Attendue</dt><dd>{metres.format(cote.value_m)} m</dd>
        <dt>Mesurée</dt><dd>{metres.format(cote.measured_m)} m</dd>
        <dt>Écart</dt><dd>{millimetres.format(delta * 1000)} mm ({percent.format(delta / cote.value_m)})</dd>
        {cote.tolerance !== undefined && <>
          <dt>Tolérance</dt><dd>±{Math.abs(cote.tolerance * 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} mm
            {cote.tolerance_rate !== undefined ? ` (${toleranceRate.format(cote.tolerance_rate)})` : null}</dd>
        </>}
      </dl>
      <p className={cote.consistent ? "font-medium" : "font-medium text-warning"}>
        {cote.consistent ? "Dans la tolérance" : "Hors tolérance"}
      </p>
    </li>
  );
}

export function TakeoffScaleCheck({ scale, capture, canStart, disabled, onStart, onChange, onSave }: {
  scale: VectorPageRecord["scale"];
  capture: ScaleCapture | null;
  canStart: boolean;
  disabled: boolean;
  onStart: () => void;
  onChange: (draft: ScaleCapture | null) => void;
  onSave: (input: CalibrationCheckInput) => Promise<void>;
}) {
  const id = useId();
  const calibration = scale.calibration;
  const [expected, setExpected] = useState("");
  const [unit, setUnit] = useState<CalibrationCheckInput["unit"]>("m");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  if (!calibration) return null;
  const zoneRequired = calibration.multiple_scales !== false;
  const auto = calibration.multiple_scales === false && calibration.reference_span_pt !== undefined ? scale.cotes : [];
  const checks = calibration.checks ?? [];
  const labels = captureLabels(capture?.zoned ?? zoneRequired);
  const completed = capture?.points.length === labels.length;
  const open = () => {
    setExpected("");
    setUnit("m");
    setError("");
    setStatus("");
    onStart();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!capture || !completed || saving || disabled) return;
    const [a, b, c, d, e, f] = capture.points;
    const input: CalibrationCheckInput = {
      calibration_line: capture.zoned ? [c, d] : [a, b],
      check_line: capture.zoned ? [e, f] : [c, d],
      zone: capture.zoned ? [a, b] : null,
      expected,
      unit,
    };
    setSaving(true);
    setError("");
    try {
      await onSave(input);
      onChange(null);
      setStatus("Cote de contrôle enregistrée.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Le contrôle d’échelle n’a pas pu être enregistré.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-label="Contrôle de la calibration" className="space-y-2">
      {checks.length === 0 && auto.length === 0
        ? <p className="text-xs text-muted-foreground">Aucune seconde cote vérifiée.</p>
        : (
          <ul aria-label="Résultats du contrôle d’échelle" className="space-y-2">
            {checks.map((check: CalibrationCheck) => <Comparison key={check.id} cote={check.comparison}
              name={check.zone ? `${check.comparison.text} · Zone délimitée` : check.comparison.text} />)}
            {auto.map((cote, index) => <Comparison key={index} cote={cote} name={`${cote.text} · Cote lue sur le plan`} />)}
          </ul>
        )}
      {canStart && !capture && <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={open}>
        Vérifier une seconde cote
      </Button>}
      {capture && (
        <form aria-label="Vérification d’une seconde cote" className="space-y-2" onSubmit={submit}>
          {!zoneRequired && <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={capture.zoned} disabled={saving}
              onChange={event => onChange({ points: [], zoned: event.target.checked })} />
            Délimiter une zone d’échelle
          </label>}
          {capture.zoned && capture.points.length < 2 && <p className="text-xs text-muted-foreground">
            Encadrez la zone dessinée à la même échelle que la première cote.
          </p>}
          <p role="status" className="text-xs">
            {completed ? "Les deux cotes sont pointées." : labels[capture.points.length]}
          </p>
          {!completed && <p className="text-xs text-muted-foreground">Cliquez sur le plan ou utilisez les flèches puis Entrée sur le plan.</p>}
          <div className="flex flex-wrap gap-1">
            {capture.points.length > 0 && <Button type="button" size="xs" variant="ghost" disabled={saving}
              onClick={() => onChange({ ...capture, points: capture.points.slice(0, -1) })}>Annuler le dernier point</Button>}
            <Button type="button" size="xs" variant="ghost" disabled={saving} onClick={() => onChange(null)}>Annuler</Button>
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-expected`} className="text-xs">Longueur attendue de la seconde cote</label>
            <Input id={`${id}-expected`} inputMode="decimal" required pattern="[0-9]{1,6}([.,][0-9]{1,6})?"
              value={expected} disabled={saving} onChange={event => { setExpected(event.target.value); setError(""); }} />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-unit`} className="text-xs">Unité de la seconde cote</label>
            <NativeSelect id={`${id}-unit`} size="sm" value={unit} disabled={saving}
              onChange={event => setUnit(event.target.value as CalibrationCheckInput["unit"])}>
              <option value="m">Mètres (m)</option>
              <option value="cm">Centimètres (cm)</option>
              <option value="mm">Millimètres (mm)</option>
            </NativeSelect>
          </div>
          {completed && <Button type="submit" size="sm" disabled={disabled || saving}>Enregistrer le contrôle</Button>}
        </form>
      )}
      <p role="status" className={status ? "text-xs" : "sr-only"}>{status}</p>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </section>
  );
}
