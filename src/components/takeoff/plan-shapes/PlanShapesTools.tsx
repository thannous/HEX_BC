"use client";

import { MenuRadioItem } from "@ui-sdk/react/menu";
import { Circle, Diamond, Eraser, Square } from "lucide-react";
import { useContext, useEffectEvent, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";

import { HAND_STROKE_MENU_HINT, HandStrokeMenuContent } from "@/components/takeoff/hand-measures/HandStrokeMenu";
import { Button } from "@/components/ui/button";
import { DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { bareKeyMayDecide, WorkspaceToolbarSeparator, WorkspaceToolButton } from "@/components/workspace";
import { PLAN_SHAPE_KINDS, type PlanShapeKind } from "@/lib/takeoff/plan-shapes/contracts";
import { cn } from "@/lib/utils";

import { TakeoffToolViewContext } from "../takeoff-tool-view";
import { readAnnotationMode } from "../plan-annotation-button";
import { PLAN_SHAPE_KIND_NAMES } from "./PlanShapesLayer";
import { usePlanShapes } from "./planShapesContext";

/**
 * The shape tool of the plan's toolbar and start rail, and its card. « Forme » poses a circle, a diamond or a rectangle on
 * the plan to mark what to measure or create as a poste; its key is F (« forme »: free on the detail of a poste, beside the
 * list's V E I Q F2 digits, the marks' R T D A N P, « Plan seul »'s M, « Symboles identiques »'s S and the hand measures'
 * L U Z). A right-click or a long press on it opens the kind of shape, then the look of its line (HandStrokeMenuContent).
 */

export const PLAN_SHAPES_KEY = "f";
const ERASER_KEY = "g";
const ERASER_HINT = "Touchez le contour ou le libellé d'une forme ou d'un tracé à retirer.";

export const PLAN_SHAPE_ICONS: Record<PlanShapeKind, ReactNode> = {
  circle: <Circle aria-hidden="true" />, diamond: <Diamond aria-hidden="true" />, rectangle: <Square aria-hidden="true" />,
};

const touch = "pointer-coarse:h-11 pointer-coarse:min-w-11";

// A choice of a row: a ring in ink says it is the one chosen (not a colour alone), the highlight follows the keys.
const CHOICE = cn("relative flex cursor-default flex-col items-center justify-center gap-1 rounded-control px-2 py-1 text-xs outline-hidden",
  "select-none focus:bg-accent data-checked:ring-2 data-checked:ring-foreground pointer-coarse:min-h-11 [&_svg]:size-4");

/** The kind of shape, first in the tool's menu: a row of radios that keeps the menu open. */
function ShapeKindChoice() {
  const shapes = usePlanShapes();
  if (!shapes) return null;
  return (
    <>
      <DropdownMenuRadioGroup name="forme" value={shapes.kind}
        onValueChange={(next: string) => { const kind = PLAN_SHAPE_KINDS.find((key) => key === next); if (kind) shapes.setKind(kind); }}>
        <DropdownMenuLabel>Forme</DropdownMenuLabel>
        <div className="grid grid-cols-3 gap-1 px-1 pb-2">
          {PLAN_SHAPE_KINDS.map((kind) => (
            <MenuRadioItem key={kind} value={kind} label={PLAN_SHAPE_KIND_NAMES[kind]} className={CHOICE}>
              {PLAN_SHAPE_ICONS[kind]}
              {PLAN_SHAPE_KIND_NAMES[kind]}
            </MenuRadioItem>
          ))}
        </div>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
    </>
  );
}

/**
 * « Forme » in the plan's toolbar (worded where the frame is wide enough) or in the start rail (`rail`, an icon): pressed
 * while on, F from the work as bareKeyMayDecide allows, Escape leaves it from the page. Unavailable, it stays rendered and
 * dimmed with the reason in its accessible name and on a press (`onDisabledPress`, or the tool's card); after a failed read,
 * that press reads the shapes again. Its icon is the
 * kind of shape chosen. The keys are bound by whichever of the two is shown.
 */
const noSubscription = () => () => {};
const noPreview = () => false;

export function PlanShapesToolButton({ rail = false, onDisabledPress }: { rail?: boolean; onDisabledPress?: (reason: string) => void }) {
  const shapes = usePlanShapes();
  const anchor = useRef<HTMLSpanElement>(null);
  const store = useContext(TakeoffToolViewContext);
  const preview = () => Boolean(store?.read().planMark?.current());
  const hasPreview = useSyncExternalStore(store?.subscribe ?? noSubscription, preview, noPreview);
  function toggleEraser() {
    // The host can begin pointing between render and activation. Keep its surface mounted.
    if (!shapes || (!shapes.erasing && (readAnnotationMode() || preview() || shapes.eraserUnavailable))) return false;
    shapes.setErasing(!shapes.erasing);
    return true;
  }
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!shapes || event.repeat || event.shiftKey) return;
    const root = anchor.current?.closest("[data-workspace]") ?? null;
    if (!bareKeyMayDecide(event, root)) return;
    if (event.key.toLowerCase() === PLAN_SHAPES_KEY) {
      if (!shapes.canEdit) return;
      event.preventDefault();
      shapes.setTool(!shapes.tool);
    } else if (event.key.toLowerCase() === ERASER_KEY) {
      if (toggleEraser()) event.preventDefault();
    } else if (event.key === "Escape" && shapes.erasing) {
      event.preventDefault();
      shapes.setErasing(false);
    } else if (event.key === "Escape" && shapes.tool) {
      event.preventDefault();
      shapes.setTool(false);
    }
  });
  useLayoutEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);
  if (!shapes) return null;
  const reason = shapes.unavailable;
  const eraserReason = shapes.erasing ? null : hasPreview
    ? "Enregistrez ou effacez d'abord le repère temporaire." : shapes.eraserUnavailable;
  const on = shapes.tool && !reason;
  // Dimmed after a failed read, a press reads the shapes again (its reason says so).
  const disabledPress = () => {
    if (!reason) return;
    if (shapes.status === "error") shapes.retry();
    if (onDisabledPress) onDisabledPress(reason);
    else shapes.inform(reason);
  };
  return (
    <>
      {/* In the rail, the button right after this mark is « Forme »: its card stands beside it (ItemDetailPlanToolbar). */}
      <span ref={anchor} hidden data-plan-shapes-tool="" />
      {rail ? null : <WorkspaceToolbarSeparator />}
      <WorkspaceToolButton label={reason ? `Forme - ${reason}` : "Forme"} text={rail ? undefined : "Forme"} disabled={Boolean(reason)}
        onDisabledPress={reason ? disabledPress : undefined}
        shortcut={reason ? undefined : PLAN_SHAPES_KEY} icon={PLAN_SHAPE_ICONS[shapes.kind]} pressed={on}
        onClick={reason ? () => {} : () => shapes.setTool(!on)}
        contextMenu={<HandStrokeMenuContent gesture="shape" tool="Forme" lead={<ShapeKindChoice />} />} description={HAND_STROKE_MENU_HINT} />
      <span hidden data-plan-eraser-tool="" />
      <WorkspaceToolButton icon={<Eraser />} text={rail ? undefined : "Gomme"} pressed={shapes.erasing}
        label={eraserReason ? `Gomme du métré - ${eraserReason}` : "Gomme du métré"} description={ERASER_HINT}
        disabled={Boolean(eraserReason)} shortcut={eraserReason ? undefined : ERASER_KEY}
        onDisabledPress={eraserReason ? () => (onDisabledPress ?? shapes.inform)(eraserReason) : undefined}
        onClick={toggleEraser} />
    </>
  );
}

