import Link from "next/link";
import { notFound } from "next/navigation";
import { GitCompareArrowsIcon, PencilIcon } from "lucide-react";

import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import layout from "@/components/layout/page-layout.module.css";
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
import { estimateStatusLabel } from "@/lib/estimates/status";
import { formatDay } from "@/lib/format/fr";
import { formatCurrency, normalizeEstimateCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { resolveEmbeddedOne } from "@/lib/supabase/embedded";
import { estimateVersionParam } from "@/lib/estimates/version-param";
import { getEstimateVersionDetails } from "@/lib/estimates/version-read-server";
import { readVariantPlanEvidence } from "@/lib/estimates/variant-plan-evidence-server";
import type { Database } from "@/types/database";
import reading from "@/components/estimates/estimate-reading.module.css";

type EstimateVersionRow =
  Database["public"]["Tables"]["estimate_versions"]["Row"];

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

/** The stored totals of a version. Its gross, discount and rounding exist only where the engine stores them. */
function versionAmounts(version: EstimateVersionRow) {
  const engine = resolveEstimateEngineVersionForDisplay(version);
  const hasStoredBreakdown = engine !== null && usesSaleCoefficients(engine);
  return {
    gross: hasStoredBreakdown ? version.gross_ht_cents : null,
    discount: hasStoredBreakdown && version.discount_applied_cents !== null ? 0 - version.discount_applied_cents : null,
    rounding: hasStoredBreakdown && (version.commercial_rounding_cents ?? 0) > 0
      ? 0 - (version.commercial_rounding_cents ?? 0)
      : null,
    net: version.total_ht_cents,
    ttc: version.total_ttc_cents,
  };
}

const AMOUNT_ROWS = [
  { key: "gross", label: "HT brut" },
  { key: "discount", label: "Remise commerciale" },
  { key: "rounding", label: "Arrondi commercial" },
  { key: "net", label: "HT net" },
  { key: "ttc", label: "TTC à payer" },
] as const;

type ComparedVersion = { version: EstimateVersionRow; label: string; currency: SupportedEstimateCurrency };

/** The two versions side by side, and what separates them: the reason of the page. No difference between two currencies. */
function VersionAmountsTable({ reference, compared }: Readonly<{ reference: ComparedVersion; compared: ComparedVersion }>) {
  const before = versionAmounts(reference.version);
  const after = versionAmounts(compared.version);
  const sameCurrency = reference.currency === compared.currency;
  const rows = AMOUNT_ROWS.filter(({ key }) => before[key] !== null || after[key] !== null);
  const amount = (cents: number | null, currency: SupportedEstimateCurrency) =>
    cents === null ? "-" : formatCurrency(cents, currency);
  const head = (role: string, { version, label, currency }: ComparedVersion) => (
    <th scope="col" data-figure>
      {role}{sameCurrency ? "" : ` - ${currency}`}{" "}
      <Link className="font-medium text-primary underline-offset-2 hover:underline" href={`/dashboard/estimates/${version.id}`}>
        {label}
      </Link>
    </th>
  );
  return (
    <RegisterCard flush aria-label="Montants par version" className="pt-2">
      <RegisterTableScroll label="Montants des deux versions">
        <table className="register-table" data-register="synthese">
          <thead>
            <tr>
              <th scope="col">Montant</th>
              {head("Référence", reference)}
              {head("Version comparée", compared)}
              {sameCurrency ? <th scope="col" data-figure>Écart</th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ key, label }) => {
              const from = before[key];
              const to = after[key];
              return (
                <tr key={key}>
                  <th scope="row">{label}</th>
                  <td data-figure>{amount(from, reference.currency)}</td>
                  <td data-figure>{amount(to, compared.currency)}</td>
                  {sameCurrency ? (
                    <td data-figure className="font-semibold">
                      {from === null || to === null ? "-" : `${to > from ? "+" : ""}${formatCurrency(to - from, compared.currency)}`}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </RegisterTableScroll>
    </RegisterCard>
  );
}

export default async function EstimateDiffPage({
  params,
  searchParams,
}: DiffPageProps) {
  if (!params) {
    notFound();
  }

  const versionId = await estimateVersionParam(params);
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

  const pageHref = (change: Partial<{ mode: EstimateDiffMode; tab: DiffPageTab; comparePage: number }>) =>
    buildDiffPageHref({ versionId, compareId, mode, tab: activeTab, comparePage, compareSearch, ...change });
  // A select holds one page of versions: the search is for the affaires that have more.
  const canSearchVersions = compareSearch !== null || compareTotalCount > COMPARE_OPTIONS_PAGE_SIZE;
  const modes = (
    <div className="flex items-center gap-1" role="group" aria-label="Mode">
      {([["inline", "En ligne"], ["side-by-side", "Côte à côte"]] as const).map(([value, label]) => (
        <Link
          key={value}
          className={buttonVariants({
            variant: "ghost",
            size: "xs",
            className: "aria-[current=true]:bg-secondary aria-[current=true]:text-foreground",
          })}
          aria-current={mode === value ? "true" : undefined}
          href={pageHref({ mode: value })}
        >
          {label}
        </Link>
      ))}
    </div>
  );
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

      {hasCompareOptions && !hasDifferentCurrencies ? (
        <nav aria-label="Vue" className={layout.tabsFrame}>
          <ul className={layout.tabList}>
            {([["diff", "Différences"], ["changelog", "Journal des modifications"]] as const).map(([tab, label]) => (
              <li key={tab}>
                <Link className={layout.tab} aria-current={activeTab === tab ? "page" : undefined} href={pageHref({ tab })}>
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      {hasCompareOptions || compareSearch ? (
        <div className="flex flex-wrap items-center gap-2">
          <form className="flex min-w-0 flex-1 flex-wrap items-center gap-2" aria-label="Choisir la version de référence" method="get">
            {canSearchVersions ? (
              <Input
                size="sm"
                className="w-48"
                defaultValue={compareSearch ?? ""}
                name="compareSearch"
                aria-label="Rechercher une version"
                placeholder="Titre ou V12"
                type="search"
              />
            ) : null}
            <NativeSelect
              name="compare"
              aria-label="Version à comparer"
              wrapperClassName="min-w-0 max-w-md flex-1"
              size="sm"
              defaultValue={compareId ?? ""}
              disabled={!hasCompareOptions}
            >
              {hasCompareOptions ? null : <option value="">Aucune autre version disponible</option>}
              {compareOptions.map((version) => (
                <option key={version.id} value={version.id}>
                  {formatVersionLabel(version)} - {estimateStatusLabel(version.status)} - {formatDay(version.updated_at)}
                </option>
              ))}
            </NativeSelect>
            <input type="hidden" name="mode" value={mode} />
            <input type="hidden" name="tab" value={activeTab} />
            <input type="hidden" name="comparePage" value="1" />
            <Button variant="outline" type="submit">Comparer</Button>
          </form>

          {compareTotalCount > COMPARE_OPTIONS_PAGE_SIZE ? (
            <nav aria-label="Pages des versions à comparer" className="flex flex-wrap items-center gap-2">
              <span className="typo-meta">Versions {compareVisibleStart}-{compareVisibleEnd} sur {compareTotalCount}</span>
              {comparePage > 1 ? (
                <Link className={pagerClass} href={pageHref({ comparePage: comparePage - 1 })}>Précédent</Link>
              ) : (
                <span aria-disabled="true" className={pagerClass}>Précédent</span>
              )}
              {comparePage < compareTotalPages ? (
                <Link className={pagerClass} href={pageHref({ comparePage: comparePage + 1 })}>Suivant</Link>
              ) : (
                <span aria-disabled="true" className={pagerClass}>Suivant</span>
              )}
            </nav>
          ) : null}
        </div>
      ) : null}

      {compareSearch && compareTotalCount === 0 && hasCompareOptions ? (
        <p className="text-sm text-muted-foreground">Aucune autre version ne correspond à « {compareSearch} ».</p>
      ) : null}
      {compareParamIsInvalid ? (
        <Alert variant="warning">Version demandée introuvable : la plus récente est comparée.</Alert>
      ) : null}

      {!hasCompareOptions ? (
        <EmptyState
          icon={<GitCompareArrowsIcon />}
          title={compareSearch ? "Aucune version trouvée" : "Aucune autre version à comparer"}
          description={
            compareSearch
              ? `Aucune autre version de l'affaire ne correspond à « ${compareSearch} ».`
              : "Créez une version ou une variante pour comparer."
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
        <VersionAmountsTable
          reference={{ version: previousDetails.version, label: previousVersionLabel, currency: previousCurrency }}
          compared={{ version: currentDetails.version, label: currentVersionLabel, currency }}
        />
      ) : null}

      {hasDifferentCurrencies ? (
        <Alert variant="warning">
          Devises différentes : choisissez deux versions dans la même devise.
        </Alert>
      ) : null}

      {planEvidence === null && <Alert variant="warning">Preuves sur le plan indisponibles. Rechargez la page.</Alert>}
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
          modes={modes}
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
