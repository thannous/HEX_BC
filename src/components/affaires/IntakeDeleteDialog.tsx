"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { deleteAffaireIntakeDocument } from "@/app/dashboard/affaires/_actions/intake";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { isAffaireIntakeDocumentProcessing } from "@/lib/affaires/intake";
import { accepted } from "@/lib/http/action-refusal";
import { userErrorMessage } from "@/lib/http/user-error-message";
import type { IntakeDocumentData } from "./IntakeDocumentCard";

export function IntakeDeleteDialog({
  document: doc, projectId, disabled, onClose, onRemoved, onPendingChange,
}: {
  document: IntakeDocumentData;
  projectId: string;
  disabled: boolean;
  onClose: () => void;
  onRemoved: () => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const submitted = useRef(false);
  const blocked = disabled || pending || isAffaireIntakeDocumentProcessing(doc);

  useEffect(() => {
    if (!pending) return;
    onPendingChange?.(true);
    return () => onPendingChange?.(false);
  }, [pending, onPendingChange]);

  function confirm() {
    if (blocked || submitted.current) return;
    submitted.current = true;
    setError(null);
    startTransition(async () => {
      try {
        accepted(await deleteAffaireIntakeDocument({ projectId, documentId: doc.documentId }));
      } catch (err) {
        submitted.current = false;
        setError(userErrorMessage(err, "Suppression interrompue. Réessayez."));
        return;
      }
      onClose();
      onRemoved();
    });
  }

  return (
    <AlertDialog open onOpenChange={open => { if (!open && !pending) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogTitle>{doc.driveSource ? "Retirer ce lien Google Drive de l'affaire ?" : "Supprimer cette copie de l'affaire ?"}</AlertDialogTitle>
        <AlertDialogDescription className="break-words">
          {doc.driveSource
            ? <>Le lien vers « {doc.fileName} » sera retiré du dossier de l&apos;affaire{doc.detectedCategory === "plans" ? ", avec la copie de travail du plan pour le métré" : ""}. Le fichier reste dans Google Drive.</>
            : <>Le fichier « {doc.fileName} » et ses copies dans les plans seront retirés du stockage de l&apos;affaire.</>}
          {" "}Les lignes de chiffrage et les références historiques existantes restent conservées.
        </AlertDialogDescription>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <AlertDialogFooter>
          <Button type="button" variant="outline" size="lg" disabled={pending} onClick={onClose}>Annuler</Button>
          <Button type="button" variant="primary" size="lg" disabled={blocked} onClick={confirm}>
            {pending ? (doc.driveSource ? "Retrait…" : "Suppression…") : doc.driveSource ? "Confirmer le retrait" : "Confirmer la suppression"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
