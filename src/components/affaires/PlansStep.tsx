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
  classifyTakeoffPlanSetSource,
  type TakeoffDocumentRecommendation,
} from "@/lib/takeoff/document-classifier";
import {
  DEFAULT_IMPORT_PLAN_SET_NAME,
  IMPORT_FLOW_PLAN_SET_METADATA,
  selectProjectImportPlanSet,
} from "@/lib/takeoff/default-import-plan-set";
import { LaunchMetreDialog } from "@/components/affaires/LaunchMetreDialog";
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
  showSuccessBanner?: boolean;
  /**
   * Whether the automatic start is active (both cut-offs), as the affaire's page read it; null when unknown. Before, the
   * step launches on the draft the import created and the plan set that received the files; once active, every analysis
   * is a launch request from the affaire's takeoff zone, which the step leads to.
   */
  takeoffLaunchActive?: boolean | null;
};

/**
 * The step's launch before the automatic start is active: the takeoff's options on the import's own draft and the plan
 * set that received its files, as the import always launched it (no other version offered, so never a copy).
 */
function PlansStepTakeoffLaunch({ projectId, versionId, planSet, planFileCount, launchRecommendation }: {
  projectId: string; versionId: string; planSet: PlanSetListItem; planFileCount: number;
  launchRecommendation: TakeoffDocumentRecommendation;
}) {
  const [open, setOpen] = useState(false);
  const [launched, setLaunched] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p className="text-sm text-muted-foreground">
        {launched ? <><span className="font-medium text-foreground">Demande d’analyse créée.</span> Suivez le traitement puis vérifiez les résultats.</>
          : "Rien n’est lancé avant votre confirmation."}
      </p>
      {launched ? (
        <Link href={`/dashboard/affaires/${projectId}/takeoff`} className={buttonVariants({ variant: "outline" })}>
          Suivre l&apos;avancement
        </Link>
      ) : (
        <Button type="button" variant="outline" onClick={() => setOpen(true)}>Préparer le métré</Button>
      )}
      <LaunchMetreDialog open={open} onOpenChange={setOpen} projectId={projectId}
        currentVersion={{ id: versionId, status: "draft", versionNumber: 0 }}
        availableVersions={[{ id: versionId, versionNumber: 0 }]}
        availablePlanSets={[{ id: planSet.id, name: planSet.name, fileCount: planFileCount }]}
        initialPlanSetId={planSet.id}
        plansContext={{ defaultPlanSetId: planSet.id, defaultPlanSetName: planSet.name, defaultPlanSetFileCount: planFileCount, launchRecommendation }}
        onLaunched={() => setLaunched(true)}
      />
    </div>
  );
}

function sumFileSizes(fileSizes: number[]) {
  return fileSizes.reduce((total, size) => total + size, 0);
}

export function PlansStep({
  projectId,
  versionId,
  onSkip,
  onContinue,
  showSuccessBanner = false,
  takeoffLaunchActive = null,
}: PlansStepProps) {
  const [planSet, setPlanSet] = useState<PlanSetListItem | null>(null);
  const [isPreparing, setIsPreparing] = useState(false);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [isUploadActive, setIsUploadActive] = useState(false);
  const [uploadedCount, setUploadedCount] = useState(0);
  const [uploadedSizeBytes, setUploadedSizeBytes] = useState(0);
  const [uploadSummaryWarning, setUploadSummaryWarning] = useState<string | null>(null);
  const [launchRecommendation, setLaunchRecommendation] = useState<TakeoffDocumentRecommendation | null>(null);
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
      setLaunchRecommendation(classifyTakeoffPlanSetSource({ files: planFiles }));

      setUploadedCount(Math.max(0, currentCount - initialCounts.fileCount));
      setUploadedSizeBytes(Math.max(0, currentSize - initialCounts.totalSizeBytes));
    } catch {
      setLaunchRecommendation(null);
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
      {showSuccessBanner && (
        <Alert variant="success" className="mb-4">Chiffrage créé avec succès</Alert>
      )}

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
                {plural(uploadedCount, "fichier envoyé", "fichiers envoyés")} · {formatFileSize(uploadedSizeBytes)}
              </span>
            </p>
          )}

          {!isUploadActive && uploadedCount > 0 && (
            <div className="mt-4 space-y-4">
              <Alert variant="success">{plural(uploadedCount, "fichier envoyé", "fichiers envoyés")} · {formatFileSize(uploadedSizeBytes)}</Alert>

              {takeoffLaunchActive === false && planSet && launchRecommendation ? (
                <PlansStepTakeoffLaunch projectId={projectId} versionId={versionId} planSet={planSet}
                  planFileCount={uploadedCount + (initialCountsRef.current?.fileCount ?? 0)}
                  launchRecommendation={launchRecommendation} />
              ) : (
              /* Once the automatic start is active, the takeoff has one place on the affaire, its zone: this step leads
                 there and launches nothing. */
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <p className="text-sm text-muted-foreground">Prochaine étape suggérée</p>
                <Link href={affaireTakeoffZoneHref(projectId)} className={buttonVariants({ variant: "outline" })}>
                  Voir l’état du métré
                </Link>
              </div>
              )}
            </div>
          )}

          {uploadSummaryWarning && (
            <p className="mt-4 text-xs text-warning">{uploadSummaryWarning}</p>
          )}
        </RegisterCard>
      )}

      <div className="mt-6 flex items-center justify-between">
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
          Retour à l’affaire
        </button>
      </div>
    </section>
  );
}
