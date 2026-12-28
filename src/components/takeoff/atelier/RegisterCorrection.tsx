"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { fetchTakeoffReview, patchTakeoffItems } from "@/lib/takeoff/client";
import { fetchItemLine } from "@/lib/takeoff/item-table-client";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { formatItemQuantity } from "@/lib/takeoff/item-table-labels";
import { isTakeoffLengthUnit } from "@/lib/takeoff/units";
import { hasToEnter, parseQuantity, quantityInput } from "../review/targeted-review-entry";

type Reading = ItemTableResponseLine["readings"][number];
type Answer = NonNullable<Reading["answer"]>;
type Observation = Answer["observations"][number];

export function editableLength(row: Observation) {
  return row.role === "contribution" && !!row.takeoffItemId && !!row.row && !row.row.isExcluded
    && isTakeoffLengthUnit(row.row.unit);
}

export function canEditLength(line: ItemTableResponseLine, reading: Reading) {
  return !line.wholeEntry && !line.entry && !reading.entry && !reading.sent && reading.decision?.kind !== "set_aside"
    && reading.answer?.outcome === "measured" && !reading.verifiedMarks?.counted;
}

export type LengthCorrection = {
  projectId: string; itemId: string; listRevisionId: string; label: string;
  planKey: string; planName: string; jobId: string; answerId: string; revision: string;
  observation: Observation; number: number; linked: boolean;
};

// Re-read the current plan's contribution just before saving. Neither a drawing's vector id
// nor the total of this poste (which can cover several sheets) identifies the row to edit.
async function stillCurrent(target: LengthCorrection, signal: AbortSignal) {
  const { projectId, itemId, observation } = target;
  const detail = await fetchItemLine(projectId, itemId, true, { signal });
  const reading = detail.line.readings.find(r => r.planKey === target.planKey);
  const answer = reading?.answer;
  const row = answer?.observations.find(r => r.observationId === observation.observationId);
  return detail.canReview && detail.projectId === projectId && detail.listRevisionId === target.listRevisionId
    && detail.line.itemId === itemId && reading && canEditLength(detail.line, reading)
    && answer?.jobId === target.jobId && answer.answerId === target.answerId && answer.revision === target.revision
    && row && editableLength(row) && row.takeoffItemId === observation.takeoffItemId && row.page === observation.page
    && row.row?.quantity === observation.row?.quantity && row.row?.unit === observation.row?.unit
    && row.row?.isVerified === observation.row?.isVerified;
}

const changed = "Ce relevé a changé ou n’est plus modifiable. Fermez pour actualiser le plan avant de le corriger.";
const refused = "Correction refusée. Contrôlez la contribution avant de réessayer.";

