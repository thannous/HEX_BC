"use client";

import {
  IMPORT_HISTORY_STATUS_TABS,
  type StatusFilter,
} from "@/components/imports/importWizardHistory";
import { FilterRow } from "@/components/TableFilterBar";
import { ChoiceChips } from "@/components/ui/chips";
import { Input } from "@/components/ui/input";

type ImportHistoryFiltersProps = {
  historySearch: string;
  onHistorySearchChange: (value: string) => void;
  onStatusFilterChange: (value: StatusFilter) => void;
  statusFilter: StatusFilter;
};

export function ImportHistoryFilters({
  historySearch,
  onHistorySearchChange,
  onStatusFilterChange,
  statusFilter,
}: ImportHistoryFiltersProps) {
  return (
    <FilterRow>
      <Input
        size="sm"
        type="search"
        aria-label="Rechercher un import par nom"
        placeholder="Rechercher par nom…"
        value={historySearch}
        onChange={(event) => onHistorySearchChange(event.target.value)}
      />
      <ChoiceChips
        variant="filter"
        label="Filtrer par statut"
        value={statusFilter}
        onValueChange={(value) => onStatusFilterChange(value as StatusFilter)}
        options={IMPORT_HISTORY_STATUS_TABS.map(({ key, label }) => ({ value: key, label }))}
      />
    </FilterRow>
  );
}
