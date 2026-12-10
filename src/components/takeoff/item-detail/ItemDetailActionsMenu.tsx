"use client";

import { Ellipsis } from "lucide-react";

import { useDeclareSharedBand } from "@/components/takeoff/shared-bands/SharedBandsBar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useWorkspaceNarrow, WorkspaceToolMenuTrigger } from "@/components/workspace";

/**
 * « Actions »: the screen's one-off actions that have no place of their own, behind one tool so they do not stand over
 * the plan: in the end rail from 64rem (before the review's send), at the end of the plan's toolbar under it. Each one
 * is offered as it was where it stood before, under the same rights; none offered, no button.
 * - « Déclarer une bande commune » (useDeclareSharedBand): draws a band on the sheet shown, then the bar over the plan
 *   names it. Not offered while a band is being drawn or named there.
 */
export function ItemDetailActionsMenu({ shown }: {
  /** An item is shown on its plan: the plan's actions are offered. */
  shown: boolean;
}) {
  const narrow = useWorkspaceNarrow();
  const declareBand = useDeclareSharedBand();
  if (!shown || !declareBand) return null;
  return (
    <DropdownMenu>
      <WorkspaceToolMenuTrigger label="Actions" icon={<Ellipsis />} />
      <DropdownMenuContent side={narrow ? "top" : "left"} align={narrow ? "end" : "start"} className="w-auto! min-w-56">
        <DropdownMenuItem className="pointer-coarse:min-h-11" data-testid="bande-commune-declarer" onSelect={declareBand}>
          Déclarer une bande commune
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
