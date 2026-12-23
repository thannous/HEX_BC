"use client";

import { useEffect, useId, useRef, useState } from "react";

import { ImportStep } from "@/components/estimates/estimate-creation-wizard/ImportStep";
import { PricingStep } from "@/components/estimates/estimate-creation-wizard/PricingStep";
import { ProjectStep } from "@/components/estimates/estimate-creation-wizard/ProjectStep";
import { StepIndicator } from "@/components/estimates/estimate-creation-wizard/StepIndicator";
import {
  DEFAULT_CREATION_ENGINE,
  STEPS,
  type EstimateCreationEngine,
  type EstimateCreationResourcesState,
} from "@/components/estimates/estimate-creation-wizard/shared";
import {
  quickCreateEstimateCreation,
  submitEstimateCreation,
} from "@/components/estimates/estimate-creation-wizard/submitEstimateCreation";
import {
  clearEstimateCreationDraft,
  useEstimateCreationDraft,
} from "@/components/estimates/hooks/useEstimateCreationDraft";
import { useEstimateCreationResources } from "@/components/estimates/hooks/useEstimateCreationResources";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { InstantiateEstimateTemplateConversion } from "@/lib/estimates/templates-client";
import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";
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

export function EstimateCreationWizard({
  onCreated,
  projectId,
  creationEngine = DEFAULT_CREATION_ENGINE,
}: EstimateCreationWizardProps) {
  const [currentStep, setCurrentStep] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const projectNameInputRef = useRef<HTMLInputElement | null>(null);
  const quickCreateHintId = useId();
  const stepHeadingId = useId();

  const {
    data,
    errors,
    validatedSteps,
    setData,
    setErrors,
    updateField,
    clearErrors,
    validateStep,
    markStepValidated,
  } = useEstimateCreationDraft(projectId, creationEngine);

  const resources: EstimateCreationResourcesState = useEstimateCreationResources({
    projectId,
    setData,
    setErrors,
  });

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

  async function handleSubmit() {
    if (!validateStep(currentStep)) return;
    markStepValidated(currentStep);
    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const result = await submitEstimateCreation({ data, projectId, creationEngine });
      clearEstimateCreationDraft();
      if (result.linkedDpgfImportWarning || result.templateConversion) {
        onCreated(result.versionId, {
          ...(result.linkedDpgfImportWarning
            ? { linkedDpgfImportWarning: result.linkedDpgfImportWarning }
            : {}),
          ...(result.templateConversion ? { templateConversion: result.templateConversion } : {}),
        });
      } else {
        onCreated(result.versionId);
      }
    } catch (error) {
      setSubmitError(userErrorMessage(error, "Impossible de créer le chiffrage.", OUTCOME_UNKNOWN_MESSAGE));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleQuickCreate() {
    if (!projectId && !data.projectName.trim()) {
      setErrors({ projectName: "Le nom du projet est obligatoire." });
      setCurrentStep(0);
      return;
    }

    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const versionId = await quickCreateEstimateCreation({ data, projectId, creationEngine });
      clearEstimateCreationDraft();
      onCreated(versionId);
    } catch (error) {
      setSubmitError(userErrorMessage(error, "Impossible de créer le chiffrage.", OUTCOME_UNKNOWN_MESSAGE));
      setIsSubmitting(false);
      return;
    }
  }

  const isLastStep = currentStep === STEPS.length - 1;

  return (
    <div>
      <StepIndicator
        currentStep={currentStep}
        validatedSteps={validatedSteps}
        onStepClick={(step) => {
          clearErrors();
          setCurrentStep(step);
        }}
      />

      {submitError && (
        <Alert variant="danger" className="mb-6">
          {submitError}
        </Alert>
      )}

      {errors._root && (
        <Alert variant="danger" className="mb-6">
          {errors._root}
        </Alert>
      )}

      <section className="journey-panel" aria-labelledby={stepHeadingId}>
        <header className="journey-panel-heading">
          <h2 id={stepHeadingId}>{STEPS[currentStep].label}</h2>
          <span>
            Étape {currentStep + 1} sur {STEPS.length}
          </span>
        </header>
        <div className="journey-panel-body">
          <p className="mb-6 text-sm text-muted-foreground">
            {STEPS[currentStep].description}
          </p>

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
              updateField={updateField}
            />
          )}

          <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-border-subtle pt-6">
            <div className="flex items-center gap-4">
              {currentStep > 0 && (
                <Button
                  variant="outline"
                  size="lg"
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
                        variant="ghost"
                        size="lg"
                        onClick={handleQuickCreate}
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
                  size="lg"
                  onClick={handleSubmit}
                  disabled={isSubmitting}
                  aria-busy={isSubmitting || undefined}
                >
                  {isSubmitting ? (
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
                  size="lg"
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
    </div>
  );
}