/**
 * The shape tool's controls beside the toolbar, for a pen or a finger without any key: the kind of shape, how to pose it,
 * « Quitter l’outil »; and what the last command did, with « Annuler » (the shape just posed, or a link), « Rattacher… »
 * and « Nommer » (the shape just posed), « Rétablir » (the shape just removed).
 */
export function PlanShapesCard({ className }: { className?: string }) {
  const shapes = usePlanShapes();
  if (!shapes) return null;
  if (!shapes.tool && !shapes.erasing && !shapes.notice) return null;
  // A new gesture must not offer to cancel the last placement over its target. Keep the notice for Escape.
  const notice = shapes.erasing && shapes.notice?.undo ? null : shapes.notice;
  const { busy } = shapes;
  return (
    <div role="group" aria-label={shapes.erasing ? "Gomme du métré" : "Formes sur le plan"} data-testid="formes-carte"
      className={cn("flex-wrap", className)}>
      {shapes.erasing ? (
        <>
          <p role="status" className="min-w-0 px-1 text-xs text-pretty" data-testid="gomme-consigne">
            {ERASER_HINT} Échap quitte la gomme.
          </p>
          <Button size="sm" variant="ghost" className={touch} onClick={() => shapes.setErasing(false)}>Quitter la gomme</Button>
        </>
      ) : null}
      {shapes.tool ? (
        <>
          <div role="group" aria-label="Forme à poser" className="flex items-center gap-1">
            {PLAN_SHAPE_KINDS.map((kind) => (
              <Button key={kind} size="sm" variant={shapes.kind === kind ? "outline" : "ghost"} className={touch}
                aria-pressed={shapes.kind === kind} onClick={() => shapes.setKind(kind)}>
                {PLAN_SHAPE_ICONS[kind]}{PLAN_SHAPE_KIND_NAMES[kind]}
              </Button>
            ))}
          </div>
          <p className="px-1 text-xs text-pretty text-foreground" data-testid="formes-consigne">
            Glissez d&apos;un coin à l&apos;autre, ou touchez le plan pour une forme de taille courante.
          </p>
          <Button size="sm" variant="ghost" className={touch} onClick={() => shapes.setTool(false)}>Quitter l&apos;outil</Button>
        </>
      ) : null}
      {notice ? (
        <p className={cn("flex flex-wrap items-center gap-2 px-1 text-xs", notice.tone === "danger" ? "text-danger" : "text-foreground")}
          role={notice.tone === "danger" ? "alert" : "status"} data-testid="formes-avis">
          <span>{notice.text}</span>
          {notice.undo || notice.relink ? (
            <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={shapes.undoNotice}>Annuler</Button>
          ) : null}
          {notice.name ? (
            <>
              <Button size="sm" variant="outline" className={touch} disabled={busy}
                onClick={() => { const id = notice.name!; shapes.dismissNotice(); shapes.askLink(id); }}>
                Rattacher…
              </Button>
              <Button size="sm" variant="outline" className={touch} disabled={busy}
                onClick={() => { const id = notice.name!; shapes.dismissNotice(); shapes.select(id, { naming: true }); }}>
                Nommer
              </Button>
            </>
          ) : null}
          {notice.restore ? <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={shapes.undoNotice}>Rétablir</Button> : null}
          <Button size="sm" variant="ghost" className={touch} onClick={shapes.dismissNotice}>Fermer</Button>
        </p>
      ) : null}
    </div>
  );
}
