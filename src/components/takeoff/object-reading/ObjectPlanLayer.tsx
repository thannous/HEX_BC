"use client";

import { EyeOff, X } from "lucide-react";
import { useRef, type CSSProperties } from "react";

import { countMarkShapeClass } from "@/components/takeoff/count-marks/CountMarkSign";
import { IconButton } from "@/components/ui/icon-button";
import type { ObjectBook, ObjectReadingStatus } from "@/lib/takeoff/object-reading/contracts";
import { cn } from "@/lib/utils";

/**
 * What « Compter les objets » lays over the page, in its own frame: the masks, the zones and what was found. The panel
 * says the same in words: nothing here is read aloud but the masks' own buttons.
 */

type PageBox = readonly [number, number, number, number];
const placed = ([x0, y0, x1, y1]: PageBox) => ({ left: `${x0 * 100}%`, top: `${y0 * 100}%`, width: `${(x1 - x0) * 100}%`, height: `${(y1 - y0) * 100}%` });

/** The sign of a zone that was not read, the same on the plan and beside its words: hatched, never its colour alone. */
export const unreadHatch: CSSProperties = {
  backgroundImage: "repeating-linear-gradient(45deg, color-mix(in srgb, var(--warning) 45%, transparent) 0 2px, transparent 2px 8px)",
};

/** A kind's letters in the sign its marks have on the postes: a dashed disc proposed, a dashed square for a question. */
export function KindSign({ sign, question = false, className, style }: { sign: string; question?: boolean; className?: string; style?: CSSProperties }) {
  return <span aria-hidden="true" style={style} className={cn("size-6 shrink-0 text-micro tracking-tight", countMarkShapeClass(question ? "to_attribute" : "proposed"), className)}>{sign}</span>;
}

/** What never leaves, shown as it is sent: white. `onRemove`: while they can be changed. */
export function ObjectMasks({ masks, onRemove }: { masks: readonly ObjectBook["masks"][number][]; onRemove?: (mask: ObjectBook["masks"][number]) => void }) {
  return masks.map((mask, index) => (
    <div key={mask.box.join(":")} data-testid="object-mask" style={placed(mask.box)}
      className="pointer-events-none absolute grid place-items-center overflow-visible border border-dashed border-border-strong bg-paper text-muted-foreground">
      <EyeOff aria-hidden="true" className="size-4" />
      {onRemove ? (
        <IconButton label={`Ne plus masquer la zone ${index + 1}`} onPointerDown={(event) => event.stopPropagation()} onClick={() => onRemove(mask)}
          className="pointer-events-auto absolute right-0 top-0 z-30 size-11 -translate-y-1/2 translate-x-1/2 rounded-full"
          icon={<span className="grid size-6 place-items-center rounded-full border border-border bg-surface text-foreground shadow-sm"><X aria-hidden="true" /></span>} />
      ) : null}
    </div>
  ));
}

/** A zone nobody read yet: the sheet shows through, paler. */
export const UNREAD_VEIL = "bg-paper/70";

/** The zones of a sheet that were not read: empty ones, grey, that never leave; those that wait, veiled; those that could not be, hatched. `shown`: the one brought into view, clear in its outline. */
export function ObjectZones({ tiles, shown = null }: {
  tiles: ReadonlyArray<Pick<ObjectReadingStatus["tiles"][number], "tile" | "frame" | "state">>;
  shown?: number | null;
}) {
  return tiles.map(({ tile, frame, state }) => (state === "read" ? null : (
    <span key={tile} aria-hidden="true" data-zone={tile === shown ? "shown" : state} style={{ ...placed(frame), ...(state === "unread" && tile !== shown ? unreadHatch : null) }}
      className={cn("pointer-events-none absolute", tile === shown ? "border-2 border-warning" : state === "unread" ? "border border-warning" : state === "blank" ? "bg-muted/70" : UNREAD_VEIL)} />
  )));
}

/** What was found, kind by kind; a mark touched opens its kind. `chosen`: the kind looked at, the others step back. */
export function ObjectPoints({ objects, signs, chosen, onChoose }: {
  objects: ObjectReadingStatus["objects"]; signs: ReadonlyMap<string, string>; chosen: string | null; onChoose: (kind: string) => void;
}) {
  // The plan moves under the finger: a mark is touched only when it was not dragged.
  const pressed = useRef<{ x: number; y: number } | null>(null);
  return objects.map(({ kind, point, doubt, tile, rank }) => (
    // The panel's rows do the same from the keyboard.
    <span key={`${tile}:${rank}`} data-testid="object-point" data-kind={kind} onPointerDown={(event) => { pressed.current = { x: event.clientX, y: event.clientY }; }}
      onClick={(event) => { if (pressed.current && Math.hypot(event.clientX - pressed.current.x, event.clientY - pressed.current.y) < 6) onChoose(kind); }}
      style={{ left: `${Math.min(1, Math.max(0, point.x)) * 100}%`, top: `${Math.min(1, Math.max(0, point.y)) * 100}%` }}
      className={cn("pointer-events-auto absolute grid size-8 -translate-x-1/2 -translate-y-1/2 cursor-pointer place-items-center pointer-coarse:size-11", chosen === kind && "z-10", chosen !== null && chosen !== kind && "opacity-20")}>
      <KindSign sign={signs.get(kind) ?? ""} question={doubt !== null} />
    </span>
  ));
}
