"use client";

import Link from "next/link";
import { useCallback, useState, type ReactNode } from "react";
import useSWR from "swr";
import { ArrowRight, GitCompareArrows } from "lucide-react";

import {
  createPlanSetAction,
  deletePlanSetAction,
} from "@/app/dashboard/affaires/[projectId]/plans/_actions/plan-sets";
import {
  JourneyFacts,
  JourneyNext,
  JourneyPanel,
  JourneyTextLink,
} from "@/components/journey/JourneyPage";
import { formatFileSize } from "@/components/takeoff/PlanFileCard";
import { PlanInventory } from "./PlanInventory";
import { PlanSetRows } from "@/components/takeoff/PlanSetCard";
import { PlanDossierSyncNotice } from "@/components/takeoff/PlanDossierSyncNotice";
import { PlanSetFormModal } from "@/components/takeoff/PlanSetFormModal";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useDelayedLoadingIndicator } from "@/hooks/useDelayedLoadingIndicator";
import { accepted, actionErrorMessage } from "@/lib/http/action-refusal";
import {
  fetchPlanSetsForProject,
  isTakeoffApiError,
} from "@/lib/takeoff/client";
import type { CreatePlanSetInput, PlanSetListItem } from "@/lib/takeoff/types";

import "./plan-center.css";

type ProjectPlanCenterProps = {
  projectId: string;
  initialPlanSets?: PlanSetListItem[];
  /** The affaire already has an analysis: the plans lead to the métrés rather than to a new one. */
  hasTakeoffAnalysis?: boolean;
};

/** Column headers of the sets' table; the skeleton shows the same ones so the card keeps its shape. */
function PlanCenterHead() {
  return (
    <thead>
      <tr>
        <th scope="col">Jeu</th>
        <th scope="col" data-figure>Plans</th>
        <th scope="col" data-figure className="plan-center-optional">Taille</th>
        <th scope="col" className="plan-center-optional">Modifié</th>
        <th scope="col">État</th>
        <th scope="col"><span className="sr-only">Gestes</span></th>
      </tr>
    </thead>
  );
}

