"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ToolbarButton, ToolbarGroup, ToolbarLink } from "@ui-sdk/react/toolbar";
import {
  ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Hand, Highlighter, Layers, ListFilter, Maximize2, Minus, Plus, Shapes, SquareDashed, SquareMinus,
} from "lucide-react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { CountMarksToolbarTools, CountMarksWindowButton } from "@/components/takeoff/count-marks/CountMarksTools";
import { CountSymbolSearchTools, useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { useHandMeasuresScope } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { HandMeasuresStrokeCard, HandMeasuresToolbarTools, HandMeasuresWindowButton, type HandMeasuresUnavailable }
  from "@/components/takeoff/hand-measures/HandMeasuresTools";
import { usePlanLayers } from "@/components/takeoff/plan-layers/PlanLayersScope";
import { usePlanShapes } from "@/components/takeoff/plan-shapes/planShapesContext";
import { PlanShapesCard, PlanShapesToolButton } from "@/components/takeoff/plan-shapes/PlanShapesTools";
import { ItemDetailPlanPages, SYMBOL_TOOL_KEY, type ItemDetailPlan } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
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
  bareKeyMayDecide, useWorkspaceNarrow, WorkspaceRail, WorkspaceRailGroup, WorkspaceRailWindow, WorkspaceStrip, WorkspaceTabs, WorkspaceToolAction,
  WorkspaceToolbar, WorkspaceToolButton, WorkspaceToolLink,
} from "@/components/workspace";
import type { ItemDetailLine, ItemDetailPlanChoice } from "@/lib/takeoff/item-detail";
import { isItemDetailFieldTarget, itemDetailKeyAction, type ItemDetailKeyAction } from "@/lib/takeoff/item-detail-keys";
import { itemDetailOutcomeLabel } from "@/lib/takeoff/item-detail-labels";
import { ITEM_UNIT_STATE_LABELS, formatItemQuantity } from "@/lib/takeoff/item-table-labels";
import { POSTE_HIGHLIGHT_WORDS } from "@/lib/takeoff/poste-highlight";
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
      label: [entry.planName, entry.location, entry.sent ? "envoyé" : null, readingWord(entry)].filter(Boolean).join(" · "),
    })),
    ...line.remeasurePlans.filter((key) => !line.readings.some((entry) => entry.planKey === key)).map((key) => ({
      value: key, jobId: null, label: `${planNames[key] ?? (key === shown && shownName ? shownName : "Plan du dossier")} · À mesurer`,
    })),
  ];
}

