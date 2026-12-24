"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import useSWR from "swr";

import {
  createPlanSetAction,
  deletePlanSetAction,
} from "@/app/dashboard/affaires/[projectId]/plans/_actions/plan-sets";
import { JourneyTextLink } from "@/components/journey/JourneyPage";
import { EmptyState } from "@/components/layout/empty-state";
import { formatFileSize } from "@/components/takeoff/PlanFileCard";
import { PlanInventory } from "./PlanInventory";
import { PlanSetRows } from "@/components/takeoff/PlanSetCard";
import { PlanDossierSyncNotice } from "@/components/takeoff/PlanDossierSyncNotice";
import { PlanSetFormModal } from "@/components/takeoff/PlanSetFormModal";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { RegisterCard } from "@/components/ui/register-card";
import { Skeleton } from "@/components/ui/skeleton";
import { useDelayedLoadingIndicator } from "@/hooks/useDelayedLoadingIndicator";
import {
  fetchPlanSetsForProject,
  isTakeoffApiError,
} from "@/lib/takeoff/client";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { plural } from "@/lib/text/plural";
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
        await createPlanSetAction({
          project_id: projectId,
          name: input.name,
          description: input.description,
        });
        await mutate();
        setModalOpen(false);
        setAnnouncement(`Jeu de plans "${input.name}" créé.`);
      } catch (err) {
        const msg = isTakeoffApiError(err)
          ? err.message
          : "Impossible de créer le jeu de plans.";
        setCreateError(msg);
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

  return (
    <>
      {unsynchronizedProjectId && <PlanDossierSyncNotice projectId={unsynchronizedProjectId} onSynchronized={() => { setUnsynchronizedProjectId(null); void mutate(); }} />}

      <RegisterCard
        flush
        title="Jeux de plans"
        actions={
          loaded?.length ? (
            <div className="flex flex-wrap items-center gap-2">
              {readySet ? (
                <Link href={`/dashboard/affaires/${projectId}/plans/comparer`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Comparer les jeux de plans
                </Link>
              ) : null}
              <Button variant="outline" size="sm" onClick={openCreateModal}>Créer un jeu de plans</Button>
              {readySet ? leadsToTakeoff ? (
                <Link href={takeoffHref} className={buttonVariants({ variant: "primary", size: "sm" })}>Ouvrir les métrés</Link>
              ) : (
                <Link href={launchHref(readySet.id)} className={buttonVariants({ variant: "primary", size: "sm" })}>Préparer le métré</Link>
              ) : null}
            </div>
          ) : undefined
        }
        footer={
          <>
            <span className="typo-meta">
              {loaded?.length ? [
                plural(loaded.length, "jeu", "jeux"),
                plural(totalFiles, "plan"),
                ...(totalSizeBytes > 0 ? [formatFileSize(totalSizeBytes)] : []),
              ].join(" · ") : null}
            </span>
            {leadsToTakeoff ? null : <JourneyTextLink href={takeoffHref}>Suivre les métrés</JourneyTextLink>}
          </>
        }
      >
        {waiting ? (
          <PlanCenterSkeleton slow={isSlowLoading} />
        ) : error ? (
          <div className="px-6 pb-4">
            <Alert variant="danger" action={<Button variant="outline" size="sm" onClick={() => mutate()}>Réessayer</Button>}>
              {userErrorMessage(error, "Impossible de charger les jeux de plans.", "Connexion interrompue.")}
            </Alert>
          </div>
        ) : loaded && loaded.length === 0 ? (
          <EmptyState
            variant="plain"
            title="Aucun jeu de plans"
            action={<Button onClick={openCreateModal}>Créer un jeu de plans</Button>}
          />
        ) : loaded ? (
          <>
            {readySet ? null : <p className="px-6 pb-4 text-sm text-muted-foreground">Ouvrez un jeu et glissez-y vos PDF.</p>}
            {readySet && <PlanInventory key={inventoryVersion} projectId={projectId} sets={loaded} version={inventoryVersion} />}
            <div className="plan-center-table table-scroll">
              <table className="register-table plan-center" aria-label="Jeux de plans">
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
      </RegisterCard>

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
