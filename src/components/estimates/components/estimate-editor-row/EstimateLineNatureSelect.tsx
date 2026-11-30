"use client";

import {
  ESTIMATE_LINE_NATURE_LABELS,
  resolveEstimateLineNature,
  selectableEstimateLineNatures,
  type EstimateLineNature,
} from "@/lib/estimates/line-nature";
import { useEstimateV3IsActive } from "@/components/estimates/v3/V3LineCells";
import type {
  EstimateItem,
  ItemPatch,
} from "@/components/estimates/components/estimate-editor-row/shared";

type EstimateLineNatureSelectProps = {
  item: EstimateItem;
  navigationRowId?: string;
  isReadOnly: boolean;
  onPatchItem: (
    itemId: string,
    patch: ItemPatch,
    options?: { persist?: boolean },
  ) => void;
};

export function EstimateLineNatureSelect({
  item,
  navigationRowId = item.id,
  isReadOnly,
  onPatchItem,
}: EstimateLineNatureSelectProps) {
  const selectedNature = resolveEstimateLineNature(item);
  const printsPoseOnly = useEstimateV3IsActive();
  const descriptionId = `estimate-line-nature-description-${item.id}`;
  const hasLegacyLaborNature = printsPoseOnly && selectedNature === "labor_only";
  const label = ESTIMATE_LINE_NATURE_LABELS[selectedNature];
  const lineLabel = item.title || "sans titre";

  if (isReadOnly) {
    return (
      <span
        className="estimate-line-nature-picker estimate-line-nature-picker--readonly"
        title={`${label} — nature de ligne en lecture seule.`}
        data-cell-id={`${navigationRowId}::line_nature`}
        tabIndex={-1}
        onFocus={(event) => event.stopPropagation()}
        onBlur={(event) => event.stopPropagation()}
      >
        <span className="estimate-line-nature-picker__label">
          {label}
          <span className="sr-only">
            {` — nature de ligne pour ${lineLabel}, en lecture seule`}
          </span>
        </span>
      </span>
    );
  }

  return (
    <label
      className="estimate-line-nature-picker"
      title={`${label} — cliquer pour modifier la nature de la ligne.`}
    >
      <span className="estimate-line-nature-picker__label" aria-hidden="true">
        {label}
        <span className="estimate-line-nature-picker__chevron">▾</span>
      </span>
      <select
        className="estimate-line-nature-picker__select"
        value={selectedNature}
        aria-label={`${label} — nature de ligne pour ${lineLabel}`}
        aria-describedby={descriptionId}
        data-cell-id={`${navigationRowId}::line_nature`}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onFocus={(event) => event.stopPropagation()}
        onBlur={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onChange={(event) =>
          onPatchItem(
            item.id,
            { line_nature: event.currentTarget.value as EstimateLineNature },
            { persist: true },
          )
        }
      >
        {hasLegacyLaborNature ? <option value="labor_only" hidden disabled>{label}</option> : null}
        {selectableEstimateLineNatures({ printsPoseOnly, current: selectedNature }).map((nature) => (
          <option key={nature} value={nature}>
            {ESTIMATE_LINE_NATURE_LABELS[nature]}
          </option>
        ))}
      </select>
      <span hidden id={descriptionId}>
        La désignation reste libre. La nature détermine les données de
        fournitures et de pose attendues avant publication. Le choix POSE SEULE ajoute cette mention sur le devis.
      </span>
    </label>
  );
}
