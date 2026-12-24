"use client";

import { useCallback, useState } from "react";

import { useToast } from "@/components/feedback/toast-provider";
import { userErrorMessage } from "@/lib/http/user-error-message";

type UseBulkDeleteAffairesOptions = {
  onCompleted: (completedIds: string[]) => void;
};

export function useBulkDeleteAffaires({
  onCompleted,
}: UseBulkDeleteAffairesOptions) {
  const toast = useToast();
  const [targetIds, setTargetIds] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const requestDelete = useCallback((projectIds: string[]) => {
    const uniqueIds = [...new Set(projectIds)];
    if (uniqueIds.length === 0) return;
    setErrorMessage(null);
    setTargetIds(uniqueIds);
  }, []);

  const cancelDelete = useCallback(() => {
    if (deleting) return;
    setErrorMessage(null);
    setTargetIds(null);
  }, [deleting]);

  const confirmDelete = useCallback(async () => {
    if (!targetIds || deleting) return;

    setDeleting(true);
    setErrorMessage(null);
    try {
      const { deleteAffaires } = await import("./bulk-affaire-mutations");
      const completedIds = await deleteAffaires(targetIds, toast);
      setTargetIds(null);
      onCompleted(completedIds);
    } catch (error) {
      setErrorMessage(userErrorMessage(error, "Suppression impossible. Réessayez."));
    } finally {
      setDeleting(false);
    }
  }, [deleting, onCompleted, targetIds, toast]);

  const targetCount = targetIds?.length ?? 0;

  return {
    requestDelete,
    modalProps: targetIds
      ? {
          open: true,
          title: `Supprimer ${targetCount} affaire${targetCount > 1 ? "s" : ""}`,
          message: targetCount > 1
            ? "Suppression définitive des versions, chiffrages, métrés et historiques de ces affaires. Leurs documents ne seront plus accessibles. Seules les affaires dont toutes les versions sont en brouillon seront supprimées. Cette action est irréversible."
            : "Suppression définitive des versions, chiffrages, métrés et historiques de cette affaire. Ses documents ne seront plus accessibles. Elle n’est supprimée que si toutes ses versions sont en brouillon. Cette action est irréversible.",
          confirmLabel: deleting
            ? "Suppression…"
            : `Supprimer ${targetCount} affaire${targetCount > 1 ? "s" : ""}`,
          variant: "danger" as const,
          confirmDisabled: deleting,
          cancelDisabled: deleting,
          errorMessage,
          onConfirm: confirmDelete,
          onCancel: cancelDelete,
        }
      : {
          open: false,
          title: "",
          message: "",
          onConfirm: () => {},
          onCancel: () => {},
        },
  };
}