export function RegisterCorrection({ target, onClose, onRefused }: {
  target: LengthCorrection;
  onClose: (result: "cancel" | "refresh" | "saved", value?: number) => void;
  onRefused: (error: unknown) => boolean;
}) {
  const { jobId, observation } = target;
  const { row, takeoffItemId } = observation;
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [text, setText] = useState(() => row ? quantityInput(row.quantity) : "");
  const [version, setVersion] = useState<string>();
  const [error, setError] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const { signal } = controller;
    void fetchTakeoffReview(jobId, { signal }).then(({ job, items }) => {
      if (signal.aborted) return;
      const item = items.data.find(i => i.id === takeoffItemId);
      if (!editableLength(observation) || job.id !== jobId || job.project_id !== target.projectId
        || job.status !== "completed" || !item || item.is_excluded || item.is_verified !== row?.isVerified
        || item.source_page !== observation.page || item.unit !== row.unit || item.quantity !== row.quantity) {
        setError(changed);
      } else if (hasToEnter(item) || item.quantity_reductions?.length || item.quantity_entered_by) {
        setError("Ce relevé comporte une saisie ou une déduction à justifier. Utilisez « Contrôler la contribution ».");
      } else setVersion(item.updated_at);
    }).catch(error => {
      if (!signal.aborted && !onRefused(error)) setError("Lecture du relevé impossible. Fermez et réessayez.");
    });
    return () => controller.abort();
  }, [jobId, observation, onRefused, row, takeoffItemId, target.projectId]);

  const value = /^\d+(?:[.,]\d{1,3})?$/.test(text.trim()) ? parseQuantity(text) : null;
  const invalid = touched && !value;
  const close = () => { if (!saving.current) onClose(error ? "refresh" : "cancel"); };
  const submit = async () => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || saving.current || !version || !takeoffItemId || error) return;
    if (!value || value === row?.quantity) {
      setTouched(true);
      input.current?.focus();
      return;
    }
    saving.current = true;
    setBusy(true);
    let submitted = false;
    try {
      const current = await stillCurrent(target, signal);
      if (signal.aborted) return;
      if (!current) return setError(changed);
      // The server compares the version obtained on opening, even if a concurrent edit
      // happened after the last read. A refusal or a lost response must never be retried.
      submitted = true;
      const { results } = await patchTakeoffItems(jobId, { items: [
        { item_id: takeoffItemId, updated_at: version, fields: { quantity: value } },
      ] });
      if (signal.aborted) return;
      const saved = results[0];
      if (!saved?.success || saved.item_id !== takeoffItemId || saved.item.quantity !== value) return setError(refused);
      onClose("saved", value);
    } catch (failure) {
      if (!signal.aborted && !onRefused(failure)) setError(submitted
        ? "Enregistrement non confirmé. Fermez pour vérifier la longueur avant de réessayer."
        : "Vérification du relevé impossible. Aucune correction envoyée.");
    } finally {
      saving.current = false;
      if (!signal.aborted) setBusy(false);
    }
  };

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent size="sm" initialFocus={input} showCloseButton={false} overlayProps={{ className: "bg-foreground/20" }}
      className="top-auto bottom-4 translate-y-0 sm:right-4 sm:left-auto sm:max-w-sm sm:translate-x-0 lg:top-1/2 lg:bottom-auto lg:-translate-y-1/2">
      <DialogHeader className="pr-0">
        <DialogTitle>Corriger la longueur</DialogTitle>
        <DialogDescription className="wrap-anywhere">{target.label} · {target.planName} · p. {observation.page}
          <span className="block">{target.number} - Contribution · {target.linked ? "Tracé associé" : "Localisation à la feuille uniquement"}</span>
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : row && <>
          <form id={id} noValidate className="grid gap-2" onSubmit={event => { event.preventDefault(); void submit(); }}>
            <p id={id + "-current"} className="text-sm text-muted-foreground">Longueur actuelle · {formatItemQuantity(row.quantity, row.unit)}</p>
            <label htmlFor={id + "-length"} className="text-sm font-medium">Nouvelle longueur ({row.unit})</label>
            <Input ref={input} id={id + "-length"} name="longueur" type="text" inputMode="decimal" autoComplete="off"
              required value={text} readOnly={busy} onChange={event => setText(event.target.value)} onFocus={event => event.target.select()}
              onBlur={() => setTouched(true)} aria-invalid={invalid} aria-describedby={id + "-current" + (invalid ? " " + id + "-error" : "")} />
            {invalid && <p id={id + "-error"} aria-live="polite" className="text-sm text-danger">Saisissez une longueur positive avec trois décimales au maximum.</p>}
          </form>
          <p className="text-sm text-muted-foreground">{target.linked && "Le tracé reste inchangé. "}{row.isVerified
            ? "La correction annulera la vérification de ce relevé." : "Le relevé restera à vérifier."}</p>
          {(!version || busy) && <p role="status">{busy ? "Enregistrement…" : "Vérification du relevé…"}</p>}
        </>}
      </DialogBody>
      <DialogFooter>
        <Button type="button" className="min-h-11" variant="outline" disabled={busy} onClick={close}>{error ? "Fermer" : "Annuler"}</Button>
        {!error && <Button className="min-h-11" type="submit" form={id} disabled={busy || !version || value === row?.quantity}>Enregistrer la correction</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
