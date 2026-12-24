"use client";

import { useCallback, useState } from "react";

import { useToast } from "@/components/feedback/toast-provider";
import { userErrorMessage } from "@/lib/http/user-error-message";

type UseBulkArchiveAffairesOptions = {
  onCompleted: (completedIds: string[]) => void;
};

export function useBulkArchiveAffaires({
  onCompleted,
}: UseBulkArchiveAffairesOptions) {
  const toast = useToast();
  const [targetIds, setTargetIds] = useState<string[] | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const requestArchive = useCallback((projectIds: string[]) => {
    const uniqueIds = [...new Set(projectIds)];
    if (uniqueIds.length === 0) return;
    setErrorMessage(null);
    setTargetIds(uniqueIds);
  }, []);

  const cancelArchive = useCallback(() => {
    if (archiving) return;
    setErrorMessage(null);
    setTargetIds(null);
  }, [archiving]);

  const confirmArchive = useCallback(async () => {
    if (!targetIds || archiving) return;

    setArchiving(true);
    setErrorMessage(null);
    try {
      const { archiveAffaires } = await import("./bulk-affaire-mutations");
      const completedIds = await archiveAffaires(targetIds, toast);
      setTargetIds(null);
      onCompleted(completedIds);
    } catch (error) {
      setErrorMessage(userErrorMessage(error, "Archivage impossible. Réessayez."));
    } finally {
      setArchiving(false);
    }
  }, [archiving, onCompleted, targetIds, toast]);

  const targetCount = targetIds?.length ?? 0;

  return {
    requestArchive,
    modalProps: targetIds
      ? {
          open: true,
          title: `Archiver ${targetCount} affaire${targetCount > 1 ? "s" : ""}`,
          message: targetCount > 1
            ? `Les ${targetCount} affaires quitteront la liste active. Leur historique est conservé.`
            : "L’affaire quittera la liste active. Son historique est conservé.",
          confirmLabel: archiving
            ? "Archivage…"
            : `Archiver ${targetCount} affaire${targetCount > 1 ? "s" : ""}`,
          variant: "default" as const,
          confirmDisabled: archiving,
          cancelDisabled: archiving,
          errorMessage,
          onConfirm: confirmArchive,
          onCancel: cancelArchive,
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