"use client";

import { useEffect, useState } from "react";

import { hasImportableLinkedDpgfSource, type EstimateCreationResourcesState } from "@/components/estimates/estimate-creation-wizard/shared";
import { fetchAffaireLinkedDpgfSource } from "@/lib/estimates/linked-dpgf-client";
import type { AffaireLinkedDpgfSource } from "@/lib/estimates/linked-dpgf-contracts";
import { fetchEstimateTemplates, type EstimateTemplateSummary } from "@/lib/estimates/templates-client";
import { userErrorMessage } from "@/lib/http/user-error-message";

// Lookups report availability. A slow or failed request must never rewrite the saved choices.
export function useEstimateCreationResources(projectId?: string): EstimateCreationResourcesState {
  const [templates, setTemplates] = useState<EstimateTemplateSummary[]>([]);
  const [isLoadingTemplates, setIsLoadingTemplates] = useState(true);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [templateAttempt, setTemplateAttempt] = useState(0);
  const [linkedDpgfSource, setLinkedDpgfSource] = useState<AffaireLinkedDpgfSource>(null);
  const [isLoadingLinkedDpgfSource, setIsLoadingLinkedDpgfSource] = useState(Boolean(projectId));
  const [linkedDpgfSourceError, setLinkedDpgfSourceError] = useState<string | null>(null);
  const [sourceAttempt, setSourceAttempt] = useState(0);

  useEffect(() => {
    let mounted = true;
    setIsLoadingTemplates(true);
    setTemplatesError(null);
    void fetchEstimateTemplates({ limit: 10, order: "recent" })
      .then((list) => {
        if (mounted) setTemplates(list);
      })
      .catch((error: unknown) => {
        if (mounted) setTemplatesError(userErrorMessage(error, "Impossible de charger les modèles."));
      })
      .finally(() => {
        if (mounted) setIsLoadingTemplates(false);
      });
    return () => { mounted = false; };
  }, [templateAttempt]);

  useEffect(() => {
    if (!projectId) return;
    let mounted = true;
    setIsLoadingLinkedDpgfSource(true);
    setLinkedDpgfSourceError(null);
    void fetchAffaireLinkedDpgfSource(projectId)
      .then((source) => {
        if (mounted) setLinkedDpgfSource(source);
      })
      .catch((error: unknown) => {
        if (mounted) setLinkedDpgfSourceError(userErrorMessage(error, "Impossible de charger la source DPGF de l'affaire."));
      })
      .finally(() => {
        if (mounted) setIsLoadingLinkedDpgfSource(false);
      });
    return () => { mounted = false; };
  }, [projectId, sourceAttempt]);

  return {
    templates, isLoadingTemplates, templatesError,
    retryTemplates: () => setTemplateAttempt((attempt) => attempt + 1),
    templateModeDisabled: templates.length === 0,
    templateModeUnavailable: !isLoadingTemplates && !templatesError && templates.length === 0,
    linkedDpgfSource, isLoadingLinkedDpgfSource, linkedDpgfSourceError,
    retryLinkedDpgfSource: () => setSourceAttempt((attempt) => attempt + 1),
    hasLinkedDpgfSource: hasImportableLinkedDpgfSource(linkedDpgfSource),
  };
}
