"use client";

import { useEffect, useRef, useState } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { BriefReviewSection } from "@/lib/affaires/intake";
import { BRIEF_REVIEW_LABELS } from "./BriefReviewPanel";

export function BriefSectionEditor({ section, initial, pending, error, onSave, onCancel, projectLot }: {
  projectLot?: string | null;
  section: BriefReviewSection | "summary" | "lots";
  initial: string[];
  pending: boolean;
  error: string | null;
  onSave: (items: string[]) => void;
  onCancel: () => void;
}) {
  const summary = section === "summary";
  const label = BRIEF_REVIEW_LABELS[section];
  const [items, setItems] = useState(initial.length ? initial : [""]);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => { form.current?.querySelector("textarea")?.focus(); }, []);

  return (
    <form className="grid gap-4" ref={form} onSubmit={event => { event.preventDefault(); onSave(items); }}>
      <fieldset disabled={pending} className="grid min-w-0 gap-2">
        {section === "lots" && projectLot && !items.includes(projectLot) && items.length < 20 &&
          <Button type="button" className="justify-self-start" variant="outline" size="sm"
            onClick={() => setItems([...items.filter(item => item.trim()), projectLot])}>
            Reprendre le lot de la fiche · {projectLot}
          </Button>}
        {items.map((item, index) => (
          <div className="flex items-start gap-2" key={index}>
            <Textarea aria-label={summary ? label : `${label} ${index + 1}`}
              className="brief-edit-field min-h-16" rows={summary ? 4 : 2}
              maxLength={summary ? 900 : section === "lots" ? 160 : 280} required={summary} value={item}
              onChange={event => setItems(items.map((value, i) => i === index ? event.target.value : value))} />
            {!summary && <Button type="button" size="icon" variant="ghost" aria-label={`Supprimer l’élément ${index + 1}`}
              onClick={() => setItems(items.filter((_, i) => i !== index))}><XIcon aria-hidden="true" /></Button>}
          </div>
        ))}
        {!summary && items.length < (section === "lots" ? 20 : 12) && <Button className="justify-self-start" type="button" size="sm" variant="ghost"
          onClick={() => {
            setItems([...items, ""]);
            requestAnimationFrame(() => form.current?.querySelectorAll("textarea")[items.length]?.focus());
          }}><PlusIcon aria-hidden="true" />Ajouter un élément</Button>}
      </fieldset>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onCancel}>Annuler</Button>
        <Button type="submit" size="sm" disabled={pending || (summary && !items[0]?.trim())} loading={pending}>Enregistrer</Button>
      </div>
    </form>
  );
}
