"use client";

import { useId, useState } from "react";

import { UiText, useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { HAND_SCALE_TYPED_REFUSALS, parseTypedLength } from "@/lib/takeoff/plan-traces/hand-measures";
import { planTraceView } from "@/lib/takeoff/plan-traces/scale";
import { cn } from "@/lib/utils";

import type { HandMeasuresContextValue, HandTraceShown } from "./handMeasuresContext";

/**
 * The parts of posing a page's scale, shared by the stroke card (where the member works on the plan) and the panel
 * « Mesures à la main »: the choice between the title block's ratio in one gesture and a dimension pointed, and the form
 * where the real length of the dimension pointed is typed.
 */

const touch = "pointer-coarse:h-11 pointer-coarse:min-w-11";

/** Whether the real length of a dimension pointed is asked: both ends pointed, by a member who may pose the scale. */
export const scaleEntryAsked = (hand: HandMeasuresContextValue) =>
  Boolean(hand.scaleDraft.from && hand.scaleDraft.to && hand.canEdit && !hand.scaleFrozen);

/**
 * Whether the stroke card offers the page's scale now (HandScaleChoice): beside the scale asked first, when the title
 * block's ratio may serve; or under a tracé or a take saved without a value, where a scale is to be posed and may be.
 * The panel then leaves it to the card, never offering it twice.
 */
export function cardOffersScale(hand: HandMeasuresContextValue) {
  if (hand.tool === "scale" && hand.scaleFirst) return hand.cartoucheScales.length > 0;
  const offer = hand.scaleOffer;
  return Boolean(hand.notice?.scale && offer?.kind === "none" && !offer.views && offer.canPose && hand.canEdit && !hand.scaleFrozen
    && hand.tool !== "scale" && !scaleEntryAsked(hand));
}

export function missingScaleView(hand: Pick<HandMeasuresContextValue, "pageView" | "scaleOffer">, trace: HandTraceShown) {
  const { pageView, scaleOffer } = hand;
  const { shape, value } = trace;
  if (!scaleOffer?.views || !pageView || !value || !("refused" in value) ||
      (shape.kind !== "length" && shape.kind !== "surface")) return;
  const index = planTraceView(pageView.scale, pageView.size, shape);
  return scaleOffer.views.missing.find(view => view.index === index);
}

/** Also reachable on the plan when the trace table is folded or below the landscape tablet's fold. */
export function SavedTraceScales({ hand }: { hand: HandMeasuresContextValue }) {
  const views = hand.scaleOffer?.views;
  const ids = hand.notice?.scaleTraceIds;
  if (!views || !ids?.length || hand.tool === "scale" || scaleEntryAsked(hand)) return null;
  const saved = new Set(ids);
  const targets = new Set(hand.traces.filter(trace => saved.has(trace.id)).map(trace => missingScaleView(hand, trace)?.index));
  return views.missing.filter(view => targets.has(view.index)).map(view =>
    hand.canEdit && !hand.scaleFrozen ? (
      <Button key={view.index} size="sm" variant="outline" className="min-h-11 min-w-11 max-w-full whitespace-normal"
        disabled={hand.busy} onClick={() => hand.poseScale(view)}>Poser l&apos;échelle dans « {view.title} »</Button>
    ) : <span key={view.index}>« {view.title} » est sans échelle.</span>
  );
}

/**
 * The page's scale offered where it is missing: « Utiliser 1/50 » with where that ratio comes from, when the title block
 * gives one the page may take (hand.cartoucheScales; one button each where the plan names several), and, with `point`, pointing a dimension instead (« Poser sur une
 * cote » beside the ratio, « Poser l’échelle » alone). Nothing where neither is offered.
 */
export function HandScaleChoice({ hand, point, size = "xs", className }: { hand: HandMeasuresContextValue; point: boolean;
  size?: "xs" | "sm"; className?: string }) {
  const offered = hand.cartoucheScales;
  if (!offered.length && !point) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)} data-testid="mesures-main-echelle-choix">
      {offered.length ? (
        <>
          <p className="text-xs text-foreground-secondary">
            {hand.scaleBasis?.printed.cotes.length
              ? <span>Échelle {offered[0].ratio} vérifiée sur le plan.</span>
              : offered.length === 1 ? <UiText value="Le cartouche indique {ratio}, non vérifié par une cote." values={{ ratio: offered[0].ratio }} />
              : "Plusieurs échelles sur le plan : celle choisie vaut pour toute la page."}
          </p>
          {offered.map((scale) => (
            <Button key={scale.denominator} size={size} variant={offered.length > 1 ? "outline" : undefined} className={touch}
              disabled={hand.busy} onClick={() => hand.applyCartoucheScale(scale)}>
              <UiText value="Utiliser {ratio}" values={{ ratio: scale.ratio }} />
            </Button>
          ))}
        </>
      ) : null}
      {point ? (
        <Button size={size} variant="outline" className={touch} onClick={() => hand.setTool("scale")}>
          {offered.length ? "Poser sur une cote" : "Poser l'échelle"}
        </Button>
      ) : null}
    </div>
  );
}

