"use client";

import { useId, useLayoutEffect, useMemo, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { planDrawnArea } from "@/components/takeoff/item-detail/usePlanLiveView";
import type { IdenticalSymbolOccurrence } from "@/lib/takeoff/identical-symbols-contracts";
import { IDENTICAL_SYMBOLS_COLOR_TOKENS, type IdenticalSymbolsDisplay } from "@/lib/takeoff/identical-symbols-display";
import { identicalSymbolRing } from "@/lib/takeoff/identical-symbols-view";

import styles from "./IdenticalSymbols.module.css";

/** Around a copy, at least this many pixels; a ring never smaller than this many, so a small symbol stays findable. */
const WINDOW_PAD_PX = 4;
const RING_MIN_PX = 16;

/**
 * Above this many boxes in sight, the backdrop's windows and the recolouring are left out: the rings alone are drawn, so a
 * page of thousands of elements pans without rebuilding a mask of thousands of holes. Zoomed in, the backdrop comes back.
 */
export const HIGHLIGHT_WINDOWS_AT_MOST = 400;

/** The test ids of a highlight's drawing, of each ring, and of its recolouring: each viewer names its own. */
export type HighlightIds = { drawing: string; ring: string; colour: string };
const NONE: readonly never[] = [];
const IDENTICAL_SYMBOLS_IDS: HighlightIds = { drawing: "symboles-identiques-surlignage", ring: "symbole-identique",
  colour: "symboles-identiques-couleur" };

/** What is highlighted: a box of the page; a legend's copy and a doubtful one are shown apart (dashed), never counted. */
type Highlighted = Pick<IdenticalSymbolOccurrence, "box">;

/**
 * The page drawn by a frame, in its pixels, the part of it the frame shows, and the part a highlight draws: around the
 * frame too (planDrawnArea), which a pan shows before the view is drawn again.
 */
export function highlightedPage(frame: Pick<ItemDetailPageFrame, "size" | "scale" | "offset" | "frame">) {
  const width = frame.size.width * frame.scale, height = frame.size.height * frame.scale;
  const part = (seen: { frame: { width: number; height: number }; offset: { x: number; y: number } }) => {
    const x = Math.max(0, -seen.offset.x), y = Math.max(0, -seen.offset.y);
    return { x, y, width: Math.min(width, seen.frame.width - seen.offset.x) - x, height: Math.min(height, seen.frame.height - seen.offset.y) - y };
  };
  return { page: { width, height }, visible: part(frame), around: part(planDrawnArea(frame)) };
}

/**
 * The copies of a symbol over the page drawn, in its pixels (it pans and zooms with the page): the backdrop, a window
 * around each copy, the rings, the current copy's number. Only what lies in `visible` (pixels of the page) is drawn: the
 * backdrop covers what is seen, not a whole sheet at a high zoom.
 *
 * The backdrop is the member's (identical-symbols-display.ts): « Voile sombre » lays ink over the plan; « Plan estompé »
 * lays the paper over it, and repaints the dark strokes of each counted copy's window in the colour. That repaint is a
 * layer of the colour blended with `lighten` over the canvas drawn below (the page's sheet holds both): black becomes the
 * colour, the paper stays white. It needs no geometry of the symbol, so a scan's copies take it too. Blended in the
 * sheet's order, it would also repaint what other layers draw over the plan (count marks, search candidates, measured
 * geometry): its layer is therefore laid in the sheet right after the plan's canvases, below every other layer, whatever
 * the viewer (poste detail, Atelier, quantity review). Clipped to the page: past its edge the colour has nothing to blend. The legend's copies
 * keep their strokes: shown, never counted.
 *
 * « Surbrillance du poste » (PosteHighlightLayer) draws a poste's located elements with it, the same way: `ids` names
 * each drawing apart.
 */
export function IdenticalSymbolsHighlight({ counted, legend, doubtful = NONE, current, page, visible, around = visible, appearKey,
  display, ids = IDENTICAL_SYMBOLS_IDS }: {
  counted: readonly Highlighted[];
  legend: readonly Highlighted[];
  /** Copies asked, not counted (symbol-doubts.ts): dashed in the colour, visited after the counted, numbered after them. */
  doubtful?: readonly Highlighted[];
  current: number;
  /** The page drawn, in pixels. */
  page: { width: number; height: number };
  visible: { x: number; y: number; width: number; height: number };
  /** What is drawn: the part shown and around it (highlightedPage), the part shown alone by default. */
  around?: { x: number; y: number; width: number; height: number };
  /** Changes with each new answer: its copies appear with one short emphasis. */
  appearKey: string;
  display: IdenticalSymbolsDisplay;
  ids?: HighlightIds;
}) {
  // An id usable in url(#…) as is.
  const mask = `symboles-identiques-${useId().replace(/[^\w-]/g, "")}`;
  // The highlight's own drawing, laid in the page's sheet; the recolouring's layer, just above the sheet's canvases.
  const [drawn, setDrawn] = useState<SVGSVGElement | null>(null);
  const [underLayers, setUnderLayers] = useState<HTMLElement | null>(null);
  const recolouring = display.backdrop === "fade";
  useLayoutEffect(() => {
    const sheet = drawn?.parentElement;
    const lastCanvas = sheet ? [...sheet.children].filter((child) => child instanceof HTMLCanvasElement).at(-1) : undefined;
    if (!recolouring || !lastCanvas) return;
    const slot = document.createElement("div");
    slot.className = styles.underLayers;
    lastCanvas.after(slot);
    setUnderLayers(slot);
    return () => { slot.remove(); setUnderLayers(null); };
  }, [drawn, recolouring]);
  // The rings, in pixels of the page drawn: computed again on a zoom (or new boxes), never on a pan.
  const { width: pageWidth, height: pageHeight } = page;
  const rings = useMemo(() => {
    const ring = (occurrence: Highlighted) => identicalSymbolRing(occurrence.box, { width: pageWidth, height: pageHeight },
      { pad: WINDOW_PAD_PX, min: RING_MIN_PX });
    return [
      ...counted.map((occurrence, index) => ({ box: ring(occurrence), index, legend: false, doubtful: false, key: `c${index}` })),
      ...doubtful.map((occurrence, index) => ({ box: ring(occurrence), index: counted.length + index, legend: false, doubtful: true,
        key: `d${index}` })),
      ...legend.map((occurrence, index) => ({ box: ring(occurrence), index: -1, legend: true, doubtful: false, key: `l${index}` })),
    ];
  }, [counted, doubtful, legend, pageHeight, pageWidth]);
  const within = (area: typeof visible, box: (typeof rings)[number]["box"]) => box.x + box.width >= area.x
    && box.x <= area.x + area.width && box.y + box.height >= area.y && box.y <= area.y + area.height;
  const shown = rings.filter(({ box, index }) => within(around, box) || index === current);
  // Crowded is said of what is in sight: the rings drawn around it change nothing.
  const crowded = rings.filter(({ box, index }) => within(visible, box) || index === current).length > HIGHLIGHT_WINDOWS_AT_MOST;
  if (!(around.width > 0) || !(around.height > 0)) return null;
  const placed = { left: around.x, top: around.y, "--identical-symbols-color": IDENTICAL_SYMBOLS_COLOR_TOKENS[display.color] } as CSSProperties;
  const viewBox = `${around.x} ${around.y} ${around.width} ${around.height}`;
  return (<>
    {recolouring && underLayers && !crowded ? createPortal(
      <svg aria-hidden="true" data-testid={ids.colour} className={`${styles.highlight} ${styles.recolour}`}
        style={placed} width={around.width} height={around.height} viewBox={viewBox}>
        {shown.filter(({ legend: inLegend, doubtful: asked }) => !inLegend && !asked).map(({ box, key }) => {
          const x = Math.max(0, box.x), y = Math.max(0, box.y);
          const width = Math.min(page.width, box.x + box.width) - x, height = Math.min(page.height, box.y + box.height) - y;
          return width > 0 && height > 0
            ? <rect key={key} className={styles.tint} x={x} y={y} width={width} height={height} rx={box.radius} /> : null;
        })}
      </svg>, underLayers) : null}
    <svg ref={setDrawn} aria-hidden="true" data-testid={ids.drawing} key={appearKey}
      data-backdrop={display.backdrop} data-intensity={display.intensity} data-crowded={crowded ? "" : undefined}
      className={`${styles.highlight} ${styles.appear}`} style={placed}
      width={around.width} height={around.height} viewBox={viewBox}>
      {crowded ? null : <><defs>
        {/* The mask's luminance, not a colour shown: the veil is laid where it is white, the windows are black. */}
        <mask id={mask} maskUnits="userSpaceOnUse" x={around.x} y={around.y} width={around.width} height={around.height}>
          <rect fill="white" x={around.x} y={around.y} width={around.width} height={around.height} />
          {shown.map(({ box, key }) => <rect key={key} fill="black" x={box.x} y={box.y} width={box.width}
            height={box.height} rx={box.radius} />)}
        </mask>
      </defs>
      <rect className={styles.veil} x={around.x} y={around.y} width={around.width} height={around.height} mask={`url(#${mask})`} /></>}
      {/* Keyed by the copy, not its place: a zoom moves the rings without replaying their emphasis. */}
      {shown.map(({ box, index, legend: inLegend, doubtful: asked, key }) => (
        // The tapped symbol (the first copy) is ringed at once; the others arrive just after it.
        <g key={key} data-testid={ids.ring} className={index === 0 ? undefined : styles.later}
          data-legend={inLegend ? "" : undefined} data-doubtful={asked ? "" : undefined} data-current={index === current ? "" : undefined}>
          <rect className={styles.halo} x={box.x} y={box.y} width={box.width} height={box.height} rx={box.radius} />
          <rect className={styles.ring} data-legend={inLegend ? "" : undefined} data-doubtful={asked ? "" : undefined}
            data-current={index === current ? "" : undefined} x={box.x} y={box.y} width={box.width} height={box.height} rx={box.radius} />
          {index === current ? <>
            <circle className={styles.badge} cx={box.x + box.width} cy={box.y} r={9} />
            <text className={styles.badgeText} x={box.x + box.width} y={box.y}>{index + 1}</text>
          </> : null}
        </g>
      ))}
    </svg>
  </>);
}
