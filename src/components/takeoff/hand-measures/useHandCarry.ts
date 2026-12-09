"use client";

import { useEffect, useRef } from "react";

import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { DrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";
import { screenToleranceInPoints, toPagePoint, type PlanPagePoint } from "@/lib/takeoff/plan-traces/geometry";
import { handPickTolerancePx } from "@/lib/takeoff/plan-traces/hand-measures";

import type { HandTool } from "./handMeasuresContext";

/**
 * What a poste chosen in « Postes compatibles » (PostePreselection.tsx) opens with: what the member pointed on the plan
 * before choosing it, on the same page of the same copy. « Suivre un trait » on again with the run selected again where it
 * was tapped, or « Tracer » on again with the stroke in progress. Never taken nor saved: « Prendre ce parcours » and
 * « Terminer » stay the member's, with every guard they have (a run this poste already measures is said so).
 */
export type HandCarry = {
  /** One per choice: applied once. */
  key: string;
  itemId: string;
  /** The copy of the plan (its logical id and content), and the page. */
  plan: string;
  page: number;
  tool: "follow" | "trace";
  /** « Suivre un trait »: where the run was selected, normalised; null for a printed label tapped (the tool alone). */
  anchor: PlanTracePoint | null;
  /** « Suivre un trait » on a pipe drawn by its two faces: its axis (true) or its face (false, « Prendre le bord »). */
  useAxis?: boolean;
  /** « Tracer »: the stroke in progress, normalised. */
  points: readonly PlanTracePoint[];
};

type Select = (point: PlanPagePoint, tolerance: number, useAxis?: boolean) => { kind: "selected" } | { kind: "take" } | { kind: "said"; sentence: string } | null;

/**
 * Applies a carry once the chosen poste's tracés are read and it may draw there: the tool first (a page asking its scale
 * first keeps that: nothing is carried then), then, the page's strokes read, the selection or the stroke.
 */
export function useHandCarry({ carry, itemId, plan, page, ready, tool, setTool, index, strokesRefused, select, scale, layDraft, say, onCarried }: {
  carry: HandCarry | null; itemId: string; plan: string | null; page: number; ready: boolean; tool: HandTool | null;
  setTool: (tool: HandTool) => void; index: DrawnSelectionIndex | null; strokesRefused: boolean; select: Select; scale: number;
  layDraft: (points: PlanTracePoint[]) => void; say: (text: string) => void; onCarried?: (key: string) => void;
}) {
  const armed = useRef<string | null>(null);
  const done = useRef<string | null>(null);
  useEffect(() => {
    if (!carry || done.current === carry.key || carry.itemId !== itemId || carry.plan !== plan || carry.page !== page || !ready) return;
    const finish = () => {
      done.current = carry.key;
      onCarried?.(carry.key);
    };
    if (armed.current !== carry.key) {
      armed.current = carry.key;
      setTool(carry.tool);
      return;
    }
    if (tool !== carry.tool) return finish();
    if (carry.tool === "trace") {
      layDraft([...carry.points]);
      return finish();
    }
    if (!carry.anchor || strokesRefused) return finish();
    if (!index) return;
    // The face or the axis as the member chose it, never the default pick replayed from the point alone.
    const outcome = select(toPagePoint(carry.anchor, index.strokes.pageSize), screenToleranceInPoints(handPickTolerancePx("mouse"), scale),
      carry.useAxis);
    if (outcome?.kind === "said") say(outcome.sentence);
    finish();
  }, [carry, index, itemId, layDraft, onCarried, page, plan, ready, say, scale, select, setTool, strokesRefused, tool]);
}
