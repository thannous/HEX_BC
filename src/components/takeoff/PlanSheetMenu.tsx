import { Ellipsis, History, MapPin, RotateCw, Ruler, ScanSearch, Send, Split } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { PlanSheetRow } from "@/lib/takeoff/plan-sheet";

export function PlanSheetMenu({ row, onLocate, onHistory, onRead, readLabel, handHref, onHand, handDisabled, objectsHref, send }: {
  row: PlanSheetRow;
  onLocate?: () => void;
  onHistory?: () => void;
  onRead?: () => void;
  readLabel: string;
  handHref: string | null;
  /** The plan not opened by hand yet: asks for the confirmation, which outlives the menu. */
  onHand?: () => void;
  handDisabled: boolean;
  /** « Compter les objets » of this plan; null where it is not offered. */
  objectsHref: string | null;
  send?: { kind: "send" | "redistribute"; open: () => void };
}) {
  if (!onLocate && !onHistory && !onRead && !handHref && !onHand && !handDisabled && !objectsHref && !send) return null;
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
        ) : onHand ? (
          <DropdownMenuItem className={item} onSelect={onHand}>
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
        {objectsHref && <DropdownMenuItem className={item} render={<Link href={objectsHref} />}>
          <ScanSearch aria-hidden /> Compter les objets
        </DropdownMenuItem>}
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
