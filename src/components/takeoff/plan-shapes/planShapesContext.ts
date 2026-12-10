"use client";

import { createContext, useContext } from "react";

import type { PlanShapeBox, PlanShapeKind, PlanShapesView, PlanShapeView } from "@/lib/takeoff/plan-shapes/contracts";
import type { PlanShapePageSize } from "@/lib/takeoff/plan-shapes/geometry";
import type { PdfPageRotation } from "@/lib/takeoff/pdf-page-geometry";

/**
 * What the shapes' scope (PlanShapesScope) shares with its layer on the plan, its tool and its card: the circles,
 * diamonds and rectangles an estimator poses on the plan to mark what to measure or create as a poste (plan-shapes).
 */

/** The page the plan shows, as the layer reports it: only what a pan or a zoom leaves as it is. */
export type PlanShapesFrame = {
  page: number;
  size: PlanShapePageSize;
  geometry: { viewBox: readonly [number, number, number, number]; rotation: PdfPageRotation; userUnit: number } | null;
  /** Screen pixels per page point, now. */
  scale: () => number;
};

export type PlanShapesNotice = {
  text: string;
  tone: "neutral" | "success" | "danger";
  /** « Annuler »: removes the shape just posed. */
  undo?: string;
  /** « Rétablir »: poses again, under a new identity, the shape just removed. */
  restore?: Pick<PlanShapeView, "kind" | "box" | "label" | "itemId">;
  /** « Nommer »: the shape just posed, to give it a label. */
  name?: string;
};

export type PlanShapesStatus = "none" | "loading" | "ready" | "error" | "refused";

export type PlanShapesContextValue = {
  /** « none »: no copy of a plan on which shapes may lie is shown (the tool says why, `unavailable`). */
  status: PlanShapesStatus;
  itemId: string | null;
  page: number;
  view: PlanShapesView | null;
  /** The live shapes of the page shown that the poste shown sees: « à rattacher » and its own (visiblePlanShapes). */
  shapes: PlanShapeView[];
  /** Why the tool cannot pose a shape now, or null when it can. */
  unavailable: string | null;
  canEdit: boolean;
  /** Whether a shape no longer changes: linked to a poste whose plan was sent to the estimate. */
  frozen: (shape: PlanShapeView) => boolean;
  /** Whether a shape is « à rattacher »: no poste, or a poste removed from the list. */
  unlinked: (shape: PlanShapeView) => boolean;
  frame: PlanShapesFrame | null;
  setFrame: (frame: PlanShapesFrame | null) => void;
  tool: boolean;
  setTool: (on: boolean) => void;
  /** Whether another tool has the plan (a hand measure, a mark's placement): the shapes then take no pointer. */
  planTaken: boolean;
  kind: PlanShapeKind;
  setKind: (kind: PlanShapeKind) => void;
  /** Poses a shape of the kind chosen, « à rattacher », on the page shown. */
  pose: (box: PlanShapeBox) => void;
  selectedId: string | null;
  /** Whether the shape was selected to be named: its card takes the keyboard on its label. */
  naming: boolean;
  select: (id: string | null, options?: { naming?: boolean }) => void;
  remove: (id: string) => void;
  /** Gives a shape its label (null clears it); true once written. */
  rename: (id: string, label: string | null) => Promise<boolean>;
  busy: boolean;
  notice: PlanShapesNotice | null;
  /** Says a word on the card (and to assistive tech). */
  inform: (text: string) => void;
  dismissNotice: () => void;
  /** The notice's « Annuler » or « Rétablir ». */
  undoNotice: () => void;
  /** Reads the shapes again (« Réessayer » after a failed read). */
  retry: () => void;
};

export const PlanShapesContext = createContext<PlanShapesContextValue | null>(null);

/** The shapes of the plan shown, or null outside their scope. */
export function usePlanShapes() {
  return useContext(PlanShapesContext);
}
