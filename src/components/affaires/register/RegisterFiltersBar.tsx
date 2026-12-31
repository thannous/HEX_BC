"use client";

import { useId, useState } from "react";
import { Search, SlidersHorizontal, X } from "lucide-react";

import { FilterRow } from "@/components/TableFilterBar/FilterRow";
import { Button } from "@/components/ui/button";
import { ChoiceChips } from "@/components/ui/chips";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  AFFAIRE_REGISTER_KIND_LABELS,
  AFFAIRE_REGISTER_SEVERITY_LABELS,
  AFFAIRE_REGISTER_STATUS_LABELS,
  type AffaireRegisterSummary,
  type AffaireRegisterEntryKind,
  type AffaireRegisterEntrySeverity,
  type AffaireRegisterEntryStatus,
} from "@/lib/affaires/register";
import type { RegisterFilters } from "./registerTypes";
import { RegisterOpenCount } from "./RegisterSummaryCards";
import { getRegisterBlockingCount } from "./registerViewModel";

type RegisterFiltersBarProps = {
  search: string;
  closedOnly: boolean;
  summary: AffaireRegisterSummary | undefined;
  filterStatus: string;
  filterSeverity: string;
  filterKind: string;
  filterRevalidationRequired: boolean;
  filterBlockingOnly: boolean;
  hasActiveFilters: boolean;
  onApplyFilters: (next: RegisterFilters) => void;
  onResetFilters: () => void;
};

const FIELD_LABEL = "flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground";

/**
 * The card's first line: the register's views, its search and the other filters folded behind their button. A filter in
 * force stays visible, each removable on its own.
 */
