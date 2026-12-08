"use client";

import { useId, useState } from "react";

import { UiText, useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { HAND_SCALE_TYPED_REFUSALS, parseTypedLength } from "@/lib/takeoff/plan-traces/hand-measures";
import { cn } from "@/lib/utils";

import type { HandMeasuresContextValue } from "./handMeasuresContext";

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
  if (hand.tool === "scale" && hand.scaleFirst) return hand.cartoucheScale !== null;
  const offer = hand.scaleOffer;
  return Boolean(hand.notice?.scale && offer?.kind === "none" && offer.canPose && hand.canEdit && !hand.scaleFrozen
    && hand.tool !== "scale" && !scaleEntryAsked(hand));
}

/**
 * The page's scale offered where it is missing: « Utiliser 1/50 » with where that ratio comes from, when the title block
 * gives one the page may take (hand.cartoucheScale), and, with `point`, pointing a dimension instead (« Poser sur une
 * cote » beside the ratio, « Poser l’échelle » alone). Nothing where neither is offered.
 */
export function HandScaleChoice({ hand, point, size = "xs", className }: { hand: HandMeasuresContextValue; point: boolean;
  size?: "xs" | "sm"; className?: string }) {
  const cartouche = hand.cartoucheScale;
  if (!cartouche && !point) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)} data-testid="mesures-main-echelle-choix">
      {cartouche ? (
        <>
          <p className="text-xs text-foreground-secondary">
            <UiText value="Le cartouche indique {ratio}, non vérifié par une cote." values={{ ratio: cartouche.ratio }} />
          </p>
          <Button size={size} className={touch} disabled={hand.busy} onClick={hand.applyCartoucheScale}>
            <UiText value="Utiliser {ratio}" values={{ ratio: cartouche.ratio }} />
          </Button>
        </>
      ) : null}
      {point ? (
        <Button size={size} variant="outline" className={touch} onClick={() => hand.setTool("scale")}>
          {cartouche ? "Poser sur une cote" : "Poser l’échelle"}
        </Button>
      ) : null}
    </div>
  );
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
        <Button type="submit" size="xs" className={touch} disabled={hand.busy}>Poser l’échelle</Button>
        <Button type="button" size="xs" variant="ghost" className={touch} onClick={cancel}>Annuler</Button>
      </div>
    </form>
  );
}
