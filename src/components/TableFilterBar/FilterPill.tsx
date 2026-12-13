"use client";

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

  const getDisplayLabel = () => {
    if (!hasSelection) return config.label;
    if (isMultiSelect && selectedValues.length > 1) {
      return `${config.label} (${selectedValues.length})`;
    }
    const selected = config.options.find((o) => o.value === selectedValues[0]);
    return selected?.label ?? config.label;
  };

  const handleToggleMulti = (optionValue: string) => {
    const current = value as string[];
    if (current.includes(optionValue)) {
      onChange(current.filter((v) => v !== optionValue));
    } else {
      onChange([...current, optionValue]);
    }
  };

  return (
    <div className="filter-pill-container">
      <DropdownMenu onOpenChange={(open) => {
        if (open && config.type === "select") config.onOpen?.();
      }}>
        <DropdownMenuTrigger
          className={`filter-pill ${hasSelection ? "filter-pill--active" : ""}`}
          aria-label={`Filtrer par ${config.label}${hasSelection ? `, ${selectedValues.length} sélectionné(s)` : ""}`}
        >
          <span className="filter-pill__label">{getDisplayLabel()}</span>
          {isMultiSelect && selectedValues.length > 1 && (
            <span className="filter-pill__count">{selectedValues.length}</span>
          )}
          <ChevronDownIcon aria-hidden="true" className="filter-pill__chevron" size={14} />
        </DropdownMenuTrigger>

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

          {isMultiSelect ? (
            config.options.map((option) => (
              <DropdownMenuCheckboxItem
                key={option.value}
                checked={selectedValues.includes(option.value)}
                onCheckedChange={() => handleToggleMulti(option.value)}
                className="min-h-10"
              >
                {option.label}
              </DropdownMenuCheckboxItem>
            ))
          ) : (
            <SingleChoices config={config} value={value} onChange={onChange} />
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

// The popup mounts its children on open. Keep the work of rendering long lists inside it.
function SingleChoices({ config, value, onChange }: {
  config: SelectFilterConfig;
  value: FilterPillProps["value"];
  onChange: FilterPillProps["onChange"];
}) {
  if (config.options.length === 0 && config.emptyMessage) {
    return <DropdownMenuItem disabled>{config.emptyMessage}</DropdownMenuItem>;
  }
  return (
    <DropdownMenuGroup aria-label={`Options pour ${config.label}`}>
      {config.options.map((option) => (
        <DropdownMenuChoiceItem
          key={option.value}
          checked={option.value === value}
          className="min-h-10"
          onSelect={() => onChange(option.value === value ? "" : option.value)}
        >
          {option.label}
        </DropdownMenuChoiceItem>
      ))}
    </DropdownMenuGroup>
  );
}
