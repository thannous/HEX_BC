"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { ImportStep } from "@/components/estimates/estimate-creation-wizard/ImportStep";
import { PricingStep } from "@/components/estimates/estimate-creation-wizard/PricingStep";
import { ProjectStep } from "@/components/estimates/estimate-creation-wizard/ProjectStep";
import { StepIndicator } from "@/components/estimates/estimate-creation-wizard/StepIndicator";
import {
  DEFAULT_CREATION_ENGINE,
  STEPS,
  STORAGE_KEY,
  type EstimateCreationEngine,
} from "@/components/estimates/estimate-creation-wizard/shared";
import {
  quickCreateEstimateCreation,
  submitEstimateCreation,
} from "@/components/estimates/estimate-creation-wizard/submitEstimateCreation";
import { useEstimateCreationDraft } from "@/components/estimates/hooks/useEstimateCreationDraft";
import { useEstimateCreationResources } from "@/components/estimates/hooks/useEstimateCreationResources";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsHydrated } from "@/hooks/useIsHydrated";
import { useSingleSubmission } from "@/hooks/useSingleSubmission";
import { useUserContext } from "@/lib/auth/user-context";
import type { InstantiateEstimateTemplateConversion } from "@/lib/estimates/templates-client";
import { isEstimateApiError } from "@/lib/estimates/client-errors";
import { isConnectionFailure, isUncertainWriteStatus, OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";
import { Loader2Icon } from "lucide-react";

const QUICK_CREATE_HINT = "Créer directement avec les paramètres par défaut";

export type EstimateCreationResult = {
  linkedDpgfImportWarning?: string;
  /** Sous-lot 2.10a (P-12, D-h) : modèle entré dans une v3, à montrer à l'utilisateur. */
  templateConversion?: InstantiateEstimateTemplateConversion;
};

type EstimateCreationWizardProps = {
  onCreated: (versionId: string, result?: EstimateCreationResult) => void;
  projectId?: string;
  /** Sous-lot 2.10a (N1) : moteur des nouvelles versions lu par la page serveur. */
  creationEngine?: EstimateCreationEngine;
};

export function EstimateCreationWizard(props: EstimateCreationWizardProps) {
  const { profile, tenantId } = useUserContext();
  // Remount the whole wizard, including the step and outstanding requests, when its owner changes.
  const draftKey = tenantId && profile?.id
    ? `${STORAGE_KEY}:${tenantId}:${profile.id}:${props.projectId ? `project:${props.projectId}` : "new"}`
    : null;
  return <Wizard key={draftKey} {...props} draftKey={draftKey} />;
}

function Wizard({
  draftKey,
  onCreated,
  projectId,
  creationEngine = DEFAULT_CREATION_ENGINE,
}: EstimateCreationWizardProps & { draftKey: string | null }) {
  const [currentStep, setCurrentStep] = useState(0);
  const { pending, completedId, submit } = useSingleSubmission();
  const isSubmitting = pending || Boolean(completedId);
  const hydrated = useIsHydrated();
  const projectNameInputRef = useRef<HTMLInputElement | null>(null);
  const quickCreateHintId = useId();
  const stepHeadingId = useId();

  const {
    data: draft,
    errors,
    validatedSteps,
    setErrors,
    updateField,
    clearErrors,
    validateStep,
    markStepValidated,
    beginSubmission,
    interrupted,
  } = useEstimateCreationDraft(draftKey, projectId, creationEngine);

  const [submitError, setSubmitError] = useState<string | null>(interrupted ? OUTCOME_UNKNOWN_MESSAGE : null);
  const resources = useEstimateCreationResources(projectId);
  // Only an untouched choice follows the available source. A saved opt-out survives a reload.
  const data = draft.dpgfImportMode === "auto" && resources.hasLinkedDpgfSource
    ? { ...draft, dpgfImportMode: "source" as const }
    : draft;
  const templateMissing = data.creationMode === "template" && Boolean(data.selectedTemplateId)
    && !resources.templates.some((template) => template.id === data.selectedTemplateId);
  const sourcePending = data.dpgfImportMode !== "none"
    && (resources.isLoadingLinkedDpgfSource || Boolean(resources.linkedDpgfSourceError));
  const sourceMissing = data.dpgfImportMode === "source" && !resources.hasLinkedDpgfSource;
  const importBlocked = templateMissing || sourcePending || sourceMissing;

  useEffect(() => {
    if (currentStep !== 0) return;
    projectNameInputRef.current?.focus();
  }, [currentStep]);

  function goNext() {
    if (!validateStep(currentStep)) return;
    markStepValidated(currentStep);
    setCurrentStep((prev) => Math.min(prev + 1, STEPS.length - 1));
  }

  function goBack() {
    clearErrors();
    setCurrentStep((prev) => Math.max(prev - 1, 0));
  }

  async function create(quick: boolean) {
    if (quick && !projectId && !data.projectName.trim()) {
      setErrors({ projectName: "Le nom du projet est obligatoire." });
      setCurrentStep(0);
      return;
    }
    const step = quick ? 0 : currentStep;
    if (!validateStep(step)) {
      setCurrentStep(step);
      return;
    }
    if (!quick && importBlocked) return;
    let warnings: EstimateCreationResult | undefined;
    await submit(async () => {
      setSubmitError(null);
      const finish = beginSubmission();
      const input = { data, projectId, creationEngine };
      try {
        const { versionId, ...result } = quick
          ? { versionId: await quickCreateEstimateCreation(input) }
          : await submitEstimateCreation(input);
        if (Object.keys(result).length) warnings = result;
        finish?.("created");
        return versionId;
      } catch (error) {
        const uncertain = error instanceof Error && (isConnectionFailure(error.message) ||
          (isEstimateApiError(error) && isUncertainWriteStatus(error.status)) ||
          ("code" in error && (error.code === "BATCH_OUTCOME_UNKNOWN" || error.code === "ESTIMATE_READ_INVALID")));
        if (!uncertain) finish?.("refused");
        setSubmitError(uncertain ? OUTCOME_UNKNOWN_MESSAGE : userErrorMessage(error, "Impossible de créer le chiffrage."));
        return null;
      }
    }, (id) => {
      if (warnings) onCreated(id, warnings);
      else onCreated(id);
    });
  }

  const isLastStep = currentStep === STEPS.length - 1;

  return (
    <>
      {completedId && (
        <Alert variant="success" action={
          <Link className="font-medium underline" href={`/dashboard/estimates/${completedId}/edit`}>Ouvrir le chiffrage</Link>
        }>
          Chiffrage créé.
        </Alert>
      )}
      <fieldset className="grid min-w-0 gap-4" disabled={isSubmitting} inert={isSubmitting}>
        <StepIndicator
          currentStep={currentStep}
          validatedSteps={validatedSteps}
          onStepClick={(step) => {
            clearErrors();
            setCurrentStep(step);
          }}
        />

        {hydrated && submitError && (
          <Alert variant="danger">
            {submitError}
          </Alert>
        )}

        {errors._root && (
          <Alert variant="danger">
            {errors._root}
          </Alert>
        )}

        <section className="journey-panel" aria-labelledby={stepHeadingId}>
          <header className="journey-panel-heading">
            <h2 id={stepHeadingId}>{STEPS[currentStep].label}</h2>
          </header>
          <div className="journey-panel-body">
            {currentStep === 0 && (
              <ProjectStep
                data={data}
                errors={errors}
                projectId={projectId}
                projectNameInputRef={projectNameInputRef}
                updateField={updateField}
              />
            )}
            {currentStep === 1 && (
              <PricingStep
                data={data}
                errors={errors}
                updateField={updateField}
              />
            )}
            {currentStep === 2 && (
              <ImportStep
                data={data}
                errors={errors}
                projectId={projectId}
                resources={resources}
                templateMissing={templateMissing}
                updateField={updateField}
              />
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-border-subtle pt-6">
              <div className="flex items-center gap-4">
                {currentStep > 0 && (
                  <Button
                    variant="outline"
                    onClick={goBack}
                    disabled={isSubmitting}
                  >
                    Retour
                  </Button>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-4">
                {!isLastStep && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="outline"
                          onClick={() => create(true)}
                          disabled={isSubmitting}
                          aria-describedby={quickCreateHintId}
                        />
                      }
                    >
                      Créer directement
                    </TooltipTrigger>
                    <TooltipContent>{QUICK_CREATE_HINT}</TooltipContent>
                  </Tooltip>
                )}
                {!isLastStep && (
                  <span id={quickCreateHintId} className="sr-only">
                    {QUICK_CREATE_HINT}
                  </span>
                )}

                {isLastStep ? (
                  <Button
                    variant="primary"
                    onClick={() => create(false)}
                    disabled={isSubmitting || importBlocked}
                    aria-busy={pending || undefined}
                  >
                    {pending ? (
                      <>
                        <Loader2Icon
                          aria-hidden="true"
                          className="animate-spin motion-reduce:animate-none"
                        />
                        Création…
                      </>
                    ) : (
                      "Créer le chiffrage"
                    )}
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    onClick={goNext}
                    disabled={isSubmitting}
                  >
                    Suivant
                  </Button>
                )}
              </div>
            </div>
          </div>
        </section>
      </fieldset>
    </>
  );
}
