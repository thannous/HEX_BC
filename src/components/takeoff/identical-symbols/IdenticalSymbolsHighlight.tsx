"use client";

import { useId, type CSSProperties } from "react";

import type { IdenticalSymbolOccurrence } from "@/lib/takeoff/identical-symbols-contracts";
import { IDENTICAL_SYMBOLS_COLOR_TOKENS, type IdenticalSymbolsDisplay } from "@/lib/takeoff/identical-symbols-display";
import { identicalSymbolRing } from "@/lib/takeoff/identical-symbols-view";

import styles from "./IdenticalSymbols.module.css";

/** Around a copy, at least this many pixels; a ring never smaller than this many, so a small symbol stays findable. */
const WINDOW_PAD_PX = 4;
const RING_MIN_PX = 16;

/**
 * The copies of a symbol over the page drawn, in its pixels (it pans and zooms with the page): the backdrop, a window
 * around each copy, the rings, the current copy's number. Only what lies in `visible` (pixels of the page) is drawn: the
 * backdrop covers what is seen, not a whole sheet at a high zoom.
 *
 * The backdrop is the member's (identical-symbols-display.ts): « Voile sombre » lays ink over the plan; « Plan estompé »
 * lays the paper over it, and repaints the dark strokes of each counted copy's window in the colour. That repaint is a
 * layer of the colour blended with `lighten` over the canvas drawn below (the page's sheet holds both): black becomes the
 * colour, the paper stays white. It needs no geometry of the symbol, so a scan's copies take it too. The legend's copies
 * keep their strokes: shown, never counted.
 */
export function IdenticalSymbolsHighlight({ counted, legend, current, page, visible, appearKey, display }: {
  counted: readonly IdenticalSymbolOccurrence[];
  legend: readonly IdenticalSymbolOccurrence[];
  current: number;
  /** The page drawn, in pixels. */
  page: { width: number; height: number };
  visible: { x: number; y: number; width: number; height: number };
  /** Changes with each new answer: its copies appear with one short emphasis. */
  appearKey: string;
  display: IdenticalSymbolsDisplay;
}) {
  // An id usable in url(#…) as is.
  const mask = `symboles-identiques-${useId().replace(/[^\w-]/g, "")}`;
  const ring = (occurrence: IdenticalSymbolOccurrence) => identicalSymbolRing(occurrence.box, page, { pad: WINDOW_PAD_PX, min: RING_MIN_PX });
  const seen = (box: ReturnType<typeof ring>) => box.x + box.width >= visible.x && box.x <= visible.x + visible.width
    && box.y + box.height >= visible.y && box.y <= visible.y + visible.height;
  const shown = [
    ...counted.map((occurrence, index) => ({ box: ring(occurrence), index, legend: false, key: `c${index}` })),
    ...legend.map((occurrence, index) => ({ box: ring(occurrence), index: -1, legend: true, key: `l${index}` })),
  ].filter(({ box, index }) => seen(box) || index === current);
  if (!(visible.width > 0) || !(visible.height > 0)) return null;
  const placed = { left: visible.x, top: visible.y, "--identical-symbols-color": IDENTICAL_SYMBOLS_COLOR_TOKENS[display.color] } as CSSProperties;
  const viewBox = `${visible.x} ${visible.y} ${visible.width} ${visible.height}`;
  return (<>
    {display.backdrop === "fade" ? (
      <svg aria-hidden="true" data-testid="symboles-identiques-couleur" className={`${styles.highlight} ${styles.recolour}`}
        style={placed} width={visible.width} height={visible.height} viewBox={viewBox}>
        {shown.filter(({ legend: inLegend }) => !inLegend).map(({ box, key }) => <rect key={key} className={styles.tint}
          x={box.x} y={box.y} width={box.width} height={box.height} rx={box.radius} />)}
      </svg>
    ) : null}
    <svg aria-hidden="true" data-testid="symboles-identiques-surlignage" key={appearKey}
      data-backdrop={display.backdrop} data-intensity={display.intensity}
      className={`${styles.highlight} ${styles.appear}`} style={placed}
      width={visible.width} height={visible.height} viewBox={viewBox}>
      <defs>
        {/* The mask's luminance, not a colour shown: the veil is laid where it is white, the windows are black. */}
        <mask id={mask} maskUnits="userSpaceOnUse" x={visible.x} y={visible.y} width={visible.width} height={visible.height}>
          <rect fill="white" x={visible.x} y={visible.y} width={visible.width} height={visible.height} />
          {shown.map(({ box, key }) => <rect key={key} fill="black" x={box.x} y={box.y} width={box.width}
            height={box.height} rx={box.radius} />)}
        </mask>
      </defs>
      <rect className={styles.veil} x={visible.x} y={visible.y} width={visible.width} height={visible.height} mask={`url(#${mask})`} />
      {/* Keyed by the copy, not its place: a zoom moves the rings without replaying their emphasis. */}
      {shown.map(({ box, index, legend: inLegend, key }) => (
        // The tapped symbol (the first copy) is ringed at once; the others arrive just after it.
        <g key={key} data-testid="symbole-identique" className={index === 0 ? undefined : styles.later}
          data-legend={inLegend ? "" : undefined} data-current={index === current ? "" : undefined}>
          <rect className={styles.halo} x={box.x} y={box.y} width={box.width} height={box.height} rx={box.radius} />
          <rect className={styles.ring} data-legend={inLegend ? "" : undefined} data-current={index === current ? "" : undefined}
            x={box.x} y={box.y} width={box.width} height={box.height} rx={box.radius} />
          {index === current ? <>
            <circle className={styles.badge} cx={box.x + box.width} cy={box.y} r={9} />
            <text className={styles.badgeText} x={box.x + box.width} y={box.y}>{index + 1}</text>
          </> : null}
        </g>
      ))}
    </svg>
  </>);
}
