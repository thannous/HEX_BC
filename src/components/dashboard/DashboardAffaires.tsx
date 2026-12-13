"use client";

import type { DashboardPreparation } from "@/lib/affaires/dashboard-preparation";
import { formatSubmissionDeadline } from "@/lib/affaires/submission-deadline";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { ArrowLeftIcon, ArrowRightIcon, LoaderCircleIcon } from "lucide-react";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { EmptyState } from "@/components/layout/empty-state";
import { DASHBOARD_VIEWS, dashboardHref, type DashboardQuery } from "@/lib/affaires/dashboard";
import type { AffaireDashboardWorkspaceResult, AffaireListItem } from "@/lib/affaires/server";
import { cn } from "@/lib/utils";

const STATUS_BADGES: Record<NonNullable<AffaireListItem["currentStatus"]>, {
  label: string; variant: NonNullable<BadgeProps["variant"]>;
}> = {
  draft: { label: "Brouillon", variant: "warning" },
  sending: { label: "Envoi en cours", variant: "info" },
  sent: { label: "Envoyée", variant: "info" },
  accepted: { label: "Acceptée", variant: "success" },
  archived: { label: "Archivée", variant: "neutral" },
};
const DATE_FORMATTER = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Paris" });
const NAV_LINK = "inline-flex min-h-10 items-center justify-center gap-2 rounded-control px-4 text-sm font-medium text-primary hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

