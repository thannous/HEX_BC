"use client";

import { addFileToDossier } from "@/lib/affaires/intake-upload-client";
import { AFFAIRE_INTAKE_ALLOWED_EXTENSIONS, affaireSelectionError } from "@/lib/affaires/intake";
import { deadlineFromInput, INVALID_DEADLINE } from "@/lib/affaires/submission-deadline";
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
import { JourneyPageHeader } from "@/components/journey/JourneyPage";
import { Button } from "@/components/ui/button";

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

  async function handleCreate() {
    if (!hasProjectName) return;

    const submissionDeadlineAt = deadlineFromInput(metadata.deadline ?? "");
    if (submissionDeadlineAt === undefined) {
      setSaveError(INVALID_DEADLINE);
      return;
    }
    setSaveError(null);
    setSaveBusy(true);

    try {
      const result = await initializeAffaireDraft({
        projectName: metadata.projectName.trim(),
        clientName: metadata.clientName || null,
        reference: metadata.reference || null,
        projectType: projectIcon,
        ...(metadata.lotName ? { lotName: metadata.lotName } : {}),
        ...(submissionDeadlineAt ? { submissionDeadlineAt } : {}),
        ...(metadata.customerId ? { customerId: metadata.customerId, customerContactId: metadata.customerContactId } : {}),
      });

      if (files.length) {
        const failures: string[] = [];
        for (const [index, file] of files.entries()) {
          setProgress(`Dépôt ${index + 1} / ${files.length} · ${file.name}`);
          const upload = await addFileToDossier(result.projectId, file).catch(() => ({ ok: false as const, message: "Vérifiez la connexion." }));
          if (!upload.ok) failures.push(`${file.name} — ${upload.message}`);
        }
        if (failures.length) {
          setIncomplete({ url: result.redirectUrl, failures });
          return;
        }
      }
      setRedirectUrl(result.redirectUrl);
      setShowAnimation(true);
    } catch (error) {
      setSaveError(
        error instanceof Error
          ? error.message
          : "Impossible de créer l'affaire."
      );
      setSaveBusy(false);
    }
  }

  const handleAnimationComplete = useCallback(() => {
    if (redirectUrl) {
      router.push(redirectUrl);
      router.refresh();
    }
  }, [redirectUrl, router]);

  if (incomplete) return <section className="space-y-4">
    <h2 className="text-lg font-semibold">Affaire créée · pièces à redéposer</h2>
    <ul role="alert">{incomplete.failures.map((item, index) => <li key={index}>{item}</li>)}</ul>
    <Button onClick={() => router.push(incomplete.url)}>Ouvrir l’affaire</Button>
  </section>;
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
      <JourneyPageHeader meta="Affaires" title="Nouvelle affaire" stage="Cadrage" />

      <div className="mb-2 flex flex-wrap items-center gap-2 text-sm font-medium">
        Pièces à déposer · 50 Mo par fichier
        <input ref={fileInput} hidden aria-label="Pièces à déposer" type="file" multiple disabled={saveBusy}
          accept={AFFAIRE_INTAKE_ALLOWED_EXTENSIONS.map(ext => "." + ext).join(",")}
          onChange={event => {
            const selected = Array.from(event.target.files ?? []);
            if (!selected.length) return;
            const invalid = affaireSelectionError(selected);
            setSaveError(invalid || null);
            if (!invalid) setFiles(selected);
            event.target.value = "";
          }} />
        <Button variant="outline" size="sm" disabled={saveBusy} onClick={() => fileInput.current?.click()}>
          {files.length ? "Remplacer les pièces" : "Choisir les pièces"}
        </Button>
        {files.length > 0 && <Button variant="ghost" size="sm" disabled={saveBusy} onClick={() => setFiles([])}>Retirer la sélection</Button>}
      </div>
      {files.length > 0 && <p role="status" className="mb-2 break-words text-sm text-muted-foreground">
        {progress || files.map(file => file.name).join(" · ")}
      </p>}
      <AffaireProjectDetailsCard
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
              size="lg"
              onClick={() => onCancel ? onCancel() : router.push("/dashboard/affaires")}
              disabled={saveBusy}
            >
              Annuler
            </Button>
            <Button
              size="lg"
              onClick={handleCreate}
              disabled={!hasProjectName || saveBusy}
              loading={saveBusy}
            >
              {files.length ? "Créer et déposer les pièces" : "Créer l’affaire"}
            </Button>
          </>
        }
      />

    </div>
  );
}
