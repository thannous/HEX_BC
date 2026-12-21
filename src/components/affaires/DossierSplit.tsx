"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { WorkspaceResizeGrip } from "@/components/workspace/WorkspaceResizeGrip";
import { useWorkspaceStoredSize } from "@/components/workspace/useWorkspaceSizes";

const GAP = 16;
const MIN_LIST = 336;
const MIN_PREVIEW = 320;
const DEFAULT_RATIO = 0.46;

/** Preserve proportions across screens, while the shared grip works in pixels. */
export function DossierSplit({ children }: { children: [ReactNode, ReactNode] }) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [ratio, saveRatio] = useWorkspaceStoredSize("dossier:liste:permille");
  const [drag, setDrag] = useState<number | null>(null);
  useLayoutEffect(() => {
    const node = frame.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => setWidth(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const space = width - GAP;
  const split = space >= MIN_LIST + MIN_PREVIEW;
  const max = space - MIN_PREVIEW;
  const preferred = Math.round(space * (ratio === null ? DEFAULT_RATIO : ratio / 1000));
  const value = Math.max(MIN_LIST, Math.min(max, drag ?? preferred));
  return (
    <div className="document-desk-columns dossier-split" ref={frame} data-stacked={!split || undefined}
      style={split ? { gridTemplateColumns: `${value}px ${GAP}px minmax(0, 1fr)` } : undefined}>
      {children[0]}
      {split && <WorkspaceResizeGrip className="dossier-split-grip" axis="inline" grows={1}
        label="Largeur de la liste des pièces" value={value} min={MIN_LIST} max={max}
        automatic={ratio === null} onPreview={setDrag} onRevert={() => setDrag(null)}
        onCommit={next => { setDrag(null); saveRatio(Math.round(1000 * next / space)); }}
        onReset={() => { setDrag(null); saveRatio(null); }} />}
      {children[1]}
    </div>
  );
}