/** A review of one analysis on one plan: that plan, its name, and the way to the item's other plans. */
export type ItemDetailPlanTabsReview = {
  planKey: string;
  planName: string | null;
  /** The item over the whole affaire, read apart (a review's list holds its one plan): every plan it is on. */
  poste?: { line: ItemDetailLine; planNames: Record<string, string> } | null;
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
  const tabs: PlanTab[] = review ? [{ value: review.planKey, label: shownName ?? review.planName ?? "Plan de l’analyse", jobId: null }]
    : line ? planTabsOf(line, planNames, shown, shownName) : [];
  const others = review?.poste && review.onOpenPlan ? planTabsOf(review.poste.line, review.poste.planNames, review.planKey, shownName) : [];
  const change = review?.onOpenPlan && others.some(({ value }) => value !== review.planKey)
    ? <ChangePlanMenu plans={others} current={review.planKey} onOpen={review.onOpenPlan} /> : null;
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
function ChangePlanMenu({ plans, current, onOpen }: {
  plans: readonly PlanTab[]; current: string; onOpen: (planKey: string, jobId: string | null) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Changer de plan" title="Changer de plan"><ChevronDown aria-hidden="true" /></DropdownMenuTrigger>
      <DropdownMenuContent className="w-auto! min-w-56 max-w-[calc(100vw-2rem)]">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Plans du poste</DropdownMenuLabel>
          {plans.map((entry) => (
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
 * Where the page stands, at the start of the top row before the plan's tabs: a floating pill like them, so the trail
 * takes no line of its own over the plan (the plan keeps its height, nothing under the pointer moves) and leaves with
 * the row's start in « Plan seul ». From 64rem it has only the room the row leaves (item-detail.module.css): when that
 * room cuts the page's own name, its parents are already gone, and the trail steps aside rather than show a stub (the
 * way back to the items stays in the strip). Under 40rem it is the way back to the closest parent.
 */
export function ItemDetailTrail({ items }: { items: BreadcrumbItem[] }) {
  const room = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const element = room.current;
    if (!element) return;
    // Hidden by visibility, which keeps the layout: what is measured does not change with it.
    const measure = () => {
      const name = element.querySelector<HTMLElement>("[aria-current='page']");
      setCut(name !== null && name.scrollWidth > name.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={room} className={styles.trailRoom} style={cut ? { visibility: "hidden" } : undefined}>
      <Breadcrumbs items={items} className={cn(styles.floating, styles.trail)} />
    </div>
  );
}

/** The perimeters the screen reads a poste in: the list over the whole affaire, the list of the plan shown, one analysis's reading of it. */
export type ItemDetailPerimeterKey = "affaire" | "plan" | "analyse";

const PERIMETER_LABELS: Record<ItemDetailPerimeterKey, string> = { affaire: "Toute l’affaire", plan: "Ce plan", analyse: "Cette analyse" };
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

/**
 * « Périmètre »: the three perimeters, the screen's own marked (a radio item of the menu, so assistive technology hears
 * which). One that cannot be opened is listed, disabled but focusable, its reason under its name. Choosing the current one
 * only closes the menu: the group reports changes alone. Compact in the dense row: the word « Périmètre » is read, not
 * shown, under 80rem, and under 40rem the trigger is its icon alone, its name unchanged.
 */
function ItemDetailPerimeterMenu({ perimeter }: { perimeter: ItemDetailPerimeterChoice }) {
  const reasonId = useId();
  const { current, elsewhere, refused, onChoose } = perimeter;
  const value = current ? PERIMETER_LABELS[current] : elsewhere ?? "Autre plan";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" variant="ghost" className="shrink-0" />} data-testid="poste-detail-perimetre">
        <ListFilter aria-hidden="true" className="size-4" />
        <span className="max-xl:sr-only">Périmètre :</span>{" "}
        <span className="max-w-40 truncate max-sm:sr-only">{value}</span>
        <ChevronDown aria-hidden="true" className="size-3" />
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

/**
 * The strip at the top end: the way back to the items, the item's place in the list, the review's reading and its
 * send, and « Périmètre » after the heading when the screen offers its perimeters. The screen's heading is in it, only
 * read from 64rem, where the trail before the tabs names the page. From 64rem the item's place stands between « Poste précédent » and « Poste suivant » (`steps`): the list is a window closed at
 * first there, and these move as its keys do.
 */
export function ItemDetailStrip({ title, onBack, backLabel = "Revenir aux postes", position, steps, reading, action, extraAction, perimeter }: {
  title: string;
  onBack: () => void;
  backLabel?: string;
  position: { index: number; total: number } | null;
  /** The previous and the next item of the list, each offered or not (the ends of the list). */
  steps?: { previous: boolean; next: boolean; onStep: (step: -1 | 1) => void } | null;
  /** The reading under review (its plan's location, its date). */
  reading?: string | null;
  action?: ReactNode;
  extraAction?: ReactNode;
  perimeter?: ItemDetailPerimeterChoice | null;
}) {
  const stepped = !useWorkspaceNarrow() && position && steps ? steps : null;
  const place = position ? <span className="typo-data shrink-0 whitespace-nowrap px-2 text-muted-foreground">Poste {position.index + 1} sur {position.total}</span> : null;
  return (
    <WorkspaceStrip label={<>
      <h1 className="lg:sr-only">{title}</h1>
      {reading ? <><span aria-hidden="true" className="lg:hidden"> · </span><span title={reading}>{reading}</span></> : null}
    </>}>
      <Button size="sm" variant="ghost" className="order-first shrink-0" onClick={onBack}>
        <ArrowLeft aria-hidden="true" className="size-4" /><span className="max-xl:sr-only">{backLabel}</span>
      </Button>
      {perimeter ? <ItemDetailPerimeterMenu perimeter={perimeter} /> : null}
      {stepped ? (
        <span className="flex shrink-0 items-center" data-testid="poste-detail-pas">
          <Button size="icon-xs" variant="ghost" className="pointer-coarse:size-11" aria-label="Poste précédent" disabled={!stepped.previous}
            onClick={() => stepped.onStep(-1)}><ChevronLeft aria-hidden="true" /></Button>
          {place}
          <Button size="icon-xs" variant="ghost" className="pointer-coarse:size-11" aria-label="Poste suivant" disabled={!stepped.next}
            onClick={() => stepped.onStep(1)}><ChevronRight aria-hidden="true" /></Button>
        </span>
      ) : place}
      {extraAction ? <span className="shrink-0">{extraAction}</span> : null}
      {action ? <span className="shrink-0">{action}</span> : null}
    </WorkspaceStrip>
  );
}

/**
 * What stands at the bottom of the plan. Under 64rem, the plan's toolbar: the zoom (« Ajuster » fits the page in what the
 * panels leave free), then the hand measures' set (worded where it fits), « Forme », the marks' and the symbol search's commands, the
 * surface deductions when the plan has one, and the page being drawn. From 64rem the tools are in the start rail
 * (ItemDetailPlanRail) and the windows' buttons in the end one. At every width, the cards a tool lays there: the symbol
 * search's own commands and messages, the stroke in progress's controls, the shape tool's, « Symboles identiques »'s bar (kept in « Plan
 * seul »).
 */
export function ItemDetailPlanToolbar({
  plan,
  surfaceHref,
  posteHighlight = false,
  alreadyTaken = false,
  handUnavailable = null,
  countMarksUnavailableReason = null,
  symbolUnavailableReason = null,
  posteHighlightReason = null,
  onDisabledTool,
}: {
  plan: ItemDetailPlan;
  surfaceHref: string | null;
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
  const narrow = useWorkspaceNarrow();
  return (
    <div className={styles.stack}>
      {/* One slot at the bottom of the plan: the search card, or « Symboles identiques »'s bar while that tool is engaged. */}
      <div ref={plan.attach.barSlot} className={styles.barSlot} />
      {/* Hidden, not unmounted, while the bar holds the slot: the search keeps its state (folded or open). */}
      <div className={cn(styles.floating, styles.symbolTools)} hidden={plan.symbolTool.engaged}><CountSymbolSearchTools /></div>
      <HandMeasuresStrokeCard className={cn(styles.floating, styles.handCard)} />
      <PlanShapesCard className={cn(styles.floating, styles.handCard)} />
      {narrow ? (
        <WorkspaceToolbar label="Outils du plan">
          <ToolbarGroup aria-label="Zoom du plan" className="flex items-center gap-1">
            <WorkspaceToolButton label="Zoom arrière" icon={<Minus />} onClick={plan.zoomOut} />
            <ToolbarButton className={styles.zoomReset} onClick={plan.zoomReset}>100 %</ToolbarButton>
            <WorkspaceToolButton label="Zoom avant" icon={<Plus />} onClick={plan.zoomIn} />
            <WorkspaceToolButton label="Ajuster" icon={<Maximize2 />} onClick={plan.fit} />
          </ToolbarGroup>
          {(plan.symbolTool.available || symbolUnavailableReason || posteHighlight || posteHighlightReason || alreadyTaken) ? (
            <ToolbarGroup aria-label="Analyse et affichage" className="flex items-center gap-1">
              {plan.symbolTool.available ? (
                <WorkspaceToolAction icon={<Shapes aria-hidden="true" />} shortcut={SYMBOL_TOOL_KEY}
                  pressed={plan.symbolTool.engaged} compactLabel onClick={plan.symbolTool.toggle}>Symboles identiques</WorkspaceToolAction>
              ) : symbolUnavailableReason ? (
                <WorkspaceToolButton label={`Symboles identiques · ${symbolUnavailableReason}`} text="Symboles"
                  icon={<Shapes />} disabled
                  onDisabledPress={() => onDisabledTool?.(symbolUnavailableReason)} onClick={() => {}} />
              ) : null}
              {posteHighlight ? (
                <PosteHighlightToggle />
              ) : posteHighlightReason ? (
                <WorkspaceToolButton label={`${POSTE_HIGHLIGHT_WORDS.tool} · ${posteHighlightReason}`} text="Surbrillance"
                  icon={<Highlighter />} disabled
                  onDisabledPress={() => onDisabledTool?.(posteHighlightReason)} onClick={() => {}} />
              ) : null}
              {alreadyTaken ? <AlreadyTakenToggle /> : null}
            </ToolbarGroup>
          ) : null}
          <HandMeasuresToolbarTools unavailable={handUnavailable} onDisabledPress={onDisabledTool} />
          <PlanShapesToolButton onDisabledPress={onDisabledTool} />
          <CountMarksToolbarTools unavailableReason={countMarksUnavailableReason} onDisabledPress={onDisabledTool} />
          {surfaceHref ? <ToolbarLink className={styles.surfaceLink} render={<Link href={surfaceHref} />}>Déductions de surface</ToolbarLink> : null}
          <span className={styles.spinner}>{plan.rendering ? <Spinner aria-label="Rendu du plan" className="size-4" /> : null}</span>
        </WorkspaceToolbar>
      ) : null}
    </div>
  );
}

/**
 * « Déplacer le plan », the first tool of the rail: the screen's neutral mode, where a drag moves the plan (what the
 * plan's frame does whenever no tool takes its presses). Pressed while no tool of the plan is armed; pressing it leaves
 * the armed one, as pressing that tool's own button again does. Already pressed, it does nothing.
 */
function PlanMoveTool({ plan }: { plan: ItemDetailPlan }) {
  const tools = usePlanTools(plan);
  return <WorkspaceToolButton label="Déplacer le plan" icon={<Hand />} pressed={!tools.armed} onClick={tools.leave} />;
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
  const drawing = Boolean(hand?.tool || hand?.scaleFirst);
  const shaping = Boolean(shapes?.tool);
  const pointing = Boolean(marks && marks.mode.kind !== "idle");
  const framing = Boolean(search?.selecting);
  const matching = plan.symbolTool.engaged;
  return {
    armed: drawing || shaping || pointing || framing || matching,
    leave() {
      if (drawing) hand?.setTool(null);
      if (shaping) shapes?.setTool(false);
      if (pointing) marks?.cancelMode();
      if (framing) search?.cancel();
      if (matching) plan.symbolTool.toggle();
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
 * a field, a dialog, the top strip or the assistant. V, E, I, Q, F2 and the digits act from the work, except from a widget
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
    if (armed || event.key === "Escape" || !bareKeyMayDecide(event, screen) || isItemDetailFieldTarget(event.target)) return;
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
 * in a tooltip. « Déplacer le plan » first, then the hand measures (L, U), « Forme » (F), the way to the workshop's room tool where it
 * is offered, « Symboles identiques » (S) where it runs,
 * « Ajouter un repère » (N), the surface deductions when the plan has one; at its foot the page being drawn, the zoom
 * and « Ajuster », then « Plan seul » (M), which the frame adds. Same names, keys and conditions as the toolbar under
 * 64rem. To add a tool, add it to the group: the rail lays it out.
 */
export function ItemDetailPlanRail({
  plan,
  surfaceHref,
  roomHref = null,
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
  surfaceHref: string | null;
  /** The workshop on the reading and the page shown, its room tool asked for; null where it is not offered there. */
  roomHref?: string | null;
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
          <ToolbarButton className={cn(styles.zoomReset, styles.railZoomReset)} onClick={plan.zoomReset}>100 %</ToolbarButton>
          <WorkspaceToolButton label="Zoom arrière" icon={<Minus />} onClick={plan.zoomOut} />
          <WorkspaceToolButton label="Ajuster" icon={<Maximize2 />} onClick={plan.fit} />
        </WorkspaceRailGroup>
      </>
    ) : null}>
      {shown ? (
        <WorkspaceRailGroup label="Outils">
          <PlanMoveTool plan={plan} />
          <HandMeasuresToolbarTools rail unavailable={handUnavailable} onDisabledPress={onDisabledTool} />
          <PlanShapesToolButton rail onDisabledPress={onDisabledTool} />
          {/* A way to the workshop, where the room tool is: a link, never a pressed tool. */}
          {roomHref ? <WorkspaceToolLink label="Mesurer une pièce dans l’atelier" icon={<SquareDashed />} href={roomHref}
            render={<Link href={roomHref} />} /> : null}
          {plan.symbolTool.available ? (
            <WorkspaceToolButton label="Symboles identiques" shortcut={SYMBOL_TOOL_KEY.toLowerCase()} icon={<Shapes />}
              pressed={plan.symbolTool.engaged} onClick={plan.symbolTool.toggle} />
          ) : symbolUnavailableReason ? (
            <WorkspaceToolButton label={`Symboles identiques · ${symbolUnavailableReason}`}
              icon={<Shapes />} disabled onDisabledPress={() => onDisabledTool?.(symbolUnavailableReason)} onClick={() => {}} />
          ) : null}
          {posteHighlight ? (
            <PosteHighlightToggle rail />
          ) : posteHighlightReason ? (
            <WorkspaceToolButton label={`${POSTE_HIGHLIGHT_WORDS.tool} · ${posteHighlightReason}`}
              icon={<Highlighter />} disabled onDisabledPress={() => onDisabledTool?.(posteHighlightReason)} onClick={() => {}} />
          ) : null}
          {alreadyTaken ? <AlreadyTakenToggle rail /> : null}
          <CountMarksToolbarTools rail unavailableReason={countMarksUnavailableReason} onDisabledPress={onDisabledTool} />
          {surfaceHref ? <WorkspaceToolLink label="Déductions de surface" icon={<SquareMinus />} href={surfaceHref}
            render={<Link href={surfaceHref} />} /> : null}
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

function PlanLayersRailWindow({ id, open, onToggle }: { id: string; open: boolean; onToggle: () => void }) {
  const layers = usePlanLayers();
  return (
    <WorkspaceRailWindow
      controls={id}
      label="Calques du plan"
      icon={<Layers />}
      open={open}
      onToggle={onToggle}
      dot={layers?.hasActiveOverlay}
      detail={layers?.hasActiveOverlay ? "Calques actifs" : undefined}
    />
  );
}

/**
 * The end rail of the detail, from 64rem: one button per window, in the order the windows stack against it. The list and
 * the item first (`main`), then the tools' own windows where the item has them (« Mesures à la main », « Repères du
 * poste »), then what frames the reading (`context`). A window the item shown does not have has no button.
 */
export function ItemDetailWindowsRail({ main, tools, calques, context }: {
  main: readonly ItemDetailWindow[];
  /** An item is shown on its plan: its tools' windows are offered as its toolbar offered them. */
  tools: boolean;
  /** The multi-poste layers window control when a plan sheet copy is shown. */
  calques?: { id: string; open: boolean; onToggle: () => void } | null;
  context: readonly ItemDetailWindow[];
}) {
  const button = ({ id, onToggle, ...rest }: ItemDetailWindow) => <WorkspaceRailWindow key={id} controls={id} onToggle={onToggle} {...rest} />;
  return (
    <WorkspaceRail label="Fenêtres">
      <WorkspaceRailGroup>{main.map(button)}</WorkspaceRailGroup>
      <WorkspaceRailGroup>{tools ? <><HandMeasuresWindowButton /><CountMarksWindowButton /></> : null}</WorkspaceRailGroup>
      <WorkspaceRailGroup>
        {calques ? <PlanLayersRailWindow {...calques} /> : null}
        {context.map(button)}
      </WorkspaceRailGroup>
    </WorkspaceRail>
  );
}
