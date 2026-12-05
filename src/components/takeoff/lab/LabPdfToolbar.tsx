"use client";

import { useCallback, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Maximize, Minus, Plus } from "lucide-react";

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
 * position, « Ouvrir le PDF », and the zoom (− / 100 % / + / Ajuster).
 */
export function LabPdfToolbar({ view, url, page, onPageChange, label = "Outils du plan", children }: Readonly<{
  /** Names the toolbar; a screen whose own tools lead it names it after them. */
  label?: string;
  view: LabPdfView;
  url: string | null;
  page: number;
  onPageChange?: (page: number) => void;
  children?: React.ReactNode;
}>) {
  const ready = view.pages > 0;
  return (
    <WorkspaceToolbar label={label}>
      {children}
      {children ? <WorkspaceToolbarSeparator /> : null}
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
    </WorkspaceToolbar>
  );
}