function PlanCenterSkeleton({ slow }: Readonly<{ slow: boolean }>) {
  return (
    <>
      <p role="status" aria-live="polite" className="plan-center-loading plan-center-note">
        {slow ? "Le chargement prend plus de temps que prévu…" : "Chargement des jeux de plans…"}
      </p>
      <div className="plan-center-table" aria-hidden="true">
        <table className="register-table plan-center">
          <PlanCenterHead />
          <tbody>
            {[0, 1, 2].map((row) => (
              <tr key={row}>
                <td className="plan-center-name"><Skeleton className="h-4 w-48 max-w-full" /></td>
                <td><Skeleton className="ml-auto h-4 w-12" /></td>
                <td className="plan-center-optional"><Skeleton className="ml-auto h-4 w-14" /></td>
                <td className="plan-center-optional"><Skeleton className="h-4 w-20" /></td>
                <td><Skeleton className="h-4 w-14" /></td>
                <td><Skeleton className="ml-auto h-4 w-12" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function ProjectPlanCenter({ projectId, initialPlanSets, hasTakeoffAnalysis = false }: ProjectPlanCenterProps) {
  const swrKey = `plan-sets-project:${projectId}`;

  const {
    data: sets,
    error,
    mutate,
  } = useSWR<PlanSetListItem[]>(swrKey, () => fetchPlanSetsForProject(projectId), {
    revalidateOnFocus: false,
    fallbackData: initialPlanSets,
    shouldRetryOnError: false,
  });
  // SWR reports a first load even while it shows the server's sets: those are drawn at once, not a skeleton.
  const waiting = !sets && !error;
  const isSlowLoading = useDelayedLoadingIndicator(waiting);

  const [inventoryVersion, setInventoryVersion] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [unsynchronizedProjectId, setUnsynchronizedProjectId] = useState<string | null>(null);

  const handleCreateSet = useCallback(
    async (input: Pick<CreatePlanSetInput, "name" | "description">) => {
      setCreating(true);
      setCreateError(null);
      try {
        accepted(await createPlanSetAction({
          project_id: projectId,
          name: input.name,
          description: input.description,
        }));
        await mutate();
        setModalOpen(false);
        setAnnouncement(`Jeu de plans "${input.name}" créé.`);
      } catch (err) {
        setCreateError(actionErrorMessage(err, "Impossible de créer le jeu de plans."));
      } finally {
        setCreating(false);
      }
    },
    [projectId, mutate]
  );

  const handleSetDeleted = useCallback((projectId?: string) => {
    if (projectId) setUnsynchronizedProjectId(projectId);
    setInventoryVersion(value => value + 1);
    mutate();
  }, [mutate]);

  const handleFilesChanged = useCallback((projectId?: string) => {
    if (projectId) setUnsynchronizedProjectId(projectId);
    setInventoryVersion(value => value + 1);
    mutate();
  }, [mutate]);

  const handleSetUpdated = useCallback(() => {
    mutate();
  }, [mutate]);

  const openCreateModal = () => {
    setCreateError(null);
    setModalOpen(true);
  };
  const takeoffHref = `/dashboard/affaires/${projectId}/takeoff`;
  const launchHref = (setId: string) =>
    `${takeoffHref}?launch=1&launchPlanSet=${encodeURIComponent(setId)}`;

  const loaded = !error && sets ? sets : null;
  const totalFiles = loaded ? loaded.reduce((acc, s) => acc + s.file_count, 0) : 0;
  const totalSizeBytes = loaded ? loaded.reduce((acc, s) => acc + s.total_size_bytes, 0) : 0;
  // The métré starts from the first set that holds plans; the other sets keep their own link.
  const readySet = loaded?.find((set) => set.file_count > 0);
  // As on the hub, a first analysis is launched once; afterwards the métrés page leads.
  const leadsToTakeoff = Boolean(readySet) && hasTakeoffAnalysis;
  const factValue = (value: ReactNode) => (error ? "Indisponible" : loaded ? value : "…");

  return (
    <>
      {unsynchronizedProjectId && <PlanDossierSyncNotice projectId={unsynchronizedProjectId} onSynchronized={() => { setUnsynchronizedProjectId(null); void mutate(); }} />}

      <div className="journey-grid">
        <JourneyPanel
          headingId="plan-sets-heading"
          title="Jeux de plans"
          actions={
            loaded?.length ? (
              <>
                <span className="typo-meta">
                  {loaded.length} {loaded.length === 1 ? "jeu" : "jeux"}
                </span>
                {loaded.some(set => set.file_count > 0) ? (
                  <Link href={`/dashboard/affaires/${projectId}/plans/comparer`} className={buttonVariants({ variant: "outline", className: "h-10" })}>
                    <GitCompareArrows aria-hidden="true" />Comparer les jeux de plans
                  </Link>
                ) : null}
                <Button variant="outline" className="h-10" onClick={openCreateModal}>
                  Créer un jeu de plans
                </Button>
              </>
            ) : undefined
          }
        >
          {waiting ? (
            <PlanCenterSkeleton slow={isSlowLoading} />
          ) : error ? (
            <div className="journey-panel-body">
              <Alert variant="danger">
                <AlertDescription>
                  {isTakeoffApiError(error)
                    ? error.message
                    : "Impossible de charger les jeux de plans."}
                </AlertDescription>
                <Button variant="outline" size="sm" className="mt-2" onClick={() => mutate()}>
                  Réessayer
                </Button>
              </Alert>
            </div>
          ) : loaded && loaded.length === 0 ? (
            <JourneyNext
              title="Aucun jeu de plans"
              description="Un jeu de plans regroupe vos fichiers PDF pour le métré. Commencez par en créer un."
              action={
                <Button variant="primary" className="h-10" onClick={openCreateModal}>
                  Créer mon premier jeu de plans
                  <ArrowRight size={14} aria-hidden="true" />
                </Button>
              }
            />
          ) : loaded ? (
            <>
              {readySet && leadsToTakeoff ? (
                <JourneyNext
                  title="Suivre le métré"
                  description="Une analyse existe déjà pour cette affaire : suivez-la et vérifiez ses quantités dans les métrés. Pour analyser un autre jeu, ouvrez-le ci-dessous."
                  action={
                    <Link href={takeoffHref} className={buttonVariants({ variant: "primary", className: "h-10" })}>
                      Ouvrir les métrés
                      <ArrowRight size={14} aria-hidden="true" />
                    </Link>
                  }
                />
              ) : readySet ? (
                <JourneyNext
                  title="Analyser les plans"
                  description={`L’IA lit ${readySet.file_count === 1 ? "le plan" : `les ${readySet.file_count} plans`} de « ${readySet.name} » et propose les quantités. Vous les vérifiez avant de les reporter au devis.`}
                  action={
                    <Link href={launchHref(readySet.id)} className={buttonVariants({ variant: "primary", className: "h-10" })}>
                      Préparer le métré
                      <ArrowRight size={14} aria-hidden="true" />
                    </Link>
                  }
                />
              ) : (
                <JourneyNext
                  title="Ajouter les plans PDF"
                  description="Ouvrez un jeu ci-dessous et glissez-y vos PDF : l’IA s’en servira pour préparer le métré."
                />
              )}
              {totalFiles > 0 && <PlanInventory key={inventoryVersion} projectId={projectId} sets={loaded} version={inventoryVersion} />}
              <div className="plan-center-table table-scroll">
                <table className="register-table plan-center" aria-labelledby="plan-sets-heading">
                  <PlanCenterHead />
                  {loaded.map((set) => (
                    <PlanSetRows
                      key={set.id}
                      planSet={set}
                      launchHref={launchHref(set.id)}
                      deletePlanSetHandler={deletePlanSetAction}
                      onDeleted={handleSetDeleted}
                      onFilesChanged={handleFilesChanged}
                      onUpdated={handleSetUpdated}
                    />
                  ))}
                </table>
              </div>
            </>
          ) : null}
        </JourneyPanel>

        <JourneyFacts
          label="Repères des plans"
          facts={[
            { label: "Jeux de plans", value: factValue(loaded?.length) },
            { label: "Fichiers des jeux", value: factValue(totalFiles) },
            ...(totalSizeBytes > 0 ? [{ label: "Taille totale", value: formatFileSize(totalSizeBytes) }] : []),
          ]}
        >
          {leadsToTakeoff ? null : (
            <div className="journey-facts-actions">
              <JourneyTextLink href={takeoffHref}>Suivre les métrés</JourneyTextLink>
            </div>
          )}
        </JourneyFacts>
      </div>

      <PlanSetFormModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onSubmit={handleCreateSet}
        loading={creating}
        error={createError}
      />

      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
    </>
  );
}
