"use client";

import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { TAKEOFF_RULE_LABELS } from "@/lib/takeoff/rules/labels";
import type { TakeoffRuleResult } from "@/lib/takeoff/rules/types";
import {
  ACCEPTANCE_MESSAGES,
  ACCEPTANCE_NOTE,
  AREA_PRINTED_REASONS,
  MEASURED_OUTLINE_REASON,
  RETAINED_SURFACE_BASES,
  SCALE_DIMENSION_REASONS,
  VERIFICATION_REASONS,
  belowPrintedArea,
  noteLength,
  printedAreaComparison,
  printedAreaToReach,
  requiredAcceptanceReasons,
  requiresGasPeReason,
  verificationError,
  verificationJustificationSchema,
  type VerificationJustification,
  squareMetres,
} from "@/lib/takeoff/rules/verification";

// The coded reasons V needs on a line (TI-685, TI-686 D9): one section per failure that asks for one, each titled by
// its rule. The line is read live: a printed surface retained from here (« Retenir … m² ») is saved first, the rules
// are computed again with it, then the acceptance is offered again. A measured outline retained keeps the line's
// quantity, on the price line's basis too (D21): nothing to retain then. That quantity is not always the measurement: a
// vector room labelled « sol net » is stored at max(polygon, printed) when created (vectors/items.ts).

type Line = { rule_results?: TakeoffRuleResult[]; rules_stale?: boolean; quantity: number };

/** What the declared basis does to the quantity: D17 on the price line's basis, unless the outline differs (D21). */
function basisSentence(comparable: boolean, sameBasis: boolean, measuredOutline: boolean, lineBasisKnown: boolean) {
  if (comparable) {
    return measuredOutline
      ? "Même base, autre périmètre : la quantité reste celle de la ligne ; la surface écrite reste visible dans le contrôle."
      : "Même base que la prestation : les deux surfaces se comparent, la plus élevée est retenue.";
  }
  if (sameBasis) return "La comparaison exige une même base mesurable et une échelle vérifiée. La quantité saisie reste celle de la ligne.";
  return lineBasisKnown
    ? "Bases différentes : la quantité reste celle de la ligne ; la surface écrite reste visible dans le contrôle."
    : "Base de la prestation non déterminée : la quantité reste celle de la ligne ; la surface écrite reste visible dans le contrôle.";
}

/** A note, counted as the server counts it (code points, without the blanks at its ends). */
function NoteField({ id, label, value, onChange }: Readonly<{ id: string; label: string; value: string; onChange: (text: string) => void }>) {
  const length = noteLength(value);
  const valid = length >= ACCEPTANCE_NOTE.min && length <= ACCEPTANCE_NOTE.max;
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Textarea id={id} value={value} onChange={(event) => onChange(event.target.value)} required rows={3}
        aria-describedby={`${id}-count`} aria-invalid={value !== "" && !valid} />
      <p id={`${id}-count`} className={valid || value === "" ? "text-xs text-muted-foreground" : "text-xs text-danger"}>
        {length} / {ACCEPTANCE_NOTE.max} caractères (au moins {ACCEPTANCE_NOTE.min})
      </p>
    </Field>
  );
}

