"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";

import type { WorkspaceArea } from "@/components/workspace";
import type { PipeTraceReceipt } from "@/lib/takeoff/pipe-trace-contracts";
import { PLAN_BRING, unionBoxes, vectorGeometryBox, type PlanBox } from "@/lib/takeoff/plan-bring";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";

import { animatePlanMove, currentPlacement, type PlanPlacement } from "../item-detail/planMotion";
import { broughtView, withView, type TakeoffVectorViews } from "./AtelierVectorViews";
import type { resolveValidatedPipePath } from "./validated-pipe-path";

type VectorPage = TakeoffVectorReadingResponse["pages"][number];
/** A bring asked for a page: its focus, or a box of it (a hit of « Rechercher dans les plans »), brought once the page is shown. */
export type WorkshopAim = { pageId: string; focusKey: string; box?: PlanBox;
  /** What is aimed at is lit by its own means (a question's strokes): no outline for a moment around it. */
  lit?: boolean };

/** What the viewer draws of a geometry, so a bring aims at it: a network's centreline, a room's outline (as `missingLocation`). */
export function drawnGeometry(geometry: VectorPage["items"][number]["geometry"]) {
  return geometry.kind === "surface" ? (geometry.polygon_m?.length ?? 0) >= 6
    : geometry.kind === "network" && geometry.segments_m.some(([x0, y0, x1, y1]) => x0 !== x1 || y0 !== y1);
}

/**
 * The Atelier's brings (plan-bring.ts): the post opened or chosen (`aimed`) and the validated pipe trace the member picks
 * among the sheet's proofs are brought into the free area, the sheet moving there in one short motion from where it was
 * (or from where a move under way has it), what was brought outlined for a moment. A trace chosen is brought once its
 * path is read and checked, unless the member moved the view since; one named by the address, or a visit come back to,
 * keeps the view.
 *
 * Call it before the viewer's other layout effects that move the sheet: the motion's effect runs in the commit after a
 * bring, the page laid out where it goes.
 */
export function useWorkshopBring({ workshop, page, base, fit, fitArea, pageOffset, scale, setViews, focus, aimed, setAimed,
  moving, movedSince, visibleProof, confirmedPath }: {
  workshop: boolean;
  page: VectorPage | null;
  base: { width: number; height: number } | null;
  fit: number;
  fitArea: WorkspaceArea;
  pageOffset: { x: number; y: number };
  scale: number;
  setViews: Dispatch<SetStateAction<TakeoffVectorViews>>;
  focus: ReadonlySet<string>;
  aimed: WorkshopAim | null;
  setAimed: (value: null) => void;
  /** A programmatic move under way. */
  moving: RefObject<Animation | null>;
  /** Whether the member moved the view themselves since this time. */
  movedSince: (at: number) => boolean;
  visibleProof: PipeTraceReceipt | null;
  confirmedPath: ReturnType<typeof resolveValidatedPipePath> | null;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const motion = useRef<PlanPlacement | null>(null);
  const [outlined, setOutlined] = useState<{ pageId: string; box: PlanBox; serial: number } | null>(null);
  // In the commit after a bring, the page is laid out where it goes and moves there from where it was; a bring's own
  // commit (its layout not changed yet) leaves the move for the next one.
  useLayoutEffect(() => {
    const from = motion.current;
    if (!from) return;
    motion.current = null;
    moving.current?.cancel();
    moving.current = animatePlanMove(sheet.current, from, { x: pageOffset.x, y: pageOffset.y, scale });
  });
  const bringInto = useCallback((target: VectorPage, box: PlanBox | null, broughtFor: string, lit = false) => {
    if (!box || !base || !(fitArea.width > 0) || !(fitArea.height > 0)) return;
    motion.current = (moving.current?.playState === "running" ? currentPlacement(sheet.current, scale) : null)
      ?? { x: pageOffset.x, y: pageOffset.y, scale };
    setViews((current) => withView(current, target.id, () => broughtView({ box, base, fit, area: fitArea, broughtFor })));
    setOutlined((value) => lit ? null : ({ pageId: target.id, box, serial: (value?.serial ?? 0) + 1 }));
  }, [base, fit, fitArea, moving, pageOffset.x, pageOffset.y, scale, setViews]);
  useLayoutEffect(() => {
    if (!aimed || !page || aimed.pageId !== page.id || !base || !(fitArea.width > 0) || !(fitArea.height > 0)) return;
    setAimed(null);
    // Only what the viewer draws is brought to (a network's centreline, a room's outline), as `missingLocation` reads it.
    bringInto(page, aimed.box ?? unionBoxes(page.items.filter((item) => focus.has(item.takeoff_item_id) && drawnGeometry(item.geometry))
      .map((item) => vectorGeometryBox(item.geometry, page.reading))), aimed.focusKey, aimed.lit);
  }, [aimed, page, base, fitArea.width, fitArea.height, bringInto, focus, setAimed]);
  const receiptChosen = useRef<{ id: string; at: number } | null>(null);
  useLayoutEffect(() => {
    const id = visibleProof?.id ?? null;
    // Chosen by the member and not moved past since (its path is read and checked first, which takes a while).
    if (!id || id !== receiptChosen.current?.id || movedSince(receiptChosen.current.at) || !workshop || !page || !base
      || !(fitArea.width > 0) || !confirmedPath || !visibleProof) return;
    receiptChosen.current = null;
    const perPoint = pointsToMetres(1, visibleProof.scale.denominator);
    const [width, height] = page.reading.size_pt;
    bringInto(page, unionBoxes(confirmedPath.map(({ segment_m: [x0, y0, x1, y1] }) => ({ x0: Math.min(x0, x1) / perPoint / width,
      y0: Math.min(y0, y1) / perPoint / height, x1: Math.max(x0, x1) / perPoint / width, y1: Math.max(y0, y1) / perPoint / height }))),
    `parcours:${id}`);
  });
  useEffect(() => {
    if (!outlined) return;
    const timer = window.setTimeout(() => setOutlined((value) => (value === outlined ? null : value)), PLAN_BRING.outlineMs);
    return () => window.clearTimeout(timer);
  }, [outlined]);
  /** The member picks a proof among the sheet's (null: none): it is brought once its path is read. */
  const chooseReceipt = useCallback((id: string | null) => {
    receiptChosen.current = id ? { id, at: performance.now() } : null;
  }, []);
  return { sheet, outlined, chooseReceipt };
}
