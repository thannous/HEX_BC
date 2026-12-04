import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRightIcon, GitCompareArrowsIcon, PencilIcon } from "lucide-react";

import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { EstimateChangelogView } from "@/components/estimates/EstimateChangelogView";
import { EstimateDiffView } from "@/components/estimates/EstimateDiffView";
import { getOrBuildEstimateChangelog } from "@/lib/estimates/changelog";
import {
  buildEstimateDiff,
  normalizeEstimateDiffMode,
  type EstimateDiffMode,
} from "@/lib/estimates/diff";
import { resolveEstimateEngineVersionForDisplay } from "@/lib/estimates/calc-engine-version";
import { usesSaleCoefficients } from "@/lib/estimates/engine/capabilities";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";
import { ApiError } from "@/lib/http/api-error";
import { formatCurrency, normalizeEstimateCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { resolveEmbeddedOne } from "@/lib/supabase/embedded";
import { getEstimateVersionDetails } from "@/lib/estimates/version-read-server";
import { readVariantPlanEvidence } from "@/lib/estimates/variant-plan-evidence-server";
import type { Database } from "@/types/database";
import reading from "@/components/estimates/estimate-reading.module.css";

type EstimateVersionRow =
  Database["public"]["Tables"]["estimate_versions"]["Row"];
type EstimateStatus = Database["public"]["Enums"]["estimate_status"];

type DiffPageProps = {
  params?: Promise<{ versionId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

type VersionSelectorOption = Pick<
  EstimateVersionRow,
  "id" | "version_number" | "title" | "status" | "updated_at"
>;

type DiffPageTab = "diff" | "changelog";

const COMPARE_OPTIONS_PAGE_SIZE = 20;
const UUID_LIKE_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function pickQueryValue(value: string | string[] | undefined): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const trimmed = entry.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

function parsePositiveIntegerQuery(
  value: string | null,
  fallback: number
): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return fallback;
  }
  return parsed;
}

function normalizeCompareSearch(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, 80);
}

function parseVersionSearch(value: string | null): number | null {
  if (!value) return null;
  const match = /^v?(\d+)$/i.exec(value.trim());
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed) || parsed < 1) return null;
  return parsed;
}

function isUuidLike(value: string) {
  return UUID_LIKE_REGEX.test(value.trim());
}

function statusLabel(status: EstimateStatus) {
  if (status === "draft") return "Brouillon";
  if (status === "sent") return "Envoyé";
  if (status === "accepted") return "Accepté";
  if (status === "archived") return "Archivé";
  return status;
}

function formatDate(dateValue: string) {
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function formatVersionLabel(input: {
  version_number: number;
  title: string | null;
}) {
  const baseLabel = `V${input.version_number}`;
  if (!input.title || input.title.trim().length === 0) return baseLabel;
  return `${baseLabel} - ${input.title.trim()}`;
}

function normalizeDiffPageTab(value: string | null | undefined): DiffPageTab {
  return value === "changelog" ? "changelog" : "diff";
}

function buildDiffPageHref(input: {
  versionId: string;
  compareId: string | null;
  mode: EstimateDiffMode;
  tab: DiffPageTab;
  comparePage: number;
  compareSearch: string | null;
}) {
  const query = new URLSearchParams();
  if (input.compareId) {
    query.set("compare", input.compareId);
  }
  query.set("mode", input.mode);
  if (input.comparePage > 1) {
    query.set("comparePage", String(input.comparePage));
  }
  if (input.compareSearch) {
    query.set("compareSearch", input.compareSearch);
  }
  if (input.tab === "changelog") {
    query.set("tab", "changelog");
  }
  return `/dashboard/estimates/${input.versionId}/diff?${query.toString()}`;
}

function readComparisonVersion(versionId: string) {
  return getEstimateVersionDetails(versionId).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  });
}

