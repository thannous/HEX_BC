"use client";

import { FileText, FolderUp, X } from "lucide-react";
import { DirectNavigation } from "./DirectNavigation";
import { addFileToDossier } from "@/lib/affaires/intake-upload-client";
import { AFFAIRE_INTAKE_ALLOWED_EXTENSIONS, AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL, affaireSelectionError } from "@/lib/affaires/intake";
import { deadlineFromInput, INVALID_DEADLINE } from "@/lib/affaires/submission-deadline";
import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";

import { initializeAffaireDraft } from "@/app/dashboard/affaires/_actions/quick-create-affaire";
import {
  AffaireProjectDetailsCard,
  type AffaireProjectDetailsValues,
} from "@/components/affaires/AffaireProjectDetailsCard";
import { BlueprintCreationAnimation } from "@/components/affaires/BlueprintCreationAnimation";
import { ProjectIconPicker, type ProjectIconKey } from "@/components/affaires/ProjectIconPicker";
import { JourneyPageHead } from "@/components/journey/JourneyPage";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { accepted } from "@/lib/http/action-refusal";

const INITIAL_METADATA: AffaireProjectDetailsValues = {
  projectName: "",
  clientName: "",
  reference: "",
};

export function AffaireOnboardingClient({ files: initialFiles = [], onCancel }: { files?: File[]; onCancel?: () => void } = {}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState(initialFiles);
  const [progress, setProgress] = useState("");
  const [incomplete, setIncomplete] = useState<{ url: string; failures: string[] } | null>(null);
  const router = useRouter();
  const [metadata, setMetadata] =
    useState<AffaireProjectDetailsValues>(INITIAL_METADATA);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [projectIcon, setProjectIcon] = useState<ProjectIconKey>("building");
  const [showAnimation, setShowAnimation] = useState(false);
  const [redirectUrl, setRedirectUrl] = useState<string | null>(null);

  const hasProjectName = metadata.projectName.trim().length > 0;

  function chooseFiles(selected: File[]) {
    if (!selected.length) return;
    const invalid = affaireSelectionError(selected);
    setSaveError(invalid || null);
    if (!invalid) setFiles(selected);
  }

  async function handleCreate() {
    if (!hasProjectName || saveBusy) return;

    const submissionDeadlineAt = deadlineFromInput(metadata.deadline ?? "");
    if (submissionDeadlineAt === undefined) {
      setSaveError(INVALID_DEADLINE);
      return;
    }
    setSaveError(null);
    setSaveBusy(true);

    try {
      const result = accepted(await initializeAffaireDraft({
        projectName: metadata.projectName.trim(),
        clientName: metadata.clientName || null,
        reference: metadata.reference || null,
        projectType: projectIcon,
        ...(metadata.lotName ? { lotName: metadata.lotName } : {}),
        ...(submissionDeadlineAt ? { submissionDeadlineAt } : {}),
        ...(metadata.customerId ? { customerId: metadata.customerId, customerContactId: metadata.customerContactId } : {}),
      }));

      const destination = new URL(result.redirectUrl, window.location.origin);
      destination.searchParams.set("view", "dossier");
      const dossierUrl = destination.pathname + destination.search + destination.hash;
      if (files.length) {
        const failures: string[] = [];
        for (const [index, file] of files.entries()) {
          setProgress(`Dépôt ${index + 1} / ${files.length} - ${file.name}`);
          const upload = await addFileToDossier(result.projectId, file).catch(() => ({ ok: false as const, message: "Vérifiez la connexion." }));
          if (!upload.ok) failures.push(`${file.name} - ${upload.message}`);
        }
        if (failures.length) {
          setIncomplete({ url: dossierUrl, failures });
          return;
        }
      }
      setRedirectUrl(dossierUrl);
      setShowAnimation(true);
    } catch (error) {
      setSaveError(userErrorMessage(error, "Impossible de créer l'affaire.", OUTCOME_UNKNOWN_MESSAGE));
      setSaveBusy(false);
    }
  }

  const handleAnimationComplete = useCallback(() => {
    if (redirectUrl) {
      router.push(redirectUrl);
      router.refresh();
    }
  }, [redirectUrl, router]);

  if (incomplete) return <div className="space-y-4">
    <JourneyPageHead trail={[{ label: "Affaires", href: "/dashboard/affaires" }]} title="Affaire créée" />
    <Alert variant="warning" role="alert">
      <AlertTitle>Pièces à redéposer</AlertTitle>
      <AlertDescription>
        <ul>{incomplete.failures.map((item, index) => <li key={index} className="wrap-anywhere">{item}</li>)}</ul>
      </AlertDescription>
    </Alert>
    <Button onClick={() => router.push(incomplete.url)}>Ouvrir l&apos;affaire</Button>
  </div>;
  return (
    <div className="animate-fade-in">
      <AnimatePresence>
        {showAnimation && (
          <BlueprintCreationAnimation
            projectName={metadata.projectName.trim()}
            onComplete={handleAnimationComplete}
          />
        )}
      </AnimatePresence>
      <JourneyPageHead trail={[{ label: "Affaires", href: "/dashboard/affaires" }]} title="Nouvelle affaire" />

      <DirectNavigation current="dossier" hint="La préparation sera disponible après la création." />
      <AffaireProjectDetailsCard
        creationDocuments={
          <section aria-label="Pièces à déposer" className="m-4 mb-0 flex min-w-0 flex-col items-center justify-center gap-2 rounded-control border border-dashed border-border-strong bg-surface-subtle p-4 text-center sm:m-6 sm:mb-0"
            onDragOver={event => event.preventDefault()}
            onDrop={event => {
              event.preventDefault();
              if (!saveBusy) chooseFiles(Array.from(event.dataTransfer.files));
            }}>
            <FolderUp aria-hidden className="size-8 text-primary" />
            <div>
              <h2 className="text-sm font-semibold">{files.length ? "Pièces à déposer" : "Déposez vos pièces ici"}</h2>
              <p className="mt-1 text-xs text-muted-foreground">Plans, CCTP, DPGF, PowerPoint ou autres pièces, {AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL} par fichier</p>
            </div>
            <input ref={fileInput} hidden aria-label="Pièces à déposer" type="file" multiple disabled={saveBusy}
              accept={AFFAIRE_INTAKE_ALLOWED_EXTENSIONS.map(ext => "." + ext).join(",")}
              onChange={event => {
                chooseFiles(Array.from(event.target.files ?? []));
                event.target.value = "";
              }} />
            {files.length > 0 && <ul className="max-h-44 w-full min-w-0 overflow-auto text-left text-sm">
              {files.map((file, index) => <li key={index} className="flex items-center gap-2 border-b border-border-subtle py-1">
                <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 wrap-anywhere">{file.name}</span>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Retirer ${file.name}`}
                  disabled={saveBusy} onClick={() => setFiles(current => current.filter((_, n) => n !== index))}><X /></Button>
              </li>)}
            </ul>}
            {progress && <p role="status" className="text-sm wrap-anywhere">{progress}</p>}
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="outline" type="button" size="sm" disabled={saveBusy} onClick={() => fileInput.current?.click()}>
                {files.length ? "Remplacer les pièces" : "Choisir les pièces"}
              </Button>
              {files.length > 0 && <Button variant="ghost" type="button" size="sm" disabled={saveBusy} onClick={() => setFiles([])}>Retirer la sélection</Button>}
            </div>
          </section>
        }
        mode="edit"
        values={metadata}
        iconKey={projectIcon}
        iconSlot={
          <ProjectIconPicker value={projectIcon} onChange={setProjectIcon} />
        }
        onTenderChange={(changes) => { setMetadata((current) => ({ ...current, ...changes })); setSaveError(null); }}
        onCustomerChange={(changes) => setMetadata((current) => ({ ...current, ...changes }))}
        errorMessage={saveError}
        autoFocusName
        onProjectNameChange={(v) => {
          setMetadata((c) => ({ ...c, projectName: v }));
          if (saveError) setSaveError(null);
        }}
        onClientNameChange={(v) =>
          setMetadata((c) => ({ ...c, clientName: v }))
        }
        onReferenceChange={(v) =>
          setMetadata((c) => ({ ...c, reference: v }))
        }
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => onCancel ? onCancel() : router.push("/dashboard/affaires")}
              disabled={saveBusy}
            >
              Annuler
            </Button>
            <Button
              onClick={handleCreate}
              disabled={!hasProjectName || saveBusy}
              loading={saveBusy}
            >
              {files.length ? "Créer et déposer les pièces" : "Créer l'affaire"}
            </Button>
          </>
        }
      />

    </div>
  );
}
