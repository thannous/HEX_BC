"use client";

import { useId, useState, type FormEvent } from "react";

import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { userErrorMessage } from "@/lib/http/user-error-message";
import type { CountMarkPoint } from "@/lib/takeoff/count-marks-view";
import { createPlanTracesClient } from "@/lib/takeoff/plan-traces/client";
import { HAND_SCALE_TYPED_REFUSALS, handMeasureCommandPage, parseTypedLength, roundPlanTraceCommand } from "@/lib/takeoff/plan-traces/hand-measures";
import { handScaleDenominator } from "@/lib/takeoff/plan-traces/scale";

export type Dimension = { from: CountMarkPoint; to: CountMarkPoint };

/** The scale of a sheet that says none: the real length of a dimension joined on it, kept as « Mesures à la main » keeps it. */
export function SheetScaleForm({ projectId, plan, page, frame, dimension, onPosed }: {
  projectId: string;
  plan: { logicalId: string; planFileId: string; contentSha256: string };
  page: number;
  frame: Pick<ItemDetailPageFrame, "size" | "geometry">;
  dimension: Dimension;
  onPosed: () => void;
}) {
  const id = useId();
  const [length, setLength] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function pose(event: FormEvent) {
    event.preventDefault();
    const real = parseTypedLength(length);
    if (real === null) return setFailure(HAND_SCALE_TYPED_REFUSALS.length);
    const scale = { ...dimension, length: real, unit: "m" as const }, posed = handScaleDenominator(scale, frame.size);
    if ("sentence" in posed) return setFailure(posed.sentence);
    setBusy(true);
    setFailure(null);
    try {
      const traces = createPlanTracesClient(projectId);
      const known = (await traces.read({ planLogicalId: plan.logicalId, planContentSha256: plan.contentSha256 })).pages.find((entry) => entry.page === page);
      const at = handMeasureCommandPage({ plan: { ...plan, generation: null }, page, registered: known?.geometry ?? null, frameGeometry: frame.geometry });
      const sent = at && await traces.edit(roundPlanTraceCommand({ command_version: 1, intent_key: crypto.randomUUID(), page: at, seen_revision: known?.revision ?? 0,
        gestures: [{ type: "set_scale", ...scale }] }));
      if (sent?.outcome === "applied") return onPosed();
      setFailure("La feuille vient de changer : réessayez.");
    } catch (error) {
      setFailure(userErrorMessage(error, "L'échelle n'est pas enregistrée : réessayez."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-4" onSubmit={(event) => void pose(event)}>
      <Field className="gap-1">
        <FieldLabel htmlFor={id}>Longueur réelle de la cote</FieldLabel>
        <span className="flex items-center gap-2"><Input id={id} autoFocus size="lg" inputMode="decimal" className="w-28 text-end" value={length} aria-invalid={failure ? true : undefined}
          aria-describedby={failure ? `${id}-refus` : undefined} onChange={(event) => setLength(event.target.value)} />m</span>
        {failure ? <FieldError id={`${id}-refus`}>{failure}</FieldError> : null}
      </Field>
      <Button type="submit" size="lg" className="pointer-coarse:min-h-11" loading={busy}>Valider l&apos;échelle</Button>
    </form>
  );
}
