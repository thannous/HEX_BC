"use client";

import { useCallback, useId, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Maximize, Minus, Plus, ZoomIn } from "lucide-react";

import {
  WorkspaceToolbar, WorkspaceToolbarSeparator, WorkspaceToolbarText, WorkspaceToolButton, WorkspaceToolLink,
} from "@/components/workspace";

const ZOOMS = { min: 0.02, max: 8 };

/** What the plan's canvas shows and the toolbar under it reads and sets: zoom, fit scale, page count. */
export type LabPdfView = {
  /** Pixels per PDF point; null: fit the free part of the canvas (« Ajuster »). */
  zoom: number | null;
  /** The scale « Ajuster » gives, as the canvas measured it. */
  fit: number;
  /** Pages of the loaded document; 0 while none is loaded. */
  pages: number;
  setZoom: (zoom: number | null) => void;
  zoomBy: (factor: number) => void;
  setFit: (fit: number) => void;
  setPages: (pages: number) => void;
};

/** The view of a lab plan, shared by its canvas (LabPdfCanvas) and its toolbar (LabPdfToolbar). */
export function useLabPdfView(): LabPdfView {
  const [zoom, setZoom] = useState<number | null>(null);
  const [fit, setFit] = useState(1);
  const [pages, setPages] = useState(0);
  const zoomBy = useCallback((factor: number) => {
    setZoom((value) => Math.min(ZOOMS.max, Math.max(ZOOMS.min, (value ?? fit) * factor)));
  }, [fit]);
  return { zoom, fit, pages, setZoom, zoomBy, setFit, setPages };
}

/**
 * The plan's toolbar, along the bottom of the workspace: the screen's own tools first (`children`), then the page
 * position, « Ouvrir le PDF », and the zoom (− / 100 % / + / Ajuster). One toolbar whatever it holds, so the tool
 * that has the focus keeps it when the plan comes or goes, or the width crosses a breakpoint.
 */
export function LabPdfToolbar({ view, url, page, onPageChange, label = "Outils du plan", plan = true, fold = false, status, children }: Readonly<{
  /** Names the toolbar; a screen whose own tools lead it names it after them. */
  label?: string;
  view: LabPdfView;
  url: string | null;
  page: number;
  onPageChange?: (page: number) => void;
  /** Whether a plan is shown: without one the bar holds the screen's own tools only. */
  plan?: boolean;
  /** Where the screen's own tools leave no room (a narrow workspace): the plan's tools fold behind « Outils du plan »,
   *  which opens them in a row of their own above the bar. They never vanish. */
  fold?: boolean;
  /** One line right above the bar, kept mounted: what the screen's tools just did, or how their keys work. */
  status?: React.ReactNode;
  children?: React.ReactNode;
}>) {
  const [open, setOpen] = useState(false);
  const rowId = useId();
  const ready = view.pages > 0;
  const folded = plan && fold;
  const tools = plan ? (
    <>
      {onPageChange && view.pages > 1 ? (
        <>
          <WorkspaceToolButton label="Page précédente" icon={<ChevronLeft aria-hidden="true" />} disabled={page <= 1}
            onClick={() => onPageChange(page - 1)} />
          <WorkspaceToolbarText>Page {page} / {view.pages}</WorkspaceToolbarText>
          <WorkspaceToolButton label="Page suivante" icon={<ChevronRight aria-hidden="true" />} disabled={page >= view.pages}
            onClick={() => onPageChange(page + 1)} />
        </>
      ) : ready ? <WorkspaceToolbarText>Page {page} / {view.pages}</WorkspaceToolbarText> : null}
      {url ? <WorkspaceToolLink label="Ouvrir le PDF" icon={<ExternalLink aria-hidden="true" />} href={url} newTab /> : null}
      <WorkspaceToolbarSeparator />
      <WorkspaceToolButton label="Zoom arrière" icon={<Minus aria-hidden="true" />} disabled={!ready} onClick={() => view.zoomBy(0.8)} />
      <WorkspaceToolButton label="Taille réelle (100 %)" disabled={!ready} onClick={() => view.setZoom(1)}
        icon={<span className="typo-data min-w-10 text-center">{Math.round((view.zoom ?? view.fit) * 100)} %</span>} />
      <WorkspaceToolButton label="Zoom avant" icon={<Plus aria-hidden="true" />} disabled={!ready} onClick={() => view.zoomBy(1.25)} />
      <WorkspaceToolButton label="Ajuster" icon={<Maximize aria-hidden="true" />} disabled={!ready} onClick={() => view.setZoom(null)} />
    </>
  ) : null;
  return (
    // Only the bars and the line take the pointer: the gaps between them leave it to the plan.
    <div className="pointer-events-none flex max-w-full min-w-0 flex-col items-center gap-2 *:pointer-events-auto *:max-w-full">
      {folded ? (
        <div id={rowId} hidden={!open}>
          <WorkspaceToolbar label="Outils du plan">{tools}</WorkspaceToolbar>
        </div>
      ) : null}
      {status}
      <WorkspaceToolbar label={label}>
        {children}
        {children && plan ? <WorkspaceToolbarSeparator /> : null}
        {folded ? (
          <WorkspaceToolButton label="Outils du plan" icon={<ZoomIn aria-hidden="true" />} expanded={open} controls={rowId}
            onClick={() => setOpen((value) => !value)} />
        ) : tools}
      </WorkspaceToolbar>
    </div>
  );
}
