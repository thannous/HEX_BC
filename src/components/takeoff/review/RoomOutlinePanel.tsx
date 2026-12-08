"use client";

import { useEffect, useId, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ROOM_OUTLINE_LIMITS } from "@/lib/takeoff/room-outline-contracts";

import { hasRoomOutlineEditChanges, type useRoomOutlineEditor } from "./useRoomOutlineEditor";

const areaNumber = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 });
const squareMetres = (value: number) => `${areaNumber.format(value)}\u00a0m²`;

export function RoomOutlinePanel({
  canEdit,
  disabled,
  editor,
  reload,
  onCancel,
}: {
  canEdit: boolean;
  disabled: boolean;
  editor: ReturnType<typeof useRoomOutlineEditor>;
  reload: () => void;
  onCancel?: () => void;
}) {
  const designationId = useId();
  const finishTagId = useId();
  const noteId = useId();
  const removeReasonId = useId();
  const designationInputRef = useRef<HTMLInputElement>(null);
  const removeReasonInputRef = useRef<HTMLInputElement>(null);
  const { draft, batch, pending, batchPending, stale } = editor;
  const editingItemId = draft?.editing?.itemId ?? null;
  const removeOpen = draft?.editing?.removeOpen ?? false;

  useEffect(() => {
    if (!editingItemId) return;
    const target = removeOpen ? removeReasonInputRef.current : designationInputRef.current;
    target?.focus();
  }, [editingItemId, removeOpen]);

  const cancel = () => {
    if (draft?.fromBatchId && batch) {
      editor.cancelDraft();
      return;
    }
    (onCancel ?? editor.clear)();
  };

  if (!canEdit && !draft && !batch) return null;

  const isEditingSaved = Boolean(draft?.editing);
  const canSaveEdit = hasRoomOutlineEditChanges(draft);
  const unsavedBatch = batch ? batch.candidates.filter((candidate) => candidate.status !== "saved") : [];
  const selectedBatchCount = unsavedBatch.filter((candidate) => candidate.selected).length;
  const allSelected = unsavedBatch.length > 0 && selectedBatchCount === unsavedBatch.length;

  return (
    <section aria-label="Contour de pièce" className="space-y-2 rounded-control border border-border p-2 text-sm">
      <p className="font-medium">{isEditingSaved ? "Modifier la pièce" : "Contour de pièce"}</p>

      {!draft && !batch && canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || pending || batchPending || stale}
            onClick={() => editor.start("find")}
          >
            Proposer une pièce
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={batchPending}
            disabled={disabled || pending || batchPending || stale}
            onClick={() => void editor.detectBatch()}
          >
            Détecter les pièces de la feuille
          </Button>
        </div>
      )}

      {!draft && batchPending && (
        <p role="status" className="text-xs text-muted-foreground">
          Détection des pièces fermées sur la feuille…
        </p>
      )}

      {!draft && batch && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium">
              {unsavedBatch.length} {unsavedBatch.length > 1 ? "pièces détectées" : "pièce détectée"}
              {batch.savedCount > 0 ? ` · ${batch.savedCount} enregistrée${batch.savedCount > 1 ? "s" : ""}` : ""}
            </p>
            <div className="flex flex-wrap gap-1">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={batch.saving || stale}
                onClick={() => editor.selectAllBatch(!allSelected)}
              >
                {allSelected ? "Tout désélectionner" : "Tout sélectionner"}
              </Button>
            </div>
          </div>

          {batch.truncated && (
            <p role="status" className="text-xs text-muted-foreground">
              Affichage limité aux {batch.initialCount} premières pièces sur {batch.total} détectées. Validez puis
              relancez la détection pour la suite.
            </p>
          )}

          <p className="text-xs text-muted-foreground">
            Brouillons non enregistrés. Vérifiez les désignations et repères avant de valider la sélection.
          </p>

          <ul aria-label="Brouillons de pièces détectées" className="max-h-80 space-y-2 overflow-y-auto pr-1">
            {unsavedBatch.map((candidate, index) => {
              const focused = batch.focusedId === candidate.id;
              return (
                <li
                  key={candidate.id}
                  aria-label={candidate.designation || `Pièce détectée ${index + 1}`}
                  className={`space-y-2 rounded-control border p-2 text-xs ${
                    focused ? "border-info bg-surface" : "border-border-subtle bg-surface-subtle"
                  }`}
                  onMouseEnter={() => editor.focusBatchCandidate(candidate.id)}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex min-w-0 items-center gap-2 font-medium">
                      <input
                        type="checkbox"
                        checked={candidate.selected}
                        disabled={batch.saving || stale}
                        aria-label={`Sélectionner ${candidate.designation || `Pièce détectée ${index + 1}`}`}
                        onChange={() => editor.toggleBatchCandidate(candidate.id)}
                      />
                      <span className="truncate">Pièce {index + 1}</span>
                    </label>
                    <span className="shrink-0 font-semibold tabular-nums">{squareMetres(candidate.areaM2)}</span>
                  </div>

                  {candidate.overlaps.length > 0 && (
                    <p role="status" className="text-xs text-warning">
                      Chevauchement : {squareMetres(candidate.overlapM2)} avec{" "}
                      {candidate.overlaps.map((entry) => entry.designation).join(", ")}.
                    </p>
                  )}

                  <div className="grid gap-1">
                    <Input
                      size="sm"
                      aria-label={`Désignation pièce détectée ${index + 1}`}
                      value={candidate.designation}
                      maxLength={ROOM_OUTLINE_LIMITS.designation}
                      placeholder="Désignation (ex. Bureau 101)"
                      disabled={batch.saving || stale}
                      onFocus={() => editor.focusBatchCandidate(candidate.id)}
                      onChange={(event) =>
                        editor.updateBatchCandidate(candidate.id, { designation: event.target.value })
                      }
                    />
                    <Input
                      size="sm"
                      aria-label={`Repère pièce détectée ${index + 1}`}
                      value={candidate.finishTag}
                      maxLength={ROOM_OUTLINE_LIMITS.finishTag}
                      placeholder="Repère de finition (ex. LVT-1)"
                      disabled={batch.saving || stale}
                      onFocus={() => editor.focusBatchCandidate(candidate.id)}
                      onChange={(event) =>
                        editor.updateBatchCandidate(candidate.id, { finishTag: event.target.value })
                      }
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={batch.saving || stale}
                      onClick={() => editor.editBatchCandidate(candidate.id)}
                    >
                      Ajuster le contour
                    </Button>
                    {candidate.error && (
                      <span role="alert" className="text-danger">
                        {candidate.error}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              loading={batch.saving}
              disabled={batch.saving || stale || !canEdit || selectedBatchCount === 0}
              onClick={() => void editor.saveSelectedBatch()}
            >
              Valider la sélection ({selectedBatchCount})
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={batch.saving} onClick={cancel}>
              Annuler
            </Button>
          </div>
        </div>
      )}

      {draft && draft.mode !== "edit" && (
        <>
          <p role="status" className="text-xs">
            {pending
              ? "Recherche du contour de pièce…"
              : draft.mode === "find"
                ? "Cliquez à l’intérieur de la pièce sur le plan."
                : "Cliquez sur le plan pour poser les sommets de la pièce."}
          </p>
          {draft.finishTag && (
            <p className="text-xs text-muted-foreground">
              Repère de finition prérempli : <span className="font-medium text-foreground">{draft.finishTag}</span>
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {draft.mode === "find" ? (
              <Button type="button" size="sm" variant="outline" disabled={pending || stale} onClick={editor.trace}>
                Tracer le contour
              </Button>
            ) : (
              <>
                <Button type="button" size="sm" disabled={draft.outline.length < 3 || stale} onClick={editor.closeOutline}>
                  Fermer le contour
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={draft.outline.length === 0} onClick={editor.undoVertex}>
                  Annuler le dernier sommet
                </Button>
              </>
            )}
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={cancel}>
              Annuler
            </Button>
          </div>
        </>
      )}

      {draft?.mode === "edit" && (
        <>
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canEdit || !draft.designation.trim()) return;
              if (isEditingSaved && !canSaveEdit) return;
              void editor.save();
            }}
          >
            {draft.areaM2 !== null && (
              <p className="text-xs font-medium tabular-nums">
                {isEditingSaved ? "Surface : " : "Surface proposée : "}
                {squareMetres(draft.areaM2)} ({draft.outline.length} sommets)
              </p>
            )}
            {draft.overlaps.length > 0 && (
              <div role="status" className="rounded-control border border-warning bg-warning/10 p-2 text-xs text-warning">
                <p className="font-medium">
                  Chevauchement détecté : {squareMetres(draft.overlapM2)} avec{" "}
                  {draft.overlaps.map((entry) => `${entry.designation} (${squareMetres(entry.overlap_m2)})`).join(", ")}.
                </p>
                <p>Ajustez les sommets ou vérifiez le périmètre avant de valider.</p>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {draft.editing?.hasDeductions
                ? "Cette pièce porte des déductions de surface : modifiez ses libellés ou retirez d’abord les déductions pour déplacer son contour."
                : isEditingSaved
                  ? "Modifiez les libellés ou glissez les sommets sur le plan avant d’enregistrer."
                  : "Brouillon non enregistré. Glissez les sommets ou déplacez-les avec les flèches du clavier."}
            </p>
            <div className="grid gap-1">
              <label htmlFor={designationId}>Désignation de la pièce</label>
              <Input
                ref={designationInputRef}
                id={designationId}
                value={draft.designation}
                maxLength={ROOM_OUTLINE_LIMITS.designation}
                placeholder="Ex. Bureau 102"
                required
                disabled={pending || stale}
                onChange={(event) => editor.designation(event.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <label htmlFor={finishTagId}>Repère de finition (facultatif)</label>
              <Input
                id={finishTagId}
                value={draft.finishTag}
                maxLength={ROOM_OUTLINE_LIMITS.finishTag}
                placeholder="Ex. LVT-1"
                disabled={pending || stale}
                onChange={(event) => editor.finishTag(event.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <label htmlFor={noteId}>Remarque (facultatif)</label>
              <Input
                id={noteId}
                value={draft.note}
                maxLength={ROOM_OUTLINE_LIMITS.note}
                placeholder="Point à vérifier ou transition"
                disabled={pending || stale}
                onChange={(event) => editor.note(event.target.value)}
              />
            </div>

            {isEditingSaved ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  size="sm"
                  loading={pending}
                  disabled={pending || stale || !canEdit || !draft.designation.trim() || !canSaveEdit}
                >
                  Enregistrer les modifications
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={cancel}>
                  Annuler
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={pending || stale || !canEdit || !draft.designation.trim()}>
                  Valider la pièce
                </Button>
                {!draft.fromBatchId && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending || stale || !canEdit || !draft.designation.trim()}
                    onClick={() => {
                      if (canEdit && draft.designation.trim()) void editor.save({ continueNext: true });
                    }}
                  >
                    Valider et pièce suivante
                  </Button>
                )}
                <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={cancel}>
                  Annuler
                </Button>
              </div>
            )}
          </form>

          {draft.editing && !draft.editing.removeOpen ? (
            <div className="border-t border-border-subtle pt-2">
              <Button
                type="button"
                size="xs"
                variant="danger"
                disabled={pending || stale || !canEdit}
                onClick={() => editor.setRemoveOpen(true)}
              >
                Retirer la pièce
              </Button>
            </div>
          ) : draft.editing?.removeOpen ? (
            <div className="space-y-2 rounded-control border border-danger-border bg-danger-subtle p-2">
              <p className="text-xs font-medium text-danger">
                Retirer « {draft.editing.originalDesignation} » du relevé ?
              </p>
              <div className="grid gap-1">
                <label htmlFor={removeReasonId} className="text-xs">
                  Motif du retrait (facultatif)
                </label>
                <Input
                  ref={removeReasonInputRef}
                  id={removeReasonId}
                  size="sm"
                  value={draft.editing.removeReason}
                  maxLength={ROOM_OUTLINE_LIMITS.note}
                  placeholder="Ex. Doublon ou local hors périmètre"
                  disabled={pending || stale}
                  onChange={(event) => editor.removeReason(event.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="danger-solid"
                  loading={pending}
                  disabled={pending || stale || !canEdit}
                  onClick={() => void editor.confirmRemove()}
                >
                  Confirmer le retrait
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => editor.setRemoveOpen(false)}
                >
                  Annuler le retrait
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}

      {editor.statusMessage && (
        <p role="status" className="text-xs text-muted-foreground">
          {editor.statusMessage}
        </p>
      )}
      {editor.error && (
        <p role="alert" className="text-xs text-danger">
          {editor.error}
        </p>
      )}
      {stale && (
        <Button type="button" size="sm" variant="outline" onClick={reload}>
          Recharger le plan
        </Button>
      )}
    </section>
  );
}
