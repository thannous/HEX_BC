"use client";

import { useId, useState } from "react";
import { ChevronUp } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { controlSurface } from "@/components/ui/input";
import {
  MATERIAL_REQUEST_DELIVERY_PLACE_LABELS,
  MATERIAL_REQUEST_DELIVERY_PLACES,
  type MaterialRequest,
  type MaterialRequestDeliveryPlace,
  type MaterialRequestTechnician,
} from "@/lib/material-requests/contracts";
import { cn } from "@/lib/utils";

import { ChoiceCell, TextCell, usePendingWrites } from "./cells";
import { formatDateOnly } from "./format";
import type { MaterialRequestEditorApi, SaveResult } from "./useMaterialRequestEditor";

const LABEL = "mb-1 block text-xs font-medium text-muted-foreground";
const DELIVERY_OPTIONS = MATERIAL_REQUEST_DELIVERY_PLACES.map((value) => ({
  value,
  label: MATERIAL_REQUEST_DELIVERY_PLACE_LABELS[value],
}));

function FieldError({ id, message }: Readonly<{ id?: string; message: string | null }>) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1 text-xs font-medium text-danger">
      Non enregistré : {message}
    </p>
  );
}

/** A date saved when the field is left, so that a half-typed date never leaves. */
function DateField({
  id,
  value,
  required = false,
  disabled,
  onCommit,
}: Readonly<{
  id: string;
  value: string | null;
  required?: boolean;
  disabled: boolean;
  onCommit: (next: string | null) => Promise<SaveResult>;
}>) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const writes = usePendingWrites(value ?? "");

  const commit = async () => {
    if (draft === null) return;
    const next = draft;
    if (next === "" && required) {
      setDraft(null);
      setError(null);
      return;
    }
    if (next === writes.expected()) {
      if (writes.idle()) {
        setDraft(null);
        setError(null);
      }
      return;
    }
    const result = await writes.send(next, () => onCommit(next === "" ? null : next));
    if (result === null) return;
    if (result.ok) {
      setDraft((current) => (current === next ? null : current));
      setError(null);
    } else {
      setError(result.message);
    }
  };

  return (
    <>
      <input
        id={id}
        type="date"
        className={cn(controlSurface, "h-9 w-full px-2 text-sm")}
        value={draft ?? value ?? ""}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") void commit();
          if (event.key === "Escape") {
            setDraft(null);
            setError(null);
          }
        }}
      />
      <FieldError id={`${id}-error`} message={error} />
    </>
  );
}

function NoteField({
  id,
  value,
  disabled,
  onCommit,
}: Readonly<{
  id: string;
  value: string | null;
  disabled: boolean;
  onCommit: (next: string | null) => Promise<SaveResult>;
}>) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const writes = usePendingWrites((value ?? "").trim());

  return (
    <>
      <textarea
        id={id}
        rows={2}
        maxLength={2000}
        className={cn(controlSurface, "w-full px-2 py-2 text-sm")}
        value={draft ?? value ?? ""}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={async () => {
          if (draft === null) return;
          const next = draft.trim();
          if (next === writes.expected()) {
            if (writes.idle()) {
              setDraft(null);
              setError(null);
            }
            return;
          }
          const result = await writes.send(next, () => onCommit(next.length > 0 ? next : null));
          if (result === null) return;
          if (result.ok) {
            setDraft((current) => (current !== null && current.trim() === next ? null : current));
            setError(null);
          } else {
            setError(result.message);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setDraft(null);
            setError(null);
          }
        }}
      />
      <FieldError id={`${id}-error`} message={error} />
    </>
  );
}

/**
 * What was read at the top of the sheet is a proposal: it is shown as such until the operator confirms
 * it, and the confirmation is its own action, never a side effect of typing.
 */
