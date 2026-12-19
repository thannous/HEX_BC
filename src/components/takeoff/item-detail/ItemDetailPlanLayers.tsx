"use client";

import { Layers } from "lucide-react";

import { AnnotationLayers } from "@/components/takeoff/plan-annotations/AnnotationTools";
import { PlanLayersPanel } from "@/components/takeoff/plan-layers/PlanLayersPanel";
import { usePlanLayers } from "@/components/takeoff/plan-layers/PlanLayersScope";
import type { WorkspaceInsets } from "@/components/takeoff/workshop/useWorkspaceFreeArea";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";

import styles from "./item-detail.module.css";

/** The least room kept between the button and the plan's edges, where no floating part stands there. */
const EDGE = 8;

/**
 * « Calques du plan » on the plan itself, as a map offers its layers: a square button at the bottom left of what the
 * floating parts leave free (`insets`: beside the tools' rail, above the bottom bars), its card above it with the layers
 * of the sheet shown (PlanLayersPanel: the other postes, the rooms, what each shows). A dot on it tells that a layer of
 * other postes or rooms is shown. Échap or a press outside closes the card and gives the focus back to the button.
 * The screen holds `open`: the layers' scope reads what the sheet holds while the card is open.
 */
export function ItemDetailPlanLayers({ open, onOpenChange, insets, onOpenItem }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  insets: WorkspaceInsets;
  onOpenItem?: (itemId: string) => void;
}) {
  const layers = usePlanLayers();
  const active = layers?.hasActiveOverlay === true;
  return (
    <div className={styles.layersCorner} data-workspace-canvas-control="" style={{ left: Math.max(insets.left, EDGE), bottom: Math.max(insets.bottom, EDGE) }}>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger render={<Button variant="outline" />} className={styles.layersButton} data-testid="poste-detail-calques"
          aria-label={active ? "Calques du plan · calques actifs" : "Calques du plan"}>
          <Layers aria-hidden="true" />
          <span aria-hidden="true">Calques</span>
          {active ? <span aria-hidden="true" className={styles.layersDot} /> : null}
        </PopoverTrigger>
        <PopoverContent side="top" align="start" sideOffset={8} collisionPadding={16} data-testid="poste-detail-calques-carte"
          className="max-h-(--available-height) w-80 max-w-[calc(100vw-2rem)] gap-2 overflow-y-auto overscroll-contain p-4 motion-reduce:animate-none">
          <PopoverTitle>Calques du plan</PopoverTitle>
          <AnnotationLayers />
          <PlanLayersPanel onOpenItem={onOpenItem} />
        </PopoverContent>
      </Popover>
    </div>
  );
}
