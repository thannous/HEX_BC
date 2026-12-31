"use client";

import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { formatHandFigure } from "@/lib/takeoff/plan-traces/hand-measures";
import type { PipeReading } from "@/lib/assistant/pipe-proposal-contract";

export function PipePricingDraft({
  reading,
  bar,
  metres,
}: {
  reading: PipeReading;
  bar?: number;
  metres: number;
}) {
  const id = useId();
  const [length, setLength] = useState(bar?.toString().replace(".", ",") ?? "");

  const size = Number(length.replace(",", "."));
  const ratio = metres / size;
  const nearest = Math.round(ratio);
  // Scaling a dimension can put an exact multiple a few floating-point units above the integer.
  const atMultiple =
    nearest > 0 &&
    Math.abs(ratio - nearest) <= 4 * Number.EPSILON * Math.max(1, ratio);
  const count = atMultiple ? nearest : Math.ceil(ratio);
  const valid =
    size > 0 && size <= 1000 && Number.isSafeInteger(count) && count > 0;
  const bars = valid ? count : null;
  const supplied = bars === null ? null : bars * size;
  return (
    <section
      aria-label="Brouillon de chiffrage"
      className="mt-4 grid gap-2 border-t pt-2"
    >
      <strong>Brouillon de chiffrage</strong>
      <label htmlFor={id}>Longueur d&apos;une barre fournisseur (m)</label>
      <Input
        id={id}
        inputMode="decimal"
        value={length}
        onChange={(event) => setLength(event.target.value)}
      />
      {length && !valid && (
        <p role="status">
          Vérifiez la longueur d&apos;une barre en mètres (1 000 m maximum).
        </p>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt>Tube DN{reading.dn_lu}</dt>
        <dd>
          {supplied === null
            ? "Conditionnement à renseigner"
            : `${bars} ${bars === 1 ? "barre" : "barres"} - ${formatHandFigure(supplied)} m à acheter`}
        </dd>
        <dt>Pose en plan</dt>
        <dd>{formatHandFigure(metres)} m</dd>
        <dt>Calorifuge</dt>
        <dd>
          {reading.calorifuge_indique
            ? `${formatHandFigure(metres)} m - épaisseur à vérifier au CCTP`
            : "Prescription à vérifier au CCTP"}
        </dd>
        {supplied !== null && (
          <>
            <dt>Chute théorique</dt>
            <dd>{formatHandFigure(Math.max(0, supplied - metres))} m</dd>
          </>
        )}
      </dl>
      {supplied !== null && (
        <p className="text-xs">
          Pour ce tronçon seul, avec des coupes compatibles et sans réemploi de
          stock.
        </p>
      )}
    </section>
  );
}
