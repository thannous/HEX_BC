"use client";

import { useRef, type ReactNode } from "react";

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
  SparklesIcon,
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
import { PageActionsMenu } from "@/components/data-table/PageActionsMenu";
import { type AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";

/** The current version's actions, in the head of « Chiffrage »: the outlined ones, « Plus », then the section's one ink. */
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
  menuItems,
}: {
  summary: AffaireHubSummaryResult;
  versionZeroSummary?: VersionZeroDraftSummary | null;
  takeoffEnabled?: boolean;
  plansSummary?: AffaireHubPlansSummaryData | null;
  /** No document, DPGF or line yet: « Page du devis » stands under « Plus ». */
  freshStart?: boolean;
  pendingAction: "duplicate" | "variant" | null;
  onDuplicate: () => void;
  onCreateVariant: () => void;
  /** Leads to the takeoff's zone on the affaire: its state, its options and its gestures. */
  onOpenTakeoffZone: () => void;
  /** What the affaire adds at the menu's end: the advice on its next action and the choice of those proposed. */
  menuItems?: ReactNode;
}) {
  const { currentVersion, versionsCount } = summary;
  // A closing menu gives the focus back to its trigger: after « État du métré », the takeoff's zone keeps it.
  const takeoffZoneChosen = useRef(false);
  if (!currentVersion) return null;

  const showCompare = versionsCount > 1;
  // The takeoff's zone, whatever its state: the menu never launches an analysis itself.
  const showTakeoffZone = takeoffEnabled && plansSummary && plansSummary.planFileCount > 0;
  const takeoffHref = `/dashboard/affaires/${summary.project.id}?view=takeoff`;
  const exportHref = `/dashboard/estimates/${currentVersion.id}/print`;
  // The estimate page holds the status, the send and the acceptance, which the supply budget waits for (TI-691).
  const estimatePageHref = `/dashboard/estimates/${currentVersion.id}`;
  const estimatePageTitle = "Statut, envoi et acceptation du devis";
  const showVersionZero =
    currentVersion.status === "draft" &&
    isEstimateAiDraftEnabled() &&
    (versionZeroSummary?.activeDraft || versionZeroSummary?.canGenerate);

  return (
    <>
      {freshStart ? null : (
        <Link
          href={estimatePageHref}
          title={estimatePageTitle}
          className={buttonVariants({ variant: "outline" })}
        >
          <FileTextIcon aria-hidden="true" />
          Page du devis
        </Link>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" />}>
          <EllipsisIcon aria-hidden="true" />
          Plus
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-52" finalFocus={() => {
          if (!takeoffZoneChosen.current) return true;
          takeoffZoneChosen.current = false;
          return document.getElementById("metre");
        }}>
          {takeoffEnabled ? (
            <DropdownMenuItem render={<Link href={takeoffHref} />}>
              <RulerIcon aria-hidden="true" />
              Ouvrir les métrés
            </DropdownMenuItem>
          ) : null}
          {showVersionZero ? (
            <DropdownMenuItem render={<Link href={`/dashboard/estimates/${currentVersion.id}/edit?openVersionZero=1`} />}>
              <SparklesIcon aria-hidden="true" />
              {versionZeroSummary?.activeDraft ? "Revoir la version zéro" : "Générer la version zéro"}
            </DropdownMenuItem>
          ) : null}
          {freshStart ? (
            <DropdownMenuItem render={<Link href={estimatePageHref} title={estimatePageTitle} />}>
              <FileTextIcon aria-hidden="true" />
              Page du devis
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem render={<Link href={exportHref} />}>
            <DownloadIcon aria-hidden="true" />
            Exporter
          </DropdownMenuItem>
          <DropdownMenuItem
            render={<Link href={`/dashboard/affaires/${summary.project.id}/demandes-materiel`} />}
          >
            <ClipboardListIcon aria-hidden="true" />
            Demandes de matériel
          </DropdownMenuItem>
          {/* Where the affaire's money is read: the supplies' budget against what was ordered (TI-691). */}
          <DropdownMenuItem
            render={<Link href={`/dashboard/affaires/${summary.project.id}/demandes-materiel#${SUPPLY_COST_ANCHOR}`} />}
          >
            <ShoppingCartIcon aria-hidden="true" />
            Coût des fournitures
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={pendingAction !== null}
            onSelect={onDuplicate}
          >
            <CopyIcon aria-hidden="true" />
            {pendingAction === "duplicate" ? "Duplication…" : "Nouvelle version"}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={pendingAction !== null}
            onSelect={onCreateVariant}
          >
            <SplitIcon aria-hidden="true" />
            {pendingAction === "variant" ? "Création de la variante…" : "Dupliquer en variante"}
          </DropdownMenuItem>
          {showCompare ? (
            <DropdownMenuItem
                render={<Link href={`/dashboard/estimates/${currentVersion.id}/diff`} />}
            >
              <GitCompareArrowsIcon aria-hidden="true" />
              Comparer les versions
            </DropdownMenuItem>
          ) : null}
          {takeoffEnabled && currentVersion.status === "accepted" && (plansSummary?.planSetCount ?? 0) >= 2 ? (
            <DropdownMenuItem
              render={<Link href={`/dashboard/affaires/${summary.project.id}/plans/comparer?devis=${currentVersion.id}`} />}>
              <GitCompareArrowsIcon aria-hidden="true" />
              Comparer les jeux de plans
            </DropdownMenuItem>
          ) : null}
          {showTakeoffZone ? (
            <DropdownMenuItem onSelect={() => { takeoffZoneChosen.current = true; onOpenTakeoffZone(); }}>
              <PanelsTopLeftIcon aria-hidden="true" />
              État du métré
            </DropdownMenuItem>
          ) : null}
          {menuItems}
        </DropdownMenuContent>
      </DropdownMenu>
      <Link
        href={`/dashboard/estimates/${currentVersion.id}/edit`}
        className={buttonVariants({ variant: "primary" })}
      >
        <PencilIcon aria-hidden="true" />
        Éditer V{currentVersion.versionNumber}
      </Link>
    </>
  );
}

/** Before any version. */
export function AffaireHubFirstVersionActionBar({ projectId, menuItems }: { projectId: string; menuItems?: ReactNode }) {
  return (
    <>
      <Link
        href={`/dashboard/affaires/${projectId}/demandes-materiel`}
        className={buttonVariants({ variant: "outline" })}
      >
        <ClipboardListIcon aria-hidden="true" />
        Demandes de matériel
      </Link>
      {menuItems ? <PageActionsMenu label="Autres actions du chiffrage">{menuItems}</PageActionsMenu> : null}
      <Link
        href={`/dashboard/estimates/new?projectId=${projectId}`}
        className={buttonVariants({ variant: "primary" })}
      >
        <PlusIcon aria-hidden="true" />
        Créer un premier devis manuel
      </Link>
    </>
  );
}
