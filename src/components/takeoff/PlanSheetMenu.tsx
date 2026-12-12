import { Ellipsis, History, MapPin, RotateCw, Ruler, Send, Split } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { PlanSheetRow } from "@/lib/takeoff/plan-sheet";

export function PlanSheetMenu({ row, onLocate, onHistory, onRead, readLabel, handHref, handDisabled, send }: {
  row: PlanSheetRow;
  onLocate?: () => void;
  onHistory?: () => void;
  onRead?: () => void;
  readLabel: string;
  handHref: string | null;
  handDisabled: boolean;
  send?: { kind: "send" | "redistribute"; open: () => void };
}) {
  if (!onLocate && !onHistory && !onRead && !handHref && !handDisabled && !send) return null;
  const item = "min-h-9 pointer-coarse:min-h-11";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="pointer-coarse:size-11"
        aria-label={`Actions du plan ${row.name}`} />}>
        <Ellipsis aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-2rem)]">
        {onHistory && <DropdownMenuItem className={item} onSelect={onHistory}>
          <History aria-hidden /> Historique ({row.attempts.length})
        </DropdownMenuItem>}
        {onLocate && <DropdownMenuItem className={item} onSelect={onLocate}>
          <MapPin aria-hidden /> Bâtiment et niveau
        </DropdownMenuItem>}
        {handHref ? (
          <DropdownMenuItem className={item} render={<Link href={handHref} />}>
            <Ruler aria-hidden /> Mesurer ce plan à la main
          </DropdownMenuItem>
        ) : handDisabled && (
          <DropdownMenuItem disabled className={item}>
            <Ruler aria-hidden />
            <span>Mesurer ce plan à la main
              <span className="block text-xs">{row.hand?.reason ?? "Mesure à la main indisponible pour ce plan."}</span>
            </span>
          </DropdownMenuItem>
        )}
        {onRead && <DropdownMenuItem className={item} onSelect={onRead}>
          <RotateCw aria-hidden /> {readLabel}
        </DropdownMenuItem>}
        {send && <>
          <DropdownMenuSeparator />
          <DropdownMenuItem className={item} onSelect={send.open}>
            {send.kind === "send" ? <><Send aria-hidden /> Envoyer ce plan au devis</> : <><Split aria-hidden /> Redistribuer les apports</>}
          </DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
