"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { startTransition, useCallback, useEffect, useMemo, useState } from "react";

import type { ConfirmUnifiedImportFlowResult } from "@/lib/affaires/import-flow-results";
import type { ColumnMapping } from "@/components/mappings/ColumnMapper";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { useUiMode } from "@/hooks/useUiMode";
import type { MappingTemplateExactMatch } from "@/lib/mappings/server";

import { ConfirmationStep } from "./unified-import-flow/ConfirmationStep";
import { MappingStep } from "./unified-import-flow/MappingStep";
import { PreviewStep } from "./unified-import-flow/PreviewStep";
import { ProgressHeader } from "./unified-import-flow/ProgressHeader";
import {
  STEPPER_STEPS_BASE,
  STEPPER_STEPS_WITH_PLANS,
  type PreviewStepResult,
  type Step,
  type IntakeDpgfCandidate,
} from "./unified-import-flow/types";
import { UploadStep } from "./unified-import-flow/UploadStep";
import { ChevronLeftIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { cn } from "@/lib/utils";

const LazyPlansStep = dynamic(
  () =>
    import("@/components/affaires/PlansStep").then((mod) => ({
      default: mod.PlansStep,
    })),
  {
    ssr: false,
    loading: () => (
      <div data-slot="card" className="rounded-card border border-border bg-surface shadow-card p-8 text-center text-sm text-muted-foreground">
        Chargement…
      </div>
    ),
  },
);

export type UnifiedImportFlowProps = {
  projectId: string;
  intakeDpgfCandidates?: IntakeDpgfCandidate[];
  autoStartDossierFile?: boolean;
  existingPlanCount?: number;
  takeoffEnabled?: boolean;
  /** Whether the takeoff's automatic start is active, as the affaire's page read it (null when unknown): its plans step. */
  takeoffLaunchActive?: boolean | null;
  registerExit?: (exit: ((navigate: () => void) => Promise<void>) | null) => void;
  onCancel?: () => void;
  onComplete?: (result: ConfirmUnifiedImportFlowResult) => void;
};

export function UnifiedImportFlow({
  projectId,
  intakeDpgfCandidates,
  autoStartDossierFile = false,
  existingPlanCount = 0,
  takeoffEnabled = false,
  takeoffLaunchActive = null,
  registerExit,
  onCancel,
  onComplete,
}: UnifiedImportFlowProps) {
  const { isSimplified } = useUiMode();
  const router = useRouter();
  const confirm = useConfirm();

  const [confirming, setConfirming] = useState(false);
  const [step, setStep] = useState<Step>("upload");
  const [confirmResult, setConfirmResult] =
    useState<ConfirmUnifiedImportFlowResult | null>(null);
  const [importId, setImportId] = useState<string | null>(null);
  const [currentMapping, setCurrentMapping] = useState<ColumnMapping>({});
  const [wasAutoAdvanced, setWasAutoAdvanced] = useState(false);
  const [autoAppliedTemplateMatch, setAutoAppliedTemplateMatch] =
    useState<MappingTemplateExactMatch | null>(null);
  const [previewData, setPreviewData] = useState<PreviewStepResult | null>(null);

  const [fileName, setFileName] = useState("");
  const [fileNotice, setFileNotice] = useState<string | null>(null);
  const hasStartedImport = importId !== null;
  const stepperSteps = useMemo(
    () => (takeoffEnabled ? STEPPER_STEPS_WITH_PLANS : STEPPER_STEPS_BASE),
    [takeoffEnabled],
  );

  const handleImportReady = useCallback((id: string, name: string, notice: string | null) => {
    setFileName(name);
    setFileNotice(notice);
    setImportId(id);
    setCurrentMapping({});
    setWasAutoAdvanced(false);
    setAutoAppliedTemplateMatch(null);
    setPreviewData(null);
    startTransition(() => setStep("mapping"));
  }, []);

  const handleMappingNext = useCallback(
    (result: {
      mapping: ColumnMapping;
      autoAdvanced?: boolean;
      templateExactMatch?: MappingTemplateExactMatch | null;
    }) => {
      setCurrentMapping(result.mapping);
      setWasAutoAdvanced(result.autoAdvanced ?? false);
      setAutoAppliedTemplateMatch(result.templateExactMatch ?? null);
      startTransition(() => setStep("preview"));
    },
    [],
  );

  const handleEditMapping = useCallback(() => {
    setWasAutoAdvanced(false);
    setAutoAppliedTemplateMatch(null);
    startTransition(() => setStep("mapping"));
  }, []);

  const handlePreviewNext = useCallback((data: PreviewStepResult) => {
    setPreviewData(data);
    startTransition(() => setStep("confirmation"));
  }, []);

  const handleConfirmSuccess = useCallback(
    (result: ConfirmUnifiedImportFlowResult) => {
      setConfirmResult(result);

      const shouldShowPlans =
        takeoffEnabled &&
        result.mode === "version_created" &&
        result.projectId &&
        result.versionId;

      if (shouldShowPlans) {
        startTransition(() => setStep("plans"));
      } else if (result.redirectTo) {
        router.push(result.redirectTo);
        router.refresh();
      } else {
        onComplete?.(result);
      }
    },
    [onComplete, router, takeoffEnabled],
  );

  const skipPlansStep = useCallback(() => {
    if (!confirmResult) {
      return;
    }

    if (confirmResult.redirectTo) {
      router.push(confirmResult.redirectTo);
      router.refresh();
      return;
    }

    if (onComplete) {
      onComplete(confirmResult);
      return;
    }

    if (confirmResult.projectId) {
      router.push(`/dashboard/affaires/${confirmResult.projectId}`);
      router.refresh();
    }
  }, [confirmResult, onComplete, router]);

  const finishPlansStep = useCallback(() => {
    if (!confirmResult?.projectId) {
      return;
    }

    if (onComplete) {
      onComplete(confirmResult);
      return;
    }

    router.push(`/dashboard/affaires/${confirmResult.projectId}`);
    router.refresh();
  }, [confirmResult, onComplete, router]);

  const leaveImport = useCallback(async (navigate: () => void) => {
    if (confirming) return;
    if (hasStartedImport && !confirmResult && !await confirm({
      title: "Annuler l’import ?",
      description: "Les correspondances en cours seront perdues. La pièce du dossier sera conservée.",
      confirmLabel: "Annuler l’import",
      cancelLabel: "Continuer l’import",
      tone: "danger",
    })) return;
    navigate();
  }, [confirm, confirming, hasStartedImport, confirmResult]);
  useEffect(() => {
    registerExit?.(leaveImport);
    return () => registerExit?.(null);
  }, [registerExit, leaveImport]);

  const handleBack = useCallback(() => {
    if (step === "plans") {
      return;
    }

    const currentIndex = (stepperSteps as readonly Step[]).indexOf(step);
    if (currentIndex <= 0) {
      void leaveImport(() => onCancel?.());
      return;
    }

    startTransition(() => setStep(stepperSteps[currentIndex - 1]));
  }, [leaveImport, onCancel, step, stepperSteps]);

  const backButton = (
    <button
      type="button"
      onClick={handleBack}
      className={cn(buttonVariants({ variant: "outline", size: "md" }), "shrink-0 gap-2")}
    >
      <ChevronLeftIcon aria-hidden="true" size={14} />
      {step === "upload" ? "Annuler" : step === "mapping" ? "Changer de fichier" : "Retour"}
    </button>
  );

  return (
    <div className="animate-fade-in space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ProgressHeader currentStep={step} steps={stepperSteps} />
        {(step === "upload" || step === "mapping" || step === "preview") && backButton}
        {step !== "upload" && fileName && <span className="w-full truncate text-xs text-muted-foreground" title={fileName}>DPGF · {fileName}</span>}
      </div>

      {fileNotice && step !== "upload" && step !== "plans" && <Alert variant="warning">{fileNotice}</Alert>}

      {step === "upload" && (
        <UploadStep autoStartDossierFile={autoStartDossierFile && !hasStartedImport} projectId={projectId} onImportReady={handleImportReady} intakeDpgfCandidates={intakeDpgfCandidates} />
      )}

      {step === "mapping" && importId && (
        <MappingStep
          importId={importId}
          isSimplified={isSimplified}
          initialMapping={currentMapping}
          forceShowMapping={Object.keys(currentMapping).length > 0}
          onNext={handleMappingNext}
        />
      )}

      {step === "preview" && importId && (
        <PreviewStep
          importId={importId}
          projectId={projectId}
          mapping={currentMapping}
          wasAutoAdvanced={wasAutoAdvanced}
          templateExactMatch={autoAppliedTemplateMatch}
          onEditMapping={handleEditMapping}
          onNext={handlePreviewNext}
        />
      )}

      {step === "confirmation" && importId && (
        <ConfirmationStep
          importId={importId}
          projectId={projectId}
          mapping={currentMapping}
          validation={previewData?.validation ?? null}
          structurePreview={previewData?.structurePreview ?? null}
          structurePlan={previewData?.structurePlan ?? { decisions: [] }}
          laborRoleId={previewData?.laborRoleId}
          saleCoefficients={previewData?.saleCoefficients}
          onBack={handleBack}
          existingPlanCount={takeoffEnabled ? existingPlanCount : 0}
          onOpenEstimate={() => {
            if (confirmResult?.redirectTo) {
              router.push(confirmResult.redirectTo);
              router.refresh();
            }
          }}
          onSuccess={handleConfirmSuccess}
          onResultReady={setConfirmResult}
          onConfirmingChange={setConfirming}
          onReturnToProject={onComplete}
        />
      )}

      {step === "plans" && confirmResult?.projectId && confirmResult?.versionId && (
        <LazyPlansStep
          projectId={confirmResult.projectId}
          versionId={confirmResult.versionId}
          onSkip={skipPlansStep}
          onContinue={finishPlansStep}
          showSuccessBanner
          takeoffLaunchActive={takeoffLaunchActive}
        />
      )}
    </div>
  );
}
