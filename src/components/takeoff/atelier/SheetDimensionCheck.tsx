"use client";

import { useId, useState, useSyncExternalStore } from "react";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { workspaceContent } from "@/components/workspace";
import type { TakeoffToolViewStore } from "../takeoff-tool-view";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import { compareDimension, dimensionUnits, type DimensionUnit, type SheetDimension } from "@/lib/takeoff/sheet-dimension";

const signed = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 9, signDisplay: "exceptZero" });

export function VisibleSheetDimensionCheck({ store, query, visitId, sheet }: {
  store: TakeoffToolViewStore; query: string; visitId: number; sheet: SheetDimension;
}) {
  const plan = useSyncExternalStore(store.subscribe, () => store.read().atelierPlan, () => undefined);
  if (!plan?.painted || plan.unavailable || plan.query !== query || plan.visitId !== visitId || plan.answerRevision !== sheet.revision) return null;
  return <div className={workspaceContent.body}><SheetDimensionCheck sheet={sheet} /></div>;
}

/** Scratch reading for one sheet. Never prefill it from the measurement or send it to the decision form. */
export function SheetDimensionCheck({ sheet }: { sheet: SheetDimension }) {
  const [text, setText] = useState("");
  const [unit, setUnit] = useState<DimensionUnit>(sheet.unit);
  const hint = useId();
  const raw = text.trim();
  const value = /^\d+(?:[.,]\d{1,3})?$/.test(raw) ? Number(raw.replace(",", ".")) : 0;
  const result = value > 0 && value <= 999_999_999 ? compareDimension(sheet, value, unit) : null;
  const invalid = !!raw && !result;
  return <Disclosure label="Comparer la cote du plan">
    <div className="mt-2 grid gap-2">
      <p className="text-xs text-muted-foreground" id={hint}>
        Mesure de cette feuille · {QUANTITY_FORMAT.format(sheet.quantity)} {sheet.unit}. Comparaison sans enregistrement.
      </p>
      <div className="flex items-center gap-2">
        <Input size="sm" inputMode="decimal" autoComplete="off" aria-label="Cote lue sur le plan"
          aria-invalid={invalid} aria-describedby={hint} placeholder="Cote lue" value={text}
          onChange={event => setText(event.currentTarget.value)} />
        <NativeSelect size="sm" wrapperClassName="w-24 shrink-0" aria-label="Unité de la cote lue"
          value={unit} onChange={event => setUnit(event.currentTarget.value as DimensionUnit)}>
          {dimensionUnits.map(code => <option key={code} value={code}>{code}</option>)}
        </NativeSelect>
      </div>
      <p role="status" className={invalid || result?.constat === "ecart" ? "text-xs text-warning" : "text-xs text-muted-foreground"}>
        {invalid ? "Saisissez une longueur positive avec trois décimales au plus."
          : !result ? "Utilisez uniquement une cote lisible du même tronçon."
            : result.constat === "concordance" ? "La cote correspond à la mesure de cette feuille."
              : `Cote moins mesure · ${signed.format(result.ecartCote)} ${sheet.unit}. Vérifiez ce tronçon.`}
      </p>
    </div>
  </Disclosure>;
}