export function VerificationJustificationDialog({ item, busy, error, onClose, onConfirm, onRetainPrinted }: Readonly<{
  item: Line; busy: boolean; onClose: () => void; onConfirm: (value: VerificationJustification) => void;
  /** The line's last refused save (a printed surface retained from here), shown where the user acts. */
  error: string | null;
  onRetainPrinted: (quantity: number) => void;
}>) {
  const required = requiredAcceptanceReasons(item.rule_results);
  const gasPe = requiresGasPeReason(item.rule_results);
  const comparison = printedAreaComparison(item.rule_results);
  const [network, setNetwork] = useState({ reason: "", reference: "" });
  const [scale, setScale] = useState({ reason: "", note: "" });
  const [area, setArea] = useState({ reason: "", basis: "", note: "" });
  const basis = comparison?.printed_basis ?? area.basis;

  const value = {
    ...(required.includes("dn_network") ? { reason_code: network.reason, system_reference: network.reference } : {}),
    ...(required.includes("scale_dimension") ? { scale_dimension: { reason_code: scale.reason, note: scale.note } } : {}),
    ...(required.includes("area_printed")
      ? { area_printed: { reason_code: area.reason, retained_basis: basis, note: area.note } } : {}),
  };
  const parsed = verificationJustificationSchema.safeParse(value);
  const refusal = parsed.success ? verificationError(item.rule_results, item.rules_stale, parsed.data, item.quantity) : null;
  const accepted = parsed.success && refusal === null;
  const printed = printedAreaToReach(item.rule_results, { reason_code: area.reason, retained_basis: basis });
  const sameBasis = comparison !== null && basis === comparison.expected_basis;
  const comparable = printedAreaToReach(item.rule_results, { reason_code: "", retained_basis: basis }) !== null;
  const retain = printed !== null && belowPrintedArea(item.quantity, printed) ? printed : null;
  // Why a complete form still cannot be confirmed (a line left stale by its last save, a failure V never settles), said
  // where the user acts; a quantity below the printed surface is already said by the button that retains it (D17).
  const blocked = refusal !== null && !(retain !== null && refusal === ACCEPTANCE_MESSAGES.belowPrinted(retain)) ? refusal : null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Justifier l&apos;acceptation</DialogTitle>
          <DialogDescription>
            Chaque contrôle en échec s&apos;accepte avec un motif et un texte de {ACCEPTANCE_NOTE.min} à {ACCEPTANCE_NOTE.max}{" "}
            caractères, gardés au journal.
          </DialogDescription>
        </DialogHeader>

        {required.includes("dn_network") ? (
          <FieldSet className="gap-4">
            <FieldLegend variant="label">{TAKEOFF_RULE_LABELS.dn_network}</FieldLegend>
            <p className="text-xs text-muted-foreground">Indiquez la gamme, le fabricant, le certificat et les conditions d&apos;emploi qui justifient cette ligne.</p>
            <Field>
              <FieldLabel htmlFor="verification-reason">Motif</FieldLabel>
              <NativeSelect id="verification-reason" size="sm" value={network.reason}
                onChange={(event) => setNetwork({ ...network, reason: event.target.value })}>
                <option value="">Choisir un motif</option>
                {Object.entries(VERIFICATION_REASONS).filter(([code]) => gasPe ? code !== "system_documented" : code === "system_documented")
                  .map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </NativeSelect>
            </Field>
            <NoteField id="verification-system" label="Référence du système" value={network.reference}
              onChange={(reference) => setNetwork({ ...network, reference })} />
          </FieldSet>
        ) : null}

        {required.includes("scale_dimension") ? (
          <FieldSet className="gap-4">
            <FieldLegend variant="label">{TAKEOFF_RULE_LABELS.scale_dimension}</FieldLegend>
            <p className="text-xs text-muted-foreground">Consultez la cote contradictoire sur le plan, puis indiquez la preuve utilisée pour retenir la quantité.</p>
            <Field>
              <FieldLabel htmlFor="verification-scale-reason">Motif d&apos;échelle</FieldLabel>
              <NativeSelect id="verification-scale-reason" size="sm" value={scale.reason}
                onChange={(event) => setScale({ ...scale, reason: event.target.value })}>
                <option value="">Choisir un motif</option>
                {Object.entries(SCALE_DIMENSION_REASONS).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </NativeSelect>
            </Field>
            <NoteField id="verification-scale-note" label="Ce qui a été vérifié" value={scale.note}
              onChange={(note) => setScale({ ...scale, note })} />
          </FieldSet>
        ) : null}

        {required.includes("area_printed") ? (
          <FieldSet className="gap-4">
            <FieldLegend variant="label">{TAKEOFF_RULE_LABELS.area_printed}</FieldLegend>
            {comparison ? (
              <p className="text-xs text-muted-foreground">
                Surface écrite : <span className="font-mono tabular-nums">{squareMetres(comparison.printed_m2)}</span>
                {" - "}quantité de la ligne : <span className="font-mono tabular-nums">{squareMetres(item.quantity)}</span>
              </p>
            ) : null}
            <Field>
              <FieldLabel htmlFor="verification-area-reason">Motif de surface</FieldLabel>
              <NativeSelect id="verification-area-reason" size="sm" value={area.reason}
                onChange={(event) => setArea({ ...area, reason: event.target.value })}>
                <option value="">Choisir un motif</option>
                {Object.entries(AREA_PRINTED_REASONS).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </NativeSelect>
            </Field>
            {comparison?.printed_basis ? (
              <p className="text-xs text-foreground-secondary">Base de la surface écrite - {RETAINED_SURFACE_BASES[comparison.printed_basis]}</p>
            ) : <FieldSet className="gap-2">
              <FieldLegend variant="label">Base de la surface écrite</FieldLegend>
              {Object.entries(RETAINED_SURFACE_BASES).map(([code, label]) => (
                <label key={code} className="flex items-center gap-2 text-sm">
                  <input type="radio" name="verification-area-basis" value={code} checked={area.basis === code}
                    onChange={() => setArea({ ...area, basis: code })} />
                  {label}
                </label>
              ))}
            </FieldSet>}
            {basis ? (
              <p role="status" className="text-xs text-foreground-secondary">
                {basisSentence(comparable, sameBasis, area.reason === MEASURED_OUTLINE_REASON, Boolean(comparison?.expected_basis))}
              </p>
            ) : null}
            {retain !== null ? (
              <Button size="sm" variant="outline" className="self-start" disabled={busy} onClick={() => onRetainPrinted(retain)}>
                Retenir {squareMetres(retain)}
              </Button>
            ) : null}
            <NoteField id="verification-area-note" label="Note" value={area.note} onChange={(note) => setArea({ ...area, note })} />
          </FieldSet>
        ) : null}

        {error ? <Alert variant="danger" className="px-4 py-2 text-xs">{error}</Alert> : null}
        {blocked && blocked !== error ? <Alert variant="warning" className="px-4 py-2 text-xs">{blocked}</Alert> : null}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Annuler</DialogClose>
          <Button disabled={busy || !accepted} onClick={() => { if (parsed.success && accepted) onConfirm(parsed.data); }}>Confirmer l&apos;acceptation</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
