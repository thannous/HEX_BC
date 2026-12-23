import Link from "next/link";

import { EstimateStatusBadge } from "@/components/estimates/EstimateStatusBadge";
import { buttonVariants } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { RegisterCard, RegisterCardNote } from "@/components/ui/register-card";
import {
  formatCurrency,
  normalizeEstimateCurrency,
  type SupportedEstimateCurrency,
} from "@/lib/money";
import type { EstimateProjectVersionTimelineItem, ListEstimateProjectVersionsResult } from "@/lib/estimates/version-list-server";

type EstimateTimelineProps = {
  currentVersionId: string;
  versions: EstimateProjectVersionTimelineItem[];
  pagination: ListEstimateProjectVersionsResult["pagination"];
  /**
   * Lot 2, sous-lot 2.6 (revue Codex de la PR #44, F2) : la fiche v3 affiche chaque version dans
   * sa devise et aucun écart entre deux devises. Absent (fiche v1) : tout en euros, comme avant.
   */
  inVersionCurrency?: boolean;
};

function timelineCurrency(
  version: EstimateProjectVersionTimelineItem,
  inVersionCurrency: boolean
): SupportedEstimateCurrency {
  return inVersionCurrency ? (normalizeEstimateCurrency(version.currency) ?? "EUR") : "EUR";
}

const TIMELINE_DATE_FORMATTER = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return TIMELINE_DATE_FORMATTER.format(date);
}

function buildVersionHref(versionId: string, page: number) {
  if (page > 1) {
    return `/dashboard/estimates/${versionId}?historyPage=${page}`;
  }
  return `/dashboard/estimates/${versionId}`;
}

function PagerLink({ label, href }: Readonly<{ label: string; href: string | null }>) {
  const className = buttonVariants({ variant: "outline", size: "sm" });
  return href ? <Link className={className} href={href}>{label}</Link>
    : <span aria-disabled="true" className={className}>{label}</span>;
}

export function EstimateTimeline({
  currentVersionId,
  versions,
  pagination,
  inVersionCurrency = false,
}: Readonly<EstimateTimelineProps>) {
  const versionNumberById = new Map(
    versions.map((version) => [version.id, version.version_number])
  );
  const shown = versions.map((version, index) => {
    const currency = timelineCurrency(version, inVersionCurrency);
    const previous = versions[index + 1];
    const variant = version.parent_version_id ? version.variant_label?.trim() : undefined;
    const parentNumber = version.parent_version_id ? versionNumberById.get(version.parent_version_id) : undefined;
    return {
      version,
      money: (cents: number) => formatCurrency(cents, currency),
      // No difference between two currencies: that of their cents means nothing.
      delta: previous && timelineCurrency(previous, inVersionCurrency) === currency
        ? version.total_ht_cents - previous.total_ht_cents : 0,
      name: variant ? `Variante ${variant} · V${version.version_number}` : `V${version.version_number}`,
      facts: [
        variant ? (parentNumber ? `issue de V${parentNumber}` : "issue d’une version parente") : null,
        formatDate(version.created_at),
        version.author_name ?? "auteur inconnu",
        version.title?.trim(),
      ].filter(Boolean).join(" · "),
    };
  });
  const first = (pagination.page - 1) * pagination.page_size + 1;
  const last = Math.min(pagination.total_count, pagination.page * pagination.page_size);

  return (
    <RegisterCard
      flush
      title="Versions"
      fact={pagination.total_count}
      data-testid="estimate-timeline"
      footer={pagination.total_count > pagination.page_size ? (
        <nav aria-label="Pages de l'historique" className="flex w-full flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground tabular-nums">{first}–{last} sur {pagination.total_count}</span>
          <span className="flex items-center gap-2">
            <PagerLink label="Précédent" href={pagination.has_prev ? buildVersionHref(currentVersionId, pagination.page - 1) : null} />
            <PagerLink label="Suivant" href={pagination.has_next ? buildVersionHref(currentVersionId, pagination.page + 1) : null} />
          </span>
        </nav>
      ) : undefined}
    >
      {shown.length === 0 ? <RegisterCardNote>Aucune version.</RegisterCardNote> : (
        <>
          <p className="typo-meta px-6 pb-1 text-end">Total HT</p>
          <ul>
            {shown.map(({ version, money, delta, name, facts }) => (
              <li key={version.id} className="border-t border-border-subtle">
                <Link
                  aria-current={version.id === currentVersionId ? "page" : undefined}
                  className="flex min-h-11 items-start justify-between gap-4 px-6 py-2 transition-colors duration-150 hover:bg-muted focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring active:bg-secondary aria-[current=page]:bg-secondary motion-reduce:transition-none"
                  href={buildVersionHref(version.id, pagination.page)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                      {name} <EstimateStatusBadge status={version.status} size="sm" />
                    </span>
                    <OneLine className="mt-1 text-xs text-muted-foreground">{facts}</OneLine>
                  </span>
                  <span className="typo-data shrink-0 text-end whitespace-nowrap text-foreground">
                    <span className="sr-only">Total HT : </span>
                    <span data-amount="ht" className="block">{money(version.total_ht_cents)}</span>
                    {delta !== 0 ? (
                      <span data-amount="delta" className="mt-1 block text-muted-foreground">
                        {delta > 0 ? "+" : ""}{money(delta)}
                      </span>
                    ) : null}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </RegisterCard>
  );
}
