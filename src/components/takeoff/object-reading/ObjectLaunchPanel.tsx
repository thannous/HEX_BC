"use client";

import { useId } from "react";
import { ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { euroInputFromCents } from "@/lib/money";
import type { ObjectReadingPreview } from "@/lib/takeoff/object-reading/contracts";
import { aboutEuros } from "@/lib/takeoff/object-reading/screen";
import type { Ceiling } from "./useObjectLaunch";

const counted = (count: number, word: string) => `${count} ${word}${count > 1 ? "s" : ""}`;

/** What leaves, and who pays: « 22 zones et 2 exemples partent chez OpenAI, payés avec votre clé. » */
function whatLeaves(zones: number, examples: number) {
  const several = zones + examples > 1 ? "s" : "";
  return `${counted(zones, "zone")}${examples > 0 ? ` et ${counted(examples, "exemple")}` : ""} ${several ? "partent" : "part"} chez OpenAI, payé${examples > 0 ? "" : "e"}${several} avec votre clé.`;
}

/** What the person confirms: the price, and the most it may cost. `paid`: what a reading already there cost, null for a new one. */
export function ObjectLaunchPanel({ preview, estimateEuroCents, paid, ceiling, bare, disabled, onType, onBook }: {
  preview: ObjectReadingPreview;
  estimateEuroCents: number;
  paid: number | null;
  ceiling: Ceiling;
  /** The kinds counted without a picture. */
  bare: number;
  disabled: boolean;
  onType: (text: string) => void;
  onBook: () => void;
}) {
  const id = useId();
  return (
    <>
      <p className="text-2xl font-semibold">
        <span className="block text-sm font-normal text-muted-foreground">{paid === null ? "Environ" : "Encore environ"} </span>{aboutEuros(estimateEuroCents)}
      </p>
      <Field className="gap-1">
        <div className="flex items-center justify-between gap-4">
          <FieldLabel htmlFor={id}>{paid === null ? "Plafond" : "Nouveau plafond"}</FieldLabel>
          <span className="flex items-center gap-2"><Input id={id} size="lg" inputMode="decimal" className="w-24 text-end" value={ceiling.text} disabled={disabled} aria-invalid={ceiling.refusal ? true : undefined}
            aria-describedby={ceiling.refusal ? `${id}-refus` : undefined} onChange={(event) => onType(event.target.value)} />€</span>
        </div>
        {ceiling.refusal ? <FieldError id={`${id}-refus`}>{ceiling.refusal}</FieldError> : null}
      </Field>
      {paid === null ? <p className="text-sm text-muted-foreground">{whatLeaves(preview.tiles.filter(({ state }) => state === "waiting").length, preview.examples)}</p>
        : paid > 0 ? <p className="text-sm text-muted-foreground">Dont {euroInputFromCents(paid)} € déjà comptés.</p> : null}
      {paid === null && bare > 0 ? (
        <Button variant="ghost" onClick={onBook} className="min-h-11 w-full justify-between px-1 font-normal text-foreground">
          {bare > 1 ? `${bare} sortes sans exemple` : "1 sorte sans exemple"}<ChevronRight aria-hidden="true" className="text-muted-foreground" />
        </Button>
      ) : null}
    </>
  );
}