export function RegisterFiltersBar({
  closedOnly, search, summary,
  filterStatus,
  filterSeverity,
  filterKind,
  filterRevalidationRequired,
  filterBlockingOnly,
  hasActiveFilters,
  onApplyFilters,
  onResetFilters,
}: Readonly<RegisterFiltersBarProps>) {
  const [expanded, setExpanded] = useState(false);
  const filtersId = useId();
  const hasControls = summary?.briefPoints?.some(point => point.code === "brief_vigilance");
  const kindLabels = hasControls
    ? { ...AFFAIRE_REGISTER_KIND_LABELS, assumption: "Hypothèses et contrôles" } : AFFAIRE_REGISTER_KIND_LABELS;
  const activeFilters: { key: string; label: string; clear: RegisterFilters }[] = [];
  if (closedOnly) activeFilters.push({key: "closed", label: "Clôturés", clear: {closedOnly:false}});
  if (search) activeFilters.push({key: "search", label: search, clear: {search:""}});
  if (filterStatus) {
    activeFilters.push({ key: "status", label: AFFAIRE_REGISTER_STATUS_LABELS[filterStatus as AffaireRegisterEntryStatus], clear: { status: null } });
  }
  if (filterSeverity) {
    activeFilters.push({ key: "severity", label: AFFAIRE_REGISTER_SEVERITY_LABELS[filterSeverity as AffaireRegisterEntrySeverity], clear: { severity: null } });
  }
  if (filterKind) {
    activeFilters.push({ key: "kind", label: kindLabels[filterKind as AffaireRegisterEntryKind], clear: { kind: null } });
  }
  if (filterRevalidationRequired) {
    activeFilters.push({ key: "revalidation", label: "Revalidation requise", clear: { revalidationRequired: false } });
  }
  const hasDetailedFilters = activeFilters.length > 0;
  // Alone, the blocking view is said by its chip; combined, it is one of the filters to remove.
  if (filterBlockingOnly && hasDetailedFilters) {
    activeFilters.unshift({ key: "blocking", label: "Bloquants", clear: { blockingOnly: false } });
  }
  const quickFilter = !filterSeverity && !filterRevalidationRequired && !filterBlockingOnly && !closedOnly;
  const clearDetailedFilters = { closedOnly: false, blockingOnly: false, search: "", status: null, severity: null, kind: null, revalidationRequired: false, cursor: null };

  const openKind = quickFilter && !search && filterStatus === "open" ? filterKind : "";
  const view = !hasActiveFilters ? "all"
    : filterBlockingOnly ? "blocking"
    : closedOnly ? "closed"
    : openKind || null;

  function showView(next: string) {
    if (next === "all") onResetFilters();
    else if (next === "blocking") onApplyFilters({ ...clearDetailedFilters, blockingOnly: true });
    else if (next === "closed") onApplyFilters({ ...clearDetailedFilters, closedOnly: true });
    else onApplyFilters({ ...clearDetailedFilters, status: "open", kind: next as AffaireRegisterEntryKind });
  }

  return (
    <>
      <FilterRow label="Vues et filtres du registre" count={summary ? <RegisterOpenCount summary={summary} /> : undefined}>
        <ChoiceChips variant="filter" label="Vues du registre" value={view} onValueChange={showView} options={[
          { value: "all", label: "Tous" },
          { value: "assumption", label: hasControls ? kindLabels.assumption : "Hypothèses", count: summary?.openAssumptionCount || undefined },
          { value: "missing_piece", label: "Pièces", count: summary?.openMissingPieceCount || undefined },
          { value: "blocking", label: "Bloquants", count: (summary && getRegisterBlockingCount(summary)) || undefined },
          { value: "closed", label: "Clôturés" },
        ]} />
        <form key={search} role="search" className="table-filter-bar__search"
          onSubmit={event => {
            event.preventDefault();
            onApplyFilters({ search: String(new FormData(event.currentTarget).get("q") ?? ""), cursor: null });
          }}>
          <Button variant="ghost" size="icon-sm" type="submit" aria-label="Lancer la recherche"><Search aria-hidden /></Button>
          <Input type="search" aria-label="Rechercher un point" placeholder="Rechercher un point" name="q" maxLength={100}
            defaultValue={search}
            className="h-[calc(var(--filter-control)-2px)] flex-1 border-0 bg-transparent px-1 text-xs focus-visible:ring-0" />
        </form>
        <Button
          variant="outline"
          aria-label="Filtres du registre"
          aria-expanded={expanded}
          aria-controls={filtersId}
          onClick={() => setExpanded(!expanded)}
        >
          <SlidersHorizontal aria-hidden="true" />
          Filtres
          {hasDetailedFilters ? <span className="font-mono text-xs tabular-nums" aria-hidden="true">{activeFilters.length}</span> : null}
        </Button>
      </FilterRow>
      {hasDetailedFilters && !expanded ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 px-6 pt-2" role="group" aria-label="Filtres actifs">
          {activeFilters.map((filter) => (
            <Button key={filter.key} variant="outline" size="xs" className="max-w-full" aria-label={`Retirer le filtre « ${filter.label} »`}
              onClick={() => onApplyFilters({ ...filter.clear, cursor: null })}>
              <span className="truncate">{filter.label}</span>
              <X aria-hidden="true" />
            </Button>
          ))}
          <Button variant="link" size="xs" onClick={onResetFilters}>Effacer les filtres</Button>
        </div>
      ) : null}
      <div id={filtersId} hidden={!expanded} className="journey-filters pt-2">
        <label className={FIELD_LABEL}>
          Statut
          <NativeSelect size="sm" aria-label="Filtrer par statut" value={filterStatus}
            onChange={(event) => onApplyFilters({ status: (event.target.value as AffaireRegisterEntryStatus) || null, cursor: null })}>
            <option value="">Tous les statuts</option>
            {Object.entries(AFFAIRE_REGISTER_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </NativeSelect>
        </label>
        <label className={FIELD_LABEL}>
          Sévérité
          <NativeSelect size="sm" aria-label="Filtrer par sévérité" value={filterSeverity}
            onChange={(event) => onApplyFilters({ severity: (event.target.value as AffaireRegisterEntrySeverity) || null, cursor: null })}>
            <option value="">Toutes les sévérités</option>
            {Object.entries(AFFAIRE_REGISTER_SEVERITY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </NativeSelect>
        </label>
        <label className={FIELD_LABEL}>
          Type
          <NativeSelect size="sm" aria-label="Filtrer par type" value={filterKind}
            onChange={(event) => onApplyFilters({ kind: (event.target.value as AffaireRegisterEntryKind) || null, cursor: null })}>
            <option value="">Tous les types</option>
            {Object.entries(kindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </NativeSelect>
        </label>
        <label className="flex min-h-9 items-center gap-2 text-sm text-foreground-secondary">
          <input type="checkbox" className="shrink-0" checked={filterRevalidationRequired}
            onChange={(event) => onApplyFilters({ revalidationRequired: event.target.checked, cursor: null })} />
          Revalidation requise
        </label>
        {hasActiveFilters ? <Button variant="ghost" size="sm" onClick={onResetFilters}>Réinitialiser</Button> : null}
      </div>
    </>
  );
}
