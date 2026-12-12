"use client";

import { createContext, useContext, useState, type DragEvent } from "react";

import { dispatchCockpitOpenSurface } from "@/lib/cockpit/events";

import { openGoogleDriveImport } from "./GoogleDriveImport";

/**
 * The estimate an affaire without pieces opens to go on by hand: its current version in the editor's manual entry, or a
 * new one for the affaire.
 */
export function affaireManualEstimateHref(projectId: string, currentVersion: { id: string } | null) {
  return currentVersion ? `/dashboard/estimates/${currentVersion.id}/edit?entry=manual` : `/dashboard/estimates/new?projectId=${projectId}`;
}

/**
 * The ways to add an affaire's first pieces, shared by the dossier's empty step and the overview's « Pièces reçues »
 * step: the computer's file picker, files dropped on the surface that spreads `dropTarget`, and Google Drive. Each goes
 * through the dossier's own upload (the intake workspace hears the request), so its messages show where it shows.
 */
export const FolderInput = createContext<{
  open: () => void;
  drop: (data: DataTransfer) => void;
} | null>(null);

export function useAffairePieceSources(projectId: string) {
  const folder = useContext(FolderInput);
  const [dragActive, setDragActive] = useState(false);
  const request = (files?: File[]) => dispatchCockpitOpenSurface({
    projectId,
    actionId: "flow-empty-upload",
    surfaceId: "intake-upload",
    ...(files ? { files } : { triggerFilePicker: true }),
  });
  // The whole surface takes the drop, so files released on one of its buttons never leave the page.
  const dropTarget = {
    onDragEnter: (event: DragEvent) => {
      event.preventDefault();
      setDragActive(true);
    },
    onDragOver: (event: DragEvent) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (event: DragEvent) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      setDragActive(false);
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setDragActive(false);
      const files = Array.from(event.dataTransfer.files ?? []);
      if (folder && (Array.from(event.dataTransfer.items ?? []).some(item => item.webkitGetAsEntry?.()?.isDirectory) ||
        (files.length === 1 && /\.zip$/i.test(files[0].name)))) {
        folder.drop(event.dataTransfer);
      } else if (files.length > 0) request(files);
    },
  };
  return {
    dragActive,
    dropTarget,
    openFilePicker: () => request(),
    openFolder: folder?.open,
    openDrive: () => openGoogleDriveImport(projectId),
  };
}
