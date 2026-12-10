"use client";

import { Ellipsis, SquareDashed, SquareMinus } from "lucide-react";
import Link from "next/link";

import { useDeclareSharedBand } from "@/components/takeoff/shared-bands/SharedBandsBar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useWorkspaceNarrow, WorkspaceToolMenuTrigger } from "@/components/workspace";

/**
 * « Actions »: the screen's one-off actions that have no place of their own, behind one tool so they do not stand over
 * the plan: in the end rail from 64rem (before the review's send), at the end of the plan's toolbar under it. Each one
 * is offered as it was where it stood before, under the same rights; none offered, no button.
 * - « Déclarer une bande commune » (useDeclareSharedBand): draws a band on the sheet shown, then the bar over the plan
 *   names it. Not offered while a band is being drawn or named there.
 * - « Mesurer une pièce dans l’atelier » (useRoomToolHref): a link to the workshop on the reading and the page shown,
 *   its room tool armed; offered from 64rem where the workshop can open on this proof.
 * - « Déductions de surface »: a link to the targeted review of the poste's surface, when the plan has one.
 */
export function ItemDetailActionsMenu({ shown, roomHref = null, surfaceHref = null, onPipe }: {
  /** An item is shown on its plan: the plan's actions are offered. */
  shown: boolean;
  onPipe?: () => void;
  /** Where « Mesurer une pièce dans l’atelier » leads; null where it is not offered. */
  roomHref?: string | null;
  /** Where « Déductions de surface » leads; null where the plan has none. */
  surfaceHref?: string | null;
}) {
  const narrow = useWorkspaceNarrow();
  const declareBand = useDeclareSharedBand();
  if (!shown || (!declareBand && !roomHref && !surfaceHref && !onPipe)) return null;
  const item = "pointer-coarse:min-h-11";
  return (
    <DropdownMenu>
      <WorkspaceToolMenuTrigger label="Actions" icon={<Ellipsis />} />
      <DropdownMenuContent side={narrow ? "top" : "left"} align={narrow ? "end" : "start"} className="w-auto! min-w-56">
        {onPipe && <DropdownMenuItem className={item} onSelect={onPipe}>Proposer un tracé de conduite</DropdownMenuItem>}
        {declareBand ? (
          <DropdownMenuItem className={item} data-testid="bande-commune-declarer" onSelect={declareBand}>
            Déclarer une bande commune
          </DropdownMenuItem>
        ) : null}
        {roomHref ? (
          <DropdownMenuItem className={item} render={<Link href={roomHref} />}>
            <SquareDashed aria-hidden="true" />Mesurer une pièce dans l’atelier
          </DropdownMenuItem>
        ) : null}
        {surfaceHref ? (
          <DropdownMenuItem className={item} render={<Link href={surfaceHref} />}>
            <SquareMinus aria-hidden="true" />Déductions de surface
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
