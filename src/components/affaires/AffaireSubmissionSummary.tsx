"use client";

import { isConsultationRule, savedCategory } from "@/lib/affaires/document-triage";
import { AffaireAssignment } from "./AffaireAssignment";
import { formatSubmissionDeadline } from "@/lib/affaires/submission-deadline";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import { Button } from "@/components/ui/button";

type Props = {
  projectId: string;
  deadline?: string | null;
  pendingChecks?: readonly { key: string; label: string; count: number }[];
  documents?: AffaireIntakeWorkspace["documents"];
  onOpenDossier: () => void;
};

/** A pricing schedule is a clue, not proof of what the client wants back. */
export function AffaireSubmissionSummary({ projectId, deadline, documents, onOpenDossier, pendingChecks }: Props) {
  const sources = documents?.filter((item) => !item.isBeingDeleted && (!item.uploadStatus || item.uploadStatus === "uploaded"));
  const schedules = sources?.filter((item) => item.detectedCategory === "dpgf" || item.detectedCategory === "bpu_dqe");
  const regulation = sources?.find(isConsultationRule);
  return <section aria-label="Préparation de l’offre client" className="journey-panel journey-panel-body mb-4">
    <dl className="grid gap-2 text-sm sm:grid-cols-[auto_1fr_auto]">
      <div>
        <dt className="text-muted-foreground">Remise client · heure de Paris</dt>
        <dd className="font-semibold">{deadline ? formatSubmissionDeadline(deadline) : "À renseigner"}</dd>
      </div>
      <div className="min-w-0">
        <dt className="text-muted-foreground">Livrables à confirmer dans le règlement</dt>
        <dd className="break-words">{schedules?.length
          ? `Bordereaux reçus · ${schedules.map((item) => item.fileName).slice(0, 2).join(", ")}${schedules.length > 2 ? ` (+${schedules.length - 2})` : ""}`
          : "Vérifiez les pièces et formats demandés par le client."}</dd>
        {regulation && <dd className="break-words text-muted-foreground">{savedCategory(regulation) === "reglement" ? "Règlement" : "Règlement possible"} · {regulation.fileName}</dd>}
      </div>
      <div className="self-center"><dt className="sr-only">Source</dt><dd>
        <Button size="sm" variant="outline" onClick={onOpenDossier}>Vérifier le dossier</Button>
      </dd></div>
    </dl>
    {pendingChecks?.length ? <div className="flex flex-wrap gap-2 text-sm">
      <strong>Avant envoi</strong>
      {pendingChecks.map(flag => <span key={flag.key} className="text-foreground-secondary">
        {flag.key === "no_pdf_generated" ? "PDF du devis à générer" : flag.key === "missing_price"
          ? `${flag.count} ligne${flag.count > 1 ? "s" : ""} sans prix de fourniture` : flag.label}
      </span>)}
    </div> : null}
    <AffaireAssignment projectId={projectId} />
  </section>;
}
