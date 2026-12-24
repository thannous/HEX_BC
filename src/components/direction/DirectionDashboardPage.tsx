"use client";

import { useCallback, useMemo, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Loader2Icon } from "lucide-react";

import {
  RiskAlertBanner,
} from "@/components/direction/RiskAlertBanner";
import {
  RiskPortfolioDashboard,
} from "@/components/direction/RiskPortfolioDashboard";
import { PageHeader } from "@/components/layout/page-header";
import { ListPagination } from "@/components/catalogue/ListPagination";
import { FilterRow, FilterRowEnd } from "@/components/TableFilterBar/FilterRow";
import { ChoiceChips } from "@/components/ui/chips";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { NativeSelect } from "@/components/ui/native-select";
import type { DirectionDashboardPageData } from "@/lib/direction/server";
import type {
  DirectionDashboardQuery,
  DirectionDashboardHorizon,
} from "@/lib/direction/schemas";
import { cn } from "@/lib/utils";

type Props = {
  data: DirectionDashboardPageData;
  initialQuery: DirectionDashboardQuery;
};

const HORIZON_OPTIONS: Array<{
  value: DirectionDashboardHorizon;
  label: string;
}> = [
  { value: "all", label: "Tout voir" },
  { value: "this_week", label: "Sous 7 jours" },
  { value: "this_month", label: "Sous 31 jours" },
];

function normalizePageParam(value: string | null, fallback: number) {
  if (!value) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return fallback;
  }

  return parsed;
}

export function DirectionDashboardPage({ data, initialQuery }: Readonly<Props>) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const currentQuery = useMemo<DirectionDashboardQuery>(
    () => ({
      ownerUserId: searchParams.get("owner") ?? initialQuery.ownerUserId,
      lot: searchParams.get("lot") ?? initialQuery.lot,
      horizon:
        (searchParams.get("horizon") as DirectionDashboardHorizon | null) ??
        initialQuery.horizon,
      onlyExceptions:
        searchParams.get("onlyExceptions") === "true" || initialQuery.onlyExceptions,
      page: normalizePageParam(
        searchParams.get("page"),
        initialQuery.page
      ),
    }),
    [initialQuery, searchParams]
  );

  const updateParams = useCallback(
    (updates: Record<string, string | null>) => {
      const params = new URLSearchParams(searchParams.toString());

      for (const [key, value] of Object.entries(updates)) {
        if (value === null || value.length === 0) {
          params.delete(key);
        } else {
          params.set(key, value);
        }
      }

      router.push(
        params.toString().length > 0 ? `${pathname}?${params.toString()}` : pathname
      );
    },
    [pathname, router, searchParams]
  );

  /** A changed filter starts the list again from its first page. */
  const filter = (updates: Record<string, string | null>) => startTransition(() => updateParams({ ...updates, page: null }));

  const paginated = data.pagination.totalPages > 1;
  const shown = data.cards.length;
  const summaryLabel = `${shown} ${shown > 1 ? "dossiers affichés" : "dossier affiché"}${paginated ? ` sur ${data.pagination.totalCards}` : ""}.`;

  return (
    <div>
      <PageHeader title="Cockpit direction" />

      {/* The filters rule the figures, the alerts and the list: they stand above the three. */}
      <FilterRow>
        <NativeSelect
          size="sm"
          wrapperClassName="basis-48"
          aria-label="Responsable"
          value={currentQuery.ownerUserId ?? ""}
          onChange={(event) => filter({ owner: event.target.value || null })}
        >
          <option value="">Tous les responsables</option>
          {data.ownerOptions.map((option) => (
            <option key={option.userId} value={option.userId}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          size="sm"
          wrapperClassName="basis-36"
          aria-label="Lot"
          value={currentQuery.lot ?? ""}
          onChange={(event) => filter({ lot: event.target.value || null })}
        >
          <option value="">Tous les lots</option>
          {data.lotOptions.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </NativeSelect>
        <span aria-hidden="true" className="ps-2 text-xs text-foreground-secondary">Remise</span>
        <ChoiceChips
          variant="filter"
          label="Date de remise"
          options={HORIZON_OPTIONS}
          value={currentQuery.horizon}
          onValueChange={(horizon) => filter({ horizon: horizon === "all" ? null : horizon })}
        />
        <label>
          <input
            type="checkbox"
            checked={currentQuery.onlyExceptions}
            onChange={() => filter({ onlyExceptions: currentQuery.onlyExceptions ? null : "true" })}
          />
          Exceptions seulement
        </label>
        {/* The figures and the foot of the list already show the count: it is only announced. */}
        <FilterRowEnd
          announcedOnly={!isPending}
          count={isPending ? (
            <span className="inline-flex items-center gap-2">
              <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />
              Mise à jour des filtres…
            </span>
          ) : summaryLabel}
        />
      </FilterRow>

      {/* UX49 : pas de région live sur les indicateurs, seul le court résumé des filtres est annoncé. */}
      <KeyFigureGrid framed label="Synthèse du portefeuille">
        <KeyFigure label="Affaires actives" value={data.summary.totalAffaires} />
        <KeyFigure
          label="Dossiers critiques"
          tone={data.summary.criticalCount > 0 ? "danger" : "default"}
          value={data.summary.criticalCount}
        />
        <KeyFigure label="Validations requises ou en cours" value={data.summary.validationPendingCount} />
      </KeyFigureGrid>

      <div
        aria-busy={isPending}
        className={cn(
          "mt-6 space-y-6 transition-opacity duration-150 motion-reduce:transition-none",
          isPending && "opacity-60"
        )}
      >
        <RiskAlertBanner alerts={data.alerts} />

        <RiskPortfolioDashboard
          cards={data.cards}
          filtered={Boolean(currentQuery.ownerUserId || currentQuery.lot || currentQuery.onlyExceptions) || currentQuery.horizon !== "all"}
          pagination={
            <ListPagination
              label="Pagination du portefeuille"
              page={data.pagination.page}
              totalPages={data.pagination.totalPages}
              pageSize={data.pagination.pageSize}
              total={data.pagination.totalCards}
              pending={isPending}
              onPageChange={(page) => startTransition(() => updateParams({ page: page > 1 ? String(page) : null }))}
            />
          }
        />
      </div>
    </div>
  );
}