function VersionAmounts({
  version,
  label,
  direction,
  currency,
}: Readonly<{
  version: EstimateVersionRow;
  label: string;
  direction: "Référence" | "Version comparée";
  currency: SupportedEstimateCurrency;
}>) {
  const engine = resolveEstimateEngineVersionForDisplay(version);
  const hasStoredBreakdown = engine !== null && usesSaleCoefficients(engine);
  const rows = [
    { label: "HT brut", cents: hasStoredBreakdown ? version.gross_ht_cents : null },
    {
      label: "Remise commerciale",
      cents: hasStoredBreakdown && version.discount_applied_cents !== null
        ? 0 - version.discount_applied_cents
        : null,
    },
    {
      label: "Arrondi commercial",
      cents: hasStoredBreakdown && (version.commercial_rounding_cents ?? 0) > 0
        ? 0 - (version.commercial_rounding_cents ?? 0)
        : null,
    },
    { label: "HT net", cents: version.total_ht_cents },
    { label: "TTC à payer", cents: version.total_ttc_cents },
  ];

  return (
    <Card className={reading.versionCard}>
      <p className={reading.caption}>{direction} · {currency}</p>
      <h2 className={reading.panelTitle}>
        <Link className="text-primary underline-offset-2 hover:underline" href={`/dashboard/estimates/${version.id}`}>
          {label}
        </Link>
      </h2>
      <dl className={reading.versionAmounts}>
        {rows.map((row) => row.cents === null ? null : (
          <div key={row.label}>
            <dt className={reading.caption}>{row.label}</dt>
            <dd className={reading.amount}>{formatCurrency(row.cents, currency)}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

export default async function EstimateDiffPage({
  params,
  searchParams,
}: DiffPageProps) {
  if (!params) {
    notFound();
  }

  const { versionId } = await params;
  const resolvedSearchParams = searchParams ? await searchParams : undefined;

  const compareParam = pickQueryValue(resolvedSearchParams?.compare);
  const mode = normalizeEstimateDiffMode(pickQueryValue(resolvedSearchParams?.mode));
  const activeTab = normalizeDiffPageTab(pickQueryValue(resolvedSearchParams?.tab));
  const comparePageRequested = parsePositiveIntegerQuery(
    pickQueryValue(resolvedSearchParams?.comparePage),
    1
  );
  const compareSearch = normalizeCompareSearch(
    pickQueryValue(resolvedSearchParams?.compareSearch)
  );
  const versionSearch = parseVersionSearch(compareSearch);

  const currentDetails = await readComparisonVersion(versionId);
  const { supabase, tenantRole } = await getAuthenticatedContext();

  let compareCountQuery = supabase
    .from("estimate_versions")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", currentDetails.version.tenant_id)
    .eq("project_id", currentDetails.version.project_id)
    .neq("id", versionId);

  if (versionSearch !== null) {
    compareCountQuery = compareCountQuery.eq("version_number", versionSearch);
  } else if (compareSearch) {
    compareCountQuery = compareCountQuery.ilike("title", `%${compareSearch}%`);
  }

  const { count: compareTotalCountRaw, error: compareCountError } =
    await compareCountQuery;
  if (compareCountError) {
    notFound();
  }

  const compareTotalCount = compareTotalCountRaw ?? 0;
  const compareTotalPages = Math.max(
    1,
    Math.ceil(compareTotalCount / COMPARE_OPTIONS_PAGE_SIZE)
  );
  const comparePage = Math.min(comparePageRequested, compareTotalPages);
  const compareRangeStart = (comparePage - 1) * COMPARE_OPTIONS_PAGE_SIZE;
  const compareRangeEnd = compareRangeStart + COMPARE_OPTIONS_PAGE_SIZE - 1;

  let compareOptionsQuery = supabase
    .from("estimate_versions")
    .select("id, version_number, title, status, updated_at")
    .eq("tenant_id", currentDetails.version.tenant_id)
    .eq("project_id", currentDetails.version.project_id)
    .neq("id", versionId);

  if (versionSearch !== null) {
    compareOptionsQuery = compareOptionsQuery.eq("version_number", versionSearch);
  } else if (compareSearch) {
    compareOptionsQuery = compareOptionsQuery.ilike("title", `%${compareSearch}%`);
  }

  const versionsResult = await compareOptionsQuery
    .order("version_number", { ascending: false })
    .order("updated_at", { ascending: false })
    .range(compareRangeStart, compareRangeEnd);

  if (versionsResult.error || !versionsResult.data) {
    notFound();
  }

  const compareOptionsPage = (versionsResult.data ?? []) as VersionSelectorOption[];
  let selectedCompareOption: VersionSelectorOption | null = null;
  const preferredComparison = compareParam ?? (currentDetails.version.variant_label && !compareSearch
    ? currentDetails.version.parent_version_id : null);
  if (preferredComparison && isUuidLike(preferredComparison)) {
    const selectedCompareResult = await supabase
      .from("estimate_versions")
      .select("id, version_number, title, status, updated_at")
      .eq("tenant_id", currentDetails.version.tenant_id)
      .eq("project_id", currentDetails.version.project_id)
      .eq("id", preferredComparison)
      .maybeSingle();

    if (selectedCompareResult.error) {
      notFound();
    }

    if (
      selectedCompareResult.data &&
      selectedCompareResult.data.id !== versionId
    ) {
      selectedCompareOption = selectedCompareResult.data as VersionSelectorOption;
    }
  }

  const compareOptions = selectedCompareOption
    ? [
        selectedCompareOption,
        ...compareOptionsPage.filter(
          (version) => version.id !== selectedCompareOption?.id
        ),
      ]
    : compareOptionsPage;
  const hasCompareOptions = compareOptions.length > 0;
  const compareParamIsInvalid = compareParam !== null && !selectedCompareOption;

  const compareId = selectedCompareOption?.id ?? compareOptions[0]?.id ?? null;
  const compareVersionOption = compareOptions.find((version) => version.id === compareId);
  const compareVisibleStart =
    compareTotalCount === 0 ? 0 : (comparePage - 1) * COMPARE_OPTIONS_PAGE_SIZE + 1;
  const compareVisibleEnd = Math.min(
    compareTotalCount,
    comparePage * COMPARE_OPTIONS_PAGE_SIZE
  );

  const previousDetails = compareId
    ? await readComparisonVersion(compareId)
    : null;

  if (
    previousDetails &&
    (previousDetails.version.tenant_id !== currentDetails.version.tenant_id ||
      previousDetails.version.project_id !== currentDetails.version.project_id)
  ) {
    notFound();
  }

  const currency = normalizeEstimateCurrency(currentDetails.version.currency) ?? "EUR";
  const previousCurrency = previousDetails
    ? normalizeEstimateCurrency(previousDetails.version.currency) ?? "EUR"
    : currency;
  const hasDifferentCurrencies = previousCurrency !== currency;
  const diff =
    previousDetails && !hasDifferentCurrencies && activeTab === "diff"
      ? buildEstimateDiff({
          previous: previousDetails,
          current: currentDetails,
        })
      : null;
  const previous = previousDetails?.version;
  const current = currentDetails.version;
  const comparesVariantWithBase = previous && ((current.variant_label && current.parent_version_id === previous.id)
    || (previous.variant_label && previous.parent_version_id === current.id));
  const planEvidence = diff && previous && comparesVariantWithBase ? await readVariantPlanEvidence({
    supabase, before: previous, after: current, entries: diff.entries,
  }).catch((error: unknown) => {
    console.warn("Could not read the plan evidence for an estimate variant", { versionId, code: error instanceof ApiError ? error.code : null });
    return null;
  }) : undefined;
  const changelog =
    previousDetails && !hasDifferentCurrencies && activeTab === "changelog"
      ? (
          await getOrBuildEstimateChangelog({
            supabase,
            previous: previousDetails,
            current: currentDetails,
          })
        ).changelog
      : null;
  const changelogPdfHref =
    compareId === null
      ? null
      : `/api/estimates/${versionId}/changelog?compare=${compareId}&format=pdf`;

  const currentVersionLabel = formatVersionLabel(currentDetails.version);
  const previousVersionLabel = previousDetails
    ? formatVersionLabel(compareVersionOption ?? previousDetails.version)
    : "Version précédente";

  const diffProjectName = resolveEmbeddedOne(currentDetails.version.estimate_projects)?.name ?? null;
  const canEditVersion = tenantRole === "admin" || tenantRole === "engineer";

  const segmentClass = (active: boolean) =>
    buttonVariants({ variant: active ? "primary" : "outline", size: "sm" });
  const pagerClass = buttonVariants({ variant: "outline", size: "sm" });

  return (
    <div className={reading.page}>
      <PageHeader
        className={reading.header}
        breadcrumbs={[
          { label: "Affaires", href: "/dashboard/affaires" },
          ...(currentDetails.version.project_id && diffProjectName
            ? [
                {
                  label: diffProjectName,
                  href: `/dashboard/affaires/${currentDetails.version.project_id}`,
                },
              ]
            : []),
          {
            label: `V${currentDetails.version.version_number}`,
            href: `/dashboard/estimates/${versionId}`,
          },
          { label: "Comparaison" },
        ]}
        title="Comparaison de versions"
        description={previousDetails ? (
          <>
            {previousVersionLabel}
            <ArrowRightIcon aria-hidden="true" className="mx-1.5 inline size-3.5 align-[-2px]" />
            <span className="sr-only">vers</span>
            {currentVersionLabel}
          </>
        ) : currentVersionLabel}
        actions={canEditVersion ? (
          <Link
            className={buttonVariants({ variant: "outline", size: "md" })}
            href={`/dashboard/estimates/${versionId}/edit`}
          >
            <PencilIcon aria-hidden="true" />
            Éditer
          </Link>
        ) : null}
      />

      {hasCompareOptions || compareSearch ? (
        <Card className={reading.comparisonControls}>
          <div className={reading.comparisonTools}>
            <form className={reading.comparisonForm} aria-label="Choisir la version de référence" method="get">
              <div className="min-w-0">
                <FieldLabel className="mb-1.5" htmlFor="compareSearch">
                  Recherche
                </FieldLabel>
                <Input
                  size="sm"
                  defaultValue={compareSearch ?? ""}
                  id="compareSearch"
                  name="compareSearch"
                  placeholder="Titre ou V12"
                  type="search"
                />
              </div>
              <div className="min-w-0">
                <FieldLabel className="mb-1.5" htmlFor="compare">
                  Version à comparer
                </FieldLabel>
                <NativeSelect
                  id="compare"
                  name="compare"
                  wrapperClassName="w-full"
                  size="sm"
                  defaultValue={compareId ?? ""}
                  disabled={!hasCompareOptions}
                >
                  {hasCompareOptions ? null : (
                    <option value="">Aucune autre version disponible</option>
                  )}
                  {compareOptions.map((version) => (
                    <option key={version.id} value={version.id}>
                      {formatVersionLabel(version)} · {statusLabel(version.status)} ·{" "}
                      {formatDate(version.updated_at)}
                    </option>
                  ))}
                </NativeSelect>
              </div>

              <input type="hidden" name="mode" value={mode} />
              <input type="hidden" name="tab" value={activeTab} />
              <input type="hidden" name="comparePage" value="1" />
              <Button
                variant="outline"
                size="md"
                type="submit"
              >
                Comparer
              </Button>
            </form>

            <div className={reading.comparisonOptions}>
              {activeTab === "diff" && !hasDifferentCurrencies ? (
                <div className="flex flex-wrap items-center gap-2" role="group" aria-labelledby="diff-mode-label">
                  <span id="diff-mode-label" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Mode
                  </span>
                  <Link
                    className={segmentClass(mode === "inline")}
                    aria-current={mode === "inline" ? "true" : undefined}
                    href={buildDiffPageHref({
                      versionId,
                      compareId,
                      mode: "inline",
                      tab: activeTab,
                      comparePage,
                      compareSearch,
                    })}
                  >
                    En ligne
                  </Link>
                  <Link
                    className={segmentClass(mode === "side-by-side")}
                    aria-current={mode === "side-by-side" ? "true" : undefined}
                    href={buildDiffPageHref({
                      versionId,
                      compareId,
                      mode: "side-by-side",
                      tab: activeTab,
                      comparePage,
                      compareSearch,
                    })}
                  >
                    Côte à côte
                  </Link>
                </div>
              ) : null}

              {!hasDifferentCurrencies ? (
                <div className="flex flex-wrap items-center gap-2" role="group" aria-labelledby="diff-view-label">
                  <span id="diff-view-label" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Vue
                  </span>
                  <Link
                    className={segmentClass(activeTab === "diff")}
                    aria-current={activeTab === "diff" ? "true" : undefined}
                    href={buildDiffPageHref({
                      versionId,
                      compareId,
                      mode,
                      tab: "diff",
                      comparePage,
                      compareSearch,
                    })}
                  >
                    Différences
                  </Link>
                  <Link
                    className={segmentClass(activeTab === "changelog")}
                    aria-current={activeTab === "changelog" ? "true" : undefined}
                    href={buildDiffPageHref({
                      versionId,
                      compareId,
                      mode,
                      tab: "changelog",
                      comparePage,
                      compareSearch,
                    })}
                  >
                    Journal des modifications
                  </Link>
                </div>
              ) : null}
            </div>
          </div>

          {compareSearch && compareTotalCount === 0 && hasCompareOptions ? (
            <p className={reading.caption}>Aucune autre version ne correspond à « {compareSearch} ».</p>
          ) : null}

          {compareTotalCount > COMPARE_OPTIONS_PAGE_SIZE ? (
            <nav
              aria-label="Pages des versions à comparer"
              className="mt-3 flex flex-wrap items-center justify-between gap-2"
            >
              <p className="text-xs text-muted-foreground">
                Versions {compareVisibleStart}–{compareVisibleEnd} sur{" "}
                {compareTotalCount}
              </p>
              <div className="flex items-center gap-2">
                {comparePage > 1 ? (
                  <Link
                    className={pagerClass}
                    href={buildDiffPageHref({
                      versionId,
                      compareId,
                      mode,
                      tab: activeTab,
                      comparePage: comparePage - 1,
                      compareSearch,
                    })}
                  >
                    Précédent
                  </Link>
                ) : (
                  <span aria-disabled="true" className={pagerClass}>
                    Précédent
                  </span>
                )}
                {comparePage < compareTotalPages ? (
                  <Link
                    className={pagerClass}
                    href={buildDiffPageHref({
                      versionId,
                      compareId,
                      mode,
                      tab: activeTab,
                      comparePage: comparePage + 1,
                      compareSearch,
                    })}
                  >
                    Suivant
                  </Link>
                ) : (
                  <span aria-disabled="true" className={pagerClass}>
                    Suivant
                  </span>
                )}
              </div>
            </nav>
          ) : null}

          {compareParamIsInvalid ? (
            <Alert variant="warning" className="mt-3">
              La version demandée est invalide ou inaccessible : la comparaison porte sur la
              version disponible la plus récente.
            </Alert>
          ) : null}
        </Card>
      ) : null}

      {!hasCompareOptions ? (
        <EmptyState
          icon={<GitCompareArrowsIcon />}
          title={compareSearch ? "Aucune version trouvée" : "Aucune autre version à comparer"}
          description={
            compareSearch
              ? `Aucune autre version de l’affaire ne correspond à « ${compareSearch} ».`
              : "Cette affaire ne compte qu’une seule version. Créez une nouvelle version ou une variante pour la comparer à celle-ci."
          }
          action={
            <Link
              className={buttonVariants({ variant: "outline", size: "md" })}
              href={`/dashboard/estimates/${versionId}`}
            >
              Revenir à la version
            </Link>
          }
        />
      ) : null}

      {previousDetails ? (
        <section aria-label="Montants par version" className={reading.compareVersions}>
          <VersionAmounts version={previousDetails.version} label={previousVersionLabel} direction="Référence" currency={previousCurrency} />
          <VersionAmounts version={currentDetails.version} label={currentVersionLabel} direction="Version comparée" currency={currency} />
        </section>
      ) : null}

      {hasDifferentCurrencies ? (
        <Alert variant="warning">
          Les montants sont présentés dans la devise de chaque version. Choisissez deux versions dans la même devise pour consulter les écarts et le journal.
        </Alert>
      ) : null}

      {planEvidence === null && <Alert variant="warning">Les preuves sur le plan sont momentanément indisponibles. Rechargez la comparaison.</Alert>}
      {hasCompareOptions && activeTab === "diff" && diff ? (
        <EstimateDiffView
          diff={diff}
          mode={mode}
          planEvidence={planEvidence ?? undefined}
          versionId={currentDetails.version.id}
          compareVersionId={previousDetails?.version.id ?? compareId ?? ""}
          previousVersionLabel={previousVersionLabel}
          currentVersionLabel={currentVersionLabel}
          currency={currency}
        />
      ) : null}

      {hasCompareOptions && activeTab === "changelog" && changelog ? (
        <EstimateChangelogView
          versionId={currentDetails.version.id}
          compareVersionId={previousDetails?.version.id ?? compareId ?? ""}
          changelog={changelog}
          previousVersionLabel={previousVersionLabel}
          currentVersionLabel={currentVersionLabel}
          currency={currency}
          exportPdfHref={changelogPdfHref}
        />
      ) : null}
    </div>
  );
}