function Proposal({
  pendingLabel,
  confirmedLabel,
  pendingHelp,
  confirmedHelp,
  confirmAction,
  undoLabel,
  hasValue,
  confirmed,
  canWrite,
  onChange,
  unsaved,
  unsavedHelp,
}: Readonly<{
  /**
   * The field shows a value that is not saved yet (typed, on its way or refused). Confirming then would
   * bear on something else than what the operator sees: the confirmation waits for the save.
   */
  unsaved: boolean;
  unsavedHelp: string;
  pendingLabel: string;
  confirmedLabel: string;
  pendingHelp: string;
  confirmedHelp: string;
  confirmAction: string;
  undoLabel: string;
  hasValue: boolean;
  confirmed: boolean;
  canWrite: boolean;
  onChange: (confirmed: boolean) => Promise<SaveResult>;
}>) {
  const noteId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The server's sentence, as is: it says the value changed elsewhere and what to do.
  const refusal = error ? (
    <p role="alert" className="mt-1 text-xs font-medium text-danger">
      {error}
    </p>
  ) : null;
  if (!hasValue) return refusal;

  const change = async (next: boolean) => {
    if (next && unsaved) return;
    setBusy(true);
    const result = await onChange(next);
    setBusy(false);
    setError(result.ok ? null : result.message);
  };

  return (
    <div
      className={cn(
        "mt-2 rounded-control border px-2 py-2",
        confirmed ? "border-success-border bg-success-subtle" : "border-warning-border bg-warning-light",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={confirmed ? "success" : "warning"} dot>
          {confirmed ? confirmedLabel : pendingLabel}
        </Badge>
        {canWrite && !confirmed ? (
          <Button
            type="button"
            size="sm"
            loading={busy}
            // Not `disabled`: pressing it must still take the focus out of the field, which saves it.
            aria-disabled={unsaved || undefined}
            aria-describedby={unsaved ? noteId : undefined}
            onClick={() => void change(true)}
          >
            {confirmAction}
          </Button>
        ) : null}
        {canWrite && confirmed ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            loading={busy}
            aria-label={undoLabel}
            onClick={() => void change(false)}
          >
            Annuler la confirmation
          </Button>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-foreground-secondary">{confirmed ? confirmedHelp : pendingHelp}</p>
      {unsaved && !confirmed ? (
        <p id={noteId} className="mt-1 text-xs font-medium text-warning">
          {unsavedHelp}
        </p>
      ) : null}
      {refusal}
    </div>
  );
}

/**
 * A material or a supplier read at the top of the sheet waits for its confirmation: the fields are then open from the
 * start, the confirmation being the next thing to do there.
 */
export function requestFieldsOpenAtStart(request: MaterialRequest, canWrite: boolean): boolean {
  const materialPending = Boolean(request.presumed_material) && !request.material_confirmed;
  const supplierPending = Boolean(request.presumed_supplier_id) && !request.supplier_confirmed;
  return canWrite && (materialPending || supplierPending);
}

export function MaterialRequestSummary({ editor, technicianName }: Readonly<{
  editor: MaterialRequestEditorApi;
  technicianName: string | null;
}>) {
  const { request, supplierOptions } = editor.data;
  const supplier = request.presumed_supplier_id
    ? supplierOptions.find((option) => option.id === request.presumed_supplier_id)?.label ?? "Fournisseur retiré de la liste"
    : null;
  const entries = [
    { name: "Technicien", value: request.technician_id ? technicianName ?? "Technicien retiré de la liste" : "Non renseigné" },
    { name: "Demandée le", value: formatDateOnly(request.requested_on) },
    { name: "Réception", value: request.delivery_place ? MATERIAL_REQUEST_DELIVERY_PLACE_LABELS[request.delivery_place] : "Non précisée" },
    request.needed_on || request.is_urgent
      ? { name: "Besoin", value: [request.needed_on && formatDateOnly(request.needed_on), request.is_urgent && "Urgent"].filter(Boolean).join(" · "), pending: request.is_urgent }
      : null,
    request.presumed_material ? {
      name: request.material_confirmed ? "Matière de la demande" : "Matière proposée",
      value: request.material_confirmed ? request.presumed_material : `${request.presumed_material} (à confirmer)`,
      pending: !request.material_confirmed,
    } : null,
    supplier ? {
      name: "Fournisseur proposé",
      value: request.supplier_confirmed ? supplier : `${supplier} (à confirmer)`,
      pending: !request.supplier_confirmed,
    } : null,
  ];
  return (
    <dl aria-label="Informations de la demande" className="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-2 sm:gap-x-8">
      {entries.map((entry) => entry ? (
        <div key={entry.name} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{entry.name}</dt>
          <dd className={cn("break-words text-sm font-medium text-foreground", entry.pending && "text-warning")}>{entry.value}</dd>
        </div>
      ) : null)}
    </dl>
  );
}

/** The request's fields open from its options. */
export function MaterialRequestHeader({
  editor,
  technicians,
  materialListId,
  fieldsId,
  open,
  onOpenChange,
}: Readonly<{
  editor: MaterialRequestEditorApi;
  technicians: readonly MaterialRequestTechnician[];
  materialListId: string;
  fieldsId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}>) {
  const ids = useId();
  const [urgentError, setUrgentError] = useState<string | null>(null);
  const [materialUnsaved, setMaterialUnsaved] = useState(false);
  const [supplierUnsaved, setSupplierUnsaved] = useState(false);
  const { data, canWrite, updateRequest } = editor;
  const { request } = data;
  const readOnly = !canWrite;
  const technicianOptions = technicians
    .filter((technician) => technician.is_active || technician.id === request.technician_id)
    .map((technician) => ({ value: technician.id, label: technician.name }));
  return (
    <section hidden={!open} aria-labelledby={`${ids}-heading`} className="mb-4 rounded-control border border-border bg-surface p-4 sm:p-4">
      <div className="flex items-center justify-between gap-4">
        <h2 id={`${ids}-heading`} className="text-sm font-semibold text-foreground">Informations de la demande</h2>
        <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={fieldsId} onClick={() => onOpenChange(false)}>
          <ChevronUp aria-hidden="true" />
          Replier
        </Button>
      </div>
      <div id={fieldsId} tabIndex={-1} className="mt-2 grid grid-cols-2 gap-4 md:grid-cols-4">
        <div className="col-span-2">
          <label htmlFor={`${ids}-technician`} className={LABEL}>
            Technicien
          </label>
          <ChoiceCell
            id={`${ids}-technician`}
            value={request.technician_id}
            options={technicianOptions}
            emptyLabel="Non renseigné"
            unknownLabel={data.technician?.name ?? "Technicien retiré de la liste"}
            disabled={readOnly}
            onCommit={(technician_id) => updateRequest({ technician_id })}
          />
        </div>
        <div>
          <label htmlFor={`${ids}-requested`} className={LABEL}>
            Date de la demande
          </label>
          <DateField
            id={`${ids}-requested`}
            value={request.requested_on}
            required
            disabled={readOnly}
            onCommit={(requested_on) => updateRequest({ requested_on: requested_on ?? request.requested_on })}
          />
        </div>
        <div>
          <label htmlFor={`${ids}-needed`} className={LABEL}>
            Date de besoin
          </label>
          <DateField
            id={`${ids}-needed`}
            value={request.needed_on}
            disabled={readOnly}
            onCommit={(needed_on) => updateRequest({ needed_on })}
          />
        </div>
        <div className="col-span-2">
          <label htmlFor={`${ids}-place`} className={LABEL}>
            Lieu de réception
          </label>
          <ChoiceCell
            id={`${ids}-place`}
            value={request.delivery_place}
            options={DELIVERY_OPTIONS}
            emptyLabel="Non précisé"
            disabled={readOnly}
            onCommit={(place) => updateRequest({ delivery_place: place as MaterialRequestDeliveryPlace | null })}
          />
        </div>
        <div className="col-span-2">
          <label htmlFor={`${ids}-material`} className={LABEL}>
            Matière présumée
          </label>
          <TextCell
            id={`${ids}-material`}
            value={request.presumed_material}
            list={materialListId}
            maxLength={120}
            placeholder="Si la demande est toute dans une même matière"
            disabled={readOnly}
            onUnsavedChange={setMaterialUnsaved}
            onCommit={(presumed_material) => updateRequest({ presumed_material, material_confirmed: false })}
          />
          <Proposal
            pendingLabel="Matière à confirmer"
            confirmedLabel="Matière confirmée"
            pendingHelp="C’est une proposition : elle ne vaut pour aucune ligne tant que vous ne l’avez pas confirmée."
            confirmedHelp="Elle vaut pour les lignes de l’affaire qui n’indiquent pas de matière."
            confirmAction="Confirmer la matière"
            undoLabel="Annuler la confirmation de la matière"
            hasValue={Boolean(request.presumed_material)}
            confirmed={request.material_confirmed}
            canWrite={canWrite}
            unsaved={materialUnsaved}
            unsavedHelp="La matière saisie n’est pas encore enregistrée : confirmez-la une fois qu’elle l’est."
            // The confirmation names the material shown here: if it was changed elsewhere since, the
            // server confirms nothing and says so.
            onChange={(material_confirmed) =>
              updateRequest(
                material_confirmed && request.presumed_material
                  ? { material_confirmed, expected_presumed_material: request.presumed_material }
                  : { material_confirmed },
              )
            }
          />
        </div>
        <div className="col-span-2">
          <label htmlFor={`${ids}-supplier`} className={LABEL}>
            Fournisseur présumé
          </label>
          <ChoiceCell
            id={`${ids}-supplier`}
            value={request.presumed_supplier_id}
            options={data.supplierOptions.map((option) => ({ value: option.id, label: option.label }))}
            emptyLabel="Aucun"
            unknownLabel="Fournisseur retiré de la liste"
            searchable
            placeholder="Chercher un fournisseur…"
            disabled={readOnly}
            onUnsavedChange={setSupplierUnsaved}
            onCommit={(presumed_supplier_id) => updateRequest({ presumed_supplier_id, supplier_confirmed: false })}
          />
          <Proposal
            pendingLabel="Fournisseur à confirmer"
            confirmedLabel="Fournisseur confirmé"
            pendingHelp="C’est une indication lue en tête de demande : à confirmer avant de s’y fier."
            confirmedHelp="Il est proposé sur les lignes qui n’indiquent pas de fournisseur."
            confirmAction="Confirmer le fournisseur"
            undoLabel="Annuler la confirmation du fournisseur"
            hasValue={Boolean(request.presumed_supplier_id)}
            confirmed={request.supplier_confirmed}
            canWrite={canWrite}
            unsaved={supplierUnsaved}
            unsavedHelp="Le fournisseur choisi n’est pas encore enregistré : confirmez-le une fois qu’il l’est."
            onChange={(supplier_confirmed) =>
              updateRequest(
                supplier_confirmed && request.presumed_supplier_id
                  ? { supplier_confirmed, expected_presumed_supplier_id: request.presumed_supplier_id }
                  : { supplier_confirmed },
              )
            }
          />
        </div>
        <div className="col-span-2">
          <label htmlFor={`${ids}-note`} className={LABEL}>
            Note
          </label>
          <NoteField
            id={`${ids}-note`}
            value={request.note}
            disabled={readOnly}
            onCommit={(note) => updateRequest({ note })}
          />
        </div>
        <div className="col-span-2">
          <label className="flex min-h-9 items-center gap-2 text-sm font-medium text-foreground">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={request.is_urgent}
              disabled={readOnly}
              onChange={async (event) => {
                const result = await updateRequest({ is_urgent: event.currentTarget.checked });
                setUrgentError(result.ok ? null : result.message);
              }}
            />
            Urgent
          </label>
          <FieldError message={urgentError} />
        </div>
      </div>
    </section>
  );
}
