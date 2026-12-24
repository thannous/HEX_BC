"use client";

import { STEPS } from "@/components/estimates/estimate-creation-wizard/shared";
import { StepsBar } from "@/components/ui/steps-bar";

type StepIndicatorProps = {
  currentStep: number;
  validatedSteps: Set<number>;
  onStepClick: (step: number) => void;
};

/** The wizard's trail. A step already passed or validated is a button that goes back to it. */
export function StepIndicator({
  currentStep,
  validatedSteps,
  onStepClick,
}: StepIndicatorProps) {
  return (
    <StepsBar
      label="Étapes de création"
      steps={STEPS.map(({ label }, index) => {
        const current = index === currentStep;
        const reachable = !current && (index < currentStep || validatedSteps.has(index));
        return {
          id: label,
          state: current ? "current" as const : validatedSteps.has(index) ? "done" as const : "upcoming" as const,
          title: reachable ? (
            <button
              type="button"
              className="min-h-9 cursor-pointer rounded-tag underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              onClick={() => onStepClick(index)}
            >
              {label}
            </button>
          ) : label,
        };
      })}
    />
  );
}
