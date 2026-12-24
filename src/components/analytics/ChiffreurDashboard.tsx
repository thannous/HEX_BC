"use client";

import Link from "next/link";
import { Suspense, useCallback, useTransition, type ChangeEvent } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FolderOpenIcon } from "lucide-react";

import { EstimateStatusBadge } from "@/components/estimates/EstimateStatusBadge";
import { EmptyState } from "@/components/layout/empty-state";
import { useRefreshWhileVisible } from "@/hooks/useRefreshWhileVisible";
import { PageHeader } from "@/components/layout/page-header";
import { PageSection } from "@/components/layout/page-section";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { NativeSelect } from "@/components/ui/native-select";
import { NotFilled } from "@/components/ui/not-filled";
import { Skeleton } from "@/components/ui/skeleton";
import { StackedBarSwatch } from "@/components/ui/stacked-bar";
import { formatDay, formatLongDay, formatPercent } from "@/lib/format/fr";
import { formatEUR } from "@/lib/money";
import type {
  AnalyticsPayload,
  AnalyticsOwnerOption,
  AnalyticsTopAffaire,
  AnalyticsTrendPoint,
} from "@/lib/analytics/server";

const UPDATED_AT = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });

function TrendChart({ trend }: { trend: AnalyticsTrendPoint[] }) {
  const maxCount = Math.max(
    1,
    ...trend.flatMap((t) => [t.createdCount, t.acceptedCount]),
  );
  const accessibleSummary = trend
    .map(
      (point) =>
        `${point.label} : ${point.createdCount} créé${point.createdCount > 1 ? "s" : ""}, ${point.acceptedCount} accepté${point.acceptedCount > 1 ? "s" : ""}`,
    )
    .join(" ; ");

  return (
    <PageSection
      title="Tendance sur 6 mois"
      id="analytics-trend-title"
      actions={
        <div aria-hidden="true" className="flex items-center gap-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-2">
            <StackedBarSwatch tone="ink" />
            Créés
          </span>
          <span className="flex items-center gap-2">
            <StackedBarSwatch tone="success" />
            Acceptés
          </span>
        </div>
      }
    >
      <div
        className="flex h-40 items-end gap-2 sm:gap-4"
        role="img"
        aria-label={`Graphique de tendance sur 6 mois. ${accessibleSummary}`}
      >
        {trend.map((point) => (
          <div
            key={point.key}
            className="flex min-w-0 flex-1 flex-col items-center gap-1"
          >
            <div className="flex h-32 w-full items-end gap-1">
              <div
                className="flex-1 rounded-t-tag bg-brand-ink transition-[height] duration-200 ease-out motion-reduce:transition-none"
                style={{
                  height: `${(point.createdCount / maxCount) * 100}%`,
                  minHeight: point.createdCount > 0 ? 4 : 0,
                }}
              />
              <div
                className="flex-1 rounded-t-tag bg-success transition-[height] duration-200 ease-out motion-reduce:transition-none"
                style={{
                  height: `${(point.acceptedCount / maxCount) * 100}%`,
                  minHeight: point.acceptedCount > 0 ? 4 : 0,
                }}
              />
            </div>
            <span className="block max-w-full truncate whitespace-nowrap text-micro text-muted-foreground">
              {point.label}
            </span>
          </div>
        ))}
      </div>
    </PageSection>
  );
}

