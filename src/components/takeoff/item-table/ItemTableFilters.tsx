"use client";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { ITEM_AGGREGATE_STATES } from "@/lib/takeoff/item-answer-aggregation";
import { ITEM_LINE_DECISIONS } from "@/lib/takeoff/item-table";
import type { ItemTableResponse } from "@/lib/takeoff/item-table-contracts";
import { ITEM_DECISION_LABELS, ITEM_RETAINED_GAP_FILTER, ITEM_STATE_LABELS } from "@/lib/takeoff/item-table-labels";
import type { ItemTableAddress } from "@/lib/takeoff/item-table-query";

type Navigate = (change: Partial<ItemTableAddress>) => void;

function FilterSelect({ id, label, value, options, onChange }: {
  id: string; label: string; value: string; options: Array<{ value: string; label: string }>; onChange: (value: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">{label}</label>
      {/* Sized by its options up to a cap, so the row of filters stays one line on a wide screen and wraps otherwise. */}
      <NativeSelect id={id} size="sm" wrapperClassName="w-auto max-w-[14rem]" className="min-w-0 pointer-coarse:h-11" value={value}
        onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </NativeSelect>
    </div>
  );
}

/**
 * The filters of the table of items: one row of compact labelled selects, then « Réinitialiser » once one is set. The
 * gap to the DPGF is offered where the table shows the DPGF (or the address already sets it, so it can be undone).
 */
export function ItemTableFilters({ data, address, hasFilter, showDpgf, navigate }: {
  data: Pick<ItemTableResponse, "facets">;
  address: Pick<ItemTableAddress, "scope" | "filter">;
  hasFilter: boolean;
  showDpgf: boolean;
  navigate: Navigate;
}) {
  const { filter } = address;
  return (
    <div className="journey-filters px-0!" role="group" aria-label="Filtres des postes">
      <FilterSelect id="poste-filtre-plan" label="Plan" value={address.scope.kind === "plan" ? address.scope.planKey : "all"}
        options={[{ value: "all", label: "Tous les plans" }, ...data.facets.plans.map(({ key: planKey, name, count }) =>
          ({ value: planKey, label: `${name} (${count})` }))]}
        onChange={(value) => navigate({ scope: value === "all" ? { kind: "affaire" } : { kind: "plan", planKey: value }, offset: 0 })} />
      <FilterSelect id="poste-filtre-etat" label="État" value={filter.states?.[0] ?? "all"}
        options={[{ value: "all", label: "Tous les états" }, ...ITEM_AGGREGATE_STATES.map((state) =>
          ({ value: state, label: `${ITEM_STATE_LABELS[state]} (${data.facets.states[state] ?? 0})` }))]}
        onChange={(value) => navigate({ filter: { ...filter, states: value === "all" ? undefined : [value as typeof ITEM_AGGREGATE_STATES[number]] }, offset: 0 })} />
      <FilterSelect id="poste-filtre-section" label="Section" value={filter.sections?.[0] ?? ""}
        options={[{ value: "", label: "Toutes" }, ...(data.facets.sections ?? []).map(({ value, count }) =>
          ({ value, label: `${value} (${count})` }))]}
        onChange={(value) => navigate({ filter: { ...filter, sections: value ? [value] : undefined }, offset: 0 })} />
      <FilterSelect id="poste-filtre-famille" label="Famille" value={filter.families?.[0] ?? "all"}
        options={[{ value: "all", label: "Toutes les familles" }, ...data.facets.families.map(({ value, count }) =>
          ({ value, label: `${value} (${count})` }))]}
        onChange={(value) => navigate({ filter: { ...filter, families: value === "all" ? undefined : [value] }, offset: 0 })} />
      <FilterSelect id="poste-filtre-lieu" label="Localisation" value={filter.locations?.[0] ?? "all"}
        options={[{ value: "all", label: "Toutes les localisations" }, ...data.facets.locations.map(({ value, label, count }) =>
          ({ value, label: `${label} (${count})` }))]}
        onChange={(value) => navigate({ filter: { ...filter, locations: value === "all" ? undefined : [value] }, offset: 0 })} />
      <FilterSelect id="poste-filtre-decision" label="Décision" value={filter.decisions?.[0] ?? "all"}
        options={[{ value: "all", label: "Toutes les décisions" }, ...ITEM_LINE_DECISIONS.map((decision) =>
          ({ value: decision, label: `${ITEM_DECISION_LABELS[decision]} (${data.facets.decisions[decision] ?? 0})` }))]}
        onChange={(value) => navigate({ filter: { ...filter, decisions: value === "all" ? undefined : [value as typeof ITEM_LINE_DECISIONS[number]] }, offset: 0 })} />
      {showDpgf || filter.gap ? (
        <FilterSelect id="poste-filtre-ecart" label={ITEM_RETAINED_GAP_FILTER.label} value={filter.gap ?? ""}
          options={[{ value: "", label: "Tous" }, { value: "review", label: ITEM_RETAINED_GAP_FILTER.review }]}
          onChange={(value) => navigate({ filter: { ...filter, gap: value === "review" ? value : undefined }, offset: 0 })} />
      ) : null}
      {hasFilter ? (
        <Button variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={() => navigate({ scope: { kind: "affaire" }, filter: {}, offset: 0 })}>
          Réinitialiser
        </Button>
      ) : null}
    </div>
  );
}