export function DashboardAffaires({ data, query, action, preparation = {} }: Readonly<{
  preparation?: Record<string, DashboardPreparation>;
  data: AffaireDashboardWorkspaceResult;
  query: DashboardQuery;
  action?: React.ReactNode;
}>) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const navigate = (href: string) => startTransition(() => router.push(href, { scroll: false }));
  const counts = { all: data.counters.totalCount, ...data.counters.statusCounts };
  const recent = query.view === "recent";
  const paginated = !recent && Boolean(data.previousCursor || data.nextCursor);
  const count = data.affaires.length;
  const showCount = paginated || (recent && count < counts.all);

  return (
    <section aria-labelledby="dashboard-affaires-heading" data-slot="card" className="min-w-0 overflow-hidden rounded-card border border-border bg-surface shadow-xs">
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 px-card pt-4">
        <div className="flex flex-col items-baseline gap-x-2 min-[400px]:flex-row">
          <h2 id="dashboard-affaires-heading" className="text-lg font-semibold text-foreground">Affaires</h2>
          <span role="status" aria-live="polite" aria-atomic="true"
            className={showCount || isPending ? "inline-flex items-center gap-2 text-xs text-muted-foreground" : "sr-only"}>
            {isPending ? <><LoaderCircleIcon aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" /> Chargement…</> :
              <>{count} <span className="sr-only">{count === 1 ? "affaire" : "affaires"} </span>{count === 1 ? "affichée" : "affichées"}</>}
          </span>
        </div>
        {action}
      </div>
      <nav aria-label="Filtrer les affaires" className="flex flex-wrap gap-x-1 border-b border-border px-2 sm:px-4">
        {DASHBOARD_VIEWS.map(view => (
          <Link key={view.value} href={dashboardHref(view.value)} prefetch={false} scroll={false}
            aria-current={query.view === view.value ? "page" : undefined}
            onNavigate={event => { event.preventDefault(); navigate(dashboardHref(view.value)); }}
            className={cn("inline-flex min-h-11 items-center gap-1 border-b-2 px-1 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:gap-2 sm:px-2",
              query.view === view.value ? "border-brand-accent text-primary" : "border-transparent text-muted-foreground hover:bg-surface-subtle hover:text-foreground")}
          >
            {view.label}{" "}
            {view.value !== "recent" ? <span className="rounded-control bg-muted px-2 py-1 text-xs tabular-nums text-foreground-secondary">{counts[view.value].toLocaleString("fr-FR")}</span> : null}
          </Link>
        ))}
      </nav>
      <div aria-busy={isPending} className={cn("transition-opacity motion-reduce:transition-none", isPending && "opacity-60")}>
        <table className="sheet-table w-full table-fixed text-left text-sm" aria-label={recent ? "Affaires récentes" : "Affaires"}>
          <thead className="border-b border-border-subtle bg-surface-subtle text-xs font-medium text-muted-foreground">
            <tr>
              <th scope="col" className="px-cell-x py-cell-y sm:w-[34%] sm:px-cell-edge">Affaire</th>
              <th scope="col" className="hidden w-[19%] px-cell-x py-cell-y md:table-cell">Client</th>
              <th scope="col" className="w-28 px-cell-x py-cell-y sm:w-[15%]">Statut</th>
              <th scope="col" className="hidden w-[20%] px-cell-x py-cell-y md:table-cell">Remise · Paris</th>
              <th scope="col" className="hidden py-cell-y px-cell-x lg:table-cell"><span className="sr-only">Action</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {data.affaires.map(item => {
              const info = preparation[item.projectId];
              const status = STATUS_BADGES[item.currentStatus ?? "draft"];
              const date = DATE_FORMATTER.format(new Date(item.currentUpdatedAt));
              return (
                <tr key={item.projectId} className="group hover:bg-surface-subtle focus-within:bg-surface-subtle">
                  <td className="px-cell-x py-cell-y sm:px-cell-edge">
                    <Link href={`/dashboard/affaires/${item.projectId}`} prefetch={false} className="block rounded-tag font-semibold text-foreground hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
                      <span className="block truncate" title={item.projectName}>{item.projectName}</span>
                    </Link>
                    <span className="mt-1 block truncate text-xs text-muted-foreground">
                      <span>{[info?.lot, info?.owner, item.projectReference].filter(Boolean).join(" · ") || "Sans référence"}</span>
                      <span className="block md:hidden">{item.projectClient || "Client non renseigné"} · {info?.deadline ? formatSubmissionDeadline(info.deadline) : date}</span>
                    </span>
                  </td>
                  <td className="hidden truncate px-cell-x py-cell-y text-foreground-secondary md:table-cell" title={item.projectClient || undefined}>{item.projectClient || "Non renseigné"}</td>
                  <td className="px-cell-x py-cell-y"><Badge variant={status.variant} size="sm" className="h-auto min-h-5 max-w-full text-center whitespace-normal">{status.label}</Badge></td>
                  <td className="hidden py-cell-y px-cell-x text-xs text-muted-foreground md:table-cell">
                    {info ? formatSubmissionDeadline(info.deadline) : "Indisponible"}
                    <time className="block" dateTime={item.currentUpdatedAt}>Modifié le {date}</time>
                  </td>
                  <td className="hidden px-cell-x py-cell-y lg:table-cell">
                    <Link href={`/dashboard/affaires/${item.projectId}`} prefetch={false} aria-label={`Reprendre ${item.projectName}`} className="font-medium text-primary hover:underline">Reprendre</Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {data.affaires.length === 0 ? <EmptyState variant="compact" title={recent || query.view === "all" ? "Aucune affaire pour le moment" : "Aucune affaire dans ce statut"} description={recent || query.view === "all" ? "Vos dossiers apparaîtront ici dès leur création." : "Choisissez un autre filtre pour retrouver vos dossiers."} /> : null}
      </div>
      {paginated ? <nav aria-label="Pagination des affaires" className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle px-card py-2">
        {data.previousCursor ? <Link href={dashboardHref(query.view, { cursor: data.previousCursor, direction: "previous" })} prefetch={false} scroll={false} onNavigate={event => { event.preventDefault(); navigate(dashboardHref(query.view, { cursor: data.previousCursor!, direction: "previous" })); }} className={NAV_LINK}><ArrowLeftIcon aria-hidden="true" className="size-4" /> Précédente</Link> : <span aria-disabled="true" className="px-4 text-xs text-muted-foreground">Première page</span>}
        <span className="text-xs text-muted-foreground">20 par page</span>
        {data.nextCursor ? <Link href={dashboardHref(query.view, { cursor: data.nextCursor, direction: "next" })} prefetch={false} scroll={false} onNavigate={event => { event.preventDefault(); navigate(dashboardHref(query.view, { cursor: data.nextCursor!, direction: "next" })); }} className={NAV_LINK}>Suivante <ArrowRightIcon aria-hidden="true" className="size-4" /></Link> : <span aria-disabled="true" className="px-4 text-xs text-muted-foreground">Fin de liste</span>}
      </nav> : null}
    </section>
  );
}
