"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ToolbarButton, ToolbarGroup, ToolbarLink } from "@ui-sdk/react/toolbar";
import { ArrowLeft, Maximize2, Minus, Plus, Shapes } from "lucide-react";

import { CountMarksToolbarTools } from "@/components/takeoff/count-marks/CountMarksTools";
import { CountSymbolSearchTools } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { HandMeasuresStrokeCard, HandMeasuresToolbarTools } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import { ItemDetailPlanPages, SYMBOL_TOOL_KEY, type ItemDetailPlan } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { Breadcrumbs, type BreadcrumbItem } from "@/components/layout/breadcrumbs";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { WorkspaceStrip, WorkspaceTabs, WorkspaceToolAction, WorkspaceToolbar, WorkspaceToolButton } from "@/components/workspace";
import type { ItemDetailLine, ItemDetailPlanChoice } from "@/lib/takeoff/item-detail";
import { ITEM_DETAIL_OUTCOME_LABELS } from "@/lib/takeoff/item-detail-labels";
import { ITEM_UNIT_STATE_LABELS, formatItemQuantity } from "@/lib/takeoff/item-table-labels";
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
  return answer ? ITEM_DETAIL_OUTCOME_LABELS[answer.outcome] : ITEM_UNIT_STATE_LABELS[reading.unit];
}

/**
 * The item's plans as the workspace's tabs, the plan shown selected: each plan a reading answered (its own quantity, or
 * its outcome), then the plans of the dossier still to measure. From an earlier reading none is selected, so its plan's
 * tab opens its current reading. A review shows its one plan.
 */
export function ItemDetailPlanTabs({ line, choice, planNames, shownName, review, plan, onPlan }: {
  line: ItemDetailLine | null;
  choice: ItemDetailPlanChoice;
  planNames: Record<string, string>;
  /** The name of the plan shown, as its resolution gives it. */
  shownName: string | null;
  /** A review of one analysis on one plan: that plan, its name. */
  review?: { planKey: string; planName: string | null } | null;
  plan: ItemDetailPlan;
  onPlan: (planKey: string, jobId: string | null) => void;
}) {
  const earlier = choice.kind === "reading" && !choice.current;
  // A plan opened by its dossier piece is that plan: its tab is selected, so choosing it does not open it again.
  const shown = choice.kind === "reading" || choice.kind === "dossier" ? choice.planKey
    : choice.kind === "source" ? choice.documentId : null;
  const tabs: PlanTab[] = review ? [{ value: review.planKey, label: shownName ?? review.planName ?? "Plan de l’analyse", jobId: null }] : line ? [
    ...line.readings.map((entry) => ({
      value: entry.planKey, jobId: entry.answer?.jobId ?? null,
      label: [entry.planName, entry.location, entry.sent ? "envoyé" : null, readingWord(entry)].filter(Boolean).join(" · "),
    })),
    ...line.remeasurePlans.filter((key) => !line.readings.some((entry) => entry.planKey === key)).map((key) => ({
      value: key, jobId: null, label: `${planNames[key] ?? (key === shown && shownName ? shownName : "Plan du dossier")} · À mesurer`,
    })),
  ] : [];
  return (
    <>
      {tabs.length ? (
        <WorkspaceTabs label="Plans du poste" tabs={tabs.map(({ value, label }) => ({ value, label }))}
          value={review ? review.planKey : earlier ? null : shown}
          onValueChange={(value) => {
            const tab = tabs.find((entry) => entry.value === value);
            if (tab && !review) onPlan(tab.value, tab.jobId);
          }} />
      ) : null}
      {plan.view && plan.onPage && (plan.pageChoices.length > 1 || (plan.pageCount ?? 1) > 1)
        ? <ItemDetailPlanPages plan={plan} className={cn(styles.floating, styles.pages)} /> : null}
    </>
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

/**
 * The strip at the top end: the way back to the items, the item's place in the list, the review's reading and its
 * send. The screen's heading is in it, only read from 64rem, where the trail before the tabs names the page.
 */
export function ItemDetailStrip({ title, onBack, backLabel = "Revenir aux postes", position, reading, action }: {
  title: string;
  onBack: () => void;
  backLabel?: string;
  position: { index: number; total: number } | null;
  /** The reading under review (its plan's location, its date). */
  reading?: string | null;
  action?: ReactNode;
}) {
  return (
    <WorkspaceStrip label={<>
      <h1 className="lg:sr-only">{title}</h1>
      {reading ? <><span aria-hidden="true" className="lg:hidden"> · </span><span title={reading}>{reading}</span></> : null}
    </>}>
      <Button size="sm" variant="ghost" className="order-first shrink-0" onClick={onBack}>
        <ArrowLeft aria-hidden="true" className="size-4" /><span className="max-xl:sr-only">{backLabel}</span>
      </Button>
      {position ? <span className="typo-data shrink-0 whitespace-nowrap px-2 text-muted-foreground">Poste {position.index + 1} sur {position.total}</span> : null}
      {action ? <span className="shrink-0">{action}</span> : null}
    </WorkspaceStrip>
  );
}

/**
 * The plan's toolbar: the zoom (« Ajuster » fits the page in what the panels leave free), then the hand measures' set
 * (worded where it fits), the marks' and the symbol search's commands, the surface deductions when the plan has one, and
 * the page being drawn. The symbol search's own commands and messages, and the stroke in progress's controls, sit on cards above it
 * (kept in « Plan seul » with the toolbar).
 */
export function ItemDetailPlanToolbar({ plan, surfaceHref }: { plan: ItemDetailPlan; surfaceHref: string | null }) {
  return (
    <div className={styles.stack}>
      {/* One slot at the bottom of the plan: the search card, or « Symboles identiques »'s bar while that tool is engaged. */}
      <div ref={plan.attach.barSlot} className={styles.barSlot} />
      {/* Hidden, not unmounted, while the bar holds the slot: the search keeps its state (folded or open). */}
      <div className={cn(styles.floating, styles.symbolTools)} hidden={plan.symbolTool.engaged}><CountSymbolSearchTools /></div>
      <HandMeasuresStrokeCard className={cn(styles.floating, styles.handCard)} />
      <WorkspaceToolbar label="Outils du plan">
        <ToolbarGroup aria-label="Zoom du plan" className="flex items-center gap-1">
          <WorkspaceToolButton label="Zoom arrière" icon={<Minus />} onClick={plan.zoomOut} />
          <ToolbarButton className={styles.zoomReset} onClick={plan.zoomReset}>100 %</ToolbarButton>
          <WorkspaceToolButton label="Zoom avant" icon={<Plus />} onClick={plan.zoomIn} />
          <WorkspaceToolButton label="Ajuster" icon={<Maximize2 />} onClick={plan.fit} />
          {plan.symbolTool.available ? <WorkspaceToolAction icon={<Shapes aria-hidden="true" />} shortcut={SYMBOL_TOOL_KEY}
            pressed={plan.symbolTool.engaged} compactLabel onClick={plan.symbolTool.toggle}>Symboles identiques</WorkspaceToolAction> : null}
        </ToolbarGroup>
        <HandMeasuresToolbarTools />
        <CountMarksToolbarTools />
        {surfaceHref ? <ToolbarLink className={styles.surfaceLink} render={<Link href={surfaceHref} />}>Déductions de surface</ToolbarLink> : null}
        <span className={styles.spinner}>{plan.rendering ? <Spinner aria-label="Rendu du plan" className="size-4" /> : null}</span>
      </WorkspaceToolbar>
    </div>
  );
}
