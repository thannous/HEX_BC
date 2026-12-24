"use client";

import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";

import { Badge } from "@/components/ui/badge";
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
    <div className="takeoff-item-filter min-w-0">
      {/* Read out only: the first option says what the list filters. */}
      <label htmlFor={id} className="sr-only">{label}</label>
      {/* The selects share the row's width rather than each taking the width of its longest option. */}
      <NativeSelect id={id} size="sm" wrapperClassName="w-full" className="min-w-0 pr-6 pl-2 text-xs pointer-coarse:h-11" value={value}
        onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </NativeSelect>
    </div>
  );
}

/**
 * The filters of the table of items: the three the work starts from (plan, state, decision) in view, the others behind
 * « Filtres », which counts those at work while they are folded so none does unseen, then « Réinitialiser » once one is set. The gap to the
 * DPGF is always offered, and filtering on it brings the DPGF's columns (itemTableShowsDpgf).
 */
export function ItemTableFilters({ data, address, hasFilter, navigate }: {
  data: Pick<ItemTableResponse, "facets">;
  address: Pick<ItemTableAddress, "scope" | "filter">;
  hasFilter: boolean;
  navigate: Navigate;
}) {
  const { filter } = address;
  const foldId = useId();
  const active = [filter.sections, filter.families, filter.locations].filter((values) => values?.length).length + (filter.gap ? 1 : 0);
  // An address that already sets one of the folded filters opens on them.
  const [open, setOpen] = useState(active > 0);
  return (
    <div role="group" aria-label="Filtres des postes" className="space-y-2">
      <div className="takeoff-item-filters">
        <FilterSelect id="poste-filtre-plan" label="Plan" value={address.scope.kind === "plan" ? address.scope.planKey : "all"}
          options={[{ value: "all", label: "Tous les plans" }, ...data.facets.plans.map(({ key: planKey, name, count }) =>
            ({ value: planKey, label: `${name} (${count})` }))]}
          onChange={(value) => navigate({ scope: value === "all" ? { kind: "affaire" } : { kind: "plan", planKey: value }, offset: 0 })} />
        <FilterSelect id="poste-filtre-etat" label="État" value={filter.states?.[0] ?? "all"}
          options={[{ value: "all", label: "Tous les états" }, ...ITEM_AGGREGATE_STATES.map((state) =>
            ({ value: state, label: `${ITEM_STATE_LABELS[state]} (${data.facets.states[state] ?? 0})` }))]}
          onChange={(value) => navigate({ filter: { ...filter, states: value === "all" ? undefined : [value as typeof ITEM_AGGREGATE_STATES[number]] }, offset: 0 })} />
        <FilterSelect id="poste-filtre-decision" label="Décision" value={filter.decisions?.[0] ?? "all"}
          options={[{ value: "all", label: "Toute décision" }, ...ITEM_LINE_DECISIONS.map((decision) =>
            ({ value: decision, label: `${ITEM_DECISION_LABELS[decision]} (${data.facets.decisions[decision] ?? 0})` }))]}
          onChange={(value) => navigate({ filter: { ...filter, decisions: value === "all" ? undefined : [value as typeof ITEM_LINE_DECISIONS[number]] }, offset: 0 })} />
        <Button variant="outline" size="sm" aria-expanded={open} aria-controls={foldId} onClick={() => setOpen(!open)}>
          Filtres
          {active > 0 && !open ? <>{" "}<Badge variant="info" size="sm">{active} actif{active > 1 ? "s" : ""}</Badge></> : null}
          <ChevronDown aria-hidden="true" className={open ? "rotate-180" : undefined} />
          {/* The page has the analyses' « Filtres » too: the name says whose after the whole label read on screen, so a
              voice command saying what it reads still reaches it. */}
          <span className="sr-only">, postes du métré</span>
        </Button>
        {hasFilter ? (
          <Button variant="ghost" size="sm" onClick={() => navigate({ scope: { kind: "affaire" }, filter: {}, offset: 0 })}>
            Réinitialiser
          </Button>
        ) : null}
      </div>
      <div id={foldId} className="takeoff-item-filters" hidden={!open}>
        <FilterSelect id="poste-filtre-section" label="Section" value={filter.sections?.[0] ?? ""}
          options={[{ value: "", label: "Toutes les sections" }, ...(data.facets.sections ?? []).map(({ value, count }) =>
            ({ value, label: `${value} (${count})` }))]}
          onChange={(value) => navigate({ filter: { ...filter, sections: value ? [value] : undefined }, offset: 0 })} />
        <FilterSelect id="poste-filtre-famille" label="Famille" value={filter.families?.[0] ?? "all"}
          options={[{ value: "all", label: "Toutes les familles" }, ...data.facets.families.map(({ value, count }) =>
            ({ value, label: `${value} (${count})` }))]}
          onChange={(value) => navigate({ filter: { ...filter, families: value === "all" ? undefined : [value] }, offset: 0 })} />
        <FilterSelect id="poste-filtre-lieu" label="Localisation" value={filter.locations?.[0] ?? "all"}
          options={[{ value: "all", label: "Tous les lieux" }, ...data.facets.locations.map(({ value, label, count }) =>
            ({ value, label: `${label} (${count})` }))]}
          onChange={(value) => navigate({ filter: { ...filter, locations: value === "all" ? undefined : [value] }, offset: 0 })} />
        <FilterSelect id="poste-filtre-ecart" label={ITEM_RETAINED_GAP_FILTER.label} value={filter.gap ?? ""}
          options={[{ value: "", label: "Tous les écarts" }, { value: "review", label: ITEM_RETAINED_GAP_FILTER.review }]}
          onChange={(value) => navigate({ filter: { ...filter, gap: value === "review" ? value : undefined }, offset: 0 })} />
      </div>
    </div>
  );
}
