"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { EllipsisIcon, EyeIcon, HouseIcon, SquarePenIcon, TrashIcon, UserRoundCheckIcon } from "lucide-react";
import { useState } from "react";
import { allows } from "@/lib/auth/role-policy";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { AffaireAssignmentDialog } from "./AffaireAssignment";

import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDay } from "@/lib/format/fr";
import { cn } from "@/lib/utils";

import type { AffaireListItem } from "./types";

export function formatAffaireListDate(iso: string): string {
  return formatDay(iso);
}

export function getAffaireListItemState(item: AffaireListItem) {
  const hasCurrentVersion =
    item.hasCurrentVersion &&
    item.currentVersionId !== null &&
    item.currentVersionNumber !== null &&
    item.currentStatus !== null;

  return {
    hasCurrentVersion,
    /** Only affaires without any sent version can be selected for bulk actions or deleted. */
    isDraftOnly: !hasCurrentVersion || item.currentStatus === "draft",
  };
}

type AffaireRowActionsProps = {
  item: AffaireListItem;
  onRequestDelete: () => void;
  /** Larger targets for the card list on phones. */
  touch?: boolean;
};

/**
 * The main estimate action stays visible; the rest (hub, assignment, delete) sits in a keyboard-accessible menu. The
 * favourite stands beside the affaire's name.
 */
export function AffaireRowActions({
  item,
  onRequestDelete,
  touch = false,
}: Readonly<AffaireRowActionsProps>) {
  const { hasCurrentVersion, isDraftOnly } = getAffaireListItemState(item);
  const profile = useOptionalUserContext()?.profile;
  const [assigning, setAssigning] = useState(false);
  const sizeClass = touch ? "size-11" : undefined;
  const primaryAction = hasCurrentVersion
    ? item.currentStatus === "draft"
      ? {
          href: `/dashboard/estimates/${item.currentVersionId}/edit`,
          tooltip: "Éditer le chiffrage",
          label: `Éditer le chiffrage de l’affaire ${item.projectName}`,
          icon: <SquarePenIcon aria-hidden="true" />,
        }
      : {
          href: `/dashboard/estimates/${item.currentVersionId}`,
          tooltip: "Voir le chiffrage",
          label: `Voir le chiffrage de l’affaire ${item.projectName}`,
          icon: <EyeIcon aria-hidden="true" />,
        }
    : null;

  return (
    <div className="inline-flex items-center gap-1">
      {primaryAction ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Link
                href={primaryAction.href}
                prefetch={false}
                aria-label={primaryAction.label}
                className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), sizeClass)}
                onClick={(event) => event.stopPropagation()}
              />
            }
          >
            {primaryAction.icon}
          </TooltipTrigger>
          <TooltipContent>{primaryAction.tooltip}</TooltipContent>
        </Tooltip>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-sm" className={sizeClass} />}
          aria-label={`Plus d’actions pour l’affaire ${item.projectName}`}
          onClick={(event) => event.stopPropagation()}
        >
          <EllipsisIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-52">
          <DropdownMenuItem
           
            render={<Link href={`/dashboard/affaires/${item.projectId}`} prefetch={false} />}
          >
            <HouseIcon aria-hidden="true" />
            Ouvrir l’affaire
          </DropdownMenuItem>
          {allows(profile, "assign") ? (
            <DropdownMenuItem onSelect={() => setAssigning(true)}>
              <UserRoundCheckIcon aria-hidden="true" />
              Affecter le chiffrage
            </DropdownMenuItem>
          ) : null}
          {isDraftOnly && (!profile || allows(profile, "remove")) ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
               
                onSelect={onRequestDelete}
              >
                <TrashIcon aria-hidden="true" />
                Supprimer l’affaire
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {assigning && <AffaireAssignmentDialog projectId={item.projectId} onClose={() => setAssigning(false)} />}
    </div>
  );
}
