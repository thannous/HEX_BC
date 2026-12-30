"use client";

import { BRIEF_POINT_MAX_LENGTH } from "@/lib/affaires/brief-limits";
import { useEffect, useRef, useState } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { briefLotKeyFor } from "@/lib/affaires/brief-lots";
import { BRIEF_REVIEW_LABELS, type EditableSection } from "./BriefReviewPanel";

export function BriefSectionEditor({ section, initial, pending, error, onSave, onCancel, projectLot }: {
  projectLot?: string | null;
  section: Exclude<EditableSection, "instruction">;
  initial: string[];
  pending: boolean;
  error: string | null;
  onSave: (items: string[]) => void;
  onCancel: () => void;
}) {
  const single = section === "summary" || section === "project_object";
  const label = BRIEF_REVIEW_LABELS[section];
  const [items, setItems] = useState(initial.length ? initial : [""]);
  const keyFor = briefLotKeyFor(projectLot ? [...items, projectLot] : items);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => { form.current?.querySelector("textarea")?.focus(); }, []);

  return (
    <form className="grid gap-4" ref={form} onSubmit={event => { event.preventDefault(); onSave(items); }}>
      <fieldset disabled={pending} className="grid min-w-0 gap-2">
        {section === "lots" && projectLot && !items.some(item => keyFor(item) === keyFor(projectLot)) && items.length < 20 &&
          <Button type="button" className="justify-self-start" variant="outline" size="sm"
            onClick={() => setItems([...items.filter(item => item.trim()), projectLot])}>
            Reprendre le lot de la fiche - {projectLot}
          </Button>}
        {section === "lots" && <p className="brief-empty-text">
          Supprimer un lot conserve ses fichiers.
        </p>}
        {section === "project_object" && <p className="brief-empty-text">
          Si vous modifiez l&apos;objet, vous devrez valider à nouveau le périmètre.
        </p>}
        {items.map((item, index) => (
          <div className="flex items-start gap-2" key={index}>
            <Textarea aria-label={single ? label : `${label} ${index + 1}`}
              className="brief-edit-field min-h-16" rows={single ? 4 : 2}
              maxLength={section === "project_object" ? 400 : section === "summary" ? 900 : section === "lots" ? 160 : BRIEF_POINT_MAX_LENGTH} required={single} value={item}
              onChange={event => setItems(items.map((value, i) => i === index ? event.target.value : value))} />
            {!single && <Button type="button" size="icon" variant="ghost" aria-label={`Supprimer l'élément ${index + 1}`}
              onClick={() => setItems(items.filter((_, i) => i !== index))}><XIcon aria-hidden="true" /></Button>}
          </div>
        ))}
        {!single && items.length < (section === "lots" ? 20 : 12) && <Button className="justify-self-start" type="button" size="sm" variant="ghost"
          onClick={() => {
            setItems([...items, ""]);
            requestAnimationFrame(() => form.current?.querySelectorAll("textarea")[items.length]?.focus());
          }}><PlusIcon aria-hidden="true" />Ajouter un élément</Button>}
      </fieldset>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onCancel}>Annuler</Button>
        <Button type="submit" size="sm" disabled={pending || (single && !items[0]?.trim())} loading={pending}>Enregistrer</Button>
      </div>
    </form>
  );
}
