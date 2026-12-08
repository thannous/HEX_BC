"use client";

import { useId } from "react";

import type { IdenticalSymbolOccurrence } from "@/lib/takeoff/identical-symbols-contracts";
import { identicalSymbolRing } from "@/lib/takeoff/identical-symbols-view";

import styles from "./IdenticalSymbols.module.css";

/** Around a copy, at least this many pixels; a ring never smaller than this many, so a small symbol stays findable. */
const WINDOW_PAD_PX = 4;
const RING_MIN_PX = 16;

/**
 * The copies of a symbol over the page drawn, in its pixels (it pans and zooms with the page): the veil, a window around
 * each copy, the rings, the current copy's number. Only what lies in `visible` (pixels of the page) is drawn: the veil
 * covers what is seen, not a whole sheet at a high zoom.
 */
export function IdenticalSymbolsHighlight({ counted, legend, current, page, visible, appearKey }: {
  counted: readonly IdenticalSymbolOccurrence[];
  legend: readonly IdenticalSymbolOccurrence[];
  current: number;
  /** The page drawn, in pixels. */
  page: { width: number; height: number };
  visible: { x: number; y: number; width: number; height: number };
  /** Changes with each new answer: its copies appear with one short emphasis. */
  appearKey: string;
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
  return (
    <svg aria-hidden="true" data-testid="symboles-identiques-surlignage" key={appearKey}
      className={`${styles.highlight} ${styles.appear}`} style={{ left: visible.x, top: visible.y }}
      width={visible.width} height={visible.height} viewBox={`${visible.x} ${visible.y} ${visible.width} ${visible.height}`}>
      <defs>
        {/* The mask's luminance: the veil is laid where it is light, the windows are dark. */}
        <mask id={mask} maskUnits="userSpaceOnUse" x={visible.x} y={visible.y} width={visible.width} height={visible.height}>
          <rect className={styles.paper} x={visible.x} y={visible.y} width={visible.width} height={visible.height} />
          {shown.map(({ box, key }) => <rect key={key} className={styles.window} x={box.x} y={box.y} width={box.width}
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
  );
}