function TopAffairesTable({ items }: { items: AnalyticsTopAffaire[] }) {
  if (items.length === 0) {
    return (
      <EmptyState
        icon={<FolderOpenIcon aria-hidden="true" />}
        headingLevel={2}
        title="Aucune affaire récente"
      />
    );
  }

  const resolveTargetHref = (item: AnalyticsTopAffaire) =>
    item.hasCurrentVersion && item.currentVersionId
      ? item.currentStatus === "draft"
        ? `/dashboard/estimates/${item.currentVersionId}/edit`
        : `/dashboard/estimates/${item.currentVersionId}`
      : `/dashboard/affaires/${item.projectId}`;

  return (
    <PageSection title="Top 10 des affaires récentes" id="analytics-top-affaires-title" flush>
      <ul
        className="divide-y divide-border-subtle md:hidden"
        data-testid="analytics-top-affaires-mobile"
      >
        {items.map((item) => {
          const targetHref = resolveTargetHref(item);

          return (
            <li key={item.projectId}>
              <Link
                href={targetHref}
                className="block p-4 transition-colors hover:bg-surface-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                <div className="flex min-w-0 items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-foreground">
                      {item.projectName}
                    </p>
                    <p className="mt-1 truncate text-xs text-muted-foreground">
                      {item.projectClient ??
                        item.projectReference ??
                        "Client non renseigné"}
                    </p>
                  </div>
                  {item.currentStatus ? (
                    <span className="inline-flex shrink-0 items-center gap-2 text-xs text-foreground-secondary">
                      V{item.currentVersionNumber} <EstimateStatusBadge status={item.currentStatus} size="sm" />
                    </span>
                  ) : null}
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold tabular-nums text-foreground-secondary">
                    {item.currentTotalHtCents != null
                      ? formatEUR(item.currentTotalHtCents)
                      : <NotFilled label="Montant non renseigné" />}
                  </span>
                  <span className="text-muted-foreground">
                    Mis à jour le {formatLongDay(item.currentUpdatedAt)}
                  </span>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>

      <div
        role="region"
        aria-labelledby="analytics-top-affaires-title"
        tabIndex={0}
        className="relative hidden overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring md:block"
        data-testid="analytics-top-affaires-desktop"
      >
        <table className="register-table" data-rows="airy">
          <thead>
            <tr>
              <th scope="col">Affaire</th>
              <th scope="col">Client</th>
              <th scope="col">Statut</th>
              <th scope="col" data-figure>Total HT</th>
              <th scope="col" className="ps-6">Mise à jour</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.projectId}>
                <td className="w-2/5 max-w-0 min-w-48 truncate font-medium">
                  <Link
                    href={resolveTargetHref(item)}
                    className="inline-flex max-w-full items-center rounded-tag text-foreground hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11"
                  >
                    <span className="truncate">{item.projectName}</span>
                  </Link>
                </td>
                <td className="w-1/4 max-w-0 min-w-40 truncate text-foreground-secondary">
                  {item.projectClient ?? <NotFilled label="Client non renseigné" />}
                </td>
                <td>
                  {item.currentStatus ? (
                    <span className="inline-flex items-center gap-2 text-xs text-foreground-secondary">
                      V{item.currentVersionNumber} <EstimateStatusBadge status={item.currentStatus} size="sm" />
                    </span>
                  ) : <NotFilled label="Sans devis" />}
                </td>
                <td data-figure>
                  {item.currentTotalHtCents != null ? formatEUR(item.currentTotalHtCents) : <NotFilled />}
                </td>
                <td className="typo-data ps-6 text-muted-foreground">{formatDay(item.currentUpdatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </PageSection>
  );
}

type OwnerSelectorProps = {
  owners: AnalyticsOwnerOption[];
  ownerUserId: string | null;
};

function OwnerSelectorInner({ owners, ownerUserId }: OwnerSelectorProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const handleChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      const value = e.target.value;
      const params = new URLSearchParams(searchParams.toString());
      params.set("owner", value);
      const query = params.toString();
      startTransition(() => {
        router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
      });
    },
    [router, pathname, searchParams],
  );

  return (
    <NativeSelect
      value={ownerUserId ?? "all"}
      onChange={handleChange}
      size="sm"
      wrapperClassName="w-full sm:w-64"
      aria-label="Filtrer par chiffreur"
      aria-busy={isPending || undefined}
    >
      <option value="all">Tous les chiffreurs</option>
      {ownerUserId && !owners.some(owner => owner.ownerUserId === ownerUserId) ? (
        <option value={ownerUserId} disabled>Chiffreur hors liste</option>
      ) : null}
      {owners.map((o) => (
        <option key={o.ownerUserId} value={o.ownerUserId}>
          {o.ownerName} ({o.activeAffairesCount})
        </option>
      ))}
    </NativeSelect>
  );
}

function OwnerSelector(props: OwnerSelectorProps) {
  return (
    <Suspense fallback={<Skeleton className="h-9 w-full sm:w-64" />}>
      <OwnerSelectorInner {...props} />
    </Suspense>
  );
}

type Props = {
  initialData: AnalyticsPayload;
};

export function ChiffreurDashboard({ initialData }: Readonly<Props>) {
  const router = useRouter();
  const { scope, kpis, trend, topAffaires, owners } = initialData;

  // Other members' estimates change the figures: refresh them while the page is in view, never in a hidden tab.
  useRefreshWhileVisible(() => router.refresh(), 60_000);

  const showSelector = scope.isAdmin && (owners.length > 0 || scope.ownerUserId !== null);
  const scopeLabel = scope.mode === "all" ? "Tous les chiffreurs" : "Mon activité";

  return (
    <div className="space-y-4">
      <PageHeader
        title="Performances"
        context={
          <>
            {showSelector ? null : <><span>{scopeLabel}</span> · </>}
            <span>Mis à jour à {UPDATED_AT.format(new Date(initialData.generatedAt))}</span>
          </>
        }
        actions={showSelector ? <OwnerSelector owners={owners} ownerUserId={scope.ownerUserId} /> : null}
      />

      <KeyFigureGrid framed label="Indicateurs clés">
        <KeyFigure label="Affaires actives" value={kpis.activeAffaires} />
        <KeyFigure label="CA accepté" value={formatEUR(kpis.acceptedRevenueCents)} />
        <KeyFigure label="Taux d’acceptation" value={formatPercent(kpis.acceptanceRate)} />
        <KeyFigure
          label="Délai avant 1re acceptation"
          value={kpis.avgDaysToFirstAcceptance}
          unit={kpis.avgDaysToFirstAcceptance != null ? "jours" : undefined}
        />
      </KeyFigureGrid>

      <TrendChart trend={trend} />

      <TopAffairesTable items={topAffaires} />
    </div>
  );
}
