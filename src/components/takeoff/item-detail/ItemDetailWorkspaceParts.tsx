"use client";

import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ToolbarButton, ToolbarGroup } from "@ui-sdk/react/toolbar";
import {
  ChevronDown, ChevronUp, Hand, Highlighter, ListFilter, Maximize2, Minus, MousePointer2, Plus, Shapes,
} from "lucide-react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { CountMarksToolbarTools, CountMarksWindowButton } from "@/components/takeoff/count-marks/CountMarksTools";
import { CountSymbolSearchTools, useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { useCountZoneReview } from "@/components/takeoff/count-marks/CountZoneReviewScope";
import { useHandMeasuresScope } from "@/components/takeoff/hand-measures/handMeasuresContext";
import {
  HandMeasuresStrokeCard, HandMeasuresToolbarTools, HandMeasuresWindowButton, type HandMeasuresUnavailable,
} from "@/components/takeoff/hand-measures/HandMeasuresTools";
import { useSharedBands } from "@/components/takeoff/shared-bands/sharedBandsContext";
import { PlanAnnotationButton } from "@/components/takeoff/plan-annotation-button";
import { useAnnotations } from "@/components/takeoff/plan-annotations/AnnotationScope";
import { AnnotationLayer } from "@/components/takeoff/plan-annotations/AnnotationLayer";
import { AnnotationButton, AnnotationPalette } from "@/components/takeoff/plan-annotations/AnnotationTools";
import { usePlanShapes } from "@/components/takeoff/plan-shapes/planShapesContext";
import { PlanShapesCard, PlanShapesToolButton } from "@/components/takeoff/plan-shapes/PlanShapesTools";
import { ItemDetailPlanPages, SYMBOL_TOOL_KEY, type ItemDetailPageFrame, type ItemDetailPlan } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { AlreadyTakenToggle } from "@/components/takeoff/item-detail/AlreadyTakenLayer";
import { PosteHighlightToggle } from "@/components/takeoff/item-detail/PosteHighlightLayer";
import { Breadcrumbs, type BreadcrumbItem } from "@/components/layout/breadcrumbs";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuChoiceItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import {
  bareKeyMayDecide, useWorkspaceNarrow, useWorkspacePlanOnly, WORKSPACE_PANE_ATTRIBUTE, WorkspaceRail, WorkspaceRailGroup, WorkspaceRailWindow, WorkspaceTabs, WorkspaceToolAction,
  WorkspaceToolbar, WorkspaceToolButton, WorkspaceToolFlyout, type WorkspaceToolFlyoutAnchor,
} from "@/components/workspace";
import type { ItemDetailLine, ItemDetailPlanChoice } from "@/lib/takeoff/item-detail";
import { isItemDetailFieldTarget, itemDetailKeyAction, type ItemDetailKeyAction } from "@/lib/takeoff/item-detail-keys";
import { itemDetailOutcomeLabel, planZoomWords } from "@/lib/takeoff/item-detail-labels";
import { ITEM_UNIT_STATE_LABELS, formatItemQuantity } from "@/lib/takeoff/item-table-labels";
import { POSTE_HIGHLIGHT_WORDS } from "@/lib/takeoff/poste-highlight";
import { planShapeContains } from "@/lib/takeoff/plan-shapes/geometry";
import { signedTwiceArea } from "@/lib/takeoff/plan-traces/geometry";
import { pointInOutline } from "@/lib/takeoff/shared-bands/geometry";
import { cn } from "@/lib/utils";

import styles from "./item-detail.module.css";

/** A plan of the item and how it opens: its current reading, or the dossier's copy when nothing read it yet. */
type PlanTab = { value: string; label: string; jobId: string | null };

/**
 * What a plan's tab says of the item's reading there: that plan's own quantity once its answer is measured (the figures
 * beside the plan are the item's total over all its plans: the tabs show how it splits), else the answer's outcome, else
 * where its reading is.
 */
function readingWord(reading: ItemDetailLine["readings"][number]) {
  const { answer } = reading;
  // Read again: the item's total leaves this plan out until the new reading ends, so its tab says where that reading is.
  if (reading.unit === "queued" || reading.unit === "running") return ITEM_UNIT_STATE_LABELS[reading.unit];
  if (answer?.outcome === "measured" && answer.quantity) return formatItemQuantity(answer.quantity.quantity, answer.quantity.unit);
  return answer ? itemDetailOutcomeLabel(answer) : ITEM_UNIT_STATE_LABELS[reading.unit];
}

/**
 * The plans of an item as its tabs name them: each plan a reading answered (its own quantity, or its outcome), then the
 * plans of the dossier still to measure. `shown`, the plan shown, names a plan to measure the dossier does not name.
 */
function planTabsOf(line: ItemDetailLine, planNames: Record<string, string>, shown: string | null, shownName: string | null): PlanTab[] {
  return [
    ...line.readings.map((entry) => ({
      value: entry.planKey, jobId: entry.answer?.jobId ?? null,
      label: [entry.planName, entry.location, entry.sent ? "envoyé" : null, readingWord(entry)].filter(Boolean).join(" - "),
    })),
    ...line.remeasurePlans.filter((key) => !line.readings.some((entry) => entry.planKey === key)).map((key) => ({
      value: key, jobId: null, label: `${planNames[key] ?? (key === shown && shownName ? shownName : "Plan du dossier")} - À mesurer`,
    })),
  ];
}

/** A review of one analysis on one plan: that plan, its name, and the way to the item's other plans. */
export type ItemDetailPlanTabsReview = {
  planKey: string;
  planName: string | null;
  /** The item over the whole affaire, read apart (a review's list holds its one plan): every plan it is on. */
  poste?: { line: ItemDetailLine; planNames: Record<string, string> } | null;
  check?: { source: number; read: () => void; busy: boolean; failed: boolean; possible: boolean };
  /** Opens another plan of the item: its reading's review, or the item's detail on a plan still to measure. */
  onOpenPlan?: (planKey: string, jobId: string | null) => void;
};

/**
 * The item's plans as the workspace's tabs, the plan shown selected: each plan a reading answered (its own quantity, or
 * its outcome), then the plans of the dossier still to measure. From an earlier reading none is selected, so its plan's
 * tab opens its current reading. A review shows its one plan, and beside it « Changer de plan » when the item is on
 * another plan: the item's plans as its detail's tabs name them, the review's own marked.
 */
export function ItemDetailPlanTabs({ line, choice, planNames, shownName, review, plan, onPlan }: {
  line: ItemDetailLine | null;
  choice: ItemDetailPlanChoice;
  planNames: Record<string, string>;
  /** The name of the plan shown, as its resolution gives it. */
  shownName: string | null;
  review?: ItemDetailPlanTabsReview | null;
  plan: ItemDetailPlan;
  onPlan: (planKey: string, jobId: string | null) => void;
}) {
  const earlier = choice.kind === "reading" && !choice.current;
  // A plan opened by its dossier piece is that plan: its tab is selected, so choosing it does not open it again.
  const shown = choice.kind === "reading" || choice.kind === "dossier" ? choice.planKey
    : choice.kind === "source" ? choice.documentId : null;
  const tabs: PlanTab[] = review ? [{ value: review.planKey, label: shownName ?? review.planName ?? "Plan de l'analyse", jobId: null }]
    : line ? planTabsOf(line, planNames, shown, shownName) : [];
  const others = review?.poste && review.onOpenPlan ? planTabsOf(review.poste.line, review.poste.planNames, review.planKey, shownName) : [];
  const change = review?.onOpenPlan
    ? <ChangePlanMenu plans={others} current={review.planKey} onOpen={review.onOpenPlan} check={review.check} /> : null;
  return (
    <>
      {tabs.length ? (
        <WorkspaceTabs label="Plans du poste" tabs={tabs.map(({ value, label }) => ({ value, label }))}
          value={review ? review.planKey : earlier ? null : shown}
          onValueChange={(value) => {
            const tab = tabs.find((entry) => entry.value === value);
            if (tab && !review) onPlan(tab.value, tab.jobId);
          }} after={change} />
      ) : null}
      {plan.view && plan.onPage && (plan.pageChoices.length > 1 || (plan.pageCount ?? 1) > 1)
        ? <ItemDetailPlanPages plan={plan} className={cn(styles.floating, styles.pages)} /> : null}
    </>
  );
}

/** « Changer de plan »: the item's plans, the one shown marked; choosing another opens it, choosing it does nothing. */
function ChangePlanMenu({ plans, current, onOpen, check }: {
  plans: readonly PlanTab[]; current: string; onOpen: (planKey: string, jobId: string | null) => void;
  check?: ItemDetailPlanTabsReview["check"];
}) {
  const [open, setOpen] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const read = useEffectEvent(() => check?.read());
  // Serialize checks. A second refresh may arrive before the first request finishes.
  const ready = Boolean(check && !check.busy && !check.failed);
  useEffect(() => { if (open && ready) read(); }, [open, ready, check?.source]);
  const other = plans.some(({ value }) => value !== current);
  const label = other ? "Changer de plan" : "Vérifier les autres plans du poste";
  // The menu could open before it had any choices for the keyboard to focus.
  const checking = Boolean(check);
  const waiting = useRef(false);
  useLayoutEffect(() => {
    if (waiting.current && open && !checking && other) content.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    waiting.current = open && checking;
  }, [open, checking, other]);
  if (!open && !other && !check?.possible) return null;
  return (
    <DropdownMenu onOpenChange={(next, details) => {
      if (next && check?.failed && !check.busy) check.read();
      // When the last other plan is gone the trigger leaves with the menu.
      if (!next && details.reason === "escape-key" && !other && !check) {
        trigger.current?.closest(`[${WORKSPACE_PANE_ATTRIBUTE}]`)?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
      }
      setOpen(next);
    }}>
      <DropdownMenuTrigger ref={trigger} aria-label={label} title={label}><ChevronDown aria-hidden="true" /></DropdownMenuTrigger>
      <DropdownMenuContent ref={content} className="w-auto! min-w-56 max-w-[calc(100vw-2rem)]">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Plans du poste</DropdownMenuLabel>
          {check || !other ? <div role="status" className="px-2 py-1 text-sm">{!check ? "Aucun autre plan pour ce poste."
            : check.failed && !check.busy ? "Lecture impossible. Rouvrez le menu pour réessayer." : "Vérification des plans…"}</div> : plans.map((entry) => (
            <DropdownMenuChoiceItem key={entry.value} checked={entry.value === current}
              onSelect={() => { if (entry.value !== current) onOpen(entry.value, entry.jobId); }}>
              <span className="truncate" title={entry.label}>{entry.label}</span>
            </DropdownMenuChoiceItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Where the page stands, under 64rem, at the start of the top row before the plan's tabs: a floating pill like them,
 * which leaves with the row's start in « Plan seul ». Under 40rem it is the way back to the closest parent. From 64rem
 * the shell's status bar says the trail (page-status.tsx), and the plan keeps the row for its tabs.
 */
export function ItemDetailTrail({ items }: { items: BreadcrumbItem[] }) {
  return (
    <div className={styles.trailRoom}>
      <Breadcrumbs items={items} className={cn(styles.floating, styles.trail)} />
    </div>
  );
}

/**
 * The same trail in « Plan seul », at every width, in the top row's end (which stays there): the shell's status bar and
 * the row's start leave with everything else, and the trail's parent step is the screen's only way back. Under 64rem
 * the reading under review, which the top row's start shows, is read here instead. Nothing outside « Plan seul ».
 */
export function ItemDetailPlanOnlyTrail({ items, reading, progress }: {
  items: BreadcrumbItem[] | null; reading: string | null; progress: string | null;
}) {
  const planOnly = useWorkspacePlanOnly(), narrow = useWorkspaceNarrow();
  if (!planOnly) return !narrow && progress ? (
    <p className={cn(styles.floating, styles.progress, "flex min-h-9 items-center px-2 text-xs font-medium tabular-nums")}>{progress}</p>
  ) : null;
  return <>
    {items ? <Breadcrumbs items={items} className={cn(styles.floating, styles.trail)} /> : null}
    {narrow && reading ? <p className="sr-only">{reading}</p> : null}
  </>;
}

/** The perimeters the screen reads a poste in: the list over the whole affaire, the list of the plan shown, one analysis's reading of it. */
export type ItemDetailPerimeterKey = "affaire" | "plan" | "analyse";

const PERIMETER_LABELS: Record<ItemDetailPerimeterKey, string> = { affaire: "Toute l'affaire", plan: "Ce plan", analyse: "Cette analyse" };
const PERIMETERS = Object.keys(PERIMETER_LABELS) as ItemDetailPerimeterKey[];

/** « Périmètre » as the screen gives it: where it stands, what cannot be opened for what is shown and why, and the way to another. */
export type ItemDetailPerimeterChoice = {
  /** The perimeter the screen is in; null for a list scoped to a plan other than the one shown, which none of them names. */
  current: ItemDetailPerimeterKey | null;
  /** What the trigger says while no perimeter is marked: the plan the list is scoped to. */
  elsewhere?: string;
  /** Why a perimeter cannot be opened for what is shown, in a few words; none for one that can. */
  refused: Partial<Record<ItemDetailPerimeterKey, string>>;
  /** Called for another perimeter that can be opened, never for the current one. */
  onChoose: (perimeter: ItemDetailPerimeterKey) => void;
};

/** The two perimeters the member moves between most, above the list, each with its number of postes. */
export function PosteScopes({ perimeter, counts }: { perimeter: ItemDetailPerimeterChoice; counts?: { plan?: number; affaire?: number } }) {
  return (
    <div role="group" aria-label="Afficher les postes" className={cn(styles.posteScopes, "mb-2 grid grid-cols-2 gap-1 rounded-control bg-muted p-1")}>
      {(["plan", "affaire"] as const).map((key) => (
        <Button variant="ghost" size="xs" key={key} type="button" aria-pressed={perimeter.current === key} disabled={Boolean(perimeter.refused[key])}
          title={perimeter.refused[key]} onClick={() => perimeter.onChoose(key)}
          className="flex min-h-9 px-1 items-center justify-center gap-1 rounded-control text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-60 aria-pressed:bg-surface aria-pressed:ring-1 aria-pressed:ring-primary/40 aria-pressed:text-primary aria-pressed:shadow-sm pointer-coarse:min-h-11">
          {PERIMETER_LABELS[key]}
          {counts?.[key] !== undefined && <span className="rounded-tag bg-current/5 px-1 text-xs tabular-nums">{counts[key]}</span>}
        </Button>
      ))}
    </div>
  );
}

/**
 * « Périmètre », in the heading of « Liste des postes », the list it scopes: the three perimeters, the screen's own marked
 * (a radio item of the menu, so assistive technology hears which). One that cannot be opened is listed, disabled but
 * focusable, its reason under its name. Choosing the current one only closes the menu: the group reports changes alone.
 * Compact beside the heading: the scope shown (« Ce plan »), the word « Périmètre » read, not shown.
 */
export function ItemDetailPerimeterMenu({ perimeter }: { perimeter: ItemDetailPerimeterChoice }) {
  const reasonId = useId();
  const { current, elsewhere, refused, onChoose } = perimeter;
  const value = current ? PERIMETER_LABELS[current] : elsewhere ?? "Autre plan";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="xs" variant="ghost" className="min-w-0 shrink pointer-coarse:min-h-11" />}
        aria-label={`Périmètre : ${value}`} title={`Périmètre : ${value}`} data-testid="poste-detail-perimetre">
        <ListFilter aria-hidden="true" className="size-3.5" />
        <span className={cn("max-w-32 truncate", (current === "plan" || current === "affaire") && styles.compactScope)}>{value}</span>
        {current !== "plan" && current !== "affaire" && <ChevronDown aria-hidden="true" className="size-3" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto! min-w-56 max-w-[calc(100vw-2rem)]">
        <DropdownMenuRadioGroup name="perimetre" value={current}
          onValueChange={(next: string) => {
            const chosen = PERIMETERS.find((key) => key === next);
            if (chosen && chosen !== current && !refused[chosen]) onChoose(chosen);
          }}>
          <DropdownMenuLabel>Périmètre</DropdownMenuLabel>
          {PERIMETERS.map((key) => {
            const why = refused[key];
            return (
              <DropdownMenuRadioItem key={key} value={key} closeOnSelect disabled={Boolean(why)} aria-label={PERIMETER_LABELS[key]}
                aria-describedby={why ? `${reasonId}-${key}` : undefined}>
                <span className="flex min-w-0 flex-col">
                  <span>{PERIMETER_LABELS[key]}</span>
                  {why ? <span id={`${reasonId}-${key}`} className="text-xs text-muted-foreground">{why}</span> : null}
                </span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** « Symboles identiques » in the start rail: its key names it (the tool's own way back to it, IdenticalSymbolsLayer). */
const symbolToolButton: WorkspaceToolFlyoutAnchor = (rail) => rail.querySelector<HTMLElement>(`button[aria-keyshortcuts="${SYMBOL_TOOL_KEY}" i]`);
/** The hand measure's tool pressed in the start rail (« Tracer puis choisir » too, which has no key, and a gesture whose
 *  scale is asked first); else its first tool (a notice: the card still belongs to the hand measure). Its tools are the
 *  buttons between its two marks (HandMeasuresToolbarTools); a tool's tooltip may lay a part of its own beside it. */
const handToolButton: WorkspaceToolFlyoutAnchor = (rail) => {
  const tools: HTMLElement[] = [];
  for (let next = rail.querySelector("[data-hand-tools]")?.nextElementSibling; next && !next.hasAttribute("data-hand-tools-end");
    next = next.nextElementSibling) {
    if (next instanceof HTMLButtonElement) tools.push(next);
  }
  return tools.find((tool) => tool.getAttribute("aria-pressed") === "true") ?? tools[0] ?? null;
};
/** Keep the eraser's instructions in the bottom slot so its card leaves the drawing beside the rail clear. */
const shapeToolButton: WorkspaceToolFlyoutAnchor = (rail) => {
  if (rail.querySelector("[data-plan-eraser-tool] + button[aria-pressed='true']")) return null;
  const next = rail.querySelector("[data-plan-shapes-tool]")?.nextElementSibling;
  return next instanceof HTMLButtonElement ? next : null;
};

/** The zoom shown, between « Zoom arrière » and « Zoom avant »: a press puts the fitted sheet back (« 100 % »). */
function PlanZoomReset({ plan, className }: { plan: Pick<ItemDetailPlan, "zoom" | "zoomReset">; className: string }) {
  const words = planZoomWords(plan.zoom);
  // Four figures (10 × the fitted sheet and closer) are set tighter in the rail (item-detail.module.css).
  return <ToolbarButton className={className} aria-label={words.name} data-long={words.shown.length > 5 || undefined}
    onClick={plan.zoomReset}>{words.shown}</ToolbarButton>;
}

/**
 * The cards and bars a tool lays over the plan: the symbol search's own commands and messages, the stroke in progress's
 * controls, the shape tool's, « Symboles identiques »'s bar (kept in « Plan seul »). From 64rem, beside their tool's button
 * or at the bottom of the plan; under it, just above the sheets (Workspace `aboveSheets`), so that a bar that comes with a
 * poste never moves the list under the member's finger (#1548).
 */
export function ItemDetailPlanBars({ plan }: { plan: ItemDetailPlan }) {
  const annotations = useAnnotations();
  const reviewing = useCountZoneReview() !== null;
  return (
    <div className={styles.stack}>
      {/* One slot at the bottom of the plan: « Surbrillance du poste »'s bar, or « Symboles identiques »'s while that tool
          is engaged, which from 64rem stands beside the tool's button (WorkspaceToolFlyout); the highlight's, opened by no
          tool, stays at the bottom. */}
      <WorkspaceToolFlyout anchor={symbolToolButton} on={plan.symbolTool.engaged}>
        <div ref={plan.attach.barSlot} className={styles.barSlot} />
      </WorkspaceToolFlyout>
      {/* The symbol search's card, beside « Symboles identiques » from 64rem. Hidden, not unmounted, while that tool's bar
          shows or the marks are reviewed by zones: the search keeps its state (folded or open). */}
      <WorkspaceToolFlyout anchor={symbolToolButton}>
        <div className={cn(styles.floating, styles.symbolTools)} hidden={plan.symbolTool.engaged || reviewing}><CountSymbolSearchTools /></div>
      </WorkspaceToolFlyout>
      {/* The hand measure's card, beside its tool's button from 64rem. */}
      <WorkspaceToolFlyout anchor={handToolButton}>
        <HandMeasuresStrokeCard className={cn(styles.floating, styles.handCard)} />
      </WorkspaceToolFlyout>
      {/* The shape tool's card, beside « Forme » from 64rem. */}
      <WorkspaceToolFlyout anchor={shapeToolButton}>
        <PlanShapesCard className={cn(styles.floating, styles.handCard)} />
      </WorkspaceToolFlyout>
      <WorkspaceToolFlyout anchor={rail => rail.querySelector<HTMLElement>("[data-annotation-tool] + button")}
        avoid={annotations?.selected ? "[data-annotation-selected]" : undefined}>
        <AnnotationPalette sheetWidth={(plan.pageFrame?.size.width ?? 1) * (plan.pageFrame?.scale ?? 1)} />
      </WorkspaceToolFlyout>
    </div>
  );
}

/**
 * The plan's toolbar under 64rem: the zoom (« Ajuster » fits the page in what the panels leave free), then the hand
 * measures' set (worded where it fits), « Forme », the marks' and the symbol search's commands, the screen's « Actions »
 * (with the workshop's room tool and the surface deductions), and the page being drawn. From 64rem the tools are in the
 * start rail (ItemDetailPlanRail) and the windows' buttons in the end one.
 */
export function ItemDetailPlanToolbar({
  plan,
  posteHighlight = false,
  alreadyTaken = false,
  handUnavailable = null,
  countMarksUnavailableReason = null,
  symbolUnavailableReason = null,
  posteHighlightReason = null,
  onDisabledTool,
  actions,
}: {
  plan: ItemDetailPlan;
  /** Under 64rem, at the toolbar's end: « Actions » (ItemDetailActionsMenu), the end rail's own from 64rem. */
  actions?: ReactNode;
  /** « Surbrillance du poste » is offered for the poste shown: its toggle stands beside « Symboles identiques ». */
  posteHighlight?: boolean;
  /** « Déjà pris » is offered on the copy shown: its toggle follows « Surbrillance du poste ». */
  alreadyTaken?: boolean;
  handUnavailable?: HandMeasuresUnavailable | null;
  countMarksUnavailableReason?: string | null;
  symbolUnavailableReason?: string | null;
  posteHighlightReason?: string | null;
  onDisabledTool?: (reason: string) => void;
}) {
  if (!useWorkspaceNarrow()) return null;
  return (
    <WorkspaceToolbar label="Outils du plan" className={styles.planToolbar}>
      <ToolbarGroup aria-label="Zoom du plan" className="flex items-center gap-1">
        <WorkspaceToolButton label="Zoom arrière" icon={<Minus />} onClick={plan.zoomOut} />
        <PlanZoomReset plan={plan} className={styles.zoomReset} />
        <WorkspaceToolButton label="Zoom avant" icon={<Plus />} onClick={plan.zoomIn} />
        {/* A spinner on a row of its own would resize the sheet on every render and start another refit. */}
        <WorkspaceToolButton label="Ajuster" onClick={plan.fit}
          icon={plan.rendering ? <Spinner aria-label="Rendu du plan" className="size-4" /> : <Maximize2 />} />
        <PlanAnnotationButton tool={WorkspaceToolButton} owner={plan.owner} />
      </ToolbarGroup>
      <PlanPointerTools plan={plan} narrow />
      <PlanAnnotationTool plan={plan} narrow unavailable={handUnavailable} inform={onDisabledTool} />
      {(plan.symbolTool.available || symbolUnavailableReason || posteHighlight || posteHighlightReason || alreadyTaken) ? (
        <ToolbarGroup aria-label="Analyse et affichage" className="flex items-center gap-1">
          {plan.symbolTool.available ? (
            <WorkspaceToolAction icon={<Shapes aria-hidden="true" />} shortcut={SYMBOL_TOOL_KEY}
              pressed={plan.symbolTool.engaged} compactLabel onClick={plan.symbolTool.toggle}>Symboles identiques</WorkspaceToolAction>
          ) : symbolUnavailableReason ? (
            <WorkspaceToolButton label={`Symboles identiques - ${symbolUnavailableReason}`} text="Symboles"
              icon={<Shapes />} disabled
              onDisabledPress={() => onDisabledTool?.(symbolUnavailableReason)} onClick={() => {}} />
          ) : null}
          {posteHighlight ? (
            <PosteHighlightToggle />
          ) : posteHighlightReason ? (
            <WorkspaceToolButton label={`${POSTE_HIGHLIGHT_WORDS.tool} - ${posteHighlightReason}`} text="Surbrillance"
              icon={<Highlighter />} disabled
              onDisabledPress={() => onDisabledTool?.(posteHighlightReason)} onClick={() => {}} />
          ) : null}
          {alreadyTaken ? <AlreadyTakenToggle /> : null}
        </ToolbarGroup>
      ) : null}
      <HandMeasuresToolbarTools unavailable={handUnavailable} onDisabledPress={onDisabledTool} />
      <PlanShapesToolButton onDisabledPress={onDisabledTool} />
      <CountMarksToolbarTools unavailableReason={countMarksUnavailableReason} onDisabledPress={onDisabledTool} />
      {actions}
    </WorkspaceToolbar>
  );
}

/**
 * A drag still pans. In selection mode, a tap not already taken by a mark, line, edge or label
 * reaches the inside of a placed shape, then the smallest enclosing surface. No new overlay
 * masks the existing targets. Only a tap needs to look through the outlines.
 */
function PlanPointerTools({ plan, narrow = false }: { plan: ItemDetailPlan; narrow?: boolean }) {
  const { armed, leave, clear, hand, shapes, marks, bands } = usePlanTools(plan);
  const { selecting, setSelecting, frame, pageFrame } = plan;
  const active = selecting && !armed;
  const listen = pageFrame?.listenTaps;
  // Edges and labels handle their own clicks. Leave only the last object selected, even
  // when moving from one layer to another, without intercepting drag or pinch gestures.
  const previous = useRef<Record<string, string | null | undefined>>({});
  useLayoutEffect(() => {
    const ids = { trace: hand?.selectedId, shape: shapes?.selectedId, mark: marks?.activeId, band: bands?.selectedId };
    const last = previous.current;
    previous.current = ids;
    if (!active) return;
    for (const kind of ["trace", "shape", "mark", "band"] as const) {
      if (ids[kind] && ids[kind] !== last[kind]) { clear(kind); break; }
    }
  });
  const pick = useEffectEvent((point: { x: number; y: number }) => {
    const shape = shapes?.status === "ready" && !shapes.planTaken
      ? shapes.shapes.findLast(({ kind, box }) => planShapeContains(kind, box, point)) : null;
    if (shape) {
      if (shapes?.selectedId !== shape.id) shapes?.select(shape.id);
      return;
    }
    if (hand?.status !== "ready") { clear(); return; }
    let id: string | null = null;
    let smallest = Infinity;
    for (const trace of hand.traces) {
      if (trace.shape.kind !== "surface" || !pointInOutline(point, trace.shape.points)) continue;
      const area = Math.abs(signedTwiceArea(trace.shape.points));
      if (area <= smallest) { id = trace.id; smallest = area; }
    }
    if (!id) clear();
    else if (id !== hand.selectedId) hand.select(id);
  });
  const escape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || !bareKeyMayDecide(event, frame.current?.closest("[data-workspace]") ?? null)) return;
    event.preventDefault();
    clear();
    setSelecting(false);
  });
  useLayoutEffect(() => {
    if (armed) { setSelecting(false); return; }
    if (!active) return;
    const stop = listen?.({ selection: true, idle: () => true, tap: ({ point }) => pick(point) });
    document.addEventListener("keydown", escape);
    return () => { stop?.(); document.removeEventListener("keydown", escape); };
  }, [active, armed, listen, setSelecting]);
  return (
    <>
      {!narrow && <WorkspaceToolButton label="Déplacer le plan" icon={<Hand />} pressed={!armed && !active}
        onClick={() => { leave(); if (active) clear(); setSelecting(false); }} />}
      <WorkspaceToolButton label="Sélectionner" icon={<MousePointer2 />} pressed={active}
        onClick={() => { leave("select"); clear(); setSelecting(!active); }} />
    </>
  );
}

export function PlanAnnotationLayer({ plan, frame }: { plan: ItemDetailPlan; frame: ItemDetailPageFrame }) {
  const { otherTool } = usePlanTools(plan);
  return <AnnotationLayer frame={frame} navigating={!otherTool && !plan.selecting} />;
}

function PlanAnnotationTool({ plan, narrow = false, unavailable, inform }: {
  plan: ItemDetailPlan; narrow?: boolean; unavailable: HandMeasuresUnavailable | null; inform?: (reason: string) => void;
}) {
  const { otherTool, leave, clear } = usePlanTools(plan);
  return <AnnotationButton rail={!narrow} otherTool={otherTool} leave={() => { leave("annotations"); clear(); plan.setSelecting(false); }}
    unavailable={unavailable?.pick ?? unavailable?.reason} inform={inform} />;
}

/**
 * The tools of the plan that take its presses, read together: whether one is armed (a hand measure traced or followed,
 * its scale asked first; a shape being posed; a mark being placed or moved; the symbol search's rectangle; « Symboles identiques »), and the
 * way out of whichever is, the same as pressing its own button again. Nothing saved is touched.
 */
function usePlanTools(plan: ItemDetailPlan) {
  // « Tracer puis choisir » included, whatever the poste's unit.
  const hand = useHandMeasuresScope();
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const shapes = usePlanShapes();
  const bands = useSharedBands();
  const drawing = Boolean(hand?.tool || hand?.scaleFirst);
  const shaping = Boolean(shapes?.tool || shapes?.erasing);
  const pointing = Boolean(marks && marks.mode.kind !== "idle");
  const framing = Boolean(search?.selecting);
  const matching = plan.symbolTool.engaged;
  const annotations = useAnnotations();
  const otherTool = Boolean(bands?.drawing) || drawing || shaping || pointing || framing || matching;
  return {
    hand, shapes, marks, bands,
    otherTool, armed: otherTool || Boolean(annotations?.active),
    clear(keep?: "trace" | "shape" | "mark" | "band") {
      if (hand?.selectedId && keep !== "trace") hand.select(null);
      if (shapes?.selectedId && keep !== "shape") shapes.select(null);
      if (marks?.activeId && keep !== "mark") marks.select(null);
      if (bands?.selectedId && keep !== "band") bands.select(null);
    },
    leave(next?: "select" | "annotations") {
      if (annotations?.open) annotations.close();
      if (bands?.drawing) bands.cancel();
      if (drawing && next === "annotations") hand?.setTool(null, "annotations");
      else if (drawing) hand?.setTool(null);
      if (shapes?.tool) shapes.setTool(false);
      if (shapes?.erasing) shapes.setErasing(false);
      if (pointing) marks?.cancelMode();
      if (framing) search?.cancel();
      if (matching && next !== "select") plan.symbolTool.toggle();
    },
  };
}

// The keys that move or lead somewhere: a button, a bar, a list, a grid keep theirs; they act from the page or the plan.
const MOVING_KEYS = new Set(["ArrowUp", "ArrowDown", "Enter"]);
// What acts on Enter or holds the focus for its own keys, inside the plan's region (a note's button, a link).
const ACTS_ITSELF = "button, a[href], summary, [role=button], [role=link]";
// Composite widgets: their letters are theirs (a list's first-letter search, a grid's own gestures).
const TAKES_LETTERS = "[role=listbox], [role=grid], [role=tree], [role=menu], [role=menubar], [role=combobox], [role=radiogroup], table";

/**
 * The keys of the list of items, from 64rem, where the list is a window that may be closed: read on the document, so
 * they move and decide whether « Liste des postes » is open or not. The same keys and the same actions as the list's own
 * (itemDetailKeyAction), which keeps handling them while it holds the focus, but Échap: it leaves the screen from the
 * list alone (and from « Poste sélectionné »), never from the page, the plan or the marks' layer. Under bareKeyMayDecide: never from
 * a field, a dialog, the top row or the assistant. V, E, I, Q, F2 and the digits act from the work, except from a widget
 * that takes letters; ↑ ↓ and Entrée only from the page or the plan itself, so a rail keeps its arrows and a button its
 * Entrée. None while a tool of the plan is armed: the keys are the tool's then, and a decision would land on an item
 * the member is not looking at. A decision is the screen's to take or to hold (`onAction`): it decides only with
 * « Poste sélectionné » open, the item under the member's eyes. Under 64rem the list holds the keys, as before. It renders nothing.
 */
export function ItemDetailKeys({ plan, on, root, onAction }: {
  plan: ItemDetailPlan;
  /** From 64rem, on a screen that shows its items. */
  on: boolean;
  /** The screen's element: keys pressed outside it are not its own. */
  root: RefObject<HTMLElement | null>;
  onAction: (action: ItemDetailKeyAction) => void;
}) {
  const { armed } = usePlanTools(plan);
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const screen = root.current;
    if (armed || plan.selecting || event.key === "Escape" || !bareKeyMayDecide(event, screen) || isItemDetailFieldTarget(event.target)) return;
    const target = event.target instanceof Element ? event.target : null;
    if (MOVING_KEYS.has(event.key)) {
      const region = screen?.querySelector(PLAN_REGION) ?? null;
      const fromPlan = Boolean(target && region?.contains(target) && (target === region || !target.closest(ACTS_ITSELF)));
      const fromPage = target === null || target === screen || !screen?.contains(target);
      if (!fromPlan && !fromPage) return;
    } else if (event.repeat || target?.closest(TAKES_LETTERS)) return;
    const action = itemDetailKeyAction({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey,
      shiftKey: event.shiftKey, isComposing: event.isComposing }, false);
    if (!action) return;
    event.preventDefault();
    onAction(action);
  });
  useEffect(() => {
    if (!on) return;
    const listener = (event: KeyboardEvent) => onKey(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, [on]);
  return null;
}

/** The plan's region in the detail's frame: where the focus stands from 64rem while the list is closed. */
export const PLAN_REGION = "[data-workspace] > [data-workspace-pane]";

/**
 * The start rail of the detail, from 64rem: the tools that act on the plan, icons alone, each with its name and its key
 * in a tooltip. « Déplacer le plan », « Sélectionner », then the hand measures (L, U), « Forme » (F), « Symboles identiques » (S)
 * where it runs, « Ajouter un repère » (N); at its foot the page being drawn, the zoom and « Ajuster », then « Plan
 * seul » (M), which the frame adds. Same names, keys and conditions as the toolbar under 64rem. The ways out of the
 * screen (the workshop's room tool, the surface deductions) are links of « Actions » (ItemDetailActionsMenu), in the end
 * rail. To add a tool, add it to the group: the rail lays it out.
 */
export function ItemDetailPlanRail({
  plan,
  shown,
  posteHighlight = false,
  alreadyTaken = false,
  handUnavailable = null,
  countMarksUnavailableReason = null,
  symbolUnavailableReason = null,
  posteHighlightReason = null,
  onDisabledTool,
}: {
  plan: ItemDetailPlan;
  /** An item is shown on its plan: without one the rail keeps « Plan seul » alone. */
  shown: boolean;
  /** « Surbrillance du poste » is offered for the poste shown: its toggle follows « Symboles identiques ». */
  posteHighlight?: boolean;
  /** « Déjà pris » is offered on the copy shown: its toggle follows « Surbrillance du poste ». */
  alreadyTaken?: boolean;
  handUnavailable?: HandMeasuresUnavailable | null;
  countMarksUnavailableReason?: string | null;
  symbolUnavailableReason?: string | null;
  posteHighlightReason?: string | null;
  onDisabledTool?: (reason: string) => void;
}) {
  return (
    <WorkspaceRail label="Outils du plan" foot={shown ? (
      <>
        <span className={styles.railSpinner}>{plan.rendering ? <Spinner aria-label="Rendu du plan" className="size-4" /> : null}</span>
        <WorkspaceRailGroup label="Zoom du plan">
          <WorkspaceToolButton label="Zoom avant" icon={<Plus />} onClick={plan.zoomIn} />
          <PlanZoomReset plan={plan} className={cn(styles.zoomReset, styles.railZoomReset)} />
          <WorkspaceToolButton label="Zoom arrière" icon={<Minus />} onClick={plan.zoomOut} />
          <WorkspaceToolButton label="Ajuster" icon={<Maximize2 />} onClick={plan.fit} />
          <PlanAnnotationButton tool={WorkspaceToolButton} owner={plan.owner} rail />
        </WorkspaceRailGroup>
      </>
    ) : null}>
      {shown ? (
        <WorkspaceRailGroup label="Outils">
          <PlanPointerTools plan={plan} />
          <HandMeasuresToolbarTools rail unavailable={handUnavailable} onDisabledPress={onDisabledTool} />
          <PlanShapesToolButton rail onDisabledPress={onDisabledTool} />
          {plan.symbolTool.available ? (
            <WorkspaceToolButton label="Symboles identiques" shortcut={SYMBOL_TOOL_KEY.toLowerCase()} icon={<Shapes />}
              pressed={plan.symbolTool.engaged} onClick={plan.symbolTool.toggle} />
          ) : symbolUnavailableReason ? (
            <WorkspaceToolButton label={`Symboles identiques - ${symbolUnavailableReason}`}
              icon={<Shapes />} disabled onDisabledPress={() => onDisabledTool?.(symbolUnavailableReason)} onClick={() => {}} />
          ) : null}
          {posteHighlight ? (
            <PosteHighlightToggle rail />
          ) : posteHighlightReason ? (
            <WorkspaceToolButton label={`${POSTE_HIGHLIGHT_WORDS.tool} - ${posteHighlightReason}`}
              icon={<Highlighter />} disabled onDisabledPress={() => onDisabledTool?.(posteHighlightReason)} onClick={() => {}} />
          ) : null}
          {alreadyTaken ? <AlreadyTakenToggle rail /> : null}
          <CountMarksToolbarTools rail unavailableReason={countMarksUnavailableReason} onDisabledPress={onDisabledTool} />
          {/* Preserve the existing tools' vertical anchors. Their flyouts must leave the same plan points accessible. */}
          <PlanAnnotationTool plan={plan} unavailable={handUnavailable} inform={onDisabledTool} />
        </WorkspaceRailGroup>
      ) : null}
    </WorkspaceRail>
  );
}

/** A window of the detail as its rail button shows it. */
export type ItemDetailWindow = {
  /** The id of the window in the page. */
  id: string; label: string; icon: ReactNode; open: boolean; onToggle: () => void;
  badge?: ReactNode; attention?: boolean; dot?: boolean; detail?: string;
};

/**
 * Under 64rem, where there is no end rail: what its names say from 64rem, shown in the top row (the reading under review,
 * its plan's location and date; the poste's place in the list, « Poste 2 sur 4 »), and the poste's own actions
 * (« Nouveau poste », « Aperçu de l’envoi ») while the list, which holds them under 64rem, is not shown (a state that
 * blocks the poste: a reading that does not match, a load that failed).
 */
export function ItemDetailNarrowFacts({ reading, place, progress, actions = null }: {
  reading: string | null;
  place: { index: number; total: number } | null;
  progress: string | null;
  actions?: ReactNode;
}) {
  const at = progress ?? (place ? `Poste ${place.index + 1} sur ${place.total}` : null);
  if (!at && !reading && !actions) return null;
  return (
    <div className={cn("flex items-center gap-2", reading ? "min-w-0" : "shrink-0")} data-testid="poste-detail-repere-etroit">
      {/* The place stays whole: cut, « Poste 2 … » says nothing. Its row's other parts, and the reading, give way. */}
      {at || reading ? <p className="typo-data m-0 flex min-w-0 overflow-hidden px-2 text-muted-foreground">
        {at ? <span className="shrink-0 whitespace-pre">{reading ? `${at} - ` : at}</span> : null}
        {reading ? <span className="min-w-0 truncate">{reading}</span> : null}
      </p> : null}
      {actions}
    </div>
  );
}

/** The poste's own actions in the end rail: « Nouveau poste » and the way through the list, the review's send. */
export type ItemDetailRailActions = {
  /** Opens « Nouveau poste », in the list of postes or as a dialog; none where the member does not review. */
  onNewPoste?: (() => void) | null;
  /** The previous and the next item of the list, each offered or not (the ends of the list), and the item's place in it. */
  steps?: { index: number; total: number; previous: boolean; next: boolean; onStep: (step: -1 | 1) => void } | null;
  /** « Actions » (ItemDetailActionsMenu): the screen's one-off actions, before the send. */
  menu?: ReactNode;
  /** « Aperçu de l’envoi » in its rail look (AnalysisReviewSendButton `rail`), in a review whose items may be sent. */
  send?: ReactNode;
};

/**
 * The end rail of the detail, from 64rem: one button per window, in the order the windows stack against it. The list and
 * the item first (`main`), then the poste's own actions (« Nouveau poste », « Poste précédent », « Poste suivant », the
 * item's place in their names: the list is a window closed at first, and these move as its keys do), the tools' own
 * windows where the item has them (« Mesures à la main », « Repères du poste »), what frames the reading (`context`),
 * « Actions » (the one-off actions with no place of their own), and last, apart, the review's send, the screen's one ink
 * action. A window the item shown does not have has no button.
 */
export function ItemDetailWindowsRail({ main, tools, context, actions }: {
  main: readonly ItemDetailWindow[];
  /** An item is shown on its plan: its tools' windows are offered as its toolbar offered them. */
  tools: boolean;
  context: readonly ItemDetailWindow[];
  actions?: ItemDetailRailActions;
}) {
  const button = ({ id, onToggle, ...rest }: ItemDetailWindow) => <WorkspaceRailWindow key={id} controls={id} onToggle={onToggle} {...rest} />;
  const steps = actions?.steps;
  const place = steps ? ` - ${steps.index + 1} sur ${steps.total}` : "";
  return (
    <WorkspaceRail label="Fenêtres">
      <WorkspaceRailGroup>{main.map(button)}</WorkspaceRailGroup>
      <WorkspaceRailGroup label="Postes">
        {actions?.onNewPoste ? <WorkspaceToolButton label="Nouveau poste" icon={<Plus />} onClick={actions.onNewPoste} /> : null}
        {steps ? <>
          <WorkspaceToolButton label={`Poste précédent${place}`} icon={<ChevronUp />} disabled={!steps.previous} onClick={() => steps.onStep(-1)} />
          <WorkspaceToolButton label={`Poste suivant${place}`} icon={<ChevronDown />} disabled={!steps.next} onClick={() => steps.onStep(1)} />
        </> : null}
      </WorkspaceRailGroup>
      <WorkspaceRailGroup>{tools ? <><HandMeasuresWindowButton /><CountMarksWindowButton /></> : null}</WorkspaceRailGroup>
      <WorkspaceRailGroup>{context.map(button)}</WorkspaceRailGroup>
      <WorkspaceRailGroup>{actions?.menu}</WorkspaceRailGroup>
      <WorkspaceRailGroup>{actions?.send}</WorkspaceRailGroup>
    </WorkspaceRail>
  );
}
