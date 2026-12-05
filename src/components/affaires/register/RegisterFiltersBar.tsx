"use client";

import { useId, useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  AFFAIRE_REGISTER_KIND_LABELS,
  AFFAIRE_REGISTER_SEVERITY_LABELS,
  AFFAIRE_REGISTER_STATUS_LABELS,
  type AffaireRegisterEntryKind,
  type AffaireRegisterEntrySeverity,
  type AffaireRegisterEntryStatus,
} from "@/lib/affaires/register";
import type { RegisterFilters } from "./registerTypes";

type RegisterFiltersBarProps = {
  filterStatus: string;
  filterSeverity: string;
  filterKind: string;
  filterRevalidationRequired: boolean;
  filterBlockingOnly: boolean;
  blockingCount: number;
  hasActiveFilters: boolean;
  onApplyFilters: (next: RegisterFilters) => void;
  onResetFilters: () => void;
};

const FIELD_LABEL = "flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground";

/**
 * The card's first line: the « Tous » / « Bloquants » views as the quiet segmented control of the Métrés page, and the
 * other filters folded behind their button. A filter in force stays visible, each removable on its own.
 */
export function RegisterFiltersBar({
  filterStatus,
  filterSeverity,
  filterKind,
  filterRevalidationRequired,
  filterBlockingOnly,
  blockingCount,
  hasActiveFilters,
  onApplyFilters,
  onResetFilters,
}: Readonly<RegisterFiltersBarProps>) {
  const [expanded, setExpanded] = useState(false);
  const filtersId = useId();
  const activeFilters: { key: string; label: string; clear: RegisterFilters }[] = [];
  if (filterStatus) {
    activeFilters.push({ key: "status", label: AFFAIRE_REGISTER_STATUS_LABELS[filterStatus as AffaireRegisterEntryStatus], clear: { status: null } });
  }
  if (filterSeverity) {
    activeFilters.push({ key: "severity", label: AFFAIRE_REGISTER_SEVERITY_LABELS[filterSeverity as AffaireRegisterEntrySeverity], clear: { severity: null } });
  }
  if (filterKind) {
    activeFilters.push({ key: "kind", label: AFFAIRE_REGISTER_KIND_LABELS[filterKind as AffaireRegisterEntryKind], clear: { kind: null } });
  }
  if (filterRevalidationRequired) {
    activeFilters.push({ key: "revalidation", label: "Revalidation requise", clear: { revalidationRequired: false } });
  }
  const hasDetailedFilters = activeFilters.length > 0;
  const clearDetailedFilters = { status: null, severity: null, kind: null, revalidationRequired: false, cursor: null };

  return (
    <div className="pb-2">
      <div className="flex flex-wrap items-center justify-between gap-2 px-6 pb-2">
        <div className="journey-view-switch register-views" role="group" aria-label="Vues du registre">
          <button type="button" aria-pressed={!hasActiveFilters} onClick={onResetFilters}>Tous</button>
          <button
            type="button"
            aria-pressed={filterBlockingOnly && !hasDetailedFilters}
            onClick={() => onApplyFilters({ ...clearDetailedFilters, blockingOnly: true })}
          >
            Bloquants <span className="typo-data">{blockingCount}</span>
          </button>
        </div>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Filtres du registre"
          aria-expanded={expanded}
          aria-controls={filtersId}
          onClick={() => setExpanded(!expanded)}
        >
          <SlidersHorizontal aria-hidden="true" />
          Filtres
          {hasDetailedFilters ? <span className="typo-data" aria-hidden="true">{activeFilters.length}</span> : null}
        </Button>
      </div>
      {hasDetailedFilters && !expanded ? (
        <div className="flex flex-wrap items-center gap-2 px-6 pb-2" role="group" aria-label="Filtres actifs">
          {activeFilters.map((filter) => (
            <Button key={filter.key} variant="outline" size="xs" aria-label={`Retirer le filtre « ${filter.label} »`}
              onClick={() => onApplyFilters({ ...filter.clear, cursor: null })}>
              {filter.label}
              <X aria-hidden="true" />
            </Button>
          ))}
          <Button variant="link" size="xs" onClick={onResetFilters}>Effacer les filtres</Button>
        </div>
      ) : null}
      <div id={filtersId} hidden={!expanded} className="journey-filters">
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
            {Object.entries(AFFAIRE_REGISTER_KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </NativeSelect>
        </label>
        <label className="flex min-h-9 items-center gap-2 text-sm text-foreground-secondary">
          <input type="checkbox" className="accent-primary" checked={filterRevalidationRequired}
            onChange={(event) => onApplyFilters({ revalidationRequired: event.target.checked, cursor: null })} />
          Revalidation requise
        </label>
        {hasActiveFilters ? <Button variant="ghost" size="sm" onClick={onResetFilters}>Réinitialiser</Button> : null}
      </div>
    </div>
  );
}
