"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Paperclip, UserPlus, X } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import {
  createMaterialRequest,
  createMaterialRequestLines,
  createMaterialRequestTechnician,
  materialRequestErrorMessage,
} from "@/lib/material-requests/client";
import {
  MATERIAL_REQUEST_MAX_LINES,
  MATERIAL_REQUEST_PICKER_ACCEPT,
  MATERIAL_REQUEST_SOURCE_TEXT_MAX,
  type CreateMaterialRequestInput,
  type MaterialRequestLineInput,
  type MaterialRequestTechnician,
} from "@/lib/material-requests/contracts";
import { cn } from "@/lib/utils";

import { MaterialRequestPastePreview } from "./MaterialRequestPastePreview";
import { checkOriginalSelection, materialRequestHref } from "./format";
import { photoUploadStepLabel, uploadMaterialRequestPhotos, type PhotoUploadStep } from "./photo-upload";

const LABEL = "mb-1 block text-sm font-medium text-foreground";

/**
 * A new request starts from who asked, and from the original when the operator has it at hand: the
 * pasted message, any files. Nothing else is prefilled; the affaire is the page's.
 */
export function NewMaterialRequestDialog({
  open,
  onOpenChange,
  projectId,
  technicians,
  onTechnicianCreated,
  onRequestCreated,
}: Readonly<{
  /** A request now exists although the dialog did not open it (its attachments failed): the list shows it. */
  onRequestCreated: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  technicians: readonly MaterialRequestTechnician[];
  onTechnicianCreated: (technician: MaterialRequestTechnician) => void;
}>) {
  const router = useRouter();
  const expectedUserId = useOptionalUserContext()?.profile?.id;
  const ids = useId();
  const picker = useRef<HTMLInputElement>(null);
  const [technicianId, setTechnicianId] = useState("");
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [sourceText, setSourceText] = useState("");
  const [dismissedText, setDismissedText] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [creating, setCreating] = useState(false);
  const [progress, setProgress] = useState<PhotoUploadStep | null>(null);
  const submitting = useRef(false);
  const leaving = useRef<AbortController | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createdWithWarnings, setCreatedWithWarnings] = useState<{
    requestId: string;
    unconfirmedLines: MaterialRequestLineInput[];
    filesError: string | null;
  } | null>(null);
  const showingPreview = Boolean(sourceText.trim()) && dismissedText !== sourceText;
  const active = technicians.filter((technician) => technician.is_active);

  // Leaving the page while the files are on their way drops what was prepared for them.
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    return () => controller.abort();
  }, []);

  const addFiles = (selection: File[]) => {
    if (creating || selection.length === 0) return;
    const refusal = checkOriginalSelection(selection, files.length);
    setError(refusal);
    if (!refusal) setFiles((current) => [...current, ...selection]);
  };

  const addTechnician = async () => {
    const name = newName.trim();
    if (!name) return;
    setSavingName(true);
    try {
      const created = await createMaterialRequestTechnician(name);
      onTechnicianCreated(created);
      setTechnicianId(created.id);
      setAdding(false);
      setNewName("");
      setError(null);
    } catch (cause) {
      setError(materialRequestErrorMessage(cause, "Le technicien n’a pas pu être ajouté."));
    } finally {
      setSavingName(false);
    }
  };

  const create = async (drafts: MaterialRequestLineInput[] = []) => {
    // One request per press: a second submit while the first one runs is ignored.
    if (!technicianId || submitting.current) return;
    submitting.current = true;
    setCreating(true);
    setError(null);
    const input: CreateMaterialRequestInput = { technician_id: technicianId };
    if (sourceText.trim()) input.source_text = sourceText;
    let requestId: string;
    try {
      requestId = (await createMaterialRequest(projectId, input)).request.id;
    } catch (cause) {
      setError(materialRequestErrorMessage(cause, "La demande n’a pas pu être créée."));
      submitting.current = false;
      setCreating(false);
      return;
    }
    let linesUnconfirmed = false;
    let filesError: string | null = null;
    if (drafts.length) {
      try {
        await createMaterialRequestLines(projectId, requestId, drafts);
      } catch {
        // A lost response can follow a committed append. Let the operator inspect the existing request.
        linesUnconfirmed = true;
      }
    }
    if (files.length > 0) {
      const result = await uploadMaterialRequestPhotos({
        expectedUserId,
        projectId,
        requestId,
        files,
        onStep: setProgress,
        signal: leaving.current?.signal,
      });
      setProgress(null);
      if (!result.ok) filesError = result.message;
    }
    if (linesUnconfirmed || filesError) {
      setCreatedWithWarnings({ requestId, unconfirmedLines: linesUnconfirmed ? drafts : [], filesError });
      onRequestCreated();
      setCreating(false);
      return;
    }
    router.push(materialRequestHref(projectId, requestId));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Closing while the request is being created would hide where its files are.
        if (!creating) onOpenChange(next);
      }}
    >
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Nouvelle demande</DialogTitle>
          <DialogDescription className="sr-only">
            Indiquez qui demande. Vous pouvez aussi joindre des fichiers après la création.
          </DialogDescription>
        </DialogHeader>

        {createdWithWarnings ? (
          <>
            <Alert variant="warning" role="alert">
              <AlertDescription>
                {createdWithWarnings.filesError ? (
                  <>
                    <p className="font-semibold">La demande est créée, mais sans ses pièces jointes.</p>
                    <p>{createdWithWarnings.filesError}</p>
                    <p>Ouvrez la demande pour les ajouter.</p>
                  </>
                ) : <p className="font-semibold">La demande est créée.</p>}
                {createdWithWarnings.unconfirmedLines.length > 0 ? (
                  <>
                    <p>L’ajout n’a pas pu être confirmé. Comparez les lignes enregistrées avec les corrections ci-dessous.</p>
                    <ul aria-label="Corrections à vérifier" className="mt-2 list-inside list-disc">
                      {createdWithWarnings.unconfirmedLines.map((line, index) => (
                        <li key={index}>{[
                          line.product_type ?? line.original_text, line.quantity, line.unit, line.dimension,
                          line.material, line.material_precision, line.reference,
                        ].filter((value) => value != null && value !== "").join(" · ")}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </AlertDescription>
            </Alert>
            <DialogFooter>
              <Link
                href={materialRequestHref(projectId, createdWithWarnings.requestId)}
                className={buttonVariants({ variant: "primary" })}
              >
                Ouvrir la demande
              </Link>
            </DialogFooter>
          </>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <div>
              <label htmlFor={`${ids}-technician`} className={LABEL}>
                Technicien
              </label>
              <div className="flex flex-wrap gap-2">
                <NativeSelect
                  id={`${ids}-technician`}
                  size="sm"
                  wrapperClassName="min-w-40 flex-1"
                  value={technicianId}
                  onChange={(event) => setTechnicianId(event.currentTarget.value)}
                >
                  <option value="">Choisir…</option>
                  {active.map((technician) => (
                    <option key={technician.id} value={technician.id}>
                      {technician.name}
                    </option>
                  ))}
                </NativeSelect>
                {adding ? null : (
                  <Button type="button" variant="outline" onClick={() => setAdding(true)}>
                    <UserPlus aria-hidden="true" />
                    Ajouter un technicien
                  </Button>
                )}
              </div>
              {adding ? (
                <div className="mt-2 flex flex-wrap items-end gap-2 rounded-control border border-border bg-surface-subtle p-4">
                  <div className="min-w-40 flex-1">
                    <label htmlFor={`${ids}-name`} className="mb-1 block text-xs font-medium text-muted-foreground">
                      Nom du technicien
                    </label>
                    <Input
                      id={`${ids}-name`}
                      size="sm"
                      value={newName}
                      maxLength={120}
                      autoComplete="off"
                      autoFocus
                      onChange={(event) => setNewName(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void addTechnician();
                        }
                      }}
                    />
                  </div>
                  <Button type="button" loading={savingName} disabled={!newName.trim()} onClick={() => void addTechnician()}>
                    Ajouter
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setAdding(false);
                      setNewName("");
                    }}
                  >
                    Annuler
                  </Button>
                </div>
              ) : null}
            </div>

            <div>
              <label htmlFor={`${ids}-text`} className={LABEL}>
                Message reçu <span className="font-normal text-muted-foreground">(facultatif)</span>
              </label>
              <Textarea
                id={`${ids}-text`}
                className="min-h-28 px-4 py-2 text-sm"
                value={sourceText}
                disabled={creating}
                maxLength={MATERIAL_REQUEST_SOURCE_TEXT_MAX}
                placeholder="Collez le SMS ou le message tel quel, sans le corriger."
                onChange={(event) => setSourceText(event.currentTarget.value)}
              />
              {showingPreview ? (
                <div className="mt-2">
                  <MaterialRequestPastePreview text={sourceText} limit={MATERIAL_REQUEST_MAX_LINES}
                    busy={creating} canConfirm={Boolean(technicianId)} confirmLabel="Créer la demande et ajouter les lignes"
                    onConfirm={(drafts) => void create(drafts)} onCancel={() => setDismissedText(sourceText)} />
                </div>
              ) : sourceText.trim() ? (
                <Button className="mt-2" size="sm" type="button" variant="outline" onClick={() => setDismissedText(null)}>
                  Revoir les lignes proposées
                </Button>
              ) : null}
            </div>

            <div>
              <label htmlFor={`${ids}-files`} className={LABEL}>
                Fichiers d’origine <span className="font-normal text-muted-foreground">(facultatif)</span>
              </label>
              <div
                className={cn(
                  "rounded-control border border-dashed px-4 py-4 text-center transition-colors",
                  dragging ? "border-primary bg-primary/5" : "border-border bg-surface-subtle",
                )}
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragging(false);
                  addFiles(Array.from(event.dataTransfer.files));
                }}
              >
                <input
                  ref={picker}
                  id={`${ids}-files`}
                  type="file"
                  multiple
                  hidden
                  accept={MATERIAL_REQUEST_PICKER_ACCEPT}
                  onChange={(event) => {
                    const selection = Array.from(event.currentTarget.files ?? []);
                    event.currentTarget.value = "";
                    addFiles(selection);
                  }}
                />
                <p className="text-sm text-muted-foreground">Photos, PDF ou Excel (.xlsx) · 20 Mo max. par fichier</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  disabled={creating}
                  onClick={() => picker.current?.click()}
                >
                  <Paperclip aria-hidden="true" />
                  Joindre des fichiers
                </Button>
              </div>
              {files.length > 0 ? (
                <ul aria-label="Fichiers sélectionnés" className="mt-2 space-y-1">
                  {files.map((file, index) => (
                    <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-2 text-sm">
                      <span className="min-w-0 truncate">{file.name}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Retirer ${file.name}`}
                        disabled={creating}
                        onClick={() => setFiles((current) => current.filter((_, position) => position !== index))}
                      >
                        <X aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            {error ? (
              <Alert variant="danger">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}

            <DialogFooter>
              <p role="status" className="text-sm text-muted-foreground sm:mr-auto">
                {progress ? photoUploadStepLabel(progress) : creating ? "Création de la demande…" : null}
              </p>
              <Button type="button" variant="ghost" disabled={creating} onClick={() => onOpenChange(false)}>
                Annuler
              </Button>
              <Button type="submit" variant={showingPreview ? "outline" : "primary"} loading={creating} disabled={!technicianId}>
                {showingPreview ? "Créer sans lignes" : "Créer la demande"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
