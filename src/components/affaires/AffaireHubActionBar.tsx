"use client";

import { useRef } from "react";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import {
  GitCompareArrowsIcon,
  ClipboardListIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  FileTextIcon,
  PanelsTopLeftIcon,
  PencilIcon,
  PlusIcon,
  RulerIcon,
  ShoppingCartIcon,
  SplitIcon,
} from "lucide-react";

import { SUPPLY_COST_ANCHOR } from "@/components/material-requests/format";
import { isEstimateAiDraftEnabled } from "@/lib/estimates/ai-draft-availability";
import type { VersionZeroDraftSummary } from "@/lib/estimates/editor-read-contracts";
import type { AffaireHubSummaryResult } from "@/lib/affaires/server";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { type AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";

const ACTION_CLASS = "max-sm:w-full max-sm:gap-1 max-sm:whitespace-nowrap max-sm:px-2 max-sm:text-xs";

export function AffaireHubActionBar({
  summary,
  versionZeroSummary,
  takeoffEnabled,
  plansSummary,
  freshStart = false,
  pendingAction,
  onDuplicate,
  onCreateVariant,
  onOpenTakeoffZone,
  quiet = false,
}: {
  summary: AffaireHubSummaryResult;
  versionZeroSummary?: VersionZeroDraftSummary | null;
  takeoffEnabled?: boolean;
  plansSummary?: AffaireHubPlansSummaryData | null;
  /** No document, DPGF or line yet: adding the dossier is the page's only primary action. */
  freshStart?: boolean;
  pendingAction: "duplicate" | "variant" | null;
  onDuplicate: () => void;
  onCreateVariant: () => void;
  /** Leads to the takeoff's zone on the affaire: its state, its options and its gestures. */
  onOpenTakeoffZone: () => void;
  /** The section shown under the bar carries its own next step in ink: the version's edit steps back to outline. */
  quiet?: boolean;
}) {
  const { currentVersion, versionsCount } = summary;
  // A closing menu gives the focus back to its trigger: after « État du métré », the takeoff's zone keeps it.
  const takeoffZoneChosen = useRef(false);
  if (!currentVersion) return null;

  const showCompare = versionsCount > 1;
  // The takeoff's zone, whatever its state: the menu never launches an analysis itself.
  const showTakeoffZone = takeoffEnabled && plansSummary && plansSummary.planFileCount > 0;
  const hasPlans = (plansSummary?.planSetCount ?? 0) > 0;
  const takeoffHref = `/dashboard/affaires/${summary.project.id}?view=takeoff`;
  const exportHref = `/dashboard/estimates/${currentVersion.id}/print`;
  // The estimate page holds the status, the send and the acceptance, which the supply budget waits for (TI-691).
  const estimatePageHref = `/dashboard/estimates/${currentVersion.id}`;
  const estimatePageTitle = "Statut, envoi et acceptation du devis";
  const showTakeoffInBar = takeoffEnabled && (!freshStart || hasPlans);
  const showVersionZero =
    currentVersion.status === "draft" &&
    isEstimateAiDraftEnabled() &&
    (versionZeroSummary?.activeDraft || versionZeroSummary?.canGenerate);

  // The journey panel below holds the page's single primary action: the bar stays secondary.
  return (
    <div className="action-bar animate-fade-in stagger-1 max-sm:!grid max-sm:grid-cols-2 max-sm:gap-2 lg:flex-nowrap lg:justify-end">
      {showTakeoffInBar ? (
        <Link
          href={takeoffHref}
          className={buttonVariants({ variant: "outline", size: "md", className: "col-span-full min-h-11 w-full sm:min-h-9 sm:w-auto" })}
        >
          Ouvrir les métrés
        </Link>
      ) : null}

      <Link
        href={`/dashboard/estimates/${currentVersion.id}/edit`}
        className={cn(
          buttonVariants({ variant: quiet ? "outline" : "primary", size: "md" }),
          "min-h-11 sm:min-h-9",
          ACTION_CLASS
        )}
      >
        <PencilIcon aria-hidden="true" />
        Éditer V{currentVersion.versionNumber}
      </Link>

      {freshStart ? null : (
        <Link
          href={estimatePageHref}
          title={estimatePageTitle}
          className={cn(buttonVariants({ variant: "outline", size: "md", className: cn("min-h-11 sm:min-h-9", ACTION_CLASS) }))}
        >
          <FileTextIcon aria-hidden="true" />
          Page du devis
        </Link>
      )}

      {showVersionZero ? (
        <Link
          href={`/dashboard/estimates/${currentVersion.id}/edit?openVersionZero=1`}
          className={cn(buttonVariants({ variant: "outline", size: "md", className: "col-span-full min-h-11 sm:min-h-9" }))}
        >
          {versionZeroSummary?.activeDraft ? "Revoir la V0 IA" : "Générer la V0"}
        </Link>
      ) : null}

      {freshStart ? null : (
        <Link
          href={exportHref}
          className={cn(buttonVariants({ variant: "outline", size: "md", className: cn("min-h-11 sm:min-h-9", ACTION_CLASS) }))}
        >
          <DownloadIcon aria-hidden="true" />
          Exporter
        </Link>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="md"
              className={cn("min-h-11 sm:min-h-9", ACTION_CLASS)}
            />
          }
        >
          <EllipsisIcon aria-hidden="true" />
          Plus
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-52" finalFocus={() => {
          if (!takeoffZoneChosen.current) return true;
          takeoffZoneChosen.current = false;
          return document.getElementById("metre");
        }}>
          {takeoffEnabled && !showTakeoffInBar ? (
            <DropdownMenuItem className="min-h-10 px-2" render={<Link href={takeoffHref} />}>
              <RulerIcon aria-hidden="true" />
              Ouvrir les métrés
            </DropdownMenuItem>
          ) : null}
          {freshStart ? (
            <>
              <DropdownMenuItem className="min-h-10 px-2" render={<Link href={estimatePageHref} title={estimatePageTitle} />}>
                <FileTextIcon aria-hidden="true" />
                Page du devis
              </DropdownMenuItem>
              <DropdownMenuItem className="min-h-10 px-2" render={<Link href={exportHref} />}>
                <DownloadIcon aria-hidden="true" />
                Exporter
              </DropdownMenuItem>
            </>
          ) : null}
          <DropdownMenuItem
            className="min-h-10 px-2"
            render={<Link href={`/dashboard/affaires/${summary.project.id}/demandes-materiel`} />}
          >
            <ClipboardListIcon aria-hidden="true" />
            Demandes de matériel
          </DropdownMenuItem>
          {/* Where the affaire's money is read: the supplies' budget against what was ordered (TI-691). */}
          <DropdownMenuItem
            className="min-h-10 px-2"
            render={<Link href={`/dashboard/affaires/${summary.project.id}/demandes-materiel#${SUPPLY_COST_ANCHOR}`} />}
          >
            <ShoppingCartIcon aria-hidden="true" />
            Coût des fournitures
          </DropdownMenuItem>
          <DropdownMenuItem
            className="min-h-10 px-2"
            disabled={pendingAction !== null}
            onSelect={onDuplicate}
          >
            <CopyIcon aria-hidden="true" />
            {pendingAction === "duplicate" ? "Duplication…" : "Nouvelle version"}
          </DropdownMenuItem>
          <DropdownMenuItem
            className="min-h-10 px-2"
            disabled={pendingAction !== null}
            onSelect={onCreateVariant}
          >
            <SplitIcon aria-hidden="true" />
            {pendingAction === "variant" ? "Création de la variante…" : "Dupliquer en variante"}
          </DropdownMenuItem>
          {showCompare ? (
            <DropdownMenuItem
              className="min-h-10 px-2"
              render={<Link href={`/dashboard/estimates/${currentVersion.id}/diff`} />}
            >
              <GitCompareArrowsIcon aria-hidden="true" />
              Comparer les versions
            </DropdownMenuItem>
          ) : null}
          {takeoffEnabled && currentVersion.status === "accepted" && (plansSummary?.planSetCount ?? 0) >= 2 ? (
            <DropdownMenuItem className="min-h-10 px-2"
              render={<Link href={`/dashboard/affaires/${summary.project.id}/plans/comparer?devis=${currentVersion.id}`} />}>
              <GitCompareArrowsIcon aria-hidden="true" />
              Comparer les jeux de plans
            </DropdownMenuItem>
          ) : null}
          {showTakeoffZone ? (
            <DropdownMenuItem className="min-h-10 px-2" onSelect={() => { takeoffZoneChosen.current = true; onOpenTakeoffZone(); }}>
              <PanelsTopLeftIcon aria-hidden="true" />
              État du métré
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Before any version. `quiet` as on the bar above: the section's own step to start is then the ink. */
export function AffaireHubFirstVersionActionBar({ projectId, quiet = false }: { projectId: string; quiet?: boolean }) {
  return (
    <div className="action-bar animate-fade-in stagger-1">
      <Link
        href={`/dashboard/estimates/new?projectId=${projectId}`}
        className={buttonVariants({ variant: quiet ? "outline" : "primary", size: "md" })}
      >
        <PlusIcon aria-hidden="true" />
        Créer un premier devis manuel
      </Link>
      <Link
        href={`/dashboard/affaires/${projectId}/demandes-materiel`}
        className={buttonVariants({ variant: "outline", size: "md" })}
      >
        <ClipboardListIcon aria-hidden="true" />
        Demandes de matériel
      </Link>
    </div>
  );
}
