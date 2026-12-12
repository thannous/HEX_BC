"use client";

import { Check, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { annotationLimits } from "@/lib/takeoff/plan-annotations/contracts";
import type { Lettering } from "@/lib/takeoff/plan-annotations/geometry";

export function AnnotationInput({ frame, mark, finish, cancel }: {
  frame: ItemDetailPageFrame; mark: Lettering; finish: (draft: Lettering) => boolean; cancel: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(mark.text);
  const ended = useRef(false);
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, [frame.overlay]);
  if (!frame.overlay) return null;
  const submit = () => {
    if (ended.current) return;
    ended.current = finish({ ...mark, text });
  };
  const max = annotationLimits[mark.kind];
  const { free, offset, scale, size } = frame;
  const width = Math.min(292, free.width - 12);
  const left = Math.max(free.x + 6, Math.min(free.x + free.width - width - 6, offset.x + mark.at.x * size.width * scale - width / 2));
  const y = offset.y + mark.at.y * size.height * scale;
  const height = mark.kind === "note" ? 168 : 130;
  const top = Math.max(free.y + 6, Math.min(free.y + free.height - height, y + height < free.y + free.height ? y + 10 : y - height));
  return createPortal(<div data-plan-tap-ignore="" role="group" aria-label="Édition de l’annotation"
    className="pointer-events-auto absolute rounded-control border border-border bg-surface p-2 text-sm shadow-md"
    style={{ top, left, width }} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) submit(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape") { event.preventDefault(); ended.current = true; cancel(); }
      else if (event.key === "Enter" && !event.shiftKey && event.target === field.current) { event.preventDefault(); submit(); }
    }}>
    <Textarea ref={field} value={text} onChange={event => setText(event.target.value)} maxLength={max}
      aria-label={mark.kind === "note" ? "Contenu de la note" : "Texte sur le plan"}
      rows={mark.kind === "note" ? 4 : 2} placeholder="Écrivez ici…"
      className="block min-h-0 field-sizing-fixed w-full resize-none rounded-tag border border-border bg-surface px-2 py-1 text-base text-foreground" />
    <div className="mt-1 flex items-center justify-between gap-1" onPointerDown={event => event.preventDefault()}>
      <span className="text-xs text-muted-foreground">{text.length}/{max} · Maj ↵</span>
      <Button variant="ghost" size="icon-sm" className="pointer-coarse:size-11" aria-label="Annuler la saisie"
        onClick={() => { ended.current = true; cancel(); }}><X /></Button>
      <Button size="sm" className="pointer-coarse:h-11" disabled={!text.trim()} onClick={submit}><Check />Valider</Button>
    </div>
  </div>, frame.overlay);
}
