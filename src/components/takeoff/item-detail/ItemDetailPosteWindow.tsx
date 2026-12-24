"use client";

import { Ellipsis } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { WorkspacePanel, type WorkspacePanelControl } from "@/components/workspace";

/**
 * The « Poste sélectionné » window (layout of 2026-12-10): its heading carries « Détails du poste » (ⓘ, the bubble the
 * evidence pane lays into `infoSlot`) and « Actions du poste » (⋯), the one-off actions of the poste that the parts inside
 * the window offer (usePosteMenuEntry): « Mesurer ce poste », « Aller à la page de la preuve », « Supprimer ce poste ».
 * Each one stands in the menu while the part that offers it is in the window, under that part's own rule; none offered,
 * no ⋯. Outside the window, each part keeps its own button. From 64rem it is docked under « Liste des postes », one block
 * (ItemDetailEndColumn): its heading is then a slim row of ⓘ, ⋯ and its cross, its title read, and the block's grip
 * gives it its height (`resizable` false).
 */

/** The menu's actions, in the order the menu lists them. */
const ORDER = ["measure", "proof", "remove"] as const;
export type PosteMenuEntryId = (typeof ORDER)[number];

type PosteMenuEntry = { id: PosteMenuEntryId; label: string; destructive?: boolean; run: () => void };
type PosteWindowValue = {
  /** Where the evidence pane lays « Détails du poste » in the window's heading; null until the heading is drawn. */
  infoSlot: HTMLElement | null;
  register: (entry: PosteMenuEntry) => () => void;
};

const PosteWindowContext = createContext<PosteWindowValue | null>(null);

/** The window the part stands in, null outside it. */
export const usePosteWindow = () => useContext(PosteWindowContext);

/**
 * Offers an action in the window's ⋯ menu while `entry` is given and the part is mounted; returns whether the part stands
 * in the window (and so leaves its own button out). The latest `run` is the one the menu calls.
 */
export function usePosteMenuEntry(entry: { id: PosteMenuEntryId; label: string; destructive?: boolean; run: () => void } | null): boolean {
  const host = useContext(PosteWindowContext);
  const run = useRef(entry?.run);
  useLayoutEffect(() => { run.current = entry?.run; });
  const register = host?.register;
  const id = entry?.id;
  const label = entry?.label;
  const destructive = entry?.destructive;
  useEffect(() => {
    if (!register || !id || !label) return;
    return register({ id, label, destructive, run: () => run.current?.() });
  }, [register, id, label, destructive]);
  return host !== null;
}

function PosteActionsMenu({ entries }: { entries: readonly PosteMenuEntry[] }) {
  return (
    <DropdownMenu>
      {/* Its tooltip names it (`type="label"`): the name is not said twice. */}
      <Tooltip type="label">
        <TooltipTrigger render={<DropdownMenuTrigger render={<Button type="button" size="icon-xs" variant="ghost"
          className="pointer-coarse:size-11" data-testid="poste-actions" />} />}>
          <Ellipsis aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent>Actions du poste</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-auto! min-w-56">
        {entries.map((entry) => (
          <DropdownMenuItem key={entry.id} variant={entry.destructive ? "destructive" : "default"} className="pointer-coarse:min-h-11"
            onSelect={entry.run}>
            {entry.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ItemDetailPosteWindow({ id, icon, control, className, bodyClassName, children }: {
  id: string; control: WorkspacePanelControl; className?: string; bodyClassName?: string; children: ReactNode;
  /** As a window, the icon of its rail button (ITEM_DETAIL_WINDOW_ICONS). */
  icon?: ReactNode;
}) {
  const [infoSlot, setInfoSlot] = useState<HTMLElement | null>(null);
  const [entries, setEntries] = useState<readonly PosteMenuEntry[]>([]);
  const register = useCallback((entry: PosteMenuEntry) => {
    setEntries((current) => [...current.filter(({ id: other }) => other !== entry.id), entry]);
    return () => setEntries((current) => current.filter((other) => other !== entry));
  }, []);
  const value = useMemo(() => ({ infoSlot, register }), [infoSlot, register]);
  const shown = ORDER.flatMap((name) => entries.filter((entry) => entry.id === name));
  return (
    <PosteWindowContext.Provider value={value}>
      <WorkspacePanel id={id} icon={icon} title="Poste sélectionné" shownTitle="Poste" control={control} className={className} bodyClassName={bodyClassName}
        resizable={false}
        actions={<>
          <span ref={setInfoSlot} className="contents" />
          {shown.length ? <PosteActionsMenu entries={shown} /> : null}
        </>}>
        {children}
      </WorkspacePanel>
    </PosteWindowContext.Provider>
  );
}
