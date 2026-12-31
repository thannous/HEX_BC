"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  FIELD_STEP_INDEX,
  DEFAULT_CREATION_ENGINE,
  getStepValidationErrors,
  initialWizardData,
  normalizeStoredDraft,
  type EstimateCreationEngine,
  type StepErrors,
  type WizardData,
} from "@/components/estimates/estimate-creation-wizard/shared";

// Each tab owns its draft. The previous localStorage entry has no owner or project
// information, so leave it untouched and never attach it to the current account.
function readStoredDraft(key: string | null) {
  if (!key) return null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const { pendingAttempt, ...draft } = JSON.parse(raw) as Record<string, unknown>;
    return { pendingAttempt: typeof pendingAttempt === "string" ? pendingAttempt : undefined, draft };
  } catch {
    return null;
  }
}

export function useEstimateCreationDraft(
  draftKey: string | null,
  projectId?: string,
  creationEngine: EstimateCreationEngine = DEFAULT_CREATION_ENGINE
) {
  const [validatedSteps, setValidatedSteps] = useState<Set<number>>(
    () => new Set()
  );
  const [stored] = useState(() => readStoredDraft(draftKey));
  const [data, setData] = useState<WizardData>(() => {
    const initial = initialWizardData(creationEngine);
    if (!stored) return initial;
    const restored = { ...initial, ...normalizeStoredDraft(stored.draft) };
    // Sous-lot 2.10a : un brouillon sans coefficient reprend ceux de la politique.
    return {
      ...restored,
      saleCoefficientFo: restored.saleCoefficientFo || initial.saleCoefficientFo,
      saleCoefficientMo: restored.saleCoefficientMo || initial.saleCoefficientMo,
    };
  });
  const [errors, setErrors] = useState<StepErrors>({});
  const lastData = useRef(data);

  useEffect(() => {
    // Only edits write storage. Mounting or returning via Back must not revive a submitted draft.
    if (!draftKey || lastData.current === data) return;
    lastData.current = data;
    try {
      // Editing the name does not tell us whether the server created the estimate.
      const pendingAttempt = readStoredDraft(draftKey)?.pendingAttempt;
      sessionStorage.setItem(draftKey, JSON.stringify({ ...data, pendingAttempt }));
    } catch {
      // Creation still works in memory when the browser blocks storage.
    }
  }, [data, draftKey]);

  // A full navigation can destroy the document before the server replies. Keep a warning
  // with the draft until a definite outcome, and never touch a later edit or submission.
  function beginSubmission() {
    if (!draftKey) return;
    try {
      const pendingAttempt = crypto.randomUUID();
      const pending = JSON.stringify({ ...data, pendingAttempt });
      sessionStorage.setItem(draftKey, pending);
      return (outcome: "created" | "refused") => {
        try {
          const current = readStoredDraft(draftKey);
          if (current?.pendingAttempt !== pendingAttempt) return;
          if (outcome === "created" && sessionStorage.getItem(draftKey) === pending) {
            sessionStorage.removeItem(draftKey);
          } else {
            // A late receipt resolves only its warning. Keep any corrections made since.
            sessionStorage.setItem(draftKey, JSON.stringify(current.draft));
          }
        } catch {
          // A storage error must not turn a successful creation into a retry.
        }
      };
    } catch {
      // Storage is optional.
    }
  }

  const updateField = useCallback(
    <K extends keyof WizardData>(key: K, value: WizardData[K]) => {
      setData((prev) => ({ ...prev, [key]: value }));
      setValidatedSteps((prev) => {
        if (prev.size === 0) return prev;
        const stepIndex = FIELD_STEP_INDEX[key];
        const next = new Set<number>();
        let didChange = false;

        for (const step of prev) {
          if (step < stepIndex) {
            next.add(step);
          } else {
            didChange = true;
          }
        }

        return didChange ? next : prev;
      });
      setErrors((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    },
    []
  );

  const clearErrors = useCallback(() => {
    setErrors({});
  }, []);

  const validateStep = useCallback(
    (step: number) => {
      const stepErrors = getStepValidationErrors(step, data, projectId);
      if (stepErrors) {
        setErrors(stepErrors);
        return false;
      }
      setErrors({});
      return true;
    },
    [data, projectId]
  );

  const markStepValidated = useCallback((step: number) => {
    setValidatedSteps((prev) => new Set(prev).add(step));
  }, []);

  return {
    data,
    errors,
    validatedSteps,
    setErrors,
    updateField,
    clearErrors,
    validateStep,
    markStepValidated,
    beginSubmission,
    interrupted: Boolean(stored?.pendingAttempt),
  };
}
