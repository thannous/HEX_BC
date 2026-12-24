import { Button } from "@/components/ui/button";
import { DialogTitle } from "@/components/ui/dialog";
import { StepsBar } from "@/components/ui/steps-bar";

import { WIZARD_STEPS, type WizardStep } from "./shared";

type WizardHeaderProps = {
  step: WizardStep;
  onClose: () => void;
  isSubmitting: boolean;
};

export function WizardHeader({ step, onClose, isSubmitting }: WizardHeaderProps) {
  return (
    <div className="border-b border-border px-6 py-4">
      <div className="flex items-center justify-between gap-4">
        <DialogTitle id="estimate-structure-draft-dialog-title">Structure IA</DialogTitle>
        <Button type="button" variant="ghost" size="md" onClick={onClose} disabled={isSubmitting}>
          Fermer
        </Button>
      </div>
      <StepsBar
        label="Étapes de l’assistant"
        className="mt-2"
        steps={WIZARD_STEPS.map((wizardStep) => ({
          id: String(wizardStep.step),
          title: wizardStep.label,
          state: step === 4 || step > wizardStep.step ? "done" : step === wizardStep.step ? "current" : "upcoming",
        }))}
      />
    </div>
  );
}
