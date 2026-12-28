"use client";

import { BRIEF_POINT_MAX_LENGTH } from "@/lib/affaires/brief-limits";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { pendingScopeProposal } from "@/lib/affaires/brief-decisions";
import type { AffaireIntakeBriefDraft } from "@/lib/affaires/intake";
import type { ScopeInstruction } from "@/lib/affaires/scope-instruction";
import { scopeInstructionPassage, scopeWarningTerms } from "@/lib/takeoff/plan-reading-passages";

export function ScopeInstructionEditor({ draft, briefOutdated, pending, error, onSave, onSaveNote, onCancel }: {
  draft: AffaireIntakeBriefDraft;
  briefOutdated?: boolean;
  pending: boolean;
  error: string | null;
  onSave: (instruction?: ScopeInstruction, teamNote?: string) => void;
  onSaveNote: (note: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const proposal = briefOutdated ? undefined : pendingScopeProposal(draft);
  const [text, setText] = useState(draft.scopeInstruction?.text ?? proposal ?? "");
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [separation, setSeparation] = useState<{ original: string; note: string } | null>(null);
  const [mode, setMode] = useState<ScopeInstruction["mode"]>(draft.scopeInstruction?.mode ?? "areas");
  const blocked = Boolean(text.trim() && !scopeInstructionPassage(text.trim()));
  const flagged = blocked ? scopeWarningTerms(text) : [];
  const selected = selection && text.slice(selection.start, selection.end).trim();
  const remaining = selection && (text.slice(0, selection.start) + text.slice(selection.end)).trim();
  const hasRoom = draft.vigilancePoints.length < 12;
  const note = separation?.note.trim();
  const staleProposal = Boolean(briefOutdated && draft.pricingScopeProposal);
  const canSave = !staleProposal && !pending && !blocked && Boolean(text.trim()) &&
    (!separation || Boolean(hasRoom && note && note.length <= BRIEF_POINT_MAX_LENGTH));
  const candidates = draft.scope.filter((_, index) =>
    !draft.sources.some(source => source.blockKey === "scope" && source.entryIndex === index));
  useEffect(() => { field.current?.focus(); }, []);

  return <form className="grid gap-4 rounded-control border border-border p-4"
    onSubmit={event => { event.preventDefault(); if (canSave) onSave({ text: text.trim(), mode }, note); }}>
    <fieldset className="grid min-w-0 gap-2" disabled={pending}>
      <legend className="sr-only">Périmètre prioritaire</legend>
      <label className="font-semibold" htmlFor={id}>Ma consigne de chiffrage</label>
      <p className="text-muted-foreground" id={id + "-help"}>Prime sur le dossier. Sans prix ni quantité.</p>
      {staleProposal && <p role="alert" className="text-sm text-danger">
        Le dossier a changé. Actualisez le brief ; votre texte est conservé.
      </p>}
      {proposal && !separation && <div className="grid gap-2 rounded-control border border-border p-4">
        <p className="font-medium">Synthèse IA des notes de chiffrage à valider</p>
        {text !== proposal && <>
          <p className="whitespace-pre-wrap wrap-anywhere">{proposal}</p>
          <Button type="button" className="h-auto justify-self-start whitespace-normal" variant="outline" size="sm"
            onClick={() => { setText(proposal); setSelection(null); field.current?.focus(); }}>
            Remplacer le texte par la synthèse
          </Button>
        </>}
        {draft.scopeInstruction && text !== draft.scopeInstruction.text &&
          <Button type="button" className="justify-self-start" variant="ghost" size="sm"
            onClick={() => { setText(draft.scopeInstruction!.text); setSelection(null); field.current?.focus(); }}>
            Rétablir la consigne enregistrée
          </Button>}
      </div>}
      <Textarea id={id} ref={field} aria-invalid={blocked} aria-describedby={id + (blocked ? "-warning" : "-help")} maxLength={900} required value={text}
        placeholder="Ex. Local technique uniquement"
        onSelect={event => {
          const { selectionStart: start, selectionEnd: end } = event.currentTarget;
          setSelection(start < end ? { start, end } : null);
        }}
        onChange={event => { setSelection(null); setText(event.target.value); }} />
      {blocked && <div id={id + "-warning"} role="status" className="space-y-2 text-sm">
        <p>Cette consigne bloquerait le métré. {separation
          ? "Gardez uniquement le périmètre dans ce champ."
          : hasRoom ? "Dans la consigne, sélectionnez le passage à déplacer en note d'équipe."
          : "12 points de vigilance au maximum : ajoutez la note à un point existant."}</p>
        {flagged.length > 0 && <p className="wrap-anywhere">Vérifiez {flagged.map((token, index) =>
          <span key={token}>{index > 0 && ", "}« <mark>{token}</mark> »</span>)}.</p>}
        {!separation && hasRoom && (selected && remaining ? (
          <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 whitespace-normal" onClick={() => {
            setSeparation({ original: text, note: selected });
            setText(remaining);
            setSelection(null);
            field.current?.focus();
          }}>Déplacer la sélection en note d&apos;équipe</Button>
        ) : text.trim().length <= BRIEF_POINT_MAX_LENGTH && (
          <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 whitespace-normal" onClick={() => onSaveNote(text.trim())}>
            Ajouter aux points de vigilance sans modifier la consigne
          </Button>
        ))}
      </div>}
      {separation && <>
        <label className="font-semibold" htmlFor={id + "-note"}>Note d&apos;équipe</label>
        <Textarea id={id + "-note"} value={separation.note} required maxLength={BRIEF_POINT_MAX_LENGTH}
          aria-describedby={id + "-note-help"} aria-invalid={!note || note.length > BRIEF_POINT_MAX_LENGTH || !hasRoom}
          onChange={event => setSeparation({ ...separation, note: event.target.value })} />
        <p id={id + "-note-help"} className="text-sm text-muted-foreground">
          {!hasRoom ? "Les 12 points de vigilance sont déjà utilisés."
            : !note ? "Renseignez la note ou annulez la séparation."
            : note.length > BRIEF_POINT_MAX_LENGTH ? `Raccourcissez la note à ${BRIEF_POINT_MAX_LENGTH} caractères maximum.`
            : "La note ira aux points de vigilance, pas au métré."}
        </p>
        <Button type="button" variant="link" size="sm" className="justify-self-start" onClick={() => {
          setText(separation.original);
          setSeparation(null);
          setSelection(null);
          field.current?.focus();
        }}>Annuler la séparation</Button>
      </>}
      {!text.trim() && candidates.map(item => (
        <Button type="button" className="h-auto justify-self-start whitespace-normal text-left wrap-anywhere" size="sm" variant="outline"
          key={item} onClick={() => { setText(item); field.current?.focus(); }}>Reprendre comme consigne - {item}</Button>
      ))}
      <fieldset className="grid gap-2">
        <legend className="mb-2 font-semibold">Comment définir le périmètre ?</legend>
        <label className="flex items-center gap-2"><input type="radio" name={id} checked={mode === "areas"}
          onChange={() => setMode("areas")} />Pages entières ou zones délimitées, au choix pour chaque plan</label>
        <label className="flex items-center gap-2"><input type="radio" name={id} checked={mode === "filters"}
          onChange={() => setMode("filters")} />Par des filtres de lot, réseau, niveau ou ouvrage</label>
      </fieldset>
    </fieldset>
    <div role="status">{error && <p className="text-sm text-danger">{error}</p>}</div>
    <div className="flex flex-wrap justify-end gap-2">
      {draft.scopeInstruction && !separation && <Button type="button" size="sm" variant="ghost" disabled={pending}
        onClick={() => onSave()}>Retirer la consigne</Button>}
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onCancel}>Annuler</Button>
      <Button type="submit" size="sm" className="h-auto min-h-8 whitespace-normal" disabled={!canSave} loading={pending}>
        {separation ? "Enregistrer la consigne et la note" : "Enregistrer la consigne"}
      </Button>
    </div>
  </form>;
}