/** Only one pointed scale can be retained per page, including on a sheet with several views. */
export function ScaleReplacementWarning({ hand }: { hand: HandMeasuresContextValue }) {
  const posed = hand.scaleOffer?.views?.posed;
  return posed ? <p className="text-sm text-warning">Changer de vue remplacera la cote de « {posed.title} ». Ses tracés perdront leur échelle.</p> : null;
}

/**
 * The real length of the dimension pointed, its unit, « Poser l’échelle » (Enter) and « Annuler » (or Escape); the
 * refusal said under it, before anything is sent when it can be. Shown once both ends are pointed, where the member may
 * pose the scale.
 */
export function HandScaleLengthForm({ hand, className }: { hand: HandMeasuresContextValue; className?: string }) {
  const { text: uiText } = useUiLanguage();
  const lengthId = useId();
  const unitId = useId();
  const [length, setLength] = useState("");
  const [unit, setUnit] = useState<"m" | "cm" | "mm">("m");
  const [error, setError] = useState<string | null>(null);
  const cancel = () => {
    setError(null);
    hand.cancelScale();
  };
  return (
    <form className={cn("flex flex-col gap-2", className)} data-testid="mesures-main-cote" onSubmit={(event) => {
      event.preventDefault();
      const value = parseTypedLength(length);
      if (value === null) {
        setError(HAND_SCALE_TYPED_REFUSALS.length);
        return;
      }
      void hand.setScale(value, unit).then((refusal) => {
        setError(refusal);
        if (!refusal) setLength("");
      });
    }} onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }}>
      <p className="text-xs text-foreground-secondary">
        <UiText value="Cote pointée sur la page {page} : saisissez sa longueur réelle." values={{ page: hand.scaleDraft.page }} />
      </p>
      {hand.scaleDraft.view?.index !== hand.scaleOffer?.views?.posed?.index && <ScaleReplacementWarning hand={hand} />}
      {Boolean(hand.pageView?.traces.length) && <p className="text-sm">Les tracés concernés sur cette page seront recalculés.</p>}
      {/* Compact: a length of a few digits and its unit beside it, wherever the form stands. */}
      <div className="flex items-end gap-2">
        <Field className="w-36 flex-none">
          <FieldLabel htmlFor={lengthId}>Longueur réelle de la cote</FieldLabel>
          <Input id={lengthId} inputMode="decimal" autoFocus value={length} onChange={(event) => setLength(event.target.value)} />
        </Field>
        <Field className="w-20 flex-none">
          <FieldLabel htmlFor={unitId}>Unité</FieldLabel>
          <NativeSelect id={unitId} value={unit} onChange={(event) => setUnit(event.target.value as "m" | "cm" | "mm")}>
            <option value="m">m</option><option value="cm">cm</option><option value="mm">mm</option>
          </NativeSelect>
        </Field>
      </div>
      {error ? <FieldDescription role="alert" className="text-danger">{uiText(error)}</FieldDescription> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="xs" className={touch} disabled={hand.busy}>Poser l&apos;échelle</Button>
        <Button type="button" size="xs" variant="ghost" className={touch} onClick={cancel}>Annuler</Button>
      </div>
    </form>
  );
}
