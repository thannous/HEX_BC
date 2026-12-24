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

/**
 * What a dossier that already holds pieces does with a whole folder or a ZIP, and with the estimate's references: the
 * desk of the pieces offers both, their panel and their messages stand above it (DceWorkspace).
 */
export const DossierDeposits = createContext<{
  open: () => void;
  drop: (data: DataTransfer) => void;
  /** The draft whose references can be chosen from the desk's menu; null when they are offered elsewhere or not at all. */
  referencesVersion: number | null;
  openReferences: () => void;
} | null>(null);

/** A drop that is a folder or one ZIP, which the dossier takes whole. */
export function holdsWholeDossier(data: DataTransfer) {
  const files = Array.from(data.files ?? []);
  return Array.from(data.items ?? []).some(item => item.webkitGetAsEntry?.()?.isDirectory) ||
    (files.length === 1 && /\.zip$/i.test(files[0].name));
}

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
      if (folder && holdsWholeDossier(event.dataTransfer)) {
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
