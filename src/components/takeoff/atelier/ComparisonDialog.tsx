"use client";

import { CircleCheck, Crosshair, Expand, Link2, MapPin, Scan } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { DESIGN_TOKENS } from "@/lib/design-tokens";
import type { PlanBox } from "@/lib/takeoff/plan-bring";
import { cn } from "@/lib/utils";

type Sheet = RefObject<HTMLCanvasElement | null>;
export type Drawing = { id: string; label: string; role: string; box: PlanBox; detail?: string; preferred?: boolean };
type Result = {
  title: string; text: string; linked?: boolean; counted?: boolean;
  action?: { label: string; question: string; apply: () => void };
};

// Both views come from the already painted sheet, in its rotated coordinates.
// Using the whole sheet to clamp the zoom keeps context even at the edges.
function paint(source: HTMLCanvasElement, output: HTMLCanvasElement, box: PlanBox, whole: boolean) {
  const ctx = output.getContext("2d");
  const { width: w, height: h } = source;
  const { width, height } = output;
  if (!ctx || !w || !h) return false;
  const x = w * ((box.x0 + box.x1) / 2);
  const y = h * ((box.y0 + box.y1) / 2);
  const bw = w * (box.x1 - box.x0);
  const bh = h * (box.y1 - box.y0);
  const fit = Math.min(width / w, height / h);
  const zoom = whole ? fit : Math.max(fit, Math.min(7 * fit, width / (bw * 1.5), height / (bh * 1.5)));
  const start = (frame: number, size: number, point: number) => frame >= size * zoom ? (frame - size * zoom) / 2
    : Math.min(0, Math.max(frame - size * zoom, frame / 2 - point * zoom));
  const left = start(width, w, x);
  const top = start(height, h, y);
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(source, left, top, w * zoom, h * zoom);
  const cx = left + x * zoom;
  const cy = top + y * zoom;
  ctx.beginPath();
  if (bw || bh) ctx.rect(cx - bw * zoom / 2 - 6, cy - bh * zoom / 2 - 6, bw * zoom + 12, bh * zoom + 12);
  else ctx.arc(cx, cy, whole ? 27 : 42, 0, 2 * Math.PI);
  ctx.lineWidth = 11;
  ctx.strokeStyle = DESIGN_TOKENS.paper;
  ctx.stroke();
  ctx.lineWidth = 6;
  ctx.strokeStyle = DESIGN_TOKENS.brandOrange;
  ctx.stroke();
  return true;
}

