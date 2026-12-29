"use client";

import { BadgeCheck, ChevronDown, CircleCheck, CircleHelp, Ruler, ScanLine, TriangleAlert, X } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { handScaleDenominator, planTraceRatio, ratioHandScale } from "@/lib/takeoff/plan-traces/scale";
import { allowsPageRatio, reviewPageScale, reviewViews, type ScaleReview } from "@/lib/takeoff/plan-traces/scale-review";
import { formatSheetScaleDenominator, sheetScaleDenominator } from "@/lib/takeoff/sheet-scale-input";
import { cn } from "@/lib/utils";

import { ScaleReplacementWarning } from "./HandScaleParts";
import { useHandMeasuresScope, type HandMeasuresContextValue } from "./handMeasuresContext";

const labels = {
  missing: { text: "Non renseignée", icon: CircleHelp, color: "bg-muted text-foreground-secondary" },
  check: { text: "À vérifier", icon: TriangleAlert, color: "bg-warning/10 text-warning" },
  confirmed: { text: "Confirmée", icon: CircleCheck, color: "bg-success/10 text-success" },
  verified: { text: "Vérifiée", icon: BadgeCheck, color: "bg-success/10 text-success" },
};
const decimal = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 4 });
const ratio = (value: number | null) => value ? planTraceRatio(value) : null;

function Badge({ review }: { review: ScaleReview }) {
  const { text, icon: Icon, color } = labels[review.state];
  return <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-tag px-2 py-1 text-xs font-medium", color)}>
    <Icon aria-hidden="true" className="size-3.5" />{text}
    {review.agreement && <span className="tabular-nums"><span className="sr-only">Concordance </span>
      {decimal.format(review.agreement.percent)} %</span>}
  </span>;
}

function Proof({ review }: { review: ScaleReview }) {
  const agreement = review.agreement;
  const cote = agreement?.cote;
  return <>
    {review.note && <p className="text-sm">{review.note}</p>}
    {cote && <p className="text-sm">
      {review.state === "check" ? "Contrôle" : "Vérification automatique"} sur la cote « {cote.text} ».
      {" "}{decimal.format(cote.measured_m)} m mesurés pour {decimal.format(cote.value_m)} m indiqués.
      {" "}Concordance minimale de {decimal.format(agreement.percent)} %.
    </p>}
  </>;
}

type Basis = NonNullable<HandMeasuresContextValue["scaleBasis"]>;

function scaleDetails(hand: HandMeasuresContextValue, { size, scale, printed }: Basis) {
  const saved = hand.pageView?.handScale;
  const manual = saved && hand.scaleOffer?.kind === "hand" ? handScaleDenominator(saved, size) : null;
  const proposed = printed.scales.length === 1 ? printed.scales[0].denominator : null;
  const cartouche = scale?.cartouche?.denominator ?? proposed;
  const multiple = printed.multiple || scale?.status === "zoned" ||
    scale?.calibration?.multiple_scales || scale?.reason === "ambiguous_scale";
  const views = scale?.status === "zoned" ? reviewViews(scale, saved ?? null, size) : [];
  const review = reviewPageScale(scale, manual && "denominator" in manual ? manual.denominator : null, proposed, printed.cotes);
  if (multiple) {
    review.denominator = null;
    review.agreement = null;
    review.state = views.length && views.every(view => view.state === "verified") ? "verified" : "check";
    review.note = views.length ? undefined : manual && "denominator" in manual
      ? `L’échelle ${ratio(manual.denominator)} est appliquée à toute la page. Vérifiez chaque vue avant de mesurer.`
      : "Plusieurs échelles. Vérifiez les vues dans la préparation du métré.";
  }
  const offer = hand.scaleOffer;
  const canPose = hand.canEdit && !hand.scaleFrozen && (offer?.kind === "hand" || (offer?.kind === "none" && offer.canPose));
  const canType = canPose && !multiple && !printed.checking && allowsPageRatio(scale, size) && !review.note;
  return { review, views, cartouche, canType, canPose, multiple, labelled: scale?.cartouche?.labelled ?? printed.labelled };
}

