"use client";

import { useId } from "react";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import { formatDenominator } from "@/lib/takeoff/vectors/scale";
import type { PipeTraceReview } from "./usePipeTrace";
import { PIPE_TRACE_STOP, type PipeTraceSegment } from "@/lib/takeoff/vectors/pipe-trace";

const format = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const metres = (length: number) => format.format(length) + " m";
function repere(axis: Pick<PipeTraceSegment, "segment_m">) {
  const [x, y] = axis.segment_m;
  return "x " + metres(x) + ", y " + metres(y);
}
function branchLabel(index: number) {
  let label = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + (n - 1) % 26) + label;
  return label;
}
function branches(review: PipeTraceReview) {
  let next = 0;
  return (review.route?.junctions ?? []).map(junction => ({ junction, options: junction.options.map(segment => ({ segment, label: branchLabel(next++) })) }));
}

export function PipeTracePanel({ review, pageNumber, startDisabled, start, cancel, validate }: {
  review: PipeTraceReview; pageNumber: number; startDisabled: boolean; start?: () => void; cancel?: () => void; validate: () => void;
}) {
  const reasonId = useId();
  const { sheet, draft, route } = review;
  if (!sheet) return null;
  const seed = route?.segments.find(segment => segment.id === draft?.seed);
  const canStart = sheet.retained && sheet.scale_usable && sheet.can_validate;
  return <section aria-label="Suivi de conduite" className="grid gap-2 text-sm">
    {!draft && start && <Button size="sm" variant="outline" disabled={startDisabled || !canStart} onClick={start}>Suivre cette conduite</Button>}
    {sheet.requires_reread && <p className="text-xs text-warning">Certains axes de cette ancienne lecture sont à relire. Relancez le métré pour les distinguer de l’existant.</p>}
    {!sheet.retained ? <p className="text-xs text-muted-foreground">Sélectionnez la révision retenue pour suivre une conduite.</p>
      : !sheet.scale_usable && <p className="text-xs text-muted-foreground">Vérifiez l’échelle de cette feuille pour suivre une conduite.</p>}
    {draft && <FieldSet disabled={review.pending} className="grid min-w-0 gap-2 rounded-control border border-border p-2">
      <FieldLegend className="px-1 font-medium">Suivre cette conduite</FieldLegend>
      <p className="text-xs">{sheet.name} · Révision {sheet.index ?? "sans indice (PDF " + sheet.source_sha256.slice(0, 10) + ")"} · page {pageNumber}</p>
      {!route && <p>Cliquez sur l’axe d’un tuyau. Au clavier, utilisez les flèches sur le plan, puis Entrée.</p>}
      {draft.hint && <p role="status">{draft.hint}</p>}
      {draft.candidates.map((axis, i) => <Button key={axis.id} size="sm" variant="outline" onClick={() => review.select(axis.id)}>
        Axe {i + 1} · {axis.network} · {repere(axis)}
      </Button>)}
      {route && <>
        {review.scaleCoversRoute
          ? <p aria-live="polite"><strong>{seed?.network ?? route.segments[0]?.network} · {metres(route.length_m)}</strong> proposés</p>
          : <p role="status" className="text-warning">La cote de contrôle ne couvre pas ce chemin. Choisissez une autre branche ou arrêtez le parcours avant la zone.</p>}
        {review.scopeToReview && <p role="status" className="text-warning">La mention « existant conservé » peut désigner plusieurs conduites de ce réseau. Vérifiez le chemin surligné et précisez dans le motif pourquoi il est retenu.</p>}
        {seed && <p className="text-xs">Repère de départ · {repere(seed)}</p>}
        {branches(review).map(({ junction, options }) => <FieldSet key={junction.id} className="grid gap-1">
          <FieldLegend className="text-xs font-medium">Choisir la suite à x {metres(junction.point.x)}, y {metres(junction.point.y)}</FieldLegend>
          {options.map(({ segment, label }) => <Button key={segment.id} size="sm" variant="outline" aria-label={"Branche " + label}
            onClick={() => review.choose(junction.id, segment.id)}>Branche {label}{segment.dn != null ? " · DN " + segment.dn : ""}</Button>)}
          <Button size="sm" variant="ghost" onClick={() => review.choose(junction.id, PIPE_TRACE_STOP)}>Arrêter ici</Button>
        </FieldSet>)}
        <Field className="gap-1">
          <FieldLabel htmlFor={reasonId}>Motif</FieldLabel>
          <Input id={reasonId} value={draft.reason} maxLength={500} onChange={(event) => review.reason(event.target.value)} />
        </Field>
        <Button size="sm" onClick={validate} disabled={startDisabled || !canStart || !review.scaleCoversRoute || route.junctions.length > 0 || !draft.reason.trim()}>
          {review.pending ? "Validation…" : "Valider le parcours"}
        </Button>
        {draft.choices.length > 0 && <Button variant="outline" size="sm" onClick={review.undo}>Annuler le dernier choix</Button>}
        <Button variant="outline" size="sm" onClick={review.start}>Recommencer</Button>
      </>}
      <Button variant="ghost" size="sm" onClick={cancel ?? review.cancel}>Annuler</Button>
      {review.error && <p role="alert" className="text-xs text-danger">{review.error}</p>}
    </FieldSet>}
    {review.receipts.length > 0 && <section aria-label="Parcours validés" className="grid gap-1">
      <h3 className="text-xs font-semibold">Parcours validés</h3>
      <ul className="grid gap-1">{review.receipts.map(receipt => {
        const start = receipt.segments.find(segment => segment.id === receipt.seed_id);
        return <li key={receipt.id} className="break-words rounded-tag border border-border p-2 text-xs">
          <strong data-proof-quantity>{receipt.network} · {metres(receipt.length_m)}</strong><br />
          {(!sheet.retained || !sheet.scale_usable || receipt.revision !== sheet.revision) && <>Parcours antérieur · à revérifier<br /></>}
          {receipt.source_name} · Révision {receipt.source_index ?? "sans indice (PDF " + receipt.source_sha256.slice(0, 10) + ")"} · page {receipt.source_page} · 1/{formatDenominator(receipt.scale.denominator)}{receipt.scale.zone && " · " + receipt.scale.zone}<br />
          {start && <>Repère de départ · {repere(start)}<br /></>}<span data-proof-reason>{receipt.reason}</span>
        </li>;
      })}</ul>
      {review.more && <Button size="sm" variant="outline" disabled={review.loadingMore} onClick={() => void review.previous()}>
        Voir les parcours précédents
      </Button>}
    </section>}
    {review.historyError && <p role="alert" className="text-xs text-danger">{review.historyError} <Button size="sm" variant="ghost" onClick={review.reload}>Réessayer</Button></p>}
  </section>;
}

