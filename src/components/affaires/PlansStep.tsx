"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  PlanFileUploadZone,
  type PlanFileUploadSummary,
} from "@/components/takeoff/PlanFileUploadZone";
import { formatFileSize } from "@/lib/file-validation";
import { userErrorMessage } from "@/lib/http/user-error-message";
import {
  createPlanSet,
  fetchPlanFiles,
  fetchPlanSetsForProject,
  type PlanSetListItem,
} from "@/lib/takeoff/client";
import {
  DEFAULT_IMPORT_PLAN_SET_NAME,
  IMPORT_FLOW_PLAN_SET_METADATA,
  selectProjectImportPlanSet,
} from "@/lib/takeoff/default-import-plan-set";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { LoadingState } from "@/components/layout/loading-state";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { RegisterCard } from "@/components/ui/register-card";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { plural } from "@/lib/text/plural";

type PlansStepProps = {
  projectId: string;
  versionId: string;
  onSkip: () => void;
  onContinue: () => void;
};

function sumFileSizes(fileSizes: number[]) {
  return fileSizes.reduce((total, size) => total + size, 0);
}

export function PlansStep({
  projectId,
  versionId,
  onSkip,
  onContinue,
}: PlansStepProps) {
  const [planSet, setPlanSet] = useState<PlanSetListItem | null>(null);
  const [isPreparing, setIsPreparing] = useState(false);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [isUploadActive, setIsUploadActive] = useState(false);
  const [uploadedCount, setUploadedCount] = useState(0);
  const [uploadedSizeBytes, setUploadedSizeBytes] = useState(0);
  const [uploadSummaryWarning, setUploadSummaryWarning] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const initialCountsRef = useRef<{ fileCount: number; totalSizeBytes: number } | null>(
    null
  );
  const preparationRef = useRef<{ scope: string; promise: Promise<void> } | null>(null);
  const preparationGenerationRef = useRef(0);

  const loadOrCreateDefaultPlanSet = useCallback(() => {
    const scope = `${projectId}:${versionId}`;
    if (preparationRef.current?.scope === scope) {
      return preparationRef.current.promise;
    }

    const generation = ++preparationGenerationRef.current;
    setPlanSet(null);
    setIsPreparing(true);
    setPrepareError(null);

    const promise = (async () => {
    try {
      const existingPlanSets = await fetchPlanSetsForProject(projectId, { defaultImportOnly: true });
      if (generation !== preparationGenerationRef.current) return;
      const matchingPlanSet = selectProjectImportPlanSet(existingPlanSets);

      if (matchingPlanSet) {
        setPlanSet(matchingPlanSet);
        initialCountsRef.current = {
          fileCount: matchingPlanSet.file_count,
          totalSizeBytes: matchingPlanSet.total_size_bytes,
        };
        return;
      }

      const createdPlanSet = await createPlanSet({
        project_id: projectId,
        name: DEFAULT_IMPORT_PLAN_SET_NAME,
        metadata: IMPORT_FLOW_PLAN_SET_METADATA,
      });

      if (generation !== preparationGenerationRef.current) return;
      setPlanSet(createdPlanSet);
      initialCountsRef.current = {
        fileCount: createdPlanSet.file_count,
        totalSizeBytes: createdPlanSet.total_size_bytes,
      };
    } catch (error) {
      if (generation !== preparationGenerationRef.current) return;
      setPrepareError(userErrorMessage(error, "Impossible de préparer le jeu de plans."));
    } finally {
      if (generation === preparationGenerationRef.current) {
        setIsPreparing(false);
        preparationRef.current = null;
      }
    }
    })();
    preparationRef.current = { scope, promise };
    return promise;
  }, [projectId, versionId]);

  const refreshUploadSummary = useCallback(async (fallbackSummary?: PlanFileUploadSummary) => {
    if (!planSet) {
      return;
    }

    const initialCounts = initialCountsRef.current;
    if (!initialCounts) {
      return;
    }

    try {
      setUploadSummaryWarning(null);
      const planFiles = await fetchPlanFiles(planSet.id);
      const currentCount = planFiles.length;
      const currentSize = sumFileSizes(planFiles.map((file) => file.file_size_bytes));

      setUploadedCount(Math.max(0, currentCount - initialCounts.fileCount));
      setUploadedSizeBytes(Math.max(0, currentSize - initialCounts.totalSizeBytes));
    } catch {
      if (fallbackSummary) {
        setUploadedCount((currentCount) => currentCount + fallbackSummary.uploadedCount);
        setUploadedSizeBytes(
          (currentSize) => currentSize + fallbackSummary.uploadedSizeBytes
        );
      }
      setUploadSummaryWarning(
        "Nombre de fichiers estimé. Vérifiez-le dans Plans."
      );
    }
  }, [planSet]);

  useEffect(() => {
    void loadOrCreateDefaultPlanSet();
  }, [loadOrCreateDefaultPlanSet]);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const handleFinish = useCallback(() => {
    if (isUploadActive) {
      return;
    }
    onContinue();
  }, [isUploadActive, onContinue]);

  const handleSkip = useCallback(() => {
    if (isUploadActive) {
      return;
    }
    onSkip();
  }, [isUploadActive, onSkip]);

  return (
    <section aria-label="Ajouter les plans (optionnel)">
      <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-foreground outline-none">Ajouter les plans</h2>

      {prepareError && (
        <Alert variant="danger" className="mt-4"
          action={<Button variant="outline" size="sm" onClick={() => void loadOrCreateDefaultPlanSet()}>Réessayer</Button>}>
          {prepareError}
        </Alert>
      )}

      {isPreparing && !prepareError && (
        <LoadingState className="mt-4" label="Préparation du jeu de plans…" />
      )}

      {planSet && !prepareError && (
        <RegisterCard className="mt-4" headingLevel={3} title={planSet.name}
          fact={plural(planSet.file_count + uploadedCount, "fichier")}>
          <PlanFileUploadZone
            setId={planSet.id}
            onUploadsComplete={(summary) => void refreshUploadSummary(summary)}
            onUploadActivityChange={setIsUploadActive}
          />

          {isUploadActive && (
            <p className="mt-4 text-xs text-muted-foreground">
              Envoi en cours. Restez sur cette page.
            </p>
          )}

          {(uploadedCount > 0 || uploadedSizeBytes > 0) && isUploadActive && (
            <p className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
              <span>
                {plural(uploadedCount, "fichier envoyé", "fichiers envoyés")} - {formatFileSize(uploadedSizeBytes)}
              </span>
            </p>
          )}

          {!isUploadActive && uploadedCount > 0 && (
            <div className="mt-4 space-y-4">
              <Alert variant="success">{plural(uploadedCount, "fichier envoyé", "fichiers envoyés")} - {formatFileSize(uploadedSizeBytes)}</Alert>

              {/* The takeoff has one place on the affaire, its zone: this step leads there and launches nothing. */}
              <div className="flex justify-end">
                <Link href={affaireTakeoffZoneHref(projectId)} className={buttonVariants({ variant: "outline" })}>
                  Voir l&apos;état du métré
                </Link>
              </div>
            </div>
          )}

          {uploadSummaryWarning && (
            <p className="mt-4 text-xs text-warning">{uploadSummaryWarning}</p>
          )}
        </RegisterCard>
      )}

      <div className="mt-4 flex items-center justify-between">
        <button
          type="button"
          className={buttonVariants({ variant: "outline" })}
          onClick={handleSkip}
          disabled={isUploadActive}
        >
          Ouvrir le chiffrage
        </button>
        <button
          type="button"
          className={buttonVariants({ variant: "primary" })}
          onClick={handleFinish}
          disabled={isPreparing || isUploadActive}
        >
          Retour à l&apos;affaire
        </button>
      </div>
    </section>
  );
}
