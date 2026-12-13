"use client";

import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import { useState, type RefObject } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { AffaireDocumentDesk } from "./AffaireDocumentDesk";
import type { IntakeUploadFeedbackState } from "./IntakeUploadFeedback";
import "./AffaireDocumentsDrawer.css";

export function AffaireDocumentsDrawer({ open, onOpenChange, projectId, projectName, workspace, canManage, onImportDpgf, onOverview, documentScope, returnFocus, initialAddFiles = false, uploadFeedback, uploadRequestId, onReload }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  projectName: string;
  workspace: AffaireIntakeWorkspace;
  canManage: boolean;
  onImportDpgf: (documentId: string) => void;
  onOverview: (anchor?: string) => void;
  documentScope: string;
  returnFocus: RefObject<HTMLElement | null>;
  initialAddFiles?: boolean;
  uploadFeedback: IntakeUploadFeedbackState;
  uploadRequestId: number;
  onReload: () => Promise<boolean>;
}) {
  // Google's picker lives outside both dialogs. Release both focus traps until it closes.
  const [pickerOpen, setPickerOpen] = useState(false);
  const hidden = pickerOpen ? { visibility: "hidden" as const } : undefined;
  return <Sheet open={open} modal={!pickerOpen} onOpenChange={next => { if (!pickerOpen) onOpenChange(next); }}>
    <SheetContent side="right" keepMounted style={hidden} overlayProps={{ style: hidden }} finalFocus={returnFocus} className="affaire-documents-drawer">
      <SheetHeader>
        <SheetTitle>Documents du dossier</SheetTitle>
        <SheetDescription>{projectName}</SheetDescription>
      </SheetHeader>
      <AffaireDocumentDesk onPickerOpenChange={setPickerOpen} key={projectId} documentScope={documentScope} projectId={projectId} projectName={projectName} workspace={workspace} canManage={canManage} onImportDpgf={onImportDpgf} onOverview={onOverview} initialAddFiles={initialAddFiles} uploadFeedback={uploadFeedback} uploadRequestId={uploadRequestId} onReload={onReload} />
    </SheetContent>
  </Sheet>;
}
