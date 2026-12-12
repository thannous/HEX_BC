"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { distanceToPlanTrace, screenToleranceInPoints, toPagePoint } from "@/lib/takeoff/plan-traces/geometry";
import { handPickTolerancePx, type HandMeasurePointer } from "@/lib/takeoff/plan-traces/hand-measures";

import { HandTipContext, type HandTip } from "./handMeasuresContext";
import { sameTrace, type useHandFollow } from "./useHandFollow";

/** Keep the changing pointer below the main context. A page or tool change discards the old tip without
 * remounting the workspace (including its PDF). The next point is still resolved from the actual tap or lift. */
export function HandTipScope({ owner, read, previewAt, pageSize, scaleNow, children }: {
  pageSize?: { width: number; height: number };
  owner: string | null;
  read: (point: PlanTracePoint | null, by: HandMeasurePointer, points: PlanTracePoint[] | null) => HandTip;
  previewAt: ReturnType<typeof useHandFollow>["previewAt"] | null;
  scaleNow: () => number;
  children: ReactNode;
}) {
  const [tip, setTip] = useState<{ owner: string; point: PlanTracePoint; by: HandMeasurePointer } | null>(null);
  if (tip && tip.owner !== owner) setTip(null);
  // Following reads the exact pick at every pointer position, but its consumers
  // only draw a polyline. Do not publish a blank tip between identical answers.
  const scope = useMemo(() => ({ owner, previewAt }), [owner, previewAt]);
  const active = useRef(scope);
  const pending = useRef<(() => void) | undefined>(undefined);
  const [answer, setAnswer] = useState<{
    scope: typeof scope; tolerance: number; points: PlanTracePoint[];
  } | null>(null);
  useLayoutEffect(() => {
    active.current = scope;
    return () => {
      pending.current?.();
      pending.current = undefined;
    };
  }, [scope]);
  // A stroke index arriving must not cancel a queued snap for a different tool.
  const moveTip = useCallback((point: PlanTracePoint | null, by: HandMeasurePointer = "mouse") => {
    setTip(owner && point ? { owner, point, by } : null);
  }, [owner]);
  const moveFollow = useCallback((point: PlanTracePoint | null) => {
    if (active.current !== scope) return;
    pending.current?.();
    pending.current = undefined;
    if (!previewAt || !point || !owner || !pageSize) {
      setAnswer(null);
      return;
    }
    const tolerance = screenToleranceInPoints(handPickTolerancePx("mouse"), scaleNow());
    // Drop a trace as soon as the pointer leaves it. Proximity is only a guard
    // while waiting for the worker, never a shortcut for the pick at a junction.
    setAnswer(prior => prior?.scope === scope && prior.tolerance === tolerance &&
      distanceToPlanTrace({ kind: "length", points: prior.points }, toPagePoint(point, pageSize), pageSize) <= tolerance
      ? prior : null);
    pending.current = previewAt(point, tolerance, points => {
      if (active.current !== scope) return;
      setAnswer(prior => !points ? null : prior?.scope === scope && prior.tolerance === tolerance && sameTrace(prior.points, points)
        ? prior : { scope, tolerance, points });
    });
  }, [owner, pageSize, previewAt, scaleNow, scope]);
  // A stationary pointer can already be on the plan when its strokes arrive.
  // Consume that last tip just once, and never replay it after leaving the tool.
  useLayoutEffect(() => {
    if (previewAt && tip && tip.owner === owner) {
      moveFollow(tip.point);
      setTip(null);
    }
  }, [moveFollow, owner, previewAt, tip]);
  if (answer && answer.scope !== scope) setAnswer(null);
  // A queued animation frame still belongs to the same page and tool if
  // loading finishes or the frame's scale reader is replaced in the meantime.
  const latest = useRef(previewAt ? moveFollow : moveTip);
  useLayoutEffect(() => { latest.current = previewAt ? moveFollow : moveTip; }, [moveFollow, moveTip, previewAt]);
  const hover = useCallback((point: PlanTracePoint | null, by: HandMeasurePointer = "mouse") => {
    if (active.current.owner === owner) latest.current(point, by);
  }, [owner]);
  const shown = !previewAt && tip?.owner === owner ? tip : null;
  const points = previewAt && answer?.scope === scope &&
    answer.tolerance === screenToleranceInPoints(handPickTolerancePx("mouse"), scaleNow()) ? answer.points : null;
  return <HandTipContext.Provider value={{ ...read(shown?.point ?? null, shown?.by ?? "mouse", points), hover }}>
    {children}
  </HandTipContext.Provider>;
}