function PageRatio({ hand, basis, details, close }: {
  hand: HandMeasuresContextValue; basis: Basis; details: ReturnType<typeof scaleDetails>; close: () => void;
}) {
  const { review, cartouche, canType, canPose, multiple, labelled } = details;
  const id = useId();
  const [value, setValue] = useState<string | null>(null);
  const initial = review.denominator ? formatSheetScaleDenominator(Number(review.denominator.toPrecision(14))) : "";
  const typed = value ?? initial;
  const denominator = sheetScaleDenominator(typed);
  const choice = denominator && ratioHandScale(denominator, basis.size);
  const changed = Boolean(choice && denominator !== sheetScaleDenominator(initial));
  const affected = hand.pageView?.traces.length ?? 0;
  const source = cartouche && !multiple ? <span className="text-xs text-muted-foreground">
    {labelled ? "Cartouche" : "Plan"} {ratio(cartouche)}</span> : null;
  const drawing = hand.laid > 0 || Boolean(hand.scaleDraft.from);
  const disabled = hand.busy || drawing;
  return <>
    {canType && review.state === "verified" && !changed &&
      <p className="text-sm">Échelle vérifiée, à appliquer aux mesures de cette page.</p>}
    {canType ? <form className="flex flex-col gap-2" onSubmit={(event) => {
      event.preventDefault();
      if (!choice || disabled || (review.state === "confirmed" && !changed)) return;
      hand.applyCartoucheScale(choice, true);
      close();
    }}>
      <Field>
        <div className="flex items-center justify-between gap-2">
          <FieldLabel htmlFor={id}>Échelle à appliquer</FieldLabel>
          {source}
        </div>
        <div className="relative">
          {!/[/:]/.test(typed) && <span aria-hidden="true" className="absolute start-2 top-1/2 -translate-y-1/2 text-muted-foreground">1 /</span>}
          <Input id={id} value={typed} onChange={(event) => setValue(event.target.value)} onFocus={event => event.currentTarget.select()}
            inputMode="decimal" placeholder="50" className={cn("w-full tabular-nums", !/[/:]/.test(typed) && "ps-8")}
            aria-invalid={Boolean(typed && !choice)} aria-describedby={id + "-help"} />
        </div>
        <span id={id + "-help"} className={typed && !choice ? "text-xs text-danger" : "sr-only"}>
          Saisissez une échelle valide, par exemple 50 ou 1/50.
        </span>
      </Field>
      {changed && cartouche && denominator !== cartouche && <p className="text-sm text-warning">La saisie diffère du ratio imprimé.</p>}
      {affected > 0 && (changed || review.state !== "confirmed") && <p role="status" className="text-sm">
        {affected === 1 ? "Le tracé de cette page sera recalculé." : `Les ${affected} tracés de cette page seront recalculés, tous postes confondus.`}
      </p>}
      <Button type="submit" disabled={!choice || disabled || (!changed && review.state === "confirmed")}>
        {review.state === "verified" && !changed ? "Utiliser l’échelle vérifiée" : "Confirmer l’échelle"}
      </Button>
    </form> : source}
    {basis.printed.checking && <p role="status">Recherche de cotes sur le plan…</p>}
    {!changed && !basis.printed.checking && review.state === "check" && !review.note && !multiple && (
      <p className="text-sm">{basis.printed.tooDense ? "Ce plan est trop dense pour vérifier les cotes automatiquement."
        : "Aucune cote indépendante ne confirme cette échelle."}</p>
    )}
    {!changed && <Proof review={review} />}
    {details.views.length > 0 && hand.scaleOffer?.views?.missing.length && hand.canEdit && !hand.scaleFrozen
      ? <ScaleReplacementWarning hand={hand} /> : null}
    {details.views.map(view => {
      const editable = hand.scaleOffer?.views?.missing.find(entry => entry.index === view.index);
      return <div key={view.index} className="flex flex-col gap-1 border-t pt-2">
        <div className="flex flex-wrap items-center justify-between gap-1"><strong>{view.title} · {ratio(view.denominator)}</strong><Badge review={view} /></div>
        <Proof review={view} />
        {editable && hand.canEdit && !hand.scaleFrozen && <Button variant="outline" disabled={disabled}
          onClick={() => { hand.poseScale(editable); close(); }}>Vérifier sur une cote de cette vue</Button>}
      </div>;
    })}
    {drawing && <p>Terminez le tracé en cours avant de changer d’échelle.</p>}
    {hand.scaleFrozen || hand.readOnly || hand.pointingBlocked ? <p>{hand.pointingBlocked ?? hand.readOnly ?? "Échelle figée par un poste envoyé au devis."}</p>
      : canPose && !multiple ? <Button type="button" variant="ghost" disabled={disabled}
        onClick={() => { hand.poseScale(); close(); }}><ScanLine aria-hidden="true" />Vérifier sur une cote</Button>
      : !multiple && hand.scaleOffer?.kind === "none" && <p>{hand.scaleOffer.reason}</p>}
  </>;
}

function ScaleButton({ hand, basis }: { hand: HandMeasuresContextValue; basis: Basis }) {
  const [open, setOpen] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const details = scaleDetails(hand, basis);
  const { review, multiple } = details;
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={<Button type="button" variant="outline" />}
      className="min-h-11 shrink-0 gap-2 bg-surface px-2 shadow-md">
      <Ruler aria-hidden="true" /><span className="max-lg:sr-only">Échelle</span>
      {(multiple || review.denominator) && <strong className="text-base tabular-nums">{multiple ? "Par vue" : ratio(review.denominator)}</strong>}
      <Badge review={review} /><ChevronDown aria-hidden="true" className="max-sm:hidden" />
    </PopoverTrigger>
    <PopoverContent ref={content} align="start" sideOffset={8} collisionPadding={12}
      initialFocus={() => content.current?.querySelector("input")}
      className="max-h-(--available-height) w-[21.5rem] max-w-[calc(100vw-1.5rem)] gap-2 overflow-y-auto p-4">
      <div className="flex items-center justify-between">
        <PopoverTitle>{multiple ? "Échelles par vue" : "Échelle du plan"} · Page {hand.page}</PopoverTitle>
        <Button type="button" size="icon-xs" variant="ghost" aria-label="Fermer" onClick={() => setOpen(false)}><X aria-hidden="true" /></Button>
      </div>
      {open && <PageRatio hand={hand} basis={basis} details={details} close={() => setOpen(false)} />}
    </PopoverContent>
  </Popover>;
}

/** Document tool, kept even in « Plan seul ». A changed copy, sheet or trace revision discards any pending edit. */
export function HandScaleControl() {
  const hand = useHandMeasuresScope();
  if (!hand?.frame) return null;
  if (!hand.scaleBasis || hand.status !== "ready") {
    const failed = hand.status === "error" || hand.scaleUnavailable;
    const unavailable = hand.status === "refused" || Boolean(hand.pointingBlocked);
    return <Button type="button" variant="outline" disabled={!failed || unavailable} onClick={hand.readAgain}>
      <Ruler aria-hidden="true" />Échelle · {unavailable ? "Indisponible" : failed ? "Réessayer" : "Lecture…"}
    </Button>;
  }
  return <ScaleButton key={`${hand.view?.planLogicalId}:${hand.view?.planContentSha256}:${hand.page}:${hand.pageView?.revision}`}
    hand={hand} basis={hand.scaleBasis} />;
}
