"use client";

import { Fragment, useId } from "react";
import { ChevronDownIcon, SlidersHorizontalIcon } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FilterDateRange } from "./FilterDateRange";
import { FilterChoices, FilterPill } from "./FilterPill";
import type {
  DateRangeValue,
  FilterConfig,
  FilterState,
  FilterValue,
  MultiSelectFilterConfig,
  SelectFilterConfig,
} from "./types";

type ChoiceFilterConfig = SelectFilterConfig | MultiSelectFilterConfig;

export function hasFilterValue(value: FilterValue | undefined) {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "string") return value.length > 0;
  return Boolean(value?.from || value?.to);
}

export function emptyFilterValue(filter: FilterConfig): FilterValue {
  if (filter.type === "date-range") return { from: "", to: "" };
  return filter.type === "multi-select" ? [] : "";
}

function choiceValue(filter: ChoiceFilterConfig, state: FilterState) {
  return (state[filter.key] ?? emptyFilterValue(filter)) as string | string[];
}

function isSecondary(filter: FilterConfig): filter is ChoiceFilterConfig {
  return filter.type !== "date-range" && Boolean(filter.secondary);
}

type FilterControlsProps = {
  filters: FilterConfig[];
  filterState: FilterState;
  onChange: (key: string, value: FilterValue) => void;
  onClear: (filter: FilterConfig) => void;
};

/**
 * The filters of the row: the daily ones side by side, the `secondary` ones folded in « Filtres ». A secondary filter
 * comes out as its own control once applied, after the button so that nothing moves under an open menu: what narrows
 * the table always reads without opening anything.
 */
export function FilterControls({ filters, filterState, onChange, onClear }: FilterControlsProps) {
  if (filters.length === 0) return null;
  const secondary = filters.filter(isSecondary);
  const applied = secondary.filter((filter) => hasFilterValue(filterState[filter.key]));

  const control = (filter: FilterConfig) => filter.type === "date-range" ? (
    <FilterDateRange
      key={filter.key}
      config={filter}
      value={(filterState[filter.key] as DateRangeValue | undefined) ?? { from: "", to: "" }}
      onChange={(value) => onChange(filter.key, value)}
      onClear={() => onClear(filter)}
    />
  ) : (
    <FilterPill
      key={filter.key}
      config={filter}
      value={choiceValue(filter, filterState)}
      onChange={(value) => onChange(filter.key, value)}
      onClear={() => onClear(filter)}
    />
  );

  return (
    <div className="table-filter-bar__filters">
      {filters.filter((filter) => !isSecondary(filter)).map(control)}
      {secondary.length > 0 ? (
        <SecondaryFilters filters={secondary} applied={applied} filterState={filterState} onChange={onChange} />
      ) : null}
      {applied.filter((filter) => !filter.shownElsewhere).map(control)}
    </div>
  );
}

/** « Filtres »: the filters used now and then, one group each, and the number of them that are applied. */
function SecondaryFilters({ filters, applied, filterState, onChange }: Pick<FilterControlsProps, "filterState" | "onChange"> & {
  filters: ChoiceFilterConfig[];
  applied: ChoiceFilterConfig[];
}) {
  const appliedId = useId();
  return (
    <div className="filter-pill-container">
      <DropdownMenu onOpenChange={(open) => {
        if (!open) return;
        for (const filter of filters) if (filter.type === "select") filter.onOpen?.();
      }}>
        <DropdownMenuTrigger
          className={`filter-pill ${applied.length > 0 ? "filter-pill--active" : ""}`}
          aria-label="Filtres"
          aria-describedby={applied.length > 0 ? appliedId : undefined}
        >
          <SlidersHorizontalIcon aria-hidden="true" size={16} />
          <span className="filter-pill__label">Filtres</span>
          {applied.length > 0 ? <span className="filter-pill__count">{applied.length}</span> : null}
          <ChevronDownIcon aria-hidden="true" className="filter-pill__chevron" size={14} />
        </DropdownMenuTrigger>
        {applied.length > 0 ? (
          <span id={appliedId} hidden>{applied.map((filter) => filter.label).join(", ")}</span>
        ) : null}
        <DropdownMenuContent align="start" className="w-auto min-w-64 max-w-[calc(100vw-2rem)]" aria-label="Filtres">
          {filters.map((filter, index) => (
            <Fragment key={filter.key}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuGroup>
                <DropdownMenuLabel>{filter.label}</DropdownMenuLabel>
                <FilterChoices config={filter} value={choiceValue(filter, filterState)}
                  onChange={(value) => onChange(filter.key, value)} />
              </DropdownMenuGroup>
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
