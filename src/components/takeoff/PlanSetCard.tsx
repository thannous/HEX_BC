"use client";

import Link from "next/link";
import { useCallback, useId, useState } from "react";
import useSWR from "swr";
import { ChevronRightIcon, PencilIcon, Trash2Icon } from "lucide-react";

import { PlanFileRow, formatFileSize, formatRelativeTime } from "@/components/takeoff/PlanFileCard";
import { PlanFileUploadZone } from "@/components/takeoff/PlanFileUploadZone";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { useToast } from "@/components/feedback/toast-provider";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { OneLine } from "@/components/ui/one-line";
import { StateSign } from "@/components/ui/state-sign";
import { Textarea } from "@/components/ui/textarea";
import { accepted, actionErrorMessage } from "@/lib/http/action-refusal";
import {
  deletePlanFile as apiDeletePlanFile,
  deletePlanSet as apiDeletePlanSet,
  fetchPlanFiles,
  isTakeoffApiError,
} from "@/lib/takeoff/client";
import type { PlanFileListItem, PlanSetListItem } from "@/lib/takeoff/types";
import { isRecord } from "@/lib/value-guards";

type PlanSetRowsProps = {
  planSet: PlanSetListItem;
  launchHref: string;
  deletePlanSetHandler?: (setId: string) => Promise<unknown>;
  onDeleted: (unsynchronizedProjectId?: string) => void;
  onFilesChanged: (unsynchronizedProjectId?: string) => void;
  onUpdated: () => void;
};

/** Columns of the plan center's table: name, plans or pages, size, date, state, gestures. */
export const PLAN_CENTER_COLUMNS = 6;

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

/**
 * One plan set in the plan center's register table: its row (name, plans, size, date, state, gestures), and once
 * opened its files as nested rows, with the set's own settings, its upload zone and its launch link under them.
 */
export function PlanSetRows({
  planSet,
  launchHref,
  deletePlanSetHandler,
  onDeleted,
  onFilesChanged,
  onUpdated,
}: PlanSetRowsProps) {
  const contentId = useId();
  const confirm = useConfirm();
  const toast = useToast();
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
      const result = accepted(await deleteSet(planSet.id));
      setAnnouncement(`Jeu « ${planSet.name} » supprimé.`);
      if (isRecord(result) && result.dossier_synchronized === false && planSet.project_id) onDeleted(planSet.project_id);
      else onDeleted();
    } catch (err) {
      toast.error({ title: "Suppression impossible", description: actionErrorMessage(err, "Impossible de supprimer le jeu de plans.") });
    } finally {
      setDeletingSet(false);
    }
  }, [confirm, deletePlanSetHandler, deletingSet, planSet.id, planSet.name, planSet.project_id, onDeleted, toast]);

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
        toast.error({ title: "Suppression impossible", description: isTakeoffApiError(err) ? err.message : "Impossible de supprimer le fichier." });
      } finally {
        setDeleteFileTarget(null);
      }
    },
    [confirm, deleteFileTarget, planSet.id, planSet.project_id, mutateFiles, onFilesChanged, toast]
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

  const plans = `${planSet.file_count} ${planSet.file_count === 1 ? "plan" : "plans"}`;

  return (
    <>
      <tbody>
        <tr data-selected={expanded ? "" : undefined}>
          <th scope="row" className="plan-center-name">
            {/* The set's name is its heading and the disclosure of its files. */}
            <h3 className="plan-center-set">
              <button type="button" aria-expanded={expanded} aria-controls={contentId} onClick={handleToggle}>
                <ChevronRightIcon aria-hidden="true" className="plan-center-chevron" />
                <OneLine>{planSet.name}</OneLine>
              </button>
            </h3>
          </th>
          <td data-figure>{plans}</td>
          <td data-figure className="plan-center-optional">
            {planSet.total_size_bytes > 0 ? formatFileSize(planSet.total_size_bytes) : "—"}
          </td>
          <td className="plan-center-optional plan-center-date">{formatRelativeTime(planSet.updated_at)}</td>
          <td>
            {planSet.file_count > 0
              ? <span className="plan-center-state"><StateSign kind="validated" />Prêt</span>
              : <span className="plan-center-state text-muted-foreground"><StateSign kind="manual" />Vide</span>}
          </td>
          <td className="plan-center-actions">
            <IconButton
              label={`Modifier le jeu "${planSet.name}"`}
              icon={<PencilIcon aria-hidden="true" />}
              className="pointer-coarse:size-11"
              onClick={handleStartEdit}
            />
            <IconButton
              label={`Supprimer le jeu "${planSet.name}"`}
              icon={<Trash2Icon aria-hidden="true" />}
              className="hover:text-danger pointer-coarse:size-11"
              loading={deletingSet}
              onClick={() => void handleDeleteSet()}
            />
            <span aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</span>
          </td>
        </tr>
      </tbody>

      <tbody id={contentId} hidden={!expanded} className="plan-center-files">
        {expanded && editingSet ? (
          <tr data-nested="" data-detail="">
            <td colSpan={PLAN_CENTER_COLUMNS}>
              <div className="plan-center-edit">
                <div className="flex flex-col gap-2">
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
                <div className="flex flex-col gap-2">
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
                {editError && (
                  <Alert variant="danger">
                    <AlertDescription>{editError}</AlertDescription>
                  </Alert>
                )}
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="outline" onClick={handleCancelEdit} disabled={savingSet}>
                    Annuler
                  </Button>
                  <Button type="button" variant="outline" onClick={handleSaveEdit} loading={savingSet} disabled={!editName.trim()}>
                    Enregistrer
                  </Button>
                </div>
              </div>
            </td>
          </tr>
        ) : null}

        {expanded && files?.map((file) => (
          <PlanFileRow
            key={file.id}
            file={file}
            onDelete={handleDeleteFile}
            deleting={deleteFileTarget === file.id}
          />
        ))}

        {expanded ? (
          <tr data-nested="" data-detail="">
            <td colSpan={PLAN_CENTER_COLUMNS}>
              <div className="plan-center-detail">
                {filesError && (
                  <Alert variant="danger">
                    <AlertDescription>
                      {isTakeoffApiError(filesError)
                        ? filesError.message
                        : "Impossible de charger les fichiers."}
                    </AlertDescription>
                  </Alert>
                )}
                {!files && !filesError ? <p role="status" className="plan-center-note">Chargement des fichiers…</p> : null}
                {files && files.length === 0 && !filesError && (
                  <p className="plan-center-note">Aucun fichier dans ce jeu. Glissez des PDF ci-dessous.</p>
                )}
                <PlanFileUploadZone setId={planSet.id} onUploadsComplete={handleUploadsComplete} />
                <div className="plan-center-detail-foot">
                  {/* The full dates and the description, which the compact row leaves out. */}
                  <p className="plan-center-note">
                    {planSet.description ? <>{planSet.description} · </> : null}
                    Créé le {formatAbsoluteDate(planSet.created_at)} · mis à jour{" "}
                    {formatRelativeTime(planSet.updated_at).toLocaleLowerCase("fr-FR")}
                  </p>
                  {files && files.length > 0 && (
                    <Link href={launchHref} className={buttonVariants({ variant: "link" })}>
                      Analyser ce jeu
                    </Link>
                  )}
                </div>
              </div>
            </td>
          </tr>
        ) : null}
      </tbody>
    </>
  );
}