function View({ drawing, sheet, whole, overview, proof, fail }: {
  drawing: Drawing; sheet: Sheet; whole: boolean; overview?: boolean; proof?: boolean; fail: () => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const title = overview ? "Feuille entière" : drawing.label;
  const role = overview ? "Localisation" : drawing.role;
  useLayoutEffect(() => {
    const source = sheet.current;
    try {
      if (!source || !ref.current || !paint(source, ref.current, drawing.box, whole)) fail();
    } catch { fail(); }
  }, [drawing.box, sheet, whole, fail]);
  return <figure className="min-w-0 overflow-hidden rounded-card border border-border">
    <figcaption className="flex flex-wrap items-center justify-between gap-1 border-b border-border bg-surface-subtle px-4 py-2">
      <strong className="flex items-center gap-2"><Scan className="size-4" aria-hidden />{title}</strong>
      <span className={cn("flex items-center gap-1 rounded-control bg-surface px-2 py-1 text-xs font-medium",
        proof && "bg-success-light text-success")}>
        {proof ? <Link2 aria-hidden className="size-3.5" /> : <MapPin aria-hidden className="size-3.5" />}{role}
      </span>
    </figcaption>
    <canvas className="block h-auto w-full bg-paper" width="960" height="600" ref={ref} role="img"
      aria-label={`${title}, ${role}, ${whole ? "sur la feuille" : "vue rapprochée"}`} />
    {drawing.detail && <p className="flex items-center gap-2 border-t border-border px-4 py-2 text-xs text-foreground-secondary">
      <span aria-hidden className="relative h-5 w-8 rounded-tag border border-current">
        <span className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-warning"
          style={{ left: `${100 * drawing.box.x0}%`, top: `${100 * drawing.box.y0}%` }} />
      </span>
      {drawing.detail} de la feuille
    </p>}
  </figure>;
}

export function ComparisonDialog({ label, page, sheet, first, others, result, close, more, manage }: {
  label: string; page: number; sheet: Sheet; first: Drawing; others: Drawing[];
  result: (id?: string) => Result; close: () => void; more?: ReactNode; manage?: () => void;
}) {
  const [whole, setWhole] = useState(false);
  const [choice, setChoice] = useState<string>();
  const [asked, setAsked] = useState<string>();
  const [failed, setFailed] = useState(false);
  const initial = others.length === 1 || others[0]?.preferred ? others[0] : undefined;
  const other = choice === undefined ? initial : others.find(view => view.id === choice);
  const { linked, counted, title, text, action } = result(other?.id);
  const asking = other && action && asked === other.id;
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent size="xl" className="max-sm:p-2 sm:max-w-[min(59rem,calc(100vw-2rem))]" onKeyDown={event => event.stopPropagation()}>
      <div className="flex flex-wrap items-center justify-between gap-2 pr-12">
        <div className="min-w-0">
          <DialogDescription>Page {page} · {first.label}</DialogDescription>
          <DialogTitle className="wrap-anywhere">{label}</DialogTitle>
        </div>
        {!failed && other && <Button variant="outline" type="button" size="sm" onClick={() => setWhole(!whole)}>
          {whole ? <Crosshair aria-hidden /> : <Expand aria-hidden />}{whole ? "Centrer sur le repère" : "Voir en entier"}
        </Button>}
      </div>
      {failed ? <p role="alert">Dessin indisponible. Revenez au plan et vérifiez le chargement de la feuille.</p> : <>
        {others.length > 1 && <label className="flex items-center gap-2">
          <span className="shrink-0">Comparer avec</span>
          <NativeSelect size="sm" value={other?.id ?? ""} onChange={event => { setChoice(event.target.value); setAsked(undefined); }}>
            <option value="">Choisir un repère</option>
            {others.map(view => <option value={view.id} key={view.id}>{view.label} · {view.role}{view.detail && ` · ${view.detail}`}</option>)}
          </NativeSelect>
        </label>}
        <div className="relative grid gap-2 sm:grid-cols-2 sm:gap-4">
          <View drawing={first} sheet={sheet} whole={!!other && whole} fail={() => setFailed(true)} />
          <View drawing={other ?? first} sheet={sheet} whole={!other || whole} overview={!other} proof={linked} fail={() => setFailed(true)} />
          {linked && <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-paper bg-success p-2 text-success-foreground">
            <Link2 aria-hidden className="size-5" /></span>}
        </div>
        <div role="status" className={cn("flex items-center gap-2 rounded-card bg-surface-subtle p-4",
          counted && "bg-success-subtle text-success", asking && "bg-warning-subtle text-warning")}>
          {counted && !asking && <CircleCheck className="size-5 shrink-0" aria-hidden />}
          <div><strong>{asking ? action.question : title}</strong>
            <p className="mt-1 text-xs">{asking ? "Vous pourrez annuler avant l’enregistrement dans le volet des repères." : text}</p></div>
        </div>
        {more}
      </>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {manage && !asking && <Button variant="ghost" className="mr-auto" type="button" onClick={manage}>Gérer le pointage</Button>}
        {!failed && action && other && (asking ? <>
          <Button type="button" variant="outline" onClick={() => setAsked(undefined)}>Annuler</Button>
          <Button type="button" onClick={action.apply}>Confirmer</Button>
        </> : <Button type="button" variant="outline" onClick={() => setAsked(other.id)}>{action.label}</Button>)}
        {!asking && <Button type="button" onClick={close}>Retour au poste</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}
