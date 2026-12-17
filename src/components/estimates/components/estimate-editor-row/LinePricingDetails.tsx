"use client";

import { Button } from "@/components/ui/button";
import { useGridView } from "@/components/estimates/context/EstimateGridView";
import { useWorkshopColumnsHidden } from "@/components/estimates/context/EstimateColumnOrderContext";
import { readLaborSplitFields } from "@/lib/estimates/editor-items";
import { DecimalDraftInput } from "./DecimalDraftInput";
import { KfoDraftInput } from "./KfoDraftInput";
import {
  formatMajorationPercentInput, parseCoefficientDraft, parseMajorationPercentToCoefficient,
  type EstimateItem, type ItemPatch,
} from "./shared";

const field = "flex w-full items-center justify-between gap-2 text-xs";
const input = "w-20 rounded-control border border-border bg-surface px-2 py-1.5 text-right tabular-nums";

export function LinePricingDetails({ item, isV3, split, disabled, save }: {
  item: EstimateItem;
  isV3: boolean;
  split: boolean;
  disabled: boolean;
  save: (patch: ItemPatch) => void;
}) {
  const { hideK, hideMajoration, control } = useGridView();
  const hideWorkshop = useWorkshopColumnsHidden();
  if (!hideMajoration && !hideWorkshop) return null;

  const labor = readLaborSplitFields(item);
  const hours = (isV3 ? item.h_mo_atelier_per_unit : labor.h_mo_atelier) ?? 0;
  return (
    <fieldset className="grid w-full min-w-0 gap-2 border-b border-border pb-2">
      <legend className="mb-2 text-sm font-semibold">Calcul de la ligne</legend>
      {hideK && <>
        <label className={field}>K FO
          <KfoDraftInput className={input} aria-label="K FO de la ligne" disabled={disabled}
            value={item.k_fo ?? 1} isV3={isV3} foProvision={item.fo_provision}
            onValueCommit={value => save({ k_fo: value, ...(isV3 ? { k_fo_manual: true } : {}) })} />
        </label>
        <label className={field}>{split ? "K MO chantier" : "K MO"}
          <DecimalDraftInput className={input} aria-label="K MO de la ligne" disabled={disabled}
            value={split ? labor.k_mo_chantier : item.k_mo ?? 1} parseValue={parseCoefficientDraft}
            emptyValue={1} commitOnUnchangedBlur={false}
            onValueCommit={value => save(split ? { k_mo_chantier: value } : { k_mo: value })} />
        </label>
      </>}
      {hideMajoration && <label className={field}>Majoration MO (%)
        <DecimalDraftInput className={input} aria-label="Majoration MO de la ligne" disabled={disabled}
          value={Number(formatMajorationPercentInput(item.h_mo_majoration))}
          parseValue={parseMajorationPercentToCoefficient} emptyValue={1} commitOnUnchangedBlur={false}
          onValueCommit={value => save({ h_mo_majoration: value })} />
      </label>}
      {hideWorkshop && <div className="text-xs tabular-nums">
        Atelier · {hours.toLocaleString("fr-FR", { maximumFractionDigits: 6 })} {isV3 ? "h/u" : "h"} · K {(labor.k_mo_atelier ?? 1).toLocaleString("fr-FR", { maximumFractionDigits: 6 })}
      </div>}
      <Button type="button" variant="link" size="xs" className="justify-start"
        onClick={() => control?.select("detailed")}>Passer en vue détaillée</Button>
    </fieldset>
  );
}
