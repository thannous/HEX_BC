"use client";

import type { DashboardPreparation } from "@/lib/affaires/dashboard-preparation";
import { EstimateStatusBadge } from "@/components/estimates/EstimateStatusBadge";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { ArrowLeftIcon, ArrowRightIcon, LoaderCircleIcon } from "lucide-react";

import { EmptyState } from "@/components/layout/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { NotFilled } from "@/components/ui/not-filled";
import { OneLine } from "@/components/ui/one-line";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { DASHBOARD_VIEWS, dashboardHref, type DashboardQuery } from "@/lib/affaires/dashboard";
import type { AffaireDashboardWorkspaceResult } from "@/lib/affaires/server";
import { formatDay, PARIS_DATE_TIME_FORMAT } from "@/lib/format/fr";
import { cn } from "@/lib/utils";

export function DashboardAffaires({ data, query, preparation = {} }: Readonly<{
  preparation?: Record<string, DashboardPreparation>;
  data: AffaireDashboardWorkspaceResult;
  query: DashboardQuery;
}>) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const navigate = (href: string) => startTransition(() => router.push(href, { scroll: false }));
  const counts = { all: data.counters.totalCount, ...data.counters.statusCounts };
  const recent = query.view === "recent";
  const paginated = !recent && Boolean(data.previousCursor || data.nextCursor);
  const count = data.affaires.length;

  return (
    <RegisterCard
      flush
      title="Affaires"
      fact={
        <span role="status" aria-live="polite" aria-atomic="true"
          className={paginated || isPending ? "inline-flex items-center gap-2" : "sr-only"}>
          {isPending ? <><LoaderCircleIcon aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" /> Chargement…</> :
            <>{count} <span className="sr-only">{count === 1 ? "affaire" : "affaires"} </span>{count === 1 ? "affichée" : "affichées"}</>}
        </span>
      }
      footer={paginated ? <nav aria-label="Pagination des affaires" className="flex w-full flex-wrap items-center justify-between gap-2">
        {data.previousCursor ? <Link href={dashboardHref(query.view, { cursor: data.previousCursor, direction: "previous" })} prefetch={false} scroll={false} onNavigate={event => { event.preventDefault(); navigate(dashboardHref(query.view, { cursor: data.previousCursor!, direction: "previous" })); }} className={buttonVariants({ variant: "outline", size: "sm" })}><ArrowLeftIcon aria-hidden="true" /> Précédente</Link> : <span aria-disabled="true" className="text-xs text-muted-foreground">Première page</span>}
        {data.nextCursor ? <Link href={dashboardHref(query.view, { cursor: data.nextCursor, direction: "next" })} prefetch={false} scroll={false} onNavigate={event => { event.preventDefault(); navigate(dashboardHref(query.view, { cursor: data.nextCursor!, direction: "next" })); }} className={buttonVariants({ variant: "outline", size: "sm" })}>Suivante <ArrowRightIcon aria-hidden="true" /></Link> : <span aria-disabled="true" className="text-xs text-muted-foreground">Fin de liste</span>}
      </nav> : undefined}
    >
      <nav aria-label="Filtrer les affaires" className="flex flex-wrap gap-x-1 border-b border-border px-4">
        {DASHBOARD_VIEWS.map(view => (
          <Link key={view.value} href={dashboardHref(view.value)} prefetch={false} scroll={false}
            aria-current={query.view === view.value ? "page" : undefined}
            onNavigate={event => { event.preventDefault(); navigate(dashboardHref(view.value)); }}
            className={cn("inline-flex min-h-11 items-center gap-2 border-b-2 px-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
              query.view === view.value ? "border-brand-accent text-primary" : "border-transparent text-muted-foreground hover:bg-surface-subtle hover:text-foreground")}
          >
            {view.label}{" "}
            {view.value !== "recent" && counts[view.value] ? <span className="typo-data">{counts[view.value].toLocaleString("fr-FR")}</span> : null}
          </Link>
        ))}
      </nav>
      <div aria-busy={isPending} className={cn("register-table-frame transition-opacity motion-reduce:transition-none", isPending && "opacity-60")}>
        {count ? <RegisterTableScroll label="Tableau des affaires">
          <table className="register-table" data-register="synthese" data-rows="airy" aria-label={recent ? "Affaires récentes" : "Affaires"}>
            <thead>
              <tr>
                <th scope="col">Affaire</th>
                <th scope="col" data-fold-below="48">Client</th>
                <th scope="col">État</th>
                <th scope="col" data-fold-below="48" title="Heure de Paris">Remise</th>
                <th scope="col" data-fold-below="36">Modifiée</th>
              </tr>
            </thead>
            <tbody>
              {data.affaires.map(item => {
                const info = preparation[item.projectId];
                const deadline = info?.deadline ? PARIS_DATE_TIME_FORMAT.format(new Date(info.deadline)) : null;
                const facts = [info?.lot, info?.owner, item.projectReference].filter(Boolean).join(" · ");
                const folded = [item.projectClient, deadline].filter(Boolean).join(" · ");
                return (
                  <tr key={item.projectId}>
                    <th scope="row" className="w-1/2 max-w-0">
                      <div className="flex min-w-0 items-baseline gap-2">
                        <Link href={`/dashboard/affaires/${item.projectId}`} prefetch={false} className="min-w-0 rounded-tag font-medium text-foreground hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                          <OneLine>{item.projectName}</OneLine>
                        </Link>
                        {facts ? <OneLine className="flex-1 basis-0 text-muted-foreground max-sm:hidden">{facts}</OneLine> : null}
                      </div>
                      {folded ? <div data-unfold-below="48" className="truncate text-xs text-muted-foreground">{folded}</div> : null}
                    </th>
                    <td data-fold-below="48" className="max-w-48">{item.projectClient ? <OneLine>{item.projectClient}</OneLine> : <NotFilled />}</td>
                    <td>{item.currentStatus ? <EstimateStatusBadge status={item.currentStatus} size="sm" />
                      : <span className="text-muted-foreground">Aucun chiffrage</span>}</td>
                    <td data-fold-below="48" className="typo-data">{!info ? "Indisponible" : deadline ?? <NotFilled label="Non fixée" />}</td>
                    <td data-fold-below="36" className="typo-data"><time dateTime={item.currentUpdatedAt}>{formatDay(item.currentUpdatedAt)}</time></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </RegisterTableScroll> : <EmptyState variant="compact" title={recent || query.view === "all" ? "Aucune affaire pour le moment" : "Aucune affaire dans ce statut"} />}
      </div>
    </RegisterCard>
  );
}
