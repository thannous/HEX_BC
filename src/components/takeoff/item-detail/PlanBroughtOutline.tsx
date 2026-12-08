"use client";

import type { CSSProperties } from "react";

import { PLAN_BRING, type PlanBox } from "@/lib/takeoff/plan-bring";

import styles from "./PlanBroughtOutline.module.css";

/** Around what was brought into view, at least this many pixels of the screen. */
const PAD_PX = 6;

/**
 * What the plan was just brought to, outlined for a moment in the page's own frame (it pans and zooms with it), so the
 * eye finds it. `page`: the page drawn, in pixels. Shown once per bring; the caller removes it after PLAN_BRING.outlineMs.
 */
export function PlanBroughtOutline({ box, page }: { box: PlanBox; page: { width: number; height: number } }) {
  const width = (box.x1 - box.x0) * page.width, height = (box.y1 - box.y0) * page.height;
  const pad = Math.max(PAD_PX, Math.max(width, height) / 8);
  const style = { left: box.x0 * page.width - pad, top: box.y0 * page.height - pad, width: width + 2 * pad, height: height + 2 * pad,
    "--plan-outline-ms": `${PLAN_BRING.outlineMs}ms` } as CSSProperties;
  return <span aria-hidden="true" data-testid="plan-brought" className={styles.outline} style={style} />;
}
