"use client";

import { useId } from "react";
import { ChevronDownIcon, XIcon } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuChoiceItem,
  DropdownMenuGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { MultiSelectFilterConfig, SelectFilterConfig } from "./types";

type FilterPillProps = {
  config: SelectFilterConfig | MultiSelectFilterConfig;
  value: string | string[];
  onChange: (value: string | string[]) => void;
  onClear: () => void;
};

export function FilterPill({ config, value, onChange, onClear }: FilterPillProps) {
  const isMultiSelect = config.type === "multi-select";
  const selectedValues = isMultiSelect ? (value as string[]) : value ? [value as string] : [];
  const hasSelection = selectedValues.length > 0;

  const selectedLabels = selectedValues.flatMap((selected) => config.options.find((option) => option.value === selected)?.label ?? []);
  // One choice reads as itself; several keep the filter's name, their number beside it.
  const displayLabel = selectedValues.length === 1 ? selectedLabels[0] ?? config.label : config.label;
  const choicesId = useId();

  return (
    <div className="filter-pill-container">
      <DropdownMenu onOpenChange={(open) => {
        if (open && config.type === "select") config.onOpen?.();
      }}>
        <DropdownMenuTrigger
          className={`filter-pill ${hasSelection ? "filter-pill--active" : ""}`}
          aria-label={`Filtrer par ${config.label}`}
          aria-describedby={hasSelection ? choicesId : undefined}
        >
          <span className="filter-pill__label">{displayLabel}</span>
          {isMultiSelect && selectedValues.length > 1 && (
            <span className="filter-pill__count">{selectedValues.length}</span>
          )}
          <ChevronDownIcon aria-hidden="true" className="filter-pill__chevron" size={14} />
        </DropdownMenuTrigger>
        {hasSelection ? <span id={choicesId} hidden>{selectedLabels.join(", ")}</span> : null}

        <DropdownMenuContent
          align="start"
          className="w-auto min-w-56 max-h-72"
          aria-label={`Options pour ${config.label}`}
        >
          {hasSelection && (
            <>
              <DropdownMenuItem
                closeOnSelect={!isMultiSelect}
                className="font-medium text-primary"
                onSelect={onClear}
              >
                <XIcon aria-hidden="true" />
                Effacer
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}

          <DropdownMenuGroup aria-label={`Options pour ${config.label}`}>
            <FilterChoices config={config} value={value} onChange={onChange} />
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** The choices of one filter, inside its menu or as a group of « Filtres ». Mounted with the menu, so a long list costs nothing closed. */
export function FilterChoices({ config, value, onChange }: Pick<FilterPillProps, "config" | "value" | "onChange">) {
  if (config.type === "multi-select") {
    const selected = value as string[];
    return config.options.map((option) => (
      <DropdownMenuCheckboxItem
        key={option.value}
        checked={selected.includes(option.value)}
        onCheckedChange={() => onChange(selected.includes(option.value)
          ? selected.filter((entry) => entry !== option.value)
          : [...selected, option.value])}
        className="min-h-10"
      >
        {option.label}
      </DropdownMenuCheckboxItem>
    ));
  }
  if (config.options.length === 0 && config.emptyMessage) {
    return <DropdownMenuItem disabled>{config.emptyMessage}</DropdownMenuItem>;
  }
  return config.options.map((option) => (
    <DropdownMenuChoiceItem
      key={option.value}
      checked={option.value === value}
      className="min-h-10"
      onSelect={() => onChange(option.value === value ? "" : option.value)}
    >
      {option.label}
    </DropdownMenuChoiceItem>
  ));
}
