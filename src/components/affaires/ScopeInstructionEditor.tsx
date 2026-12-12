"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { AffaireIntakeBriefDraft } from "@/lib/affaires/intake";
import type { ScopeInstruction } from "@/lib/affaires/scope-instruction";
import { scopePassage } from "@/lib/takeoff/plan-reading-passages";

export function ScopeInstructionEditor({ draft, pending, error, onSave, onSaveNote, onCancel }: {
  draft: AffaireIntakeBriefDraft;
  pending: boolean;
  error: string | null;
  onSave: (instruction?: ScopeInstruction) => void;
  onSaveNote: (note: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(draft.scopeInstruction?.text ?? "");
  const [mode, setMode] = useState<ScopeInstruction["mode"]>(draft.scopeInstruction?.mode ?? "areas");
  const blocked = Boolean(text.trim() && !scopePassage(text.trim()));
  const noteFits = text.trim().length <= 280 && draft.vigilancePoints.length < 12;
  const candidates = draft.scope.filter((_, index) =>
    !draft.sources.some(source => source.blockKey === "scope" && source.entryIndex === index));
  useEffect(() => { field.current?.focus(); }, []);

  return <form className="grid gap-4 rounded-control border border-border p-4"
    onSubmit={event => { event.preventDefault(); if (text.trim() && !blocked) onSave({ text: text.trim(), mode }); }}>
    <fieldset className="grid min-w-0 gap-2" disabled={pending}>
      <legend className="sr-only">Périmètre prioritaire</legend>
      <label className="font-semibold" htmlFor={id}>Ma consigne de chiffrage</label>
      <p className="text-muted-foreground" id={id + "-help"}>Elle prime sur les constats du dossier. Décrivez le périmètre sans prix ni quantité.</p>
      <Textarea id={id} ref={field} aria-invalid={blocked} aria-describedby={id + (blocked ? "-warning" : "-help")} maxLength={900} required value={text}
        placeholder="Ex. Local technique uniquement" onChange={event => setText(event.target.value)} />
      {blocked && <div id={id + "-warning"} role="status" className="space-y-2 text-sm">
        <p>Cette consigne bloquerait le métré. Gardez uniquement le périmètre, par exemple « Plomberie du lot 08 au RDC ».</p>
        <p className="wrap-anywhere">{text.split(/(\s+)/).map((token, index) =>
          token.trim() && !scopePassage(token) ? <mark key={index}>{token}</mark> : token)}</p>
        <p>Vérifiez l’indice sur le plan. Conservez les comparaisons avec la DPGF dans les points de vigilance, séparés de la lecture du plan.</p>
        {noteFits && <Button type="button" variant="outline" size="sm" onClick={() => onSaveNote(text.trim())}>
          Ajouter aux points de vigilance sans modifier la consigne
        </Button>}
      </div>}
      {!text.trim() && candidates.map(item => (
        <Button type="button" className="h-auto justify-self-start whitespace-normal text-left wrap-anywhere" size="sm" variant="outline"
          key={item} onClick={() => { setText(item); field.current?.focus(); }}>Reprendre comme consigne · {item}</Button>
      ))}
      <fieldset className="grid gap-2">
        <legend className="mb-2 font-semibold">Comment limiter le métré ?</legend>
        <label className="flex items-center gap-2"><input type="radio" name={id} checked={mode === "areas"}
          onChange={() => setMode("areas")} />Par un contour sur le plan</label>
        <label className="flex items-center gap-2"><input type="radio" name={id} checked={mode === "filters"}
          onChange={() => setMode("filters")} />Par des filtres de lot, réseau, niveau ou ouvrage</label>
      </fieldset>
    </fieldset>
    <div role="status">{error && <p className="text-sm text-danger">{error}</p>}</div>
    <div className="flex flex-wrap justify-end gap-2">
      {draft.scopeInstruction && <Button type="button" size="sm" variant="ghost" disabled={pending}
        onClick={() => onSave()}>Retirer la consigne</Button>}
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onCancel}>Annuler</Button>
      <Button type="submit" size="sm" disabled={pending || !text.trim() || blocked} loading={pending}>Enregistrer la consigne</Button>
    </div>
  </form>;
}
