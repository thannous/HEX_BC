"use client";

import Link from "next/link";
import { useCallback, useId, useState } from "react";
import useSWR from "swr";

import { PlanFileCard, formatFileSize, formatRelativeTime } from "@/components/takeoff/PlanFileCard";
import { PlanFileUploadZone } from "@/components/takeoff/PlanFileUploadZone";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FieldLabel } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  deletePlanFile as apiDeletePlanFile,
  deletePlanSet as apiDeletePlanSet,
  fetchPlanFiles,
  isTakeoffApiError,
} from "@/lib/takeoff/client";
import type { PlanFileListItem, PlanSetListItem } from "@/lib/takeoff/types";
import { ChevronRightIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { isRecord } from "@/lib/value-guards";

type PlanSetCardProps = {
  planSet: PlanSetListItem;
  launchHref: string;
  deletePlanSetHandler?: (setId: string) => Promise<unknown>;
  onDeleted: (unsynchronizedProjectId?: string) => void;
  onFilesChanged: (unsynchronizedProjectId?: string) => void;
  onUpdated: () => void;
};
function toApiErrorMessage(payload: unknown, fallback: string) {
  if (isRecord(payload)) {
    const nestedError = payload.error;
    if (isRecord(nestedError) && typeof nestedError.message === "string") {
      return nestedError.message;
    }

    if (typeof payload.message === "string") {
      return payload.message;
    }
  }

  return fallback;
}

async function updatePlanSetRequest(input: {
  setId: string;
  name: string;
  description: string | null;
}) {
  const response = await fetch(
    `/api/takeoff/plan-sets/${encodeURIComponent(input.setId)}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      credentials: "same-origin",
      body: JSON.stringify({
        name: input.name,
        description: input.description,
      }),
    }
  );
  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(
      toApiErrorMessage(payload, "Impossible de mettre à jour le jeu de plans.")
    );
  }
}

const absoluteDateFormatter = new Intl.DateTimeFormat("fr-FR", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

function formatAbsoluteDate(isoDate: string) {
  return absoluteDateFormatter.format(new Date(isoDate));
}

export function PlanSetCard({
  planSet,
  launchHref,
  deletePlanSetHandler,
  onDeleted,
  onFilesChanged,
  onUpdated,
}: PlanSetCardProps) {
  const regionId = useId();
  const confirm = useConfirm();
  const [expanded, setExpanded] = useState(false);
  const [deletingSet, setDeletingSet] = useState(false);
  const [deleteFileTarget, setDeleteFileTarget] = useState<string | null>(null);
  const [editingSet, setEditingSet] = useState(false);
  const [editName, setEditName] = useState(planSet.name);
  const [editDescription, setEditDescription] = useState(planSet.description ?? "");
  const [editError, setEditError] = useState<string | null>(null);
  const [savingSet, setSavingSet] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const filesSWRKey = expanded ? `plan-files:${planSet.id}` : null;
  const {
    data: files,
    error: filesError,
    mutate: mutateFiles,
  } = useSWR<PlanFileListItem[]>(filesSWRKey, () => fetchPlanFiles(planSet.id), {
    revalidateOnFocus: false,
  });

  const handleToggle = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  const handleDeleteSet = useCallback(async () => {
    if (deletingSet) return;
    const confirmed = await confirm({
      title: "Supprimer le jeu de plans",
      description: `« ${planSet.name} » et tous ses fichiers seront supprimés. Cette action est irréversible.`,
      confirmLabel: "Supprimer",
      tone: "danger",
    });
    if (!confirmed) return;

    setDeletingSet(true);
    try {
      const deleteSet = deletePlanSetHandler ?? apiDeletePlanSet;
      const result = await deleteSet(planSet.id);
      setAnnouncement(`Jeu « ${planSet.name} » supprimé.`);
      if (isRecord(result) && result.dossier_synchronized === false && planSet.project_id) onDeleted(planSet.project_id);
      else onDeleted();
    } catch (err) {
      const msg = isTakeoffApiError(err)
        ? err.message
        : "Impossible de supprimer le jeu de plans.";
      setAnnouncement(msg);
    } finally {
      setDeletingSet(false);
    }
  }, [confirm, deletePlanSetHandler, deletingSet, planSet.id, planSet.name, planSet.project_id, onDeleted]);

  const handleDeleteFile = useCallback(
    async (fileId: string) => {
      if (deleteFileTarget) return;
      const confirmed = await confirm({
        title: "Supprimer le fichier",
        description: "Le fichier sera retiré du jeu de plans. Cette action est irréversible.",
        confirmLabel: "Supprimer",
        tone: "danger",
      });
      if (!confirmed) return;

      setDeleteFileTarget(fileId);
      try {
        const result = await apiDeletePlanFile(planSet.id, fileId);
        setAnnouncement("Fichier supprimé.");
        await mutateFiles();
        if (result.dossier_synchronized === false && planSet.project_id) onFilesChanged(planSet.project_id);
        else onFilesChanged();
      } catch (err) {
        const msg = isTakeoffApiError(err)
          ? err.message
          : "Impossible de supprimer le fichier.";
        setAnnouncement(msg);
      } finally {
        setDeleteFileTarget(null);
      }
    },
    [confirm, deleteFileTarget, planSet.id, planSet.project_id, mutateFiles, onFilesChanged]
  );

  const handleUploadsComplete = useCallback(() => {
    mutateFiles();
    onFilesChanged();
  }, [mutateFiles, onFilesChanged]);

  const handleStartEdit = useCallback(() => {
    setEditName(planSet.name);
    setEditDescription(planSet.description ?? "");
    setEditError(null);
    setEditingSet(true);
    setExpanded(true);
  }, [planSet.name, planSet.description]);

  const handleCancelEdit = useCallback(() => {
    if (savingSet) return;
    setEditingSet(false);
    setEditError(null);
    setEditName(planSet.name);
    setEditDescription(planSet.description ?? "");
  }, [planSet.name, planSet.description, savingSet]);

  const handleSaveEdit = useCallback(async () => {
    const normalizedName = editName.trim();
    if (!normalizedName) {
      setEditError("Le nom du jeu est obligatoire.");
      return;
    }

    setSavingSet(true);
    setEditError(null);
    try {
      await updatePlanSetRequest({
        setId: planSet.id,
        name: normalizedName,
        description: editDescription.trim() || null,
      });
      setEditingSet(false);
      setAnnouncement(`Jeu "${normalizedName}" mis à jour.`);
      onUpdated();
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Impossible de mettre à jour le jeu de plans.";
      setEditError(message);
      setAnnouncement(message);
    } finally {
      setSavingSet(false);
    }
  }, [editDescription, editName, onUpdated, planSet.id]);

  return (
    <Card className="overflow-hidden rounded-none border-0 bg-transparent shadow-none">
      <div className="flex w-full flex-wrap items-center gap-2 px-4 py-4 sm:flex-nowrap sm:gap-4 sm:px-6">
        <button
          type="button"
          className="flex min-w-0 basis-full items-center gap-4 text-left transition hover:opacity-80 sm:basis-auto sm:flex-1 sm:gap-4"
          aria-expanded={expanded}
          aria-controls={regionId}
          onClick={handleToggle}
        >
          <ChevronRightIcon className={`size-4 shrink-0 text-muted-foreground transition-transform ${expanded ? "rotate-90" : ""}`} aria-hidden="true" />

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="line-clamp-2 text-sm font-semibold text-foreground sm:truncate">
                {planSet.name}
              </h3>
              <span className="text-micro text-muted-foreground sm:hidden">
                {planSet.file_count} {planSet.file_count === 1 ? "plan" : "plans"}
              </span>
            </div>
            {planSet.description && (
              <p className="mt-1 line-clamp-2 text-xs text-muted-foreground sm:truncate">
                {planSet.description}
              </p>
            )}
          </div>

          <div className="hidden shrink-0 items-center gap-4 text-xs text-muted-foreground sm:flex">
            <span>
              {planSet.file_count}{" "}
              {planSet.file_count === 1 ? "plan" : "plans"}
            </span>
            {planSet.total_size_bytes > 0 ? (
              <span className="hidden lg:inline">
                {formatFileSize(planSet.total_size_bytes)}
              </span>
            ) : null}
            <span className="hidden md:inline">
              {formatRelativeTime(planSet.updated_at)}
            </span>
          </div>
        </button>

        <div className="ml-auto flex items-center gap-1 sm:ml-0">
          <IconButton
            label={`Modifier le jeu "${planSet.name}"`}
            icon={<PencilIcon aria-hidden="true" />}
            className="size-11 sm:size-8"
            onClick={handleStartEdit}
          />

          <IconButton
            label={`Supprimer le jeu "${planSet.name}"`}
            icon={<Trash2Icon aria-hidden="true" />}
            className="size-11 hover:text-danger sm:size-8"
            loading={deletingSet}
            onClick={() => void handleDeleteSet()}
          />
        </div>
      </div>

      <div
        id={regionId}
        role="region"
        aria-label={`Contenu du jeu "${planSet.name}"`}
        hidden={!expanded}
      >
        {expanded && (
          <div className="border-t border-border px-4 pb-6 pt-4 sm:px-6">
            {/* The full dates, which the compact row leaves out. */}
            <p className="mb-4 text-xs text-muted-foreground">
              Créé le {formatAbsoluteDate(planSet.created_at)} · mis à jour{" "}
              {formatRelativeTime(planSet.updated_at).toLocaleLowerCase("fr-FR")}
              {planSet.total_size_bytes > 0 ? ` · ${formatFileSize(planSet.total_size_bytes)}` : ""}
            </p>

            {editingSet && (
              <div className="mb-4 rounded-control border border-border bg-surface-subtle p-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="flex flex-col gap-2 sm:col-span-2">
                    <FieldLabel htmlFor={`plan-set-name-${planSet.id}`}>Nom du jeu</FieldLabel>
                    <Input
                      id={`plan-set-name-${planSet.id}`}
                      type="text"
                      value={editName}
                      onChange={(event) => setEditName(event.target.value)}
                      maxLength={255}
                      disabled={savingSet}
                    />
                  </div>

                  <div className="flex flex-col gap-2 sm:col-span-2">
                    <FieldLabel htmlFor={`plan-set-description-${planSet.id}`}>
                      Description (optionnel)
                    </FieldLabel>
                    <Textarea
                      id={`plan-set-description-${planSet.id}`}
                      className="min-h-20 resize-y"
                      value={editDescription}
                      onChange={(event) => setEditDescription(event.target.value)}
                      maxLength={2000}
                      disabled={savingSet}
                    />
                  </div>
                </div>

                {editError && (
                  <Alert variant="danger" className="mt-4">
                    <AlertDescription>{editError}</AlertDescription>
                  </Alert>
                )}

                <div className="mt-4 flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleCancelEdit}
                    disabled={savingSet}
                  >
                    Annuler
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={handleSaveEdit}
                    loading={savingSet}
                    disabled={!editName.trim()}
                  >
                    Enregistrer
                  </Button>
                </div>
              </div>
            )}

            <PlanFileUploadZone
              setId={planSet.id}
              onUploadsComplete={handleUploadsComplete}
            />

            {filesError && (
              <Alert variant="danger" className="mt-4">
                <AlertDescription>
                  {isTakeoffApiError(filesError)
                    ? filesError.message
                    : "Impossible de charger les fichiers."}
                </AlertDescription>
              </Alert>
            )}

            {files && files.length === 0 && !filesError && (
              <p className="mt-4 text-center text-sm text-muted-foreground">
                Aucun fichier dans ce jeu. Glissez des PDF ci-dessus.
              </p>
            )}

            {files && files.length > 0 && (
              <div className="mt-4 space-y-2">
                {files.map((file) => (
                  <PlanFileCard
                    key={file.id}
                    file={file}
                    onDelete={handleDeleteFile}
                    deleting={deleteFileTarget === file.id}
                  />
                ))}
              </div>
            )}

            {files && files.length > 0 && (
              <div className="mt-4 flex justify-end">
                <Link
                  href={launchHref}
                  className={buttonVariants({ variant: "outline" })}
                >
                  Analyser ce jeu
                </Link>
              </div>
            )}
          </div>
        )}
      </div>

      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
    </Card>
  );
}
