"use client";

import { useId } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ROOM_OUTLINE_LIMITS } from "@/lib/takeoff/room-outline-contracts";

import type { useRoomOutlineEditor } from "./useRoomOutlineEditor";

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
  const { draft, pending, stale } = editor;
  const cancel = onCancel ?? editor.clear;

  if (!canEdit && !draft) return null;

  return (
    <section aria-label="Contour de pièce" className="space-y-2 rounded-control border border-border p-2 text-sm">
      <p className="font-medium">Contour de pièce</p>
      {!draft && canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || pending || stale}
            onClick={() => editor.start("find")}
          >
            Proposer une pièce
          </Button>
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
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (canEdit && draft.designation.trim()) void editor.save();
          }}
        >
          {draft.areaM2 !== null && (
            <p className="text-xs font-medium tabular-nums">
              Surface proposée : {squareMetres(draft.areaM2)} ({draft.outline.length} sommets)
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
            Brouillon non enregistré. Glissez les sommets ou déplacez-les avec les flèches du clavier.
          </p>
          <div className="grid gap-1">
            <label htmlFor={designationId}>Désignation de la pièce</label>
            <Input
              id={designationId}
              value={draft.designation}
              maxLength={ROOM_OUTLINE_LIMITS.designation}
              placeholder="Ex. Bureau 102"
              required
              disabled={pending}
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
              disabled={pending}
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
              disabled={pending}
              onChange={(event) => editor.note(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={pending || stale || !canEdit || !draft.designation.trim()}>
              Valider la pièce
            </Button>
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
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={cancel}>
              Annuler
            </Button>
          </div>
        </form>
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
