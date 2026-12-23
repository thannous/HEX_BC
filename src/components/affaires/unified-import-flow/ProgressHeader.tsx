import { StepsBar } from "@/components/ui/steps-bar";

import { STEP_LABELS, type Step } from "./types";

type ProgressHeaderProps = {
  currentStep: Step;
  steps: readonly Step[];
};

export function ProgressHeader({ currentStep, steps }: ProgressHeaderProps) {
  const stepperIndex = steps.indexOf(currentStep);
  const currentIndex = stepperIndex >= 0 ? stepperIndex : steps.length;

  return (
    <StepsBar
      label="Étapes de l’import"
      steps={steps.map((step, index) => ({
        id: step,
        title: step === "plans" ? `${STEP_LABELS[step]} (facultatif)` : STEP_LABELS[step],
        state: index < currentIndex ? "done" : index === currentIndex ? "current" : "upcoming",
      }))}
    />
  );
}