export function PipeTraceHighlight({ review, pixelsPerPoint }: {review: PipeTraceReview; pixelsPerPoint: number}) {
  if (!review.route) return null;
  const ratio = pixelsPerPoint / pointsToMetres(1, review.route.scale.denominator);
  const toScreen = (metres: number) => metres * ratio;
  return <g pointerEvents="none" aria-hidden="true">
    {review.route.segments.map(axis => {
      const [x1, y1, x2, y2] = axis.segment_m.map(toScreen);
      return <g key={axis.id} strokeLinecap="round">
        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--color-surface)" strokeWidth={8}/>
        <line data-pipe-trace-segment={axis.id} x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--color-info)" strokeWidth={5}/>
      </g>;
    })}
    {branches(review).flatMap(({ options }) => options.map(({ segment, label }) => {
      const [x0, y0, x1, y1] = segment.segment_m;
      return <g key={segment.id + label} data-pipe-trace-branch={label}
        transform={"translate(" + toScreen((x0 + x1) / 2) + " " + toScreen((y0 + y1) / 2) + ")"}>
        <circle r={10} fill="var(--color-surface)" stroke="var(--color-info)" strokeWidth={2}/>
        <text textAnchor="middle" dy=".35em" fontSize={11} fontWeight={700} fill="var(--color-foreground)">{label}</text>
      </g>;
    }))}
  </g>;
}
