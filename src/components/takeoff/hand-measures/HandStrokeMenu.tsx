"use client";

import { MenuRadioItem } from "@ui-sdk/react/menu";
import { useCallback, useMemo, useSyncExternalStore, type ReactNode } from "react";

import { uiFill, useUiLanguage } from "@/components/i18n/ui-copy";
import {
  DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import {
  HAND_STROKE_COLOR_TOKENS, HAND_STROKE_COLORS, HAND_STROKE_PATTERNS, HAND_STROKE_STYLES_DEFAULT, HAND_STROKE_WEIGHT_PX, HAND_STROKE_WEIGHTS,
  handStrokeStylesKey, planTraceDash, planTraceStrokeOf, readHandStrokeStyles, resetHandStrokeStyle, subscribeHandStrokeStyles,
  writeHandStrokeStyle, type HandStrokeColor, type HandStrokePattern, type HandStrokeStyle, type HandStrokeTool, type HandStrokeWeight,
  type PlanTraceStroke,
} from "@/lib/takeoff/plan-traces/hand-stroke-style";
import { cn } from "@/lib/utils";

/**
 * The member's looks of the poste's tracés and shapes on this device, one per tool (hand-stroke-style.ts), and how to
 * change them. Read on the server and at hydration as the default: the plan is never drawn before the page is live.
 */
export function useHandStrokeStyles() {
  const user = useOptionalUserContext();
  const key = handStrokeStylesKey({ tenantId: user?.tenantId, userId: user?.profile?.id });
  const styles = useSyncExternalStore(subscribeHandStrokeStyles, () => readHandStrokeStyles(key), () => HAND_STROKE_STYLES_DEFAULT);
  const change = useCallback((tool: HandStrokeTool, part: Partial<HandStrokeStyle>) => writeHandStrokeStyle(key, tool, part), [key]);
  const reset = useCallback((tool: HandStrokeTool) => resetHandStrokeStyle(key, tool), [key]);
  return { styles, change, reset };
}

/** Each tool's look as the plan draws it. */
export function useHandStrokes(): Readonly<Record<HandStrokeTool, PlanTraceStroke>> {
  const { styles } = useHandStrokeStyles();
  return useMemo(() => ({ trace: planTraceStrokeOf(styles.trace), follow: planTraceStrokeOf(styles.follow), fill: planTraceStrokeOf(styles.fill),
    shape: planTraceStrokeOf(styles.shape) }), [styles]);
}

/** How the menu is found, in a tool's accessible description: its name stays the tool's own. */
export const HAND_STROKE_MENU_HINT = "Clic droit ou appui long : couleur, épaisseur et type de trait";

const COLOR_NAMES: Record<HandStrokeColor, string> = { blue: "Bleu", orange: "Orange", red: "Rouge", green: "Vert", navy: "Marine" };
const WEIGHT_NAMES: Record<HandStrokeWeight, string> = { fine: "Fine", medium: "Moyenne", thick: "Épaisse" };
const PATTERN_NAMES: Record<HandStrokePattern, string> = { solid: "Continu", dashed: "Tirets", dotted: "Pointillés" };

// A choice of a row: a ring in ink says it is the one chosen (not a colour alone), the highlight follows the keys.
const CHOICE = cn("relative flex cursor-default items-center justify-center rounded-control outline-hidden select-none",
  "focus:bg-accent data-checked:ring-2 data-checked:ring-foreground");

/** A sample of the line a choice gives, in the gesture's colour: its width and its pattern as the plan draws them. */
function LineSample({ stroke, width, pattern }: { stroke: PlanTraceStroke; width: number; pattern: HandStrokePattern }) {
  return (
    <svg width={36} height={14} aria-hidden="true" className="shrink-0 overflow-visible">
      <line x1={width} y1={7} x2={36 - width} y2={7} stroke={stroke.colour} strokeWidth={width} strokeLinecap="round"
        strokeDasharray={planTraceDash(pattern, width)} />
    </svg>
  );
}

/**
 * The menu a right-click, a long press (a tablet has no right button) or Shift+F10 opens on a gesture's tool, as a
 * drawing application offers its pen's options: the colour, the weight and the pattern of the line that gesture lays,
 * each a row of radios that keeps the menu open, so every change is seen at once on the poste's tracés behind it; then
 * « Rétablir le trait par défaut ». Touch-sized on a coarse pointer. `tool`: the tool's name, which names the menu;
 * `lead`: what the tool chooses before its line (« Forme »'s kind of shape), first in the menu.
 */
export function HandStrokeMenuContent({ gesture, tool, lead }: { gesture: HandStrokeTool; tool: string; lead?: ReactNode }) {
  const { text: uiText } = useUiLanguage();
  const { styles, change, reset } = useHandStrokeStyles();
  const look = styles[gesture];
  const stroke = planTraceStrokeOf(look);
  return (
    <DropdownMenuContent className="w-auto! min-w-56 max-w-[calc(100vw-2rem)] p-2" data-testid="mesures-main-trait-menu" data-gesture={gesture}
      aria-label={uiFill(uiText("Trait de « {outil} »"), { outil: tool })}>
      {lead}
      <DropdownMenuRadioGroup name="couleur" value={look.color}
        onValueChange={(next: string) => { const color = HAND_STROKE_COLORS.find((key) => key === next); if (color) change(gesture, { color }); }}>
        <DropdownMenuLabel>{uiText("Couleur")}</DropdownMenuLabel>
        <div className="flex gap-1 px-1 pb-2">
          {HAND_STROKE_COLORS.map((color) => (
            <MenuRadioItem key={color} value={color} label={uiText(COLOR_NAMES[color])} aria-label={uiText(COLOR_NAMES[color])}
              className={cn(CHOICE, "size-8 rounded-full pointer-coarse:size-11")}>
              <span aria-hidden="true" className="size-5 rounded-full" style={{ background: HAND_STROKE_COLOR_TOKENS[color] }} />
            </MenuRadioItem>
          ))}
        </div>
      </DropdownMenuRadioGroup>
      <DropdownMenuRadioGroup name="epaisseur" value={look.weight}
        onValueChange={(next: string) => { const weight = HAND_STROKE_WEIGHTS.find((key) => key === next); if (weight) change(gesture, { weight }); }}>
        <DropdownMenuLabel>{uiText("Épaisseur")}</DropdownMenuLabel>
        <div className="grid grid-cols-3 gap-1 px-1 pb-2">
          {HAND_STROKE_WEIGHTS.map((weight) => (
            <MenuRadioItem key={weight} value={weight} label={uiText(WEIGHT_NAMES[weight])}
              className={cn(CHOICE, "flex-col gap-1 px-2 py-1 text-xs pointer-coarse:min-h-11")}>
              <LineSample stroke={stroke} width={HAND_STROKE_WEIGHT_PX[weight]} pattern={look.pattern} />
              {uiText(WEIGHT_NAMES[weight])}
            </MenuRadioItem>
          ))}
        </div>
      </DropdownMenuRadioGroup>
      <DropdownMenuRadioGroup name="type-de-trait" value={look.pattern}
        onValueChange={(next: string) => { const pattern = HAND_STROKE_PATTERNS.find((key) => key === next); if (pattern) change(gesture, { pattern }); }}>
        <DropdownMenuLabel>{uiText("Type de trait")}</DropdownMenuLabel>
        <div className="grid grid-cols-3 gap-1 px-1 pb-1">
          {HAND_STROKE_PATTERNS.map((pattern) => (
            <MenuRadioItem key={pattern} value={pattern} label={uiText(PATTERN_NAMES[pattern])}
              className={cn(CHOICE, "flex-col gap-1 px-2 py-1 text-xs pointer-coarse:min-h-11")}>
              <LineSample stroke={stroke} width={stroke.width} pattern={pattern} />
              {uiText(PATTERN_NAMES[pattern])}
            </MenuRadioItem>
          ))}
        </div>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem className="pointer-coarse:min-h-11" onSelect={() => reset(gesture)}>{uiText("Rétablir le trait par défaut")}</DropdownMenuItem>
    </DropdownMenuContent>
  );
}
